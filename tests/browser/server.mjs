import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

export function startServers({ dist, cert, key, pyodideDir }) {
  const mime = {
    '.css': 'text/css',
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.mjs': 'text/javascript',
    '.png': 'image/png',
    '.wasm': 'application/wasm',
    '.whl': 'application/octet-stream',
    '.zip': 'application/zip',
  };
  const app = http.createServer((req, res) => {
    const file = path.join(
      dist,
      req.url === '/' ? 'test.html' : decodeURIComponent(req.url.split('?')[0]),
    );
    if (!file.startsWith(dist) || !fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, {
        'content-type': mime[path.extname(file)] || 'application/octet-stream',
      })
      .end(fs.readFileSync(file));
  });
  const cdn = https.createServer(
    { cert: fs.readFileSync(cert), key: fs.readFileSync(key) },
    (req, res) => {
      const cors = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'cross-origin-resource-policy': 'cross-origin',
      };
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors).end();
        return;
      }
      const prefix = '/pyodide/v314.0.7/full/';
      const name = decodeURIComponent(
        new URL(req.url, 'https://cdn.jsdelivr.net').pathname,
      ).slice(prefix.length);
      const base = path.resolve(pyodideDir);
      const file = path.resolve(base, name);
      if (
        !req.url.startsWith(prefix) ||
        !file.startsWith(base + path.sep) ||
        !fs.existsSync(file) ||
        !fs.statSync(file).isFile()
      ) {
        res.writeHead(404, cors).end();
        return;
      }
      res.writeHead(200, {
        ...cors,
        'content-type': mime[path.extname(file)] || 'application/octet-stream',
      });
      fs.createReadStream(file).pipe(res);
    },
  );
  return new Promise((resolve) =>
    app.listen(0, '127.0.0.1', () =>
      cdn.listen(0, '127.0.0.1', () =>
        resolve({
          app,
          cdn,
          appPort: app.address().port,
          cdnPort: cdn.address().port,
        }),
      ),
    ),
  );
}
