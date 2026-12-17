// Local HTTPS server standing in for cdn.jsdelivr.net (Chrome maps the host here) and serving dist/.
import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
const here = path.dirname(new URL(import.meta.url).pathname);
export function startServers({ dist, cert, key, workdir = '/work', python = 'python3' }) {
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
  const app = http.createServer((req, res) => {
    const file = path.join(dist, req.url === '/' ? 'test.html' : decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(dist) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' }).end(fs.readFileSync(file));
  });
  const cdn = https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, (req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors).end(); return; }
    if (req.url.endsWith('/pyodide.js')) { res.writeHead(200, { ...cors, 'content-type': 'text/javascript' }).end(fs.readFileSync(path.join(here, 'mock-pyodide.js'))); return; }
    if (req.url.endsWith('/__mock/env')) { res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify({ python: 'CPython (test double)', packages: { numpy: 'host', scipy: 'host', astropy: 'host' } })); return; }
    if (req.url.endsWith('/__mock/run')) {
      let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
        const job = JSON.parse(body);
        fs.rmSync(workdir, { recursive: true, force: true }); fs.mkdirSync(workdir, { recursive: true });
        for (const [n, b64] of Object.entries(job.files)) fs.writeFileSync(path.join(workdir, n), Buffer.from(b64, 'base64'));
        const child = spawn(python, ['-I', path.join(here, 'runner.py')], { cwd: workdir });
        let out = ''; child.stdout.on('data', (c) => (out += c)); child.stderr.on('data', () => {});
        res.on('close', () => child.kill('SIGKILL')); // worker terminated => abort the Python job
        child.on('close', () => { if (!res.writableEnded) res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(out || JSON.stringify({ error: 'runner failed' })); });
        child.stdin.end(JSON.stringify({ code: job.code }));
      });
      return;
    }
    res.writeHead(404, cors).end();
  });
  return new Promise((resolve) => app.listen(0, '127.0.0.1', () => cdn.listen(0, '127.0.0.1', () => resolve({ app, cdn, appPort: app.address().port, cdnPort: cdn.address().port }))));
}
