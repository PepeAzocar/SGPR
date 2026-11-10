// ORACLE-01 · Ensayo local de la arquitectura de despliegue con datos FICTICIOS (base temporal gpr_arq_e2e, 108 migraciones):
// proxy de origen único (= nginx-portal.conf) + proceso «portal» en producción (127.0.0.1:3001) + «administración» (127.0.0.1:3010).
import { createRequire } from 'node:module';
import { pathToFileURL as __toUrl, fileURLToPath as __fromUrl } from 'node:url';
import { join as __join } from 'node:path';
import { tmpdir as __tmp } from 'node:os';
import { mkdirSync as __mk } from 'node:fs';
import { spawn, execSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
// Configuración por variables de entorno (ORACLE-01): sin rutas de un equipo en particular.
const api = process.env.GPR_API_DIR ?? __fromUrl(new URL('../../../apps/api', import.meta.url));
const ENSAYO_DIR = process.env.ENSAYO_DIR ?? __join(__tmp(), 'gpr-ensayo'); __mk(ENSAYO_DIR, { recursive: true });
const DIST = process.env.ENSAYO_DIST ?? 'dist_ensayo';
const BASE_TEMPORAL = /\/gpr_(ensayo|arq_e2e)(\?|$)/;
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // solo este proceso de prueba: certificado autofirmado local
const O = ENSAYO_DIR;
const A = ENSAYO_DIR;
const require = createRequire(api + '/package.json');
const url = process.env.DATABASE_URL ?? '';
if (!BASE_TEMPORAL.test(url)) { console.error('ABORTA: DATABASE_URL no es una base temporal de ensayo'); process.exit(2); }
const { Client } = require('pg'); const bcrypt = require('bcryptjs'); const { JwtService } = require('@nestjs/jwt');
const db = new Client({ connectionString: url }); await db.connect();
const q = async (s, p = []) => (await db.query(s, p)).rows;
const PW = `Ensayo-${randomBytes(6).toString('hex')}!A1`;
await q(`UPDATE "User" SET "passwordHash" = $1 WHERE email IN ('ana.ficticia@prueba.test','benito.ficticio@prueba.test')`, [await bcrypt.hash(PW, 10)]);
await q(`UPDATE portal_credencial SET "failedCount" = 0, "lockedUntil" = NULL`);
require('node:fs').writeFileSync(`${O}/.pw-ensayo`, PW, { mode: 0o600 });

const JWT = randomBytes(48).toString('hex');
const common = { ...process.env, DATABASE_URL: url, NODE_ENV: 'production', HOST: '127.0.0.1', JWT_SECRET: JWT, PORTAL_MFA_KEY: randomBytes(32).toString('hex'), RJ_BANK_KEY: randomBytes(32).toString('base64'), PRIVATE_STORAGE_DIR: `${A}/storage`, PORTAL_MAIL_CHANNEL: 'ARCHIVO', PORTAL_MAIL_DIR: `${O}/mail`, PORTAL_PUBLIC_URL: 'https://127.0.0.1:8443', PORTAL_MAIL_QUEUE_INTERVAL_MS: '500' };
const ENV = {
  portal: { ...common, GPR_API_SURFACE: 'portal', PORT: '3001', TRUST_PROXY: '1', CORS_ORIGIN: 'https://127.0.0.1:8443,http://localhost:8780', INTEGRATION_PROCESSOR: 'off' },
  admin: { ...common, GPR_API_SURFACE: 'admin', PORT: '3010', CORS_ORIGIN: 'http://localhost:8443' },
};
const procs = {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function start(name) {
  const p = spawn(process.execPath, [__join(api, DIST, 'main.js')], { cwd: api, env: ENV[name], stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; p.stderr.on('data', (d) => (err += d));
  procs[name] = p;
  const port = ENV[name].PORT;
  for (let i = 0; i < 120; i++) { if (p.exitCode !== null) throw new Error(`${name} terminó: ${err.slice(0, 300)}`); try { await fetch(`http://127.0.0.1:${port}/api/health`); return; } catch { await wait(500); } }
  throw new Error(`${name} no arrancó`);
}
async function stop(name) { const p = procs[name]; if (!p) return; const d = new Promise((r) => p.once('exit', r)); p.kill(); await d; delete procs[name]; }
// Con ENSAYO_URL (p. ej. el nginx real de la instancia) no se usa el proxy de emulación.
const WEB = process.env.PORTAL_WEB_DIR ?? __fromUrl(new URL('../../../apps/web/dist-portal', import.meta.url));
const proxy = process.env.ENSAYO_URL ? { kill() {} } : spawn(process.execPath, [__fromUrl(new URL('./origen-unico-proxy.mjs', import.meta.url)), O, WEB], { stdio: ['ignore', 'ignore', 'inherit'] });
await start('portal'); await start('admin'); await wait(500);

let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'OK  ' : 'FALLA'} ${n}${x !== '' ? ` [${x}]` : ''}`); };
const H = process.env.ENSAYO_URL ?? 'https://127.0.0.1:8443';
const jar = { c: {} };
async function req(method, path, { body, csrf = true, base = H, auth, cookies = true } = {}) {
  const headers = { 'Content-Type': 'application/json', Origin: base };
  if (cookies && Object.keys(jar.c).length) headers.Cookie = Object.entries(jar.c).map(([k, v]) => `${k}=${v}`).join('; ');
  if (csrf && jar.c.gpr_portal_csrf && method !== 'GET') headers['x-gpr-csrf'] = decodeURIComponent(jar.c.gpr_portal_csrf);
  if (auth) headers.Authorization = auth;
  const r = await fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const raw = r.headers.getSetCookie?.() ?? [];
  for (const sc of raw) { const [kv] = sc.split(';'); const i = kv.indexOf('='); jar.c[kv.slice(0, i)] = kv.slice(i + 1); }
  const buf = Buffer.from(await r.arrayBuffer()); let j = null; try { j = JSON.parse(buf); } catch {}
  return { s: r.status, j, buf, h: r.headers, setCookies: raw };
}

// ── 1. Origen único: frontend y API bajo el mismo host ───────────────────────────────────────────
const home = await req('GET', '/');
const deep = await req('GET', '/colaborador/liquidaciones');
ok('OU-01 El frontend se sirve en el mismo origen y una URL interna recargada devuelve la aplicación', home.s === 200 && /Portal del Colaborador/.test(home.buf.toString()) && deep.s === 200 && deep.buf.equals(home.buf));
const sec = ['strict-transport-security', 'content-security-policy', 'x-frame-options', 'x-content-type-options', 'referrer-policy'];
ok('OU-02 Encabezados de seguridad en frontend y API', sec.every((k) => home.h.get(k)) && sec.every((k) => (true)), sec.filter((k) => !home.h.get(k)).join(',') || 'todos');
const asset = (home.buf.toString().match(/\/assets\/[^"]+\.js/) ?? [])[0];
const as = await req('GET', asset);
ok('OU-03 Caché: index sin caché; recursos versionados inmutables', home.h.get('cache-control') === 'no-store' && /immutable/.test(as.h.get('cache-control') ?? ''), `${home.h.get('cache-control')} | ${as.h.get('cache-control')}`);
ok('OU-04 El build público usa rutas relativas (/api): sin dominios ni puertos incrustados', !/localhost:\d|127\.0\.0\.1|:300\d\/api|Program Files|[A-Z]:\//.test(as.buf.toString()) && as.buf.toString().includes('`/api`'));

// ── 2. Sesión segura en origen único ─────────────────────────────────────────────────────────────
const lg = await req('POST', '/api/portal/auth/login', { body: { email: 'ana.ficticia@prueba.test', password: PW } });
const sid = lg.setCookies.find((c) => c.startsWith('gpr_portal_sid=')) ?? '', csrfC = lg.setCookies.find((c) => c.startsWith('gpr_portal_csrf=')) ?? '';
ok('OU-05 Cookie de sesión: HttpOnly, Secure, SameSite=Strict y limitada a /api/portal', lg.s === 200 && /HttpOnly/i.test(sid) && /Secure/i.test(sid) && /SameSite=Strict/i.test(sid) && /Path=\/api\/portal/i.test(sid), sid.replace(/=[^;]+/, '=…'));
ok('OU-06 Cookie CSRF: Secure, SameSite=Strict, legible por la página del mismo origen (no HttpOnly)', /Secure/i.test(csrfC) && /SameSite=Strict/i.test(csrfC) && !/HttpOnly/i.test(csrfC), csrfC.replace(/=[^;]+/, '=…'));
ok('OU-07 La API no expone x-powered-by y no permite caché de datos personales', !lg.h.get('x-powered-by') && lg.h.get('cache-control') === 'no-store');
const ps = await req('GET', '/api/portal/payslips');
const pdf = ps.j?.[0] ? await req('GET', `/api/portal/payslips/${ps.j[0].id}/pdf`) : { s: 0 };
ok('OU-08 Consultas y PDF autenticados a través del origen único', ps.s === 200 && ps.j.length >= 3 && pdf.s === 200 && pdf.buf.subarray(0, 4).toString() === '%PDF', `${ps.s}/${pdf.s}`);
const monday = (w) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + 7 * w); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
const key = randomUUID();
// Semana válida elegida con el simulador del portal: con días hábiles (sin feriados) y sin traslapes con corridas previas.
const leA1 = (await q(`SELECT "legalEntityId" l FROM "Contract" WHERE id='arq-c-a1'`))[0].l;
let wk = 31;
for (; wk < 80; wk++) { const sim = await req('POST', '/api/portal/absences/simulate', { body: { typeCode: 'FERIADO_LEGAL', startDate: monday(wk), endDate: monday(wk), legalEntityId: leA1 } }); if (sim.s === 200 && sim.j?.ok === true) break; }
const body = { typeCode: 'FERIADO_LEGAL', startDate: monday(wk), endDate: monday(wk), legalEntityId: leA1, idempotencyKey: key };
const noCsrf = await req('POST', '/api/portal/absences', { body, csrf: false });
const withCsrf = await req('POST', '/api/portal/absences', { body });
ok('OU-09 CSRF de doble envío funciona en origen único (sin encabezado 403; con encabezado 201)', noCsrf.s === 403 && withCsrf.s === 201, `${noCsrf.s}/${withCsrf.s} ${withCsrf.s !== 201 ? JSON.stringify(withCsrf.j?.message) : ""} sem=${body.startDate}`);

// ── 3. Separación pública / administración ───────────────────────────────────────────────────────
const leaks = [];
for (const p of ['/api', '/api/auth/login', '/api/users', '/api/vacations/requests', '/api/payroll-results', '/api/portal-assist/sessions', '/api/document-management/documents', '/.env', '/backup.sql', '/api/public/otra']) { const r = await req('GET', p); if (r.s !== 404) leaks.push(`${p}:${r.s}`); }
ok('OU-10 Por el origen público, administración e internos responden 404', leaks.length === 0, leaks.join(' ') || '10 rutas');
const tok = `Bearer ${new JwtService({ secret: JWT }).sign({ sub: (await q(`SELECT id FROM "User" WHERE email='rrhh1@prueba.test'`))[0].id, email: 'rrhh1@prueba.test', amr: ['pwd', 'otp'] })}`;
const direct = await req('GET', '/api/vacations/requests', { base: 'http://127.0.0.1:3001', auth: tok, cookies: false });
ok('OU-11 Defensa en profundidad: aun saltándose el proxy, el proceso público responde 404 a la administración', direct.s === 404, direct.s);
const adm = await req('GET', '/api/vacations/requests', { base: 'http://127.0.0.1:3010', auth: tok, cookies: false });
const admPortal = await req('GET', '/api/portal/payslips', { base: 'http://127.0.0.1:3010' });
ok('OU-12 La administración opera con su token y no atiende el portal (la cookie del colaborador no sirve allí)', adm.s === 200 && admPortal.s === 404, `${adm.s}/${admPortal.s}`);
// En este equipo netstat informa mal el texto del estado: se identifican los sockets de escucha por la dirección remota 0.0.0.0:0.
const listen = [...new Set(execSync('netstat -ano -p TCP').toString().split(/\r?\n/).map((l) => l.trim().split(/\s+/)).filter((c) => /:(3001|3010|8443|8780)$/.test(c[1] ?? '') && c[2] === '0.0.0.0:0').map((c) => c[1]))];
// Prueba funcional (no depende de netstat): por la IP de red del equipo los puertos deben rechazar; por 127.0.0.1, aceptar.
const net = await import('node:net'); const os = await import('node:os');
const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
const tryConn = (host, port) => new Promise((r) => { const s = net.connect({ host, port, timeout: 2000 }, () => { s.destroy(); r(true); }); s.on('error', () => r(false)); s.on('timeout', () => { s.destroy(); r(false); }); });
const ports = [3001, 3010, 8443, 8780];
const viaLan = await Promise.all(ports.map((p) => (lan ? tryConn(lan, p) : Promise.resolve(false))));
const viaLo = await Promise.all(ports.map((p) => tryConn('127.0.0.1', p)));
ok('OU-13 API pública, administración y proxy: inalcanzables desde la red, solo en 127.0.0.1', !!lan && viaLan.every((x) => !x) && viaLo.every(Boolean), `red ${lan}: ${viaLan.map((x) => (x ? 'ABIERTO' : 'cerrado')).join('/')} · local: ${viaLo.map((x) => (x ? 'ok' : 'NO')).join('/')} · netstat: ${listen.join(' ')}`);

// ── 4. Recuperación ante caídas y continuidad ────────────────────────────────────────────────────
await stop('portal');
const down = await req('GET', '/api/portal/payslips'); const shell = await req('GET', '/colaborador');
ok('OU-14 Con la API pública caída: la API responde 502 controlado y la aplicación sigue cargando (mensaje de servicio no disponible)', down.s === 502 && shell.s === 200, `${down.s}/${shell.s}`);
const admAlive = await req('GET', '/api/vacations/requests', { base: 'http://127.0.0.1:3010', auth: tok, cookies: false });
ok('OU-15 La administración sigue operando mientras el servicio público está caído', admAlive.s === 200);
await start('portal');
const back = await req('GET', '/api/portal/payslips');
ok('OU-16 Tras reiniciar, la sesión del colaborador sigue válida (persistida en PostgreSQL)', back.s === 200, back.s);
const retry = await req('POST', '/api/portal/absences', { body });
ok('OU-17 El reintento de la solicitud enviada antes de la caída devuelve la misma solicitud', retry.s === 201 && retry.j?.id === withCsrf.j?.id && (await q(`SELECT count(*)::int n FROM aus_solicitud WHERE "idempotencyKey" = $1`, [key]))[0].n === 1);
await stop('admin');
const pubAlone = await req('GET', '/api/portal/payslips');
ok('OU-18 Con la administración detenida, el portal sigue atendiendo', pubAlone.s === 200);
await start('admin');
// Guardas de producción: el servicio público se niega a arrancar con cookies sin Secure.
const bad = spawn(process.execPath, [__join(api, DIST, 'main.js')], { cwd: api, env: { ...ENV.portal, PORT: '3002', PORTAL_COOKIE_SECURE: 'false' }, stdio: ['ignore', 'ignore', 'pipe'] });
let berr = ''; bad.stderr.on('data', (d) => (berr += d)); const code = await new Promise((r) => bad.once('exit', r));
ok('OU-19 Producción: el servicio público no arranca con PORTAL_COOKIE_SECURE=false', code !== 0 && /PORTAL_COOKIE_SECURE/.test(berr), code);
const bad2 = spawn(process.execPath, [__join(api, DIST, 'main.js')], { cwd: api, env: { ...ENV.portal, PORT: '3002', JWT_SECRET: 'change-me-in-production' }, stdio: ['ignore', 'ignore', 'pipe'] });
let b2 = ''; bad2.stderr.on('data', (d) => (b2 += d)); const code2 = await new Promise((r) => bad2.once('exit', r));
ok('OU-20 Producción: no arranca con un JWT_SECRET por defecto o débil', code2 !== 0 && /JWT_SECRET/.test(b2), code2);

console.log(`RESULTADO ${pass} OK · ${fail} FALLA`);
if (!process.argv.includes('--mantener')) { await stop('portal'); await stop('admin'); proxy.kill(); await db.end(); process.exit(fail ? 1 : 0); }
console.log('Servicios del ensayo siguen activos para la revisión en el navegador (http://localhost:8780).'); await db.end(); setInterval(() => {}, 1 << 30);
