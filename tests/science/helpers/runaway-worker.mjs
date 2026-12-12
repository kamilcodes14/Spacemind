// Starts real Pyodide in a worker thread and runs an infinite Python loop,
// so the test can verify that Worker.terminate() (as used by python-frame.js) kills it.
import { parentPort } from 'node:worker_threads';
import { loadPyodide } from 'pyodide';
const py = await loadPyodide();
parentPort.postMessage('started');
py.runPython('while True:\n    pass');
