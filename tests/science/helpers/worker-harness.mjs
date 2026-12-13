// Runs the REAL frontend/science/python-worker.js source against REAL Pyodide core
// (CPython-on-WASM from the pinned `pyodide` devDependency) inside a Node vm context.
//
// Only the browser globals the worker needs are shimmed (importScripts, postMessage).
// Scientific wheels (numpy/scipy/astropy/matplotlib/micropip) are normally fetched from
// cdn.jsdelivr.net. When PYODIDE_FULL=1 the real wheels are loaded from the CDN; otherwise
// loadPackage is a no-op and minimal stand-in modules are installed so the worker's own
// initialisation code can run offline. Stand-ins are NOT scientific implementations: tests
// that need real numerical libraries must be gated on FULL.
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import { loadPyodide as realLoadPyodide } from 'pyodide';

export const FULL = process.env.PYODIDE_FULL === '1';
const ROOT = new URL('../../../', import.meta.url);

const STUBS = `
import sys, types
def _mod(name, **attrs):
    m = types.ModuleType(name); m.__dict__.update(attrs); sys.modules[name] = m; return m
_mpl = _mod('matplotlib', use=lambda *a, **k: None)
_plt = _mod('matplotlib.pyplot', close=lambda *a, **k: None, get_fignums=lambda: [])
_mpl.pyplot = _plt
_conf = types.SimpleNamespace(auto_download=True)
_iers = _mod('astropy.utils.iers', conf=_conf)
_utils = _mod('astropy.utils', iers=_iers)
_mod('astropy', utils=_utils)
`;

export async function createWorker({ failPackageLoads = 0 } = {}) {
  const messages = [];
  let remainingFailures = failPackageLoads;
  let initCount = 0;
  const waiters = [];
  const context = {
    console, performance, crypto: webcrypto, btoa, atob, Uint8Array, ArrayBuffer, Error, JSON, Math, String, Array, Date,
    postMessage(m) {
      messages.push(m);
      for (const w of [...waiters]) w();
    },
    importScripts() {},
    async loadPyodide(options) {
      initCount += 1;
      const py = await realLoadPyodide({ stdout: options.stdout, stderr: options.stderr, ...(FULL && process.env.PYODIDE_INDEX_URL ? { indexURL: process.env.PYODIDE_INDEX_URL } : {}) });
      const realLoadPackage = py.loadPackage.bind(py);
      py.loadPackage = async (names) => {
        if (remainingFailures > 0) {
          remainingFailures -= 1;
          throw new Error('simulated network failure while loading scientific packages');
        }
        if (FULL) return realLoadPackage(names);
        py.runPython(STUBS);
      };
      return py;
    },
  };
  context.self = context;
  vm.createContext(context);
  vm.runInContext(await readFile(new URL('frontend/science/python-worker.js', ROOT), 'utf8'), context, {
    filename: 'python-worker.js',
  });
  const science = {
    datasets: await readFile(new URL('src/science/datasets.py', ROOT), 'utf8'),
    analysis: await readFile(new URL('src/science/analysis.py', ROOT), 'utf8'),
  };
  const isTerminal = (m) => m.type === 'done' || m.type === 'error';
  return {
    messages,
    get initCount() { return initCount; },
    /** Deliver a message exactly as the frame does and resolve with every message it produced. */
    async send(message) {
      const start = messages.length;
      const finished = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('worker did not finish within 60 s')), 60000);
        const check = () => {
          if (message.type === 'science-modules' || messages.slice(start).some(isTerminal)) {
            clearTimeout(timeout);
            waiters.splice(waiters.indexOf(check), 1);
            resolve();
          }
        };
        waiters.push(check);
        check();
      });
      context.onmessage({ data: message });
      await finished;
      return messages.slice(start);
    },
    loadScienceModules() { return this.send({ type: 'science-modules', modules: science }); },
  };
}
