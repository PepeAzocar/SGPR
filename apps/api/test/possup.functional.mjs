// POS-SUP — Posiciones superiores (dependencia jerárquica del mantenedor de Posiciones): prueba funcional HTTP sobre una
// COPIA AISLADA (nunca la base oficial). Ejercita: varias posiciones bajo una superior, superior vacante u ocupada, raíz,
// propia superior, ciclos directos e indirectos, otra empresa, vigencias, superior inactiva, independencia de centros de
// costo y ubicación física, historial de versiones, permisos y conservación de las dependencias ya registradas.
// Uso (desde apps/api):  DIST=<carpeta> node test/possup.functional.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3641 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const CATALOG_MD5 = `select md5(string_agg(concat_ws('|', id, "catalogType", code, name, description, "legalEntityId", attributes::text, status, "effectiveFrom", "effectiveTo", "parentId"), ',' order by id)) h from "PositionCatalogItem"`;

const HIER = `select md5(string_agg(concat_ws('|', id, "parentPositionId"), ',' order by id)) h, count(*)::int n from "Position"`;
const hierBefore = await one(HIER);

const proc = spawn(process.execPath, [path.join(process.env.DIST || 'dist', 'main.js')], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999', INTEGRATION_PROCESSOR: 'off', HONORARIOS_PAGOS_HABILITADOS: 'false',
} });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
process.on('exit', () => { try { proc.kill(); } catch { /* */ } });
let up = false;
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); up = true; break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
if (!up) { console.log(log.slice(-3000)); process.exit(1); }

const tok = (x) => jwt.sign({ sub: x.id, email: x.email, role: x.role, amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '1h' });
async function call0(method, p, token, body) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let b = null; try { b = JSON.parse(text); } catch { b = null; }
  return { s: r.status, b, msg: JSON.stringify(b?.message ?? text).slice(0, 300) };
}
// DOC-02: documento de origen ficticio de prueba en cada registro de posición (test/helpers/doc02-origin.mjs).
const call = (await import('./helpers/doc02-origin.mjs')).withOrigin(call0, BASE, client);
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const SFX = crypto.randomBytes(3).toString('hex').toUpperCase();

const LE = (await one(`select id from "LegalEntity" where code = 'DEMO-GPR'`)).id;
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function profile(k, codes, entities, role = 'EMPLOYEE') {
  const roleId = `possup_rol_${k}_${SFX}`;
  await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `POSSUP_${k.toUpperCase()}_${SFX}`, `Prueba POS-SUP ${k}`]);
  for (const c of codes) { const id = await perm(c); if (id) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, id]); }
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', $3, true, now()) returning id, email, role`, `possup_u_${k}_${SFX}`, `possup-${k}-${SFX.toLowerCase()}@prueba.local`, role);
  await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return tok(user);
}
const ADM = await profile('adm', ['people.view', 'people.manage'], [LE], 'ADMIN');
const VIEWER = await profile('view', ['people.view'], [LE], 'EMPLOYEE');

const unitId = (await one(`select id from "Department" where code = 'DEMO-SG'`)).id;
const CARGO = (await one(`select id, "occupationalFamilyId" f, "responsibilityLevelId" n from "Cargo" where code = 'DEMO-SECGEN'`));
const pos = (code, extra = {}) => ({ code: `${code}-${SFX}`, title: `Prueba ${code}`, departmentId: unitId, cargoId: CARGO.id, effectiveFrom: '2026-11-30', occupationalFamilyId: CARGO.f, responsibilityLevelId: CARGO.n, ...extra });
const mk = async (code, extra) => { const r = await call('POST', '/positions', ADM, pos(code, extra)); if (r.s !== 201) console.log('   ', code, r.s, r.msg); return r.b?.id; };
const parentOf = async (id) => (await one(`select "parentPositionId" p from "Position" where id = $1`, id)).p;

console.log('\n1. Una superior con varias dependientes; superior vacante');
const A = await mk('SUP-A');
const B = await mk('SUP-B', { parentPositionId: A });
const C = await mk('SUP-C', { parentPositionId: A });
ok(A && B && C && (await parentOf(B)) === A && (await parentOf(C)) === A, 'dos posiciones dependen de la misma superior (vacante)');
const det = (await call('GET', `/positions/${B}`, ADM)).b;
ok(det?.parentPosition?.id === A, 'el detalle informa la posición superior');

console.log('\n2. Superior ocupada');
const occ = await one(`select p.id, p."legalEntityId" le, p."departmentId" dep, p."cargoId" cargo, c2."occupationalFamilyId" f, c2."responsibilityLevelId" n, greatest(p."effectiveFrom", current_date)::text d
  from "Position" p join "Contract" c on c."positionId" = p.id join "Cargo" c2 on c2.id = p."cargoId"
  where p.status = 'ACTIVE' and (c."endDate" is null or c."endDate" >= current_date) and (p."effectiveTo" is null or p."effectiveTo" >= current_date) limit 1`);
if (occ) {
  const ADM2 = await profile('adm2', ['people.view', 'people.manage'], [occ.le], 'ADMIN');
  const r0 = await call('POST', '/positions', ADM2, { code: `SUP-O-${SFX}`, title: 'Prueba SUP-O', departmentId: occ.dep, cargoId: occ.cargo, effectiveFrom: occ.d, occupationalFamilyId: occ.f, responsibilityLevelId: occ.n, parentPositionId: occ.id });
  ok(r0.s === 201 && (await parentOf(r0.b.id)) === occ.id, `una posición ocupada (con contrato vigente) puede ser superior (${r0.s} ${r0.s !== 201 ? r0.msg : ''})`);
} else ok(true, 'sin posiciones ocupadas en la copia (se omite)');

console.log('\n3. Raíz, propia superior y ciclos');
let r = await call('PATCH', `/positions/${C}`, ADM, { parentPositionId: '', reason: 'Pasa a raíz' });
ok(r.s === 200 && (await parentOf(C)) === null, `«Sin superior (posición raíz)» se conserva (${r.s} ${r.s !== 200 ? r.msg : ''})`);
r = await call('PATCH', `/positions/${A}`, ADM, { parentPositionId: A });
ok(r.s === 400 && /sí misma/.test(r.msg), 'una posición no puede ser su propia superior: 400');
r = await call('PATCH', `/positions/${A}`, ADM, { parentPositionId: B });
ok(r.s === 400 && /circular/i.test(r.msg), 'ciclo directo (A bajo su dependiente B): 400');
const D = await mk('SUP-D', { parentPositionId: B });
r = await call('PATCH', `/positions/${A}`, ADM, { parentPositionId: D });
ok(r.s === 400 && /circular/i.test(r.msg), 'ciclo indirecto (A bajo D, que depende de B, que depende de A): 400');

console.log('\n4. Empresa, vigencias y estado');
const other = await one(`select p.id from "Position" p where p."legalEntityId" is distinct from $1 and p."legalEntityId" is not null limit 1`, LE);
if (other) { r = await call('PATCH', `/positions/${C}`, ADM, { parentPositionId: other.id }); ok(r.s === 400 || r.s === 403, `superior de otra empresa: rechazada (${r.s})`); }
else ok(true, 'sin posiciones de otra empresa en la copia (se omite)');
const E = await mk('SUP-E', { effectiveTo: '2026-12-31' });
r = await call('POST', '/positions', ADM, pos('SUP-F', { parentPositionId: E, effectiveFrom: '2027-02-01' }));
ok(r.s === 400 && /vigencia/i.test(r.msg), 'superior sin vigencia compatible con la posición: 400');
const I = await mk('SUP-I');
await call('PATCH', `/positions/${I}`, ADM, { status: 'INACTIVE', reason: 'Inactivar para la prueba' });
r = await call('POST', '/positions', ADM, pos('SUP-G', { parentPositionId: I }));
ok(r.s === 400 && /no está activa/.test(r.msg), 'superior inactiva no se asigna: 400');

console.log('\n5. Independencia de centro de costo y ubicación física');
const ccs = (await one(`select array_agg(id) a from (select id from "CostCenter" where "legalEntityId" = $1 and status = 'ACTIVE' limit 2) x`, LE))?.a ?? [];
if (ccs.length === 2) {
  await call('PATCH', `/positions/${A}`, ADM, { costCenterId: ccs[0] });
  r = await call('PATCH', `/positions/${C}`, ADM, { parentPositionId: A, costCenterId: ccs[1], reason: 'Distinto centro de costo' });
  ok(r.s === 200 && (await parentOf(C)) === A, `dependencia con distinto centro de costo que la superior: 200 (${r.s} ${r.s !== 200 ? r.msg : ''})`);
  r = await call('PATCH', `/positions/${A}`, ADM, { costCenterId: ccs[1] });
  ok(r.s === 200 && (await parentOf(C)) === A, 'cambiar el centro de costo de la superior no altera la dependencia');
} else ok(true, 'sin dos centros de costo en la empresa (se omite)');
const wp = await one(`select id from "PositionCatalogItem" where "catalogType" = 'WORKPLACE' and status = 'ACTIVE' and ("legalEntityId" = $1 or "legalEntityId" is null) limit 1`, LE);
if (wp) { r = await call('PATCH', `/positions/${A}`, ADM, { physicalLocationId: wp.id }); ok(r.s === 200 && (await parentOf(C)) === A, 'la ubicación física de la superior no altera la dependencia'); }

console.log('\n6. Historial y permisos');
const snaps = (await client.query(`select snapshot ->> 'parentPositionId' p, "performedBy" u from "PositionVersion" where "positionId" = $1 order by version`, [C])).rows;
ok(snaps.some((x) => x.p === A) && snaps.some((x) => x.p === null), 'el historial de versiones registra cada cambio de superior');
ok(snaps.every((x) => !x.u || x.u === `possup-adm-${SFX.toLowerCase()}@prueba.local`), 'las versiones registran al usuario');
ok((await call('PATCH', `/positions/${C}`, VIEWER, { parentPositionId: '' })).s === 403, 'usuario sin rol de escritura no cambia la superior: 403');
ok((await call('PATCH', `/positions/${C}`, undefined, { parentPositionId: '' })).s === 401, 'sin sesión: 401');

console.log('\n7. Conservación de las dependencias registradas');
const hierNow = await one(`select md5(string_agg(concat_ws('|', id, "parentPositionId"), ',' order by id)) h, count(*)::int n from "Position" where code not like $1`, `%-${SFX}`);
ok(hierNow.h === hierBefore.h && hierNow.n === hierBefore.n, `las ${hierBefore.n} posiciones existentes conservan su posición superior`);

await client.end(); proc.kill();
console.log(`\nResultado: ${pass} OK, ${fail} fallas`);
if (fail) { console.log('Fallas:\n - ' + failures.join('\n - ')); process.exit(1); }
