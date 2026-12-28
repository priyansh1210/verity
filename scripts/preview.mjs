import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';

const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.woff2': 'font/woff2' };
const root = new URL('../site/', import.meta.url);
await readFile(new URL('index.html', root)).catch(() => { throw new Error('Build the tour with npm run build:replay first.'); });
const server = createServer(async (req, res) => {
  const path = req.url === '/' ? 'index.html' : req.url.slice(1);
  if (['GET', 'HEAD'].includes(req.method) && /^(index\.html|style\.css|(?:scene|app|replay)\.js|replay\.json|fonts\/[a-z-]+\.woff2)$/.test(path)) {
    const file = await readFile(new URL(path, root)).catch(() => null);
    if (file) {
      res.writeHead(200, { 'Content-Type': types[extname(path)], 'Cache-Control': 'no-store' });
      return res.end(file);
    }
  }
  res.writeHead(404).end();
});
server.listen(4173, '127.0.0.1', () => console.log('Recorded tour at http://127.0.0.1:4173/'));
