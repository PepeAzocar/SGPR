// Emulación local de deploy/oracle/nginx-portal.conf (mismo listado de rutas y encabezados) para el ensayo ORACLE-01.
// HTTPS en 127.0.0.1:8443 (certificado autofirmado de prueba) y HTTP en 127.0.0.1:8780 (para el navegador del ensayo).
import http from 'node:http';
import https from 'node:https';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
const S = process.argv[2];
const ROOT = process.argv[3]; // apps/web/dist-portal
const UPSTREAM = { host: '127.0.0.1', port: 3001 };
const SEC = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
// Igual que nginx: solo estas rutas de /api llegan al proceso «portal»; el resto de /api es 404.
const API_ALLOW = [/^\/api\/portal\//, /^\/api\/public\/certificates\//, /^\/api\/health$/];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const send = (res, code, body, extra = {}) => { res.writeHead(code, { ...SEC, ...extra }); res.end(body); };
function handler(req, res) {
  const path = req.url.split('?')[0];
  if (path.startsWith('/api/')) {
    if (!API_ALLOW.some((re) => re.test(path))) return send(res, 404, '{"statusCode":404,"message":"Not Found"}', { 'Content-Type': 'application/json' });
    const up = http.request({ ...UPSTREAM, path: req.url, method: req.method, headers: { ...req.headers, host: req.headers.host, 'x-forwarded-for': req.socket.remoteAddress, 'x-forwarded-proto': 'https' } }, (r) => {
      const h = { ...r.headers }; delete h['x-powered-by']; delete h['cache-control'];
      res.writeHead(r.statusCode, { ...SEC, ...h, 'Cache-Control': 'no-store' }); r.pipe(res);
    });
    up.on('error', () => send(res, 502, '{"statusCode":502,"message":"Servicio no disponible"}', { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }));
    return req.pipe(up);
  }
  if (path === '/api') return send(res, 404, 'Not Found');
  if (/\/\.|\.(env|sql|backup|dump|gz|tar|zip|bak|log|pem|key)$/i.test(path)) return send(res, 404, 'Not Found');
  const file = normalize(join(ROOT, decodeURIComponent(path)));
  if (file.startsWith(normalize(ROOT)) && existsSync(file) && statSync(file).isFile()) {
    const cache = path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-store';
    return send(res, 200, readFileSync(file), { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': cache });
  }
  return send(res, 200, readFileSync(join(ROOT, 'index.html')), { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' }); // try_files $uri /index.html
}
https.createServer({ key: readFileSync(`${S}/tls.key`), cert: readFileSync(`${S}/tls.crt`) }, handler).listen(8443, '127.0.0.1');
http.createServer(handler).listen(8780, '127.0.0.1');
console.log('proxy de origen único: https://127.0.0.1:8443 y http://localhost:8780');
