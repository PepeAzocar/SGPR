// ARQ-PORTAL-02 · Pruebas de arquitectura sobre la base temporal gpr_arq_e2e (solo migraciones + seed + datos FICTICIOS).
// La API real (dist/main.js) corre como proceso aparte: se detiene y reinicia para probar la recuperación.
import { createRequire } from 'node:module';
import { pathToFileURL as __toUrl, fileURLToPath as __fromUrl } from 'node:url';
import { join as __join } from 'node:path';
import { tmpdir as __tmp } from 'node:os';
import { mkdirSync as __mk } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
// Configuración por variables de entorno (ORACLE-01): sin rutas de un equipo en particular.
const api = process.env.GPR_API_DIR ?? __fromUrl(new URL('../../../apps/api', import.meta.url));
const ENSAYO_DIR = process.env.ENSAYO_DIR ?? __join(__tmp(), 'gpr-ensayo'); __mk(ENSAYO_DIR, { recursive: true });
const DIST = process.env.ENSAYO_DIST ?? 'dist_ensayo';
const BASE_TEMPORAL = /\/gpr_(ensayo|arq_e2e)(\?|$)/;
const S = ENSAYO_DIR;
const require = createRequire(api + '/package.json');
if (!BASE_TEMPORAL.test(process.env.DATABASE_URL ?? '')) { console.error('ABORTA: no es la base temporal'); process.exit(2); }
process.chdir(api);
const dist = __toUrl(__join(api, DIST)).href + '/';
const bcrypt = require('bcryptjs');
const { NestFactory } = require('@nestjs/core');
const { JwtService } = require('@nestjs/jwt');
const { AppModule } = await import(`${dist}app.module.js`);
const { PrismaService } = await import(`${dist}prisma/prisma.service.js`);

// Valores de prueba generados en esta ejecución (no se imprimen).
const ENV = {
  ...process.env, NODE_ENV: 'test', PORT: '3996', JWT_SECRET: randomBytes(48).toString('hex'), RJ_BANK_KEY: randomBytes(32).toString('base64'),
  PRIVATE_STORAGE_DIR: `${S}/storage`, PORTAL_COOKIE_SECURE: 'false', PORTAL_MAIL_DIR: `${S}/mail`,
  PORTAL_PUBLIC_URL: 'http://localhost:5173', CORS_ORIGIN: 'http://localhost:5173',
  // E-5: canal SMTP contra un servidor FALSO local (cuenta entregas exactas; se puede hacer fallar).
  PORTAL_MAIL_CHANNEL: 'SMTP', PORTAL_SMTP_HOST: '127.0.0.1', PORTAL_SMTP_PORT: '2525', PORTAL_SMTP_SECURE: 'none', PORTAL_SMTP_FROM: 'GPR <no-responder@prueba.test>',
  PORTAL_MAIL_QUEUE_INTERVAL_MS: '300', PORTAL_MAIL_BACKOFF_SECONDS: '1', PORTAL_MAIL_MAX_ATTEMPTS: '3', PORTAL_MAIL_LEASE_SECONDS: '5', HOST: '127.0.0.1',
};
// ── Servidor SMTP falso (solo 127.0.0.1): modo 'ok' acepta, modo 'fail' rechaza con 421 ───────────
const net = await import('node:net');
const smtp = { mode: 'ok', delivered: [] };
const smtpServer = net.createServer((sock) => {
  if (smtp.mode === 'fail') { sock.end('421 servicio no disponible (simulado)\r\n'); return; }
  let data = false, buf = '', msg = '';
  sock.write('220 prueba ESMTP\r\n');
  sock.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (data) { if (line === '.') { data = false; smtp.delivered.push(msg); msg = ''; sock.write('250 OK encolado\r\n'); } else msg += line + '\n'; continue; }
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 prueba\r\n');
      else if (cmd === 'DATA') { data = true; sock.write('354 fin con .\r\n'); }
      else if (cmd === 'QUIT') { sock.end('221 adiós\r\n'); }
      else sock.write('250 OK\r\n');
    }
  });
  sock.on('error', () => {});
});
await new Promise((r) => smtpServer.listen(2525, '127.0.0.1', r));
rmSync(`${S}/storage`, { recursive: true, force: true }); rmSync(`${S}/mail`, { recursive: true, force: true });
mkdirSync(`${S}/storage`, { recursive: true }); mkdirSync(`${S}/mail`, { recursive: true });
Object.assign(process.env, ENV);

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'OK  ' : 'FALLA'} ${n}${x !== '' ? ` [${x}]` : ''}`); };
const dv = (b) => { let s = 0, m = 2; for (let i = b.length - 1; i >= 0; i--) { s += Number(b[i]) * m; m = m === 7 ? 2 : m + 1; } const r = 11 - (s % 11); return r === 11 ? '0' : r === 10 ? 'K' : String(r); };
const rut = (n) => `${n}-${dv(String(n))}`;

// ── Contexto (sin servidor HTTP) para cargar las fixtures ficticias ───────────────────────────
const ctx = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
const db = ctx.get(PrismaService);
const LE1 = await db.legalEntity.findFirstOrThrow();
const LE2 = await db.legalEntity.create({ data: { ...Object.fromEntries(Object.entries(LE1).filter(([k]) => !['id', 'createdAt', 'updatedAt'].includes(k))), code: 'ARQ-FIC-2', name: 'Empresa Ficticia Dos', legalName: 'Empresa Ficticia Dos SpA', rut: rut(76555444) } });
const pos = await db.position.findFirstOrThrow();
const ctype = await db.contractType.findFirstOrThrow({ where: { code: 'INDEFINIDO' } });
const staff = await db.staffCategory.findFirstOrThrow({ where: { id: { not: 'staff-honorarios-general' } } });
const CT = await db.laborRegime.findFirstOrThrow({ where: { engineRegime: 'CODIGO_TRABAJO' } });
const per = async (year, month) => (await db.payrollPeriod.findFirst({ where: { year, month } })) ?? db.payrollPeriod.create({ data: { year, month } });
const AUG = await per(2026, 8), SEP = await per(2026, 9), OCT = await per(2026, 10);
const FIXT = ['PayrollProcess', 'PayrollRun', 'PayrollResult', 'PayrollResultDetail', 'Employee', 'Contract'];
for (const t of FIXT) await db.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER USER`);
const mkEmp = (id, n, first, last) => db.employee.create({ data: { id, rut: rut(n), documentNumber: rut(n), documentType: 'RUT', firstName: first, lastName: last } });
const EA = await mkEmp('arq-e-a', 31000001, 'Ana', 'Ficticia'), EB = await mkEmp('arq-e-b', 31000002, 'Benito', 'Ficticio');
const staff2 = await db.staffCategory.create({ data: { ...Object.fromEntries(Object.entries(staff).filter(([k]) => !['id', 'createdAt', 'updatedAt'].includes(k))), ...('code' in staff ? { code: 'ARQ_FIC_2' } : {}), name: 'Estamento ficticio 2' } });
const mkCon = (id, e, le, start, sc = staff) => db.contract.create({ data: { id, employeeId: e.id, positionId: pos.id, startDate: new Date(`${start}T00:00:00Z`), baseSalary: 900000, contractNumber: id.toUpperCase(), contractTypeId: ctype.id, laborRegimeId: CT.id, legalEntityId: le.id, staffCategoryId: sc.id, weeklyHours: 42 } });
const CA1 = await mkCon('arq-c-a1', EA, LE1, '2020-01-01'), CA2 = await mkCon('arq-c-a2', EA, LE2, '2024-03-01', staff2), CB1 = await mkCon('arq-c-b1', EB, LE1, '2021-06-01');
let runNo = 7000;
const mkRun = (p, type = 'REGULAR') => db.payrollRun.create({ data: { payrollPeriodId: p.id, runNumber: ++runNo, runType: type, status: 'COMPLETED' } });
const mkProc = (le, p, type, status, extra = {}) => db.payrollProcess.create({ data: { legalEntityId: le.id, payrollPeriodId: p.id, laborRegimeId: CT.id, type, status, createdBy: 'arq-e2e', ...(status === 'CLOSED' ? { closedAt: new Date(), closedBy: 'arq-e2e' } : {}), ...extra } });
const concepts = new Map((await db.payrollConcept.findMany()).map((c) => [c.code, c]));
const lines = (sueldo) => [['SUELDO_BASE', sueldo], ['AFP', Math.round(sueldo * 0.1)], ['SALUD', Math.round(sueldo * 0.07)]];
const mkRes = async (id, proc, run, p, emp, con, seq, type, status, sueldo) => {
  const ls = lines(sueldo); const earn = sueldo, ded = ls.slice(1).reduce((s, [, a]) => s + a, 0);
  await db.payrollResult.create({ data: { id, payrollRunId: run.id, payrollPeriodId: p.id, processId: proc.id, employeeId: emp.id, contractId: con.id, resultSequence: seq, resultType: type, calculationDate: new Date('2026-09-28T00:00:00Z'), dataAsOf: new Date('2026-09-28T00:00:00Z'), totalEarnings: earn, totalDeductions: ded, totalEmployerCost: 0, netAmount: earn - ded, status, isCurrent: true } });
  await db.payrollResultDetail.createMany({ data: ls.map(([code, amount]) => { const c = concepts.get(code); return { payrollResultId: id, conceptId: c.id, conceptCode: code, conceptName: c.name, conceptType: c.type, amount, employerCost: false }; }) });
};
const pSep1 = await mkProc(LE1, SEP, 'REGULAR', 'CLOSED'), pSep2 = await mkProc(LE2, SEP, 'REGULAR', 'CLOSED');
const pAug1 = await mkProc(LE1, AUG, 'REGULAR', 'CALCULATED'); // resultados FINAL pero proceso aún sin cierre definitivo
const pOct1 = await mkProc(LE1, OCT, 'REGULAR', 'CALCULATED'); // preliminar
const pCor1 = await mkProc(LE1, SEP, 'CORRECTION', 'CLOSED', { correctionNumber: 1, regularProcessId: pSep1.id });
const [rS1, rS2, rA1, rO1, rC1] = [await mkRun(SEP), await mkRun(SEP), await mkRun(AUG), await mkRun(OCT), await mkRun(SEP, 'CORRECTION')];
await mkRes('arq-r-sep-a1', pSep1, rS1, SEP, EA, CA1, 1, 'REGULAR', 'FINAL', 900000);
await mkRes('arq-r-sep-b1', pSep1, rS1, SEP, EB, CB1, 1, 'REGULAR', 'FINAL', 800000);
await mkRes('arq-r-sep-a2', pSep2, rS2, SEP, EA, CA2, 3, 'REGULAR', 'FINAL', 400000);
await mkRes('arq-r-aug-a1', pAug1, rA1, AUG, EA, CA1, 1, 'REGULAR', 'FINAL', 900000);
await mkRes('arq-r-oct-a1', pOct1, rO1, OCT, EA, CA1, 1, 'REGULAR', 'CALCULATED', 900000);
await mkRes('arq-r-cor-a1', pCor1, rC1, SEP, EA, CA1, 2, 'CORRECTION', 'FINAL', 50000);
for (const t of FIXT) await db.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER USER`);
// Cuentas ficticias: dos colaboradores del portal y dos operadores de RR.HH. (uno por empresa).
const PW = randomBytes(12).toString('base64url') + 'aA1!';
const hash = await bcrypt.hash(PW, 10);
const UA = await db.user.create({ data: { email: 'ana.ficticia@prueba.test', passwordHash: hash, employeeId: EA.id, personRut: EA.rut } });
const UB = await db.user.create({ data: { email: 'benito.ficticio@prueba.test', passwordHash: hash, employeeId: EB.id, personRut: EB.rut } });
const role = await db.accessRole.create({ data: { code: 'ARQ_RRHH', name: 'RRHH ficticio', permissions: { create: ['vacations.view', 'vacations.review'].map((p) => ({ permission: { connect: { code: p } } })) } } });
const H1 = await db.user.create({ data: { email: 'rrhh1@prueba.test', passwordHash: hash, role: 'EMPLOYEE', personRut: rut(32000001) } });
const H2 = await db.user.create({ data: { email: 'rrhh2@prueba.test', passwordHash: hash, role: 'EMPLOYEE', personRut: rut(32000002) } });
for (const [u, le] of [[H1, LE1], [H2, LE2]]) { await db.userAccessRole.create({ data: { userId: u.id, roleId: role.id } }); await db.userLegalEntityScope.create({ data: { userId: u.id, legalEntityId: le.id } }); }
console.log('INFO fixtures ficticias cargadas: 2 empresas, 2 colaboradores (3 contratos), 6 liquidaciones, 4 cuentas');

// ── Servidor API real como proceso aparte ────────────────────────────────────────────────────────
// E-3: DOS procesos del mismo build sobre la misma base: servicio público (portal) y administración.
const URL_P = 'http://127.0.0.1:3996/api', URL_A = 'http://127.0.0.1:3995/api', URL_L = 'http://127.0.0.1:3994/api';
const procs = {};
async function startOne(name, surface, port) {
  const p = spawn(process.execPath, [__join(api, DIST, 'main.js')], { cwd: api, env: { ...ENV, GPR_API_SURFACE: surface, PORT: String(port) }, stdio: ['ignore', 'ignore', 'pipe'] });
  p.stderr.on('data', (d) => { const t = String(d); if (/Error|error/.test(t) && !/SMTP|correo/.test(t)) console.log(`SRV-${name}`, t.slice(0, 300)); });
  procs[name] = p;
  for (let i = 0; i < 120; i++) { try { await fetch(`http://127.0.0.1:${port}/api/health`); return; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  throw new Error(`la API ${name} no arrancó`);
}
async function stopOne(name) { const p = procs[name]; if (!p) return; const done = new Promise((r) => p.once('exit', r)); p.kill(); await done; delete procs[name]; }
async function start() { await Promise.all([startOne('portal', 'portal', 3996), startOne('admin', 'admin', 3995)]); }
async function stop() { await Promise.all([stopOne('portal'), stopOne('admin')]); }
await start();
const BASE_FOR = (path) => (/^\/(portal|public)(\/|$)/.test(path) ? URL_P : URL_A);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(250); } return false; };
// Petición HTTP cruda (sin normalizar la ruta): para probar variantes con '..', '%2e' o '\'.
const raw = (base, path, headers = {}) => new Promise((resolve) => {
  const u = new URL(base);
  const r = (require('node:http')).request({ host: u.hostname, port: u.port, path, method: 'GET', headers }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b, headers: res.headers })); });
  r.on('error', (e) => resolve({ status: 'error', body: e.message })); r.end();
});

const jwt = new JwtService({ secret: ENV.JWT_SECRET });
const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id, email: u.email, amr: ['pwd', 'otp'] })}`;
async function req(method, path, { jar, auth, body, csrf = true, base, origin = 'http://localhost:5173' } = {}) {
  const headers = { 'Content-Type': 'application/json', Origin: origin };
  if (jar) { headers.Cookie = Object.entries(jar.c).map(([k, v]) => `${k}=${v}`).join('; '); if (csrf && jar.csrf && method !== 'GET') headers['x-gpr-csrf'] = jar.csrf; }
  if (auth) headers.Authorization = auth;
  const r = await fetch(`${base ?? BASE_FOR(path)}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (jar) for (const sc of r.headers.getSetCookie?.() ?? []) { const [kv] = sc.split(';'); const i = kv.indexOf('='); jar.c[kv.slice(0, i)] = kv.slice(i + 1); }
  const buf = Buffer.from(await r.arrayBuffer()); let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch {}
  return { status: r.status, body: j, buf, headers: r.headers };
}
async function login(email) { const jar = { c: {} }; const r = await req('POST', '/portal/auth/login', { jar, body: { email, password: PW } }); jar.csrf = r.body?.csrfToken; return { jar, r }; }

// ── Pruebas ─────────────────────────────────────────────────────────────────────────────────────
const { jar: A, r: la } = await login(UA.email); ok('Login del colaborador (cookie HttpOnly + CSRF)', la.status === 200 && !!A.csrf, la.status);
const { jar: B } = await login(UB.email);
const bad = await req('POST', '/portal/auth/login', { jar: { c: {} }, body: { email: UA.email, password: 'incorrecta-123' } });
const ghost = await req('POST', '/portal/auth/login', { jar: { c: {} }, body: { email: 'noexiste@prueba.test', password: 'incorrecta-123' } });
ok('Login fallido no revela si la cuenta existe', bad.status === 401 && ghost.status === 401 && bad.body?.message === ghost.body?.message);

// 1 y 2. Publicación: solo FINAL + proceso CERRADO; preliminares y aprobadas sin cierre invisibles.
let list = await req('GET', '/portal/payslips', { jar: A });
const ids = (list.body ?? []).map((x) => x.id);
ok('1. Nómina definitiva cerrada visible en el portal', ids.includes('arq-r-sep-a1') && ids.includes('arq-r-sep-a2'), ids.join(','));
ok('2a. Liquidación preliminar (CALCULATED) no aparece', !ids.includes('arq-r-oct-a1'));
ok('2b. Liquidación aprobada sin cierre definitivo no aparece', !ids.includes('arq-r-aug-a1'));
ok('2c. Acceso directo a la preliminar por identificador: 404', (await req('GET', '/portal/payslips/arq-r-oct-a1', { jar: A })).status === 404);
ok('2d. PDF de la preliminar: 404', (await req('GET', '/portal/payslips/arq-r-oct-a1/pdf', { jar: A })).status === 404);
const cor = (list.body ?? []).find((x) => x.id === 'arq-r-cor-a1');
ok('1b. Corrección conserva su identidad (tipo y número)', cor?.kind === 'CORRECCION' && cor?.correctionNumber === 1, JSON.stringify(cor && { kind: cor.kind, n: cor.correctionNumber }));
const filt = await req('GET', '/portal/payslips?year=2026&month=9', { jar: A });
ok('1c. Historial filtrable por año y mes', filt.status === 200 && filt.body.every((x) => x.year === 2026 && x.month === 9) && filt.body.length === 3, filt.body?.length);
// Cierre definitivo de la nómina de agosto (equivale al cierre administrativo): queda visible sin sincronización.
await db.payrollProcess.update({ where: { id: pAug1.id }, data: { status: 'CLOSED', closedAt: new Date(), closedBy: 'arq-e2e' } }).then(() => true, async (e) => { console.log('INFO cierre con guardia activa rechazado, se usa carga directa:', e.message.slice(0, 120)); await db.$executeRawUnsafe('ALTER TABLE "PayrollProcess" DISABLE TRIGGER USER'); await db.payrollProcess.update({ where: { id: pAug1.id }, data: { status: 'CLOSED', closedAt: new Date(), closedBy: 'arq-e2e' } }); await db.$executeRawUnsafe('ALTER TABLE "PayrollProcess" ENABLE TRIGGER USER'); });
list = await req('GET', '/portal/payslips', { jar: A });
ok('1d. Al cerrar el proceso, la liquidación aparece en la consulta siguiente (sin copia ni evento)', list.body.some((x) => x.id === 'arq-r-aug-a1'));

// 3. PDF autorizado, sin duplicar documentos, auditado.
const pdf1 = await req('GET', '/portal/payslips/arq-r-sep-a1/pdf', { jar: A });
ok('3a. Descarga autorizada del PDF', pdf1.status === 200 && pdf1.buf.subarray(0, 4).toString() === '%PDF' && /no-store/.test(pdf1.headers.get('cache-control') ?? ''), `${pdf1.status} ${pdf1.body?.message ?? ''}`);
const pdf2 = await req('GET', '/portal/payslips/arq-r-sep-a1/pdf', { jar: A });
ok('3b. Segunda descarga: mismo archivo (misma huella)', pdf2.status === 200 && pdf1.buf.equals(pdf2.buf));
const docs = await db.employeeDocument.count({ where: { sourceType: 'LIQUIDACION', sourceId: 'arq-r-sep-a1' } });
ok('3c. No se duplica el documento en Gestión Documental', docs === 1, docs);
const audits = await db.employeeDocumentAudit.count({ where: { employeeId: EA.id, action: 'DESCARGA' } });
ok('3d. Cada descarga queda auditada', audits >= 2, audits);

// 4. Documentos ajenos.
ok('4a. Liquidación de otro colaborador por id: 404', (await req('GET', '/portal/payslips/arq-r-sep-b1', { jar: A })).status === 404);
ok('4b. PDF de otro colaborador: 404', (await req('GET', '/portal/payslips/arq-r-sep-b1/pdf', { jar: A })).status === 404);
const pdfB = await req('GET', '/portal/payslips/arq-r-sep-b1/pdf', { jar: B });
const docB = await db.employeeDocument.findFirst({ where: { sourceType: 'LIQUIDACION', sourceId: 'arq-r-sep-b1' } });
ok('4c. Documento de otro colaborador en «Mis documentos»: denegado', pdfB.status === 200 && !!docB && [403, 404].includes((await req('GET', `/portal/documents/${docB.id}/download`, { jar: A })).status));
ok('4d. Sin sesión: 401', (await req('GET', '/portal/payslips/arq-r-sep-a1/pdf', {})).status === 401);
ok('4e. Token administrativo no abre el portal', (await req('GET', '/portal/payslips', { auth: bearer(H1) })).status === 401);
ok('4f. Cookie del portal no abre la API administrativa', (await req('GET', '/vacations/requests', { jar: A })).status === 401);

// 9 y 10. Varios contratos y separación entre empresas.
const contracts = await req('GET', '/portal/me/contracts', { jar: A });
ok('9a. Colaboradora con dos contratos ve ambos', Array.isArray(contracts.body) ? contracts.body.length === 2 : (contracts.body?.contracts?.length === 2), contracts.status);
const only2 = await req('GET', `/portal/payslips?legalEntityId=${LE2.id}`, { jar: A });
ok('9b. Filtro por empresa entrega solo esa empresa', only2.status === 200 && only2.body.length === 1 && only2.body[0].id === 'arq-r-sep-a2', only2.body?.length);
ok('10a. Empresa ajena al colaborador: 404', (await req('GET', `/portal/payslips?legalEntityId=${LE2.id}`, { jar: B })).status === 404);

// 5. Solicitud de vacaciones (con clave de idempotencia).
const vac0 = await req('GET', `/portal/vacations?legalEntityId=${LE1.id}`, { jar: A });
const avail = (v) => v.body?.vacation?.available; const vs = (v) => { const x = v.body?.vacation ?? {}; return `disp=${x.available} enSolicitud=${x.inRequest} comprometido=${x.committed} gozado=${x.enjoyed}`; };
ok('5a. Saldo de vacaciones derivado visible', vac0.status === 200 && typeof avail(vac0) === 'number', `${vac0.status} ${JSON.stringify(vac0.body).slice(0, 160)}`);
const types = await req('GET', '/portal/absence-types', { jar: A });
const day = (d) => d.toISOString().slice(0, 10);
const nextMonday = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() + 30); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return d; })();
const end = new Date(nextMonday); end.setUTCDate(end.getUTCDate() + 2);
const key = randomUUID();
const body = { typeCode: 'FERIADO_LEGAL', startDate: day(nextMonday), endDate: day(end), legalEntityId: LE1.id, idempotencyKey: key, comment: 'Solicitud ficticia de prueba' };
ok('5b. CSRF: envío sin encabezado rechazado', (await req('POST', '/portal/absences', { jar: A, body, csrf: false })).status === 403);
// 12. Reintentos: dos envíos simultáneos con la misma clave.
const [s1, s2] = await Promise.all([req('POST', '/portal/absences', { jar: A, body }), req('POST', '/portal/absences', { jar: A, body })]);
const created = s1.body?.id ? s1.body : s2.body;
ok('5c. Solicitud registrada con número y estado', [200, 201].includes(s1.status) && !!created?.number && created?.status === 'ENVIADA', `${s1.status}/${s2.status} ${JSON.stringify(s1.body).slice(0, 200)}`);
const n1 = await db.absenceRequest.count({ where: { employeeId: EA.id } });
ok('12a. Dos envíos simultáneos con la misma clave: una sola solicitud', n1 === 1 && (s2.body?.id ?? created.id) === created.id, `${n1} ${s2.status}`);
const vac1 = await req('GET', `/portal/vacations?legalEntityId=${LE1.id}`, { jar: A });
ok('5d. Pendiente: queda «en solicitud», sin movimiento de saldo registrado', vac1.body.vacation.inRequest > vac0.body.vacation.inRequest && vac1.body.vacation.enjoyed === vac0.body.vacation.enjoyed && (await db.vacationMovement?.count?.({ where: { employeeId: EA.id } }).catch(() => 0) ?? 0) === 0, `${vs(vac0)} → ${vs(vac1)}`);
console.log('INFO segundo envío simultáneo:', s2.status, JSON.stringify(s2.body).slice(0, 220));
const notifA = await db.portalNotification.findMany({ where: { userId: UA.id } });
ok('5e. Acuse de recibo al colaborador', notifA.some((n) => n.kind === 'SOLICITUD_RECIBIDA'));

// 6. Bandeja administrativa y separación entre empresas en la administración.
const inbox1 = await req('GET', '/vacations/requests', { auth: bearer(H1) });
const inbox2 = await req('GET', '/vacations/requests', { auth: bearer(H2) });
const inList = (r) => JSON.stringify(r.body ?? '').includes(created.id);
ok('6a. Llega a la bandeja de RR.HH. de su empresa', inbox1.status === 200 && inList(inbox1), inbox1.status);
ok('10b. RR.HH. de otra empresa no la ve', inbox2.status === 200 && !inList(inbox2), inbox2.status);
ok('10c. RR.HH. de otra empresa no puede resolverla', (await req('POST', `/vacations/requests/${created.id}/decision`, { auth: bearer(H2), body: { decision: 'APROBADA' } })).status === 403);
ok('6b. El colaborador no puede aprobar su propia solicitud desde la administración', (await req('POST', `/vacations/requests/${created.id}/decision`, { jar: A, body: { decision: 'APROBADA' } })).status === 401);

// 11. Interrupción: se detiene la API y se reinicia; la sesión y la solicitud persisten; el reintento no duplica.
await stop();
const down = await fetch(`${URL_P}/portal/payslips`).then((r) => r.status, () => 'sin conexión');
ok('11a. Con la API detenida el portal no responde datos (sin caché)', down === 'sin conexión', down);
await start();
const again = await req('POST', '/portal/absences', { jar: A, body });
ok('11b. Tras reiniciar, la sesión sigue válida (persistida en PostgreSQL)', [200, 201].includes(again.status), again.status);
ok('12b. Reintento tras la caída con la misma clave: misma solicitud', again.body?.id === created.id && (await db.absenceRequest.count({ where: { employeeId: EA.id } })) === 1);

// 7. Aprobación y saldo.
const dec = await req('POST', `/vacations/requests/${created.id}/decision`, { auth: bearer(H1), body: { decision: 'APROBADA', comment: 'Aprobación ficticia' } });
ok('7a. RR.HH. aprueba', dec.status === 200 && dec.body?.status === 'APROBADA', `${dec.status} ${JSON.stringify(dec.body).slice(0, 200)}`);
const vac2 = await req('GET', `/portal/vacations?legalEntityId=${LE1.id}`, { jar: A });
ok('7b. Tras aprobar: sale de «en solicitud» y se imputa al saldo', typeof avail(vac2) === 'number' && avail(vac2) < avail(vac0) && vac2.body.vacation.inRequest === vac0.body.vacation.inRequest, `${vs(vac0)} → ${vs(vac2)}`);
const dup = await req('POST', `/vacations/requests/${created.id}/decision`, { auth: bearer(H1), body: { decision: 'APROBADA' } });
ok('7c. Una segunda aprobación se rechaza (sin doble imputación)', dup.status === 409, dup.status);

// 8. El colaborador consulta la resolución; la notificación no expone montos.
const mine = await req('GET', `/portal/absences/${created.id}`, { jar: A });
ok('8a. El portal muestra el estado resuelto', mine.status === 200 && mine.body?.status === 'APROBADA', mine.body?.status);
ok('8b. Otro colaborador no puede ver la solicitud', (await req('GET', `/portal/absences/${created.id}`, { jar: B })).status === 404);
const notifs = await db.portalNotification.findMany({ where: { userId: UA.id } });
ok('8c. Se notifica la resolución', notifs.some((n) => /SOLICITUD_(APROBADA|RESUELTA)|RESOLUCION/.test(n.kind)), notifs.map((n) => n.kind).join(','));
const all = await db.portalNotification.findMany();
ok('8d. Ninguna notificación contiene montos ni RUT', all.every((n) => !/\$\s?\d|\d{1,3}\.\d{3}\.\d{3}|\d{7,8}-[\dK]/.test(`${n.title} ${n.body}`)), all.length);
await waitFor(async () => (await db.portalMailQueue.count({ where: { status: { in: ['PENDIENTE', 'ENVIANDO'] } } })) === 0);
ok('8e. Avisos por correo entregados por la cola (SMTP de prueba local)', smtp.delivered.length > 0 && smtp.delivered.length === (await db.portalMailQueue.count({ where: { status: 'ENVIADO' } })), `${smtp.delivered.length} entregas`);
const trail = await db.portalAudit.count({ where: { employeeId: EA.id } });
ok('8f. Trazabilidad: eventos de auditoría del portal registrados', trail > 5, trail);

// Cierre de sesión y revocación.
const out = await req('POST', '/portal/auth/logout', { jar: A });
ok('Cierre de sesión revoca la cookie', out.status === 200 && (await req('GET', '/portal/payslips', { jar: A })).status === 401);

await import(new URL('./arq-e2e-extra.mjs', import.meta.url).href).then((m) => m.run({ ok, req, raw, login, bearer, db, P: URL_P, A: URL_A, L: URL_L, ENV, smtp, sleep, waitFor, start, stop, startOne, stopOne, EA, EB, UA, UB, H1, H2, LE1, LE2, day, randomUUID, PW }));
await stop(); await ctx.close(); smtpServer.close();
console.log(`RESULTADO ${pass} OK · ${fail} FALLA`);
process.exit(fail ? 1 : 0);
