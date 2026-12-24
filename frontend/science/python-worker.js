/* Runs only inside an opaque-origin iframe; never in the authenticated app origin. */
let runtime;
let outputSize = 0;
let outputTruncated = false;
let memoryLimitExceeded = false;
const MAX_PYTHON_MEMORY = 1024 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
const MAX_WORKSPACE_BYTES = 128 * 1024 * 1024;
const emit = (type, text) => {
  if (type === 'stdout' || type === 'stderr') {
    outputSize += text.length;
    if (outputSize > 50000) {
      outputTruncated = true;
      return;
    }
  }
  postMessage({ type, text });
};
async function initialize() {
  if (runtime) return runtime;
  importScripts('https://cdn.jsdelivr.net/pyodide/v314.0.7/full/pyodide.js');
  runtime = await loadPyodide({
    indexURL: 'https://cdn.jsdelivr.net/pyodide/v314.0.7/full/',
    stdout: (s) => emit('stdout', s),
    stderr: (s) => emit('stderr', s),
  });
  const memory = runtime._module.memory;
  const grow = WebAssembly.Memory.prototype.grow;
  // Pyodide 314.0.7 has no per-instance heap limit; this worker owns the memory.
  WebAssembly.Memory.prototype.grow = function (pages) {
    if (
      this === memory &&
      memory.buffer.byteLength + pages * 65536 > MAX_PYTHON_MEMORY
    ) {
      memoryLimitExceeded = true;
      throw new RangeError('Mission Lab Python memory limit reached.');
    }
    return grow.call(this, pages);
  };
  await runtime.loadPackage([
    'numpy',
    'scipy',
    'astropy',
    'micropip',
    'matplotlib',
  ]);
  runtime.FS.mkdirTree('/work');
  runtime.FS.chdir('/work');
  await runtime.runPythonAsync(
    "import matplotlib\nmatplotlib.use('Agg')\nfrom astropy.utils import iers\niers.conf.auto_download = False",
  );
  emit('status', 'Python ready · NumPy, SciPy, Astropy, Matplotlib');
  return runtime;
}
onmessage = async (e) => {
  const m = e.data;
  outputSize = 0;
  outputTruncated = false;
  memoryLimitExceeded = false;
  try {
    emit('status', 'Loading scientific Python…');
    let py;
    try {
      py = await initialize();
    } catch {
      // Never reuse a partially initialized filesystem or package environment.
      runtime = undefined;
      throw Error('Python startup error. Check your connection and retry to reload the scientific packages.');
    }
    if (m.type === 'upload') {
      if (
        !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,120}$/.test(m.name) ||
        m.bytes.byteLength > MAX_UPLOAD_BYTES
      )
        throw Error('Use a simple filename and a file smaller than 64 MB.');
      const currentBytes = py.FS.readdir('/work')
        .filter((name) => name !== '.' && name !== '..')
        .reduce((sum, name) => sum + py.FS.stat('/work/' + name).size, 0);
      const previousBytes = py.FS.analyzePath('/work/' + m.name).exists
        ? py.FS.stat('/work/' + m.name).size
        : 0;
      if (
        currentBytes - previousBytes + m.bytes.byteLength >
        MAX_WORKSPACE_BYTES
      )
        throw Error(
          'Keep total uploaded files below 128 MB. Stop/reset to clear files.',
        );
      py.FS.writeFile('/work/' + m.name, new Uint8Array(m.bytes));
      emit('done', 'Uploaded ' + m.name + ' to /work');
      return;
    }
    if (m.type === 'install') {
      // Exact versions and a fixed allowlist; no arbitrary package command from the host.
      const packages = {
        skyfield: ['sgp4==2.27', 'jplephem==2.24', 'skyfield==1.55'],
        spiceypy: ['spiceypy==8.2.0'],
      };
      if (!packages[m.name]) throw Error('Unsupported optional package.');
      py.globals.set('_packages', packages[m.name]);
      await py.runPythonAsync(
        'import micropip\nawait micropip.install(_packages.to_py())',
      );
      py.globals.delete('_packages');
      await py.runPythonAsync(
        m.name === 'skyfield'
          ? 'from skyfield.api import load\nprint("Skyfield ready")'
          : 'import spiceypy\nprint("SPICE",spiceypy.tkvrsn("TOOLKIT"))',
      );
      emit('done', m.name + ' ready');
      return;
    }
    if (m.type !== 'run' || typeof m.code !== 'string' || m.code.length > 30000)
      throw Error('Invalid Python request.');
    if (/\b(import spiceypy|from spiceypy)\b/.test(m.code)) {
      await py.runPythonAsync(
        'import micropip\nawait micropip.install("spiceypy==8.2.0")',
      );
    }
    // Load any further bundled packages the script imports (pandas, openpyxl, ...), which are not preloaded.
    try {
      await py.loadPackagesFromImports(m.code);
    } catch (e) {
      throw Error(
        'Could not load a package imported by this script: ' +
          String(e.message || e),
      );
    }
    emit('status', 'Executing Python…');
    const started = performance.now();
    await py.runPythonAsync(
      "import matplotlib.pyplot as plt\nplt.close('all')",
    );
    const inputs = [];
    let embeddedBytes = 0;
    // SHA-256 is computed by Python's hashlib, not crypto.subtle: a blob worker created inside the
    // opaque-origin sandbox is NOT a secure context in Chromium, so crypto.subtle is undefined here and
    // hashing in JavaScript made every run fail as soon as a file had been uploaded.
    const hashes = JSON.parse(
      await py.runPythonAsync(
        "import hashlib, os, json\n_h={}\nfor _n in sorted(os.listdir('/work')):\n    _p='/work/'+_n\n    if os.path.isfile(_p):\n        _d=hashlib.sha256()\n        with open(_p,'rb') as _f:\n            for _c in iter(lambda:_f.read(1<<20),b''): _d.update(_c)\n        _h[_n]=_d.hexdigest()\njson.dumps(_h)",
      ),
    );
    for (const name of py.FS.readdir('/work').filter(
      (n) => n !== '.' && n !== '..',
    )) {
      const stat = py.FS.stat('/work/' + name);
      if (!py.FS.isFile(stat.mode)) continue;
      const bytes = py.FS.readFile('/work/' + name);
      const sha256 = hashes[name];
      if (!/^[0-9a-f]{64}$/.test(sha256 || ''))
        throw Error('Could not checksum ' + name + '.');
      const item = { name, size_bytes: bytes.length, sha256 };
      if (m.includeInputs && embeddedBytes + bytes.length <= 16 * 1024 * 1024) {
        let binary = '';
        for (let i = 0; i < bytes.length; i += 8192)
          binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        item.base64 = btoa(binary);
        embeddedBytes += bytes.length;
      } else
        item.omitted_reason = m.includeInputs
          ? '16 MB bundle input limit'
          : 'Input inclusion not selected';
      inputs.push(item);
    }
    const versions = await py.runPythonAsync(
      "import sys, json, importlib.metadata as md\njson.dumps({'python':sys.version, 'packages':{d.metadata['Name']:d.version for d in md.distributions()}})",
    );
    postMessage({
      type: 'provenance',
      text: JSON.stringify({
        inputs,
        environment: JSON.parse(versions),
        runtime: 'Pyodide 314.0.7',
        started_at: new Date().toISOString(),
      }),
    });
    // Fresh namespace per run. Uploaded files and installed packages survive until reset.
    const globals = py.toPy({});
    try {
      await py.runPythonAsync(m.code, { globals });
      const rows = globals.get('result_rows');
      if (rows) {
        try {
          const raw = rows.toJs({ dict_converter: Object.fromEntries });
          const encoded = JSON.stringify(raw);
          if (
            encoded.length <= 2_000_000 &&
            Array.isArray(raw) &&
            raw.length <= 20000
          )
            postMessage({ type: 'table', text: encoded });
        } finally {
          rows.destroy?.();
        }
      }
    } finally {
      globals.destroy();
    }
    const figures = await py.runPythonAsync(
      "import io, base64, matplotlib.pyplot as plt\n_images=[]\nfor n in plt.get_fignums()[:4]:\n    _buf=io.BytesIO()\n    plt.figure(n).savefig(_buf,format='png',dpi=100,bbox_inches='tight')\n    _images.append(base64.b64encode(_buf.getvalue()).decode())\nplt.close('all')\n_images",
    );
    for (const data of figures.toJs())
      if (data.length < 3_000_000) postMessage({ type: 'image', text: data });
    figures.destroy();
    postMessage({
      type: 'execution-limits',
      text: JSON.stringify({
        stdout_truncated: outputTruncated,
        plots_limit: 4,
        table_limit_rows: 20000,
      }),
    });
    emit(
      'done',
      `Executed in ${((performance.now() - started) / 1000).toFixed(2)} s. Numerical checks, when present, are shown above.`,
    );
  } catch (e) {
    emit(
      'error',
      memoryLimitExceeded
        ? 'Mission Lab reached its 1 GiB Python memory limit. Stop/reset to free memory, or try a smaller calculation.'
        : String(e.message || e).slice(-6000),
    );
  }
};
