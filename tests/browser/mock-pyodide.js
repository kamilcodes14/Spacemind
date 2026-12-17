// TEST DOUBLE for https://cdn.jsdelivr.net/pyodide/v314.0.7/full/pyodide.js
// It implements only the Pyodide surface used by frontend/science/python-worker.js and forwards Python
// execution to a local CPython process (tests/browser/server.mjs). It therefore exercises the real UI,
// sandboxed iframe + CSP, worker and message protocol, but NOT the Pyodide/WASM runtime itself.
self.loadPyodide = async ({ stdout, stderr }) => {
  const files = new Map();
  let last = { rows: null, figures: [] };
  const post = async (path, body) => {
    const r = await fetch('https://cdn.jsdelivr.net/__mock/' + path, { method: 'POST', body: JSON.stringify(body) });
    return r.json();
  };
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192)); return btoa(s); };
  const FS = {
    mkdirTree() {}, chdir() {},
    writeFile(p, u8) { files.set(p.split('/').pop(), u8); },
    readdir() { return ['.', '..', ...files.keys()]; },
    stat() { return { mode: 1 }; }, isFile() { return true; },
    readFile(p) { return files.get(p.split('/').pop()); },
  };
  const globals = {
    set() {}, delete() {}, destroy() {},
    get(name) { return name === 'result_rows' && last.rows ? { toJs: () => last.rows, destroy() {} } : undefined; },
  };
  return {
    FS,
    async loadPackage() {},
    async loadPackagesFromImports(code) { globalThis.__lastImports = code; },
    toPy() { return globals; },
    globals: { set() {}, delete() {} },
    async runPythonAsync(code, opts) {
      if (opts && opts.globals) {
        const payload = {};
        for (const [n, u8] of files) payload[n] = b64(u8);
        const out = await post('run', { code, files: payload });
        last = { rows: out.rows, figures: out.figures || [] };
        for (const line of (out.stdout || '').split('\n').slice(0, -1)) stdout(line);
        if (out.error) throw new Error(out.error);
        return undefined;
      }
      if (code.includes('hashlib')) {
        const payload = {};
        for (const [n, u8] of files) payload[n] = b64(u8);
        const out = await post('run', { code: code.replace(/\/work\//g, '/work/'), files: payload });
        if (out.error) throw new Error(out.error);
        return out.value;
      }
      if (code.includes("_images=[]")) return { toJs: () => last.figures, destroy() {} };
      if (code.includes("json.dumps({'python'")) return JSON.stringify(await (await fetch('https://cdn.jsdelivr.net/__mock/env')).json());
      return undefined; // matplotlib backend setup, figure close, micropip installs
    },
  };
};
