// ACC-FIX — Regresión de los 11 accesos rápidos de la Ficha del Colaborador sobre una COPIA AISLADA
// (nunca la base oficial). Levanta la API compilada y comprueba, por cada acceso, que la ruta de destino
// existe en la versión en ejecución, responde con la persona correcta y filtra por ella; además distingue
// el 404 de RUTA (API desfasada: cuerpo HTML «Cannot GET») del 404 de RECURSO (JSON) y verifica 401/403/409.
// Solo lee; crea únicamente usuarios y roles de prueba en la copia.
// Uso (desde apps/api):  node test/ficha-accesos-rutas.functional.mjs gpr_tmp_<copia> [dist]
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const DIST = process.argv[3] || 'dist';
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3441 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;

const proc = spawn(process.execPath, [path.join(DIST, 'main.js')], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999', INTEGRATION_PROCESSOR: 'off', HONORARIOS_PAGOS_HABILITADOS: 'false',
} });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
process.on('exit', () => { try { proc.kill(); } catch { /* */ } });
let up = false;
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); up = true; break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
if (!up) { console.log(log.slice(-3000)); process.exit(1); }

const tok = (x) => jwt.sign({ sub: x.id, email: x.email, role: x.role, amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '1h' });
async function get(p, token) {
  const r = await fetch(BASE + p, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const text = await r.text(); let b = null; try { b = JSON.parse(text); } catch { b = null; }
  return { s: r.status, b, text, type: r.headers.get('content-type') ?? '' };
}
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const SFX = crypto.randomBytes(3).toString('hex');

// ── Preparación: persona con contrato en LE-001 y otra persona del mismo empleador ──
const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const OUT = (await one(`select id from "LegalEntity" le where not exists (select 1 from "Contract" c where c."legalEntityId" = le.id) and not exists (select 1 from hon_contrato h where h."legalEntityId" = le.id) order by code limit 1`))?.id;
const people = await all(`select e.id, e.rut from "Employee" e where exists (select 1 from "Contract" c where c."employeeId" = e.id and c."legalEntityId" = $1) order by e.id`, LE1);
if (people.length < 2) { console.error('La copia necesita al menos dos personas con contrato en LE-001'); process.exit(2); }
const [E, E2] = people;
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function profile(k, codes, entities, role = 'EMPLOYEE') {
  const roleId = `acc_rol_${k}_${SFX}`;
  await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `ACC_${k.toUpperCase()}_${SFX}`, `Prueba ACC ${k}`]);
  for (const c of codes) { const p = await perm(c); if (!p) throw new Error(`Permiso inexistente ${c}`); await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, p]); }
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', $3, true, now()) returning id, email, role`, `acc_u_${k}_${SFX}`, `acc-${k}-${SFX}@prueba.local`, role);
  await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return tok(user);
}
const T_ADM = await profile('adm', [], [LE1], 'ADMIN'); // igual que el administrador real: ADMIN con alcance LE-001
const T_CONS = await profile('cons', ['people.view'], [LE1]);
const T_OUT = OUT ? await profile('out', ['people.view', 'people.manage'], [OUT]) : null;
console.log(`Persona ${E.id} (${E.rut}) · otra persona ${E2.id}`);

console.log('\nA. Información asociada: contexto y códigos de respuesta');
let r = await get(`/employees/${E.id}/context?rut=${E.rut}`, T_ADM);
ok(r.s === 200 && r.b?.person?.id === E.id && r.b.person.rut === E.rut, `contexto 200 con la persona y su RUN (${r.s})`);
r = await get(`/employees/${E.id}/context?rut=${E.rut}`);
ok(r.s === 401, `sin sesión → 401 (${r.s})`);
r = await get(`/employees/${E.id}/context?rut=${E2.rut}`, T_ADM);
ok(r.s === 409, `RUN de otra persona en la URL → 409, no se entrega el contexto (${r.s})`);
r = await get(`/employees/no-existe-${SFX}/context`, T_ADM);
ok(r.s === 404 && /json/.test(r.type) && r.b?.message === 'Persona no encontrada', `persona inexistente → 404 de RECURSO en JSON (${r.s} ${r.b?.message})`);
r = await get(`/employees/${E.id}/ruta-inexistente`, T_ADM);
ok(r.s === 404 && /Cannot GET/.test(r.text) && !/json/.test(r.type), `ruta inexistente → 404 de RUTA con HTML «Cannot GET» (lo que el cliente web debe reconocer) (${r.s} ${r.type})`);
r = await get(`/employees/${E.id}/context?rut=${E.rut}`, T_CONS);
ok(r.s === 200, `perfil solo consulta → 200 (${r.s})`);
if (T_OUT) {
  r = await get(`/employees/${E.id}/context?rut=${E.rut}`, T_OUT);
  ok(r.s === 403, `usuario de otro empleador → 403 (no 404) (${r.s})`);
}

console.log('\nB. Destino de cada acceso: ruta existente, 200 y solo antecedentes de la persona');
const onlyE = (rows) => Array.isArray(rows) && rows.every((x) => (x.employeeId ?? x.employee?.id) === E.id);
const ACCESSES = [
  ['Domicilio', `/employees/${E.id}/addresses`, (b) => b],
  ['Teléfonos', `/employees/${E.id}/phones`, (b) => b],
  ['Grupo Familiar', `/family-group/employees/${E.id}/members`, (b) => b?.members],
  ['Historial Laboral', `/employees/${E.id}/labor-history?rut=${E.rut}`, (b) => (b?.employeeId === E.id ? [] : null)],
  ['Contratos', `/contracts?employeeId=${E.id}`, (b) => b],
  ['Capacitación', `/aps-employee-training-years?employeeId=${E.id}`, (b) => b],
  ['Desvinculación', `/separations/cases?employeeId=${E.id}`, (b) => b],
  ['Registro Bancario', `/employee-bank-accounts?employeeId=${E.id}`, (b) => b],
  ['Retenciones Judiciales', `/judicial-retentions/orders?employeeId=${E.id}`, (b) => b],
  ['Licencias Médicas', `/medical-leaves?page=1&pageSize=50&employeeId=${E.id}`, (b) => b?.items],
  ['Honorarios', `/honorarios/obligations?employeeId=${E.id}`, (b) => b],
];
for (const [name, p, rows] of ACCESSES) {
  r = await get(p, T_ADM);
  const list = rows(r.b);
  ok(r.s === 200 && onlyE(list), `${name}: ${p.split('?')[0].replace(E.id, ':id')} → ${r.s}, ${Array.isArray(list) ? list.length : '?'} registro(s), todos de la persona`);
}
r = await get(`/honorarios/providers/${E.id}`, T_ADM);
ok(r.s === 200 && r.b?.employeeId === E.id, `Honorarios: ficha del prestador de la persona → ${r.s}`);

console.log('\nC. El filtro individual es efectivo (no devuelve los de otras personas)');
const allContracts = (await get('/contracts', T_ADM)).b;
const mine = (await get(`/contracts?employeeId=${E.id}`, T_ADM)).b;
ok(Array.isArray(allContracts) && allContracts.some((c) => c.employeeId !== E.id) && mine.length < allContracts.length, `Contratos: ${mine.length} de la persona frente a ${allContracts.length} en total`);
const otherHist = (await get(`/employees/${E2.id}/labor-history?rut=${E2.rut}`, T_ADM)).b;
const myHist = (await get(`/employees/${E.id}/labor-history?rut=${E.rut}`, T_ADM)).b;
ok(myHist.employeeId === E.id && otherHist.employeeId === E2.id && !myHist.movements.some((m) => otherHist.movements.some((o) => o.id === m.id)), 'Historial Laboral: los movimientos de dos personas no se mezclan');
r = await get(`/employees/${E.id}/labor-history?rut=${E2.rut}`, T_ADM);
ok(r.s === 409, `Historial Laboral con RUN manipulado → 409 (${r.s})`);
if (T_OUT) {
  r = await get(`/employees/${E.id}/labor-history?rut=${E.rut}`, T_OUT);
  ok(r.s === 403, `Historial Laboral de una persona fuera del alcance → 403 (${r.s})`);
  console.log('\nD. Segregación por empleador en el destino de cada acceso (usuario de otra empresa, URL manipulada)');
  for (const [name, p, rows] of ACCESSES) {
    r = await get(p, T_OUT);
    const list = rows(r.b);
    const leaked = r.s === 200 && (name === 'Historial Laboral' ? true : Array.isArray(list) && list.length > 0);
    ok(!leaked, `${name}: no entrega antecedentes de otra empresa (${r.s}${Array.isArray(list) ? `, ${list.length} registro(s)` : ''})`);
  }
  r = await get(`/employees/${E.id}`, T_OUT);
  ok(r.s === 403, `la Ficha de una persona de otra empresa → 403 (${r.s})`);
  const w = await fetch(`${BASE}/employees/${E.id}/phones`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${T_OUT}` }, body: JSON.stringify({ phoneTypeId: 'phonetype_movil', countryCode: '+56', number: '911111111', validFrom: '2026-11-17', effectiveFrom: '2026-11-17' }) });
  ok(w.status === 403, `registrar un teléfono a una persona de otra empresa → 403 (${w.status})`);
}
r = await get(`/employees/${E.id}`, T_ADM);
ok(r.s === 200 && r.b?.id === E.id, `la Ficha sigue disponible dentro del alcance (${r.s})`);

await client.end();
console.log(`\n${pass} correctas, ${fail} fallidas`);
if (fail) { console.log('Fallas:\n - ' + failures.join('\n - ')); process.exit(1); }
process.exit(0);
