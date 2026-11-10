// Regresión de módulos existentes con la API en modo local (GPR_API_SURFACE=all) sobre la base TEMPORAL ficticia
// gpr_arq_e2e (después de arq-e2e.mjs). Administrador ficticio; nada de datos reales.
import { createRequire } from 'node:module';
import { pathToFileURL as __toUrl, fileURLToPath as __fromUrl } from 'node:url';
import { join as __join } from 'node:path';
import { tmpdir as __tmp } from 'node:os';
import { mkdirSync as __mk } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
// Configuración por variables de entorno (ORACLE-01): sin rutas de un equipo en particular.
const api = process.env.GPR_API_DIR ?? __fromUrl(new URL('../../../apps/api', import.meta.url));
const ENSAYO_DIR = process.env.ENSAYO_DIR ?? __join(__tmp(), 'gpr-ensayo'); __mk(ENSAYO_DIR, { recursive: true });
const DIST = process.env.ENSAYO_DIST ?? 'dist_ensayo';
const BASE_TEMPORAL = /\/gpr_(ensayo|arq_e2e)(\?|$)/;
const S = ENSAYO_DIR;
const require = createRequire(api + '/package.json');
const url = process.env.DATABASE_URL ?? '';
if (!BASE_TEMPORAL.test(url)) { console.error('ABORTA: DATABASE_URL no es una base temporal de ensayo'); process.exit(2); }
const { Client } = require('pg');
const { JwtService } = require('@nestjs/jwt');
const db = new Client({ connectionString: url }); await db.connect();
const q = async (s, p = []) => (await db.query(s, p)).rows;
const adminId = randomUUID();
await q(`INSERT INTO "User" (id, email, "passwordHash", role, "isActive", "updatedAt", "personRut") VALUES ($1, 'admin.ficticio@prueba.test', 'x', 'ADMIN', true, now(), '33000001-1')`, [adminId]);
for (const le of await q(`SELECT id FROM "LegalEntity"`)) await q(`INSERT INTO "UserLegalEntityScope" ("userId","legalEntityId") VALUES ($1,$2)`, [adminId, le.id]).catch(() => {});
const SECRET = randomBytes(48).toString('hex');
const srv = spawn(process.execPath, [__join(api, DIST, 'main.js')], { cwd: api, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, DATABASE_URL: url, GPR_API_SURFACE: 'all', PORT: '3993', HOST: '127.0.0.1', NODE_ENV: 'test', JWT_SECRET: SECRET, RJ_BANK_KEY: randomBytes(32).toString('base64'), PRIVATE_STORAGE_DIR: `${S}/storage`, PORTAL_MAIL_CHANNEL: 'ARCHIVO', PORTAL_MAIL_DIR: `${S}/mail`, CORS_ORIGIN: 'http://localhost:5173', PORTAL_COOKIE_SECURE: 'false' } });
srv.stderr.on('data', (d) => { if (/Error/.test(String(d))) console.log('SRV', String(d).slice(0, 250)); });
const B = 'http://127.0.0.1:3993/api';
for (let i = 0; i < 120; i++) { try { await fetch(`${B}/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const tok = `Bearer ${new JwtService({ secret: SECRET }).sign({ sub: adminId, email: 'admin.ficticio@prueba.test', amr: ['pwd', 'otp'] })}`;
const get = async (p) => { const r = await fetch(`${B}${p}`, { headers: { Authorization: tok } }); const b = Buffer.from(await r.arrayBuffer()); let j = null; try { j = JSON.parse(b); } catch {} return { s: r.status, j, b, ct: r.headers.get('content-type') }; };
const post = async (p, body) => { const r = await fetch(`${B}${p}`, { method: 'POST', headers: { Authorization: tok, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'OK  ' : 'FALLA'} ${n}${x !== '' ? ` [${x}]` : ''}`); };
const has = (r, s) => JSON.stringify(r.j ?? '').includes(s);

const h = await get('/health'); ok('MOD-00 Modo local: /api/health superficie all', h.s === 200 && h.j.surface === 'all');
const pr = await get('/payroll-results?employeeId=arq-e-a'); ok('MOD-01 Nómina: listado de resultados del colaborador', pr.s === 200 && has(pr, 'arq-r-sep-a1'), pr.s);
const cd = await get('/payroll-results/arq-r-sep-a1/calculation-detail'); ok('MOD-02 Nómina: detalle de cálculo de una liquidación definitiva', cd.s === 200, cd.s);
const op = await get('/payroll-results/arq-r-sep-a1/official-pdf'); ok('MOD-03 Nómina: recibo oficial en PDF (mismo documento GD que el portal)', op.s === 200 && op.b.subarray(0, 4).toString() === '%PDF', `${op.s} ${op.ct}`);
const em = await get('/employees'); ok('MOD-04 Gestión de Personas: listado de colaboradores', em.s === 200 && has(em, 'Ficticia'), em.s);
const e1 = await get('/employees/arq-e-a'); ok('MOD-05 Gestión de Personas: ficha del colaborador', e1.s === 200 && has(e1, 'arq-e-a'), e1.s);
const gd = await get('/document-management/employee-files/arq-e-a'); ok('MOD-06 Gestión Documental: expediente del colaborador', gd.s === 200 && has(gd, 'LIQUIDACION'), gd.s);
const gl = await get('/document-management/documents'); ok('MOD-07 Gestión Documental: bandeja de documentos', gl.s === 200, gl.s);
const vr = await get('/vacations/requests'); ok('MOD-08 Bandeja de vacaciones (administración)', vr.s === 200 && has(vr, 'AUS-'), vr.s);
const lb = await get('/payroll-books/options'); ok('MOD-09 Libro de Remuneraciones: opciones', lb.s === 200, lb.s);
const as = await post('/portal-assist/sessions', { employeeId: 'arq-e-a', reason: 'Prueba de regresión con datos ficticios' });
ok('MOD-10 Portal Local: inicia sesión de asistencia', [200, 201].includes(as.s) && !!as.j?.id, `${as.s} ${JSON.stringify(as.j).slice(0, 120)}`);
if (as.j?.id) {
  const ap = await get(`/portal-assist/s/${as.j.id}/payslips`); ok('MOD-11 Portal Local: ve las mismas liquidaciones publicadas que el portal', ap.s === 200 && has(ap, 'arq-r-sep-a1') && !has(ap, 'arq-r-oct-a1'), ap.s);
  const aw = await post(`/portal-assist/s/${as.j.id}/absences`, { typeCode: 'FERIADO_LEGAL', startDate: '2027-03-01', endDate: '2027-03-02' });
  ok('MOD-12 Portal Local: solo lectura (no existe ruta de escritura en asistencia)', aw.s === 404, aw.s);
  const end = await post(`/portal-assist/sessions/${as.j.id}/end`, {}); ok('MOD-13 Portal Local: cierre de la asistencia', end.s === 200, end.s);
}
srv.kill(); await db.end();
console.log(`RESULTADO ${pass} OK · ${fail} FALLA`); process.exit(fail ? 1 : 0);
