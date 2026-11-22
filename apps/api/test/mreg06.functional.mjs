// MREG-06 — dotación, topes legales, clasificación de hallazgos y requisitos obligatorios en el backend (COPIA AISLADA).
// Sesiones LEGÍTIMAS (contraseña + TOTP enrolado por el flujo real). Los empleadores de prueba (municipal,
// SLEP, particular subvencionado) y el contrato APS de integración se crean SOLO en la copia.
// Uso (desde apps/api):  node test/mreg06.functional.mjs gpr_tmp_<copia> [dist]
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const DIST = path.resolve(api, process.argv[3] ?? 'dist_mreg');
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3641 + Math.floor(Math.random() * 40)), BASE = `http://localhost:${PORT}/api`;
const mod = (p) => import(pathToFileURL(path.join(api, p)).href);
const bcrypt = (await mod('node_modules/bcryptjs/index.js')).default;
const pg = (await mod('node_modules/pg/lib/index.js')).default;
const { totpAt } = await import(pathToFileURL(path.join(DIST, 'portal/security/portal-crypto.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;
if (!(await one(`select to_regclass('"ContractHiringDraft"') t`)).t) { console.error('La copia no tiene las migraciones MREG'); process.exit(2); }

const proc = spawn(process.execPath, [path.join(DIST, 'main.js')], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, ...env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: crypto.randomBytes(32).toString('hex'), CORS_ORIGIN: 'http://localhost:5999', HONORARIOS_PAGOS_HABILITADOS: 'false',
  INTEGRATION_PROCESSOR: 'on', INTEGRATION_POLL_MS: '2000', INTEGRATION_HOLD_RECHECK_MS: '2000', INTEGRATION_RETRY_BASE_MS: '1000', INTEGRATION_EXCEPTION_RECHECK_MS: '600000',
} });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
process.on('exit', () => { try { proc.kill(); } catch { /* */ } });
let up = false;
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); up = true; break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
if (!up) { console.log(log.slice(-3000)); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function req(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let b = null; const t = await r.text(); try { b = JSON.parse(t); } catch { b = t; }
  return { s: r.status, b };
}
const get = (p, t) => req('GET', p, null, t);
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const msg = (r) => (Array.isArray(r.b?.message) ? r.b.message.join('; ') : r.b?.message ?? '');
const SFX = crypto.randomBytes(3).toString('hex');
const id = (k) => `mr6_${k}_${SFX}`;
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const has = (arr, re) => (arr ?? []).some((x) => re.test(x));

// ── Empleadores de prueba por naturaleza jurídica (solo en la copia) ─────────────────────────
const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const LE2 = (await one(`select id from "LegalEntity" where code <> 'LE-001' order by code limit 1`)).id;
async function employer(k, nature) {
  const nid = id(`le_${k}`);
  await client.query(`insert into "LegalEntity" select (jsonb_populate_record(null::"LegalEntity", to_jsonb(l) || jsonb_build_object('id', $1::text, 'code', $2::text, 'name', $3::text, 'employerNature', $4::text, 'rut', null, 'createdAt', now(), 'updatedAt', now()))).* from "LegalEntity" l where l.id = $5`, [nid, `MR6-${k}-${SFX}`, `Empleador prueba ${k}`, nature, LE1]);
  return nid;
}
const LM = await employer('MUN', 'MUNICIPALIDAD'), LS = await employer('SLEP', 'SLEP'), LP = await employer('PSUB', 'PARTICULAR_SUBVENCIONADO');

// ── Sesiones legítimas ────────────────────────────────────────────────────────────────────────
const PASSWORD = crypto.randomBytes(18).toString('base64url');
const PW_HASH = bcrypt.hashSync(PASSWORD, 10);
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function testUser(k, { role = 'EMPLOYEE', codes = [], entities = [] }) {
  const email = `mr6-${k}-${SFX}@prueba.local`;
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, $3, $4, true, now()) returning id`, id(`u_${k}`), email, PW_HASH, role);
  if (codes.length) {
    const roleId = id(`rol_${k}`);
    await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `MR6_${k.toUpperCase()}_${SFX}`, `Prueba MR6 ${k}`]);
    for (const c of codes) { const p = await perm(c); if (!p) throw new Error(`Permiso inexistente ${c}`); await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, p]); }
    await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  }
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return { id: user.id, email };
}
async function login(user) {
  const l = await req('POST', '/auth/login', { email: user.email, password: PASSWORD });
  if (l.b?.accessToken) return { token: l.b.accessToken, factors: 'contraseña' };
  if (!l.b?.mfaEnrollmentRequired) throw new Error(`login ${user.email}: ${l.s} ${msg(l)}`);
  const st = await req('POST', '/auth/mfa/enroll/start', { mfaToken: l.b.mfaToken });
  const cf = await req('POST', '/auth/mfa/enroll/confirm', { mfaToken: l.b.mfaToken, code: totpAt(st.b.secret, Math.floor(Date.now() / 30000)) });
  if (!cf.b?.accessToken) throw new Error(`enrolamiento ${user.email}: ${cf.s} ${msg(cf)}`);
  return { token: cf.b.accessToken, factors: 'contraseña + TOTP' };
}
const closedPrint = async () => (await one(`select coalesce(md5(string_agg(md5(r::text), '' order by r.id)), '') h from "PayrollResult" r join "PayrollProcess" p on p.id = r."processId" where p.status = 'CLOSED'`)).h;
const closedBefore = await closedPrint();
const contractsBefore = await all(`select id, md5(c::text) h from "Contract" c order by id`);

console.log('\n0. Sesiones legítimas (contraseña + segundo factor)');
const ALL = [LE1, LM, LS, LP];
const U = {
  adm: await testUser('adm', { role: 'ADMIN', entities: ALL }),
  hr: await testUser('hr', { codes: ['people.view', 'people.manage'], entities: ALL }),
  cons: await testUser('cons', { codes: ['people.view'], entities: ALL }),
  out: await testUser('out', { codes: ['people.view', 'people.manage'], entities: [LE2] }),
  util: await testUser('util', { codes: ['utilities.view', 'utilities.manage', 'people.view'], entities: ALL }),
};
const T = {};
for (const [k, usr] of Object.entries(U)) { const s = await login(usr); T[k] = s.token; ok(s.factors === 'contraseña + TOTP', `${k}: sesión con ${s.factors}`); }

// ── Catálogos ────────────────────────────────────────────────────────────────────────────────
const reg = async (code) => (await one(`select id from "LaborRegime" where code = $1`, code)).id;
const R = { CT: await reg('CODIGO_TRABAJO'), ED: await reg('LEY_19070'), APS: await reg('LEY_19378'), AE: await reg('LEY_19464'), AEP: await reg('LEY_21109') };
const typ = async (r, c) => (await one(`select id from "ContractType" where "laborRegimeId" = $1 and code = $2`, r, c))?.id;
const cat = async (r, c) => (await one(`select id from "StaffCategory" where "laborRegimeId" = $1 and code = $2`, r, c))?.id;
const apsCat = async (c) => (await one(`select id from "ApsEmployeeCategory" where code = $1`, c)).id;
const person = async (k) => {
  const rut = `${60000000 + Math.floor(Math.random() * 9999999)}-${Math.floor(Math.random() * 10)}`;
  return one(`insert into "Employee" (id, rut, "documentType", "documentNumber", "firstName", "lastName", "updatedAt") values ($1, $2, 'CI', $2, 'Prueba', $3, now()) returning id, rut`, id(k), rut, `MR5 ${k} ${SFX}`);
};
const P = await person('p1');
const review = (le, regime, type, data) => req('POST', '/contract-regimes/review', { legalEntityId: le, laborRegimeId: regime, employeeId: P.id, contractTypeId: type ?? null, data }, T.hr);
const profiles = Object.fromEntries(((await get('/contract-regimes', T.hr)).b ?? []).map((p) => [p.code, p]));
ok(Object.keys(profiles).join(',') === 'CT,ED,APS,AE,AEP', `cinco perfiles de contratación (${Object.keys(profiles).join(',')})`);
const src = (await get('/contract-regimes/sources', T.hr)).b ?? [];
ok(src.length >= 28 && src.every((s) => s.validationStatus === 'VERIFICADO_TEXTO' && s.textVersion && s.url), `fuentes normativas con versión del texto y URL oficial (${src.length})`);


// ── Dotación (mantenedor con vigencia, alcance y auditoría) ─────────────────────────────────
console.log('\nDOTACIÓN — mantenedor');
const APS = { pf: await typ(R.APS, 'PLAZO_FIJO'), rep: await typ(R.APS, 'REEMPLAZO'), ind: await typ(R.APS, 'INDEFINIDO'), gen: await cat(R.APS, 'GENERAL') };
const ED = { con: await typ(R.ED, 'CONTRATA'), doc: await cat(R.ED, 'DOCENTE') };
ok(profiles.APS.modalities.find((m) => m.contractType.code === 'PLAZO_FIJO')?.staffingShareBlocking === true && profiles.ED.modalities.find((m) => m.contractType.code === 'CONTRATA')?.staffingShareBlocking === false,
  'APS plazo fijo: tope bloqueante (art. 14, sin excepción); Docente contrata: tope con excepciones (art. 26)');
let r = await req('POST', '/contract-regimes/staffing', { legalEntityId: LM, laborRegimeId: R.APS, validFrom: '2027-01-01', totalWeeklyHours: 400, instrumentReference: 'Decreto de dotación 2027 (prueba)' }, T.hr);
ok(r.s === 201, `dotación APS de la municipalidad: 400 h desde 01-01-2027 → ${r.s} ${msg(r)}`);
const B1 = r.b;
r = await req('POST', '/contract-regimes/staffing', { legalEntityId: LM, laborRegimeId: R.APS, validFrom: '2027-06-01', totalWeeklyHours: 500, instrumentReference: 'x' }, T.hr);
ok(r.s === 409, `vigencias sin traslapo → ${r.s}`);
r = await req('POST', '/contract-regimes/staffing', { legalEntityId: LM, laborRegimeId: R.CT, validFrom: '2027-01-01', totalWeeklyHours: 100, instrumentReference: 'x' }, T.hr);
ok(r.s === 400, `régimen sin topes de dotación → ${r.s}`);
r = await req('POST', '/contract-regimes/staffing', { legalEntityId: LM, laborRegimeId: R.APS, validFrom: '2028-01-01', totalWeeklyHours: 100, instrumentReference: 'x' }, T.cons);
ok(r.s === 403, `consulta no registra dotaciones → ${r.s}`);
r = await req('GET', `/contract-regimes/staffing?legalEntityId=${LM}`, null, T.out);
ok(r.s === 403, `otra empresa no ve la dotación → ${r.s}`);
ok((await one(`select count(*)::int n from "mantenedor_auditoria" where entity = 'RegimeStaffingBudget' and "entityId" = $1`, B1.id)).n === 1, 'alta de dotación auditada');

// ── Topes legales en la revisión ────────────────────────────────────────────────────────────
console.log('\nTOPES — APS plazo fijo (bloquea) y Docente contrata (advierte)');
const KREF = (await one(`select id from "Contract" where "legalEntityId" = $1 order by "createdAt" limit 1`, LE1)).id;
const clone = async (k, regime, type, cat, hours) => { const who = await person(`c_${k}`); return client.query(`insert into "Contract" select (jsonb_populate_record(null::"Contract", to_jsonb(c) || jsonb_build_object('id', $1::text, 'contractNumber', $2::text, 'legalEntityId', $3::text, 'laborRegimeId', $4::text, 'contractTypeId', $5::text, 'staffCategoryId', $6::text, 'weeklyHours', $7::int, 'employeeId', $9::text, 'baseSalary', CASE WHEN $4::text = '${R.APS}' THEN 0 ELSE c."baseSalary" END, 'startDate', '2027-01-01'::timestamp, 'endDate', '2027-12-31'::timestamp, 'matrixId', null, 'replacesContractId', null, 'createdAt', now(), 'updatedAt', now()))).* from "Contract" c where c.id = $8`, [id(k), `${k}-${SFX}`, LM, regime, type, cat, hours, KREF, who.id]); };
await clone('pf1', R.APS, APS.pf, APS.gen, 44);   // plazo fijo existente
await clone('rep1', R.APS, APS.rep, APS.gen, 44); // reemplazo: no cuenta para el tope
const apsData = { startDate: '2027-03-01', endDate: '2027-12-31', weeklyHours: 44, staffCategoryId: APS.gen, positionId: 'seed-position-analista', costCenterId: 'seed-cost-center', facilityId: 'x', apsCategoryId: await apsCat('B'), level: 15 };
r = await review(LM, R.APS, APS.pf, apsData);
const tope = r.b.review.findings.find((f) => /exceden el tope de 20%/.test(f.text));
ok(!!tope && tope.level === 'REGLA_VERIFICADA' && tope.blocking && /88 de 400 horas/.test(tope.text), `APS: 44 h existentes + 44 nuevas = 88 de 400 (22%) → bloquea; los reemplazos no se cuentan (${tope?.text ?? 'sin hallazgo'})`);
r = await req('PATCH', `/contract-regimes/staffing/${B1.id}/close`, { validTo: '2027-01-31', reason: 'Nueva dotación' }, T.hr);
ok(r.s === 200, `cierre de vigencia con motivo → ${r.s}`);
r = await req('POST', '/contract-regimes/staffing', { legalEntityId: LM, laborRegimeId: R.APS, validFrom: '2027-02-01', totalWeeklyHours: 1000, instrumentReference: 'Decreto modificatorio (prueba)' }, T.hr);
ok(r.s === 201, `nueva dotación de 1.000 h desde 01-02-2027 → ${r.s}`);
r = await review(LM, R.APS, APS.pf, apsData);
ok(!r.b.review.findings.some((f) => /exceden el tope/.test(f.text)), 'con la dotación vigente a la fecha de inicio (1.000 h) el tope se cumple');
r = await req('POST', '/contract-regimes/staffing', { legalEntityId: LM, laborRegimeId: R.ED, validFrom: '2027-01-01', totalWeeklyHours: 100, instrumentReference: 'Dotación docente 2027 (prueba)' }, T.hr);
ok(r.s === 201, `dotación docente de 100 h → ${r.s}`);
r = await review(LM, R.ED, ED.con, { startDate: '2027-03-01', endDate: '2027-12-31', weeklyHours: 30, teachingHours: 19, staffCategoryId: ED.doc, positionId: 'seed-position-analista', costCenterId: 'seed-cost-center', cause: 'TRANSITORIA' });
const topeEd = r.b.review.findings.find((f) => /exceden el tope de 20%/.test(f.text));
ok(!!topeEd && topeEd.level === 'ADVERTENCIA' && !topeEd.blocking && /admite excepciones/.test(topeEd.text) && r.b.review.errors.length === 0, 'Docente: 30 de 100 h (30%) advierte y pide acreditar la excepción del art. 26; no se convierte en prohibición');
ok(r.b.review.findings.some((f) => f.level === 'REQUISITO_CONDICIONAL' && f.blocking), 'requisitos condicionales de la contrata (selección, tope) quedan como bloqueantes de la formalización');

// ── Requisitos obligatorios en el backend ───────────────────────────────────────────────────
console.log('\nREQUISITOS — bloqueo de formalización en el backend (APS habilitado SOLO en la copia para probarlo)');
await client.query(`update "ContractRegimeProfile" set "hiringStatus" = 'OPERATIVO' where code = 'APS'`);
const mx = (await one(`select id from "ContractMatrix" where code = 'CTR_INDEFINIDO_CODIGO_TRABAJO'`)).id;
await client.query(`insert into "ContractMatrix" select (jsonb_populate_record(null::"ContractMatrix", to_jsonb(m) || jsonb_build_object('id', $1::text, 'code', $2::text, 'legalRegimeId', $3::text, 'contractTypeId', null, 'createdAt', now(), 'updatedAt', now()))).* from "ContractMatrix" m where m.id = $4`, [id('mx'), `MX-APS-${SFX}`, R.APS, mx]);
const P2 = await person('p2');
const body = { employeeId: P2.id, positionId: 'seed-position-analista', legalEntityId: LM, laborRegimeId: R.APS, contractTypeId: APS.ind, staffCategoryId: APS.gen, costCenterId: 'seed-cost-center', matrixId: id('mx'), contractNumber: `APS-${SFX}`, startDate: '2027-03-01', baseSalary: 0, weeklyHours: 44 }; // APS-01: el sueldo base APS no se digita
r = await req('POST', '/contracts', body, T.hr);
ok(r.s === 400 && /exige requisitos de ingreso/.test(msg(r)), `sin registro de contratación: formalización rechazada por la API → ${r.s} ${msg(r)}`);
const draftData = { ...apsData, startDate: '2027-03-01', endDate: undefined, weeklyHours: 44, baseSalary: 0 };
r = await req('POST', '/contract-regimes/drafts', { legalEntityId: LM, laborRegimeId: R.APS, employeeId: P2.id, contractTypeId: APS.ind, data: draftData }, T.hr);
ok(r.s === 201 && r.b.current.review.pendingRequirements.length > 0, `borrador guardado aunque tenga requisitos pendientes (${r.b?.current?.review?.pendingRequirements?.length})`);
const D = r.b;
r = await req('POST', '/contracts', { ...body, hiringDraftId: D.id }, T.hr);
ok(r.s === 400 && /Requisitos pendientes para formalizar/.test(msg(r)), `con requisitos obligatorios pendientes: rechazado por la API → ${r.s}`);
const checks = Object.fromEntries(profiles.APS.requirements.map((q) => [q.code, true]));
r = await req('PATCH', `/contract-regimes/drafts/${D.id}`, { data: { ...draftData, requirementChecks: checks } }, T.hr);
ok(r.s === 200 && r.b.current.review.findings.filter((f) => f.blocking).length === 0, `requisitos acreditados: sin hallazgos bloqueantes (${r.b?.current?.review?.findings?.filter((f) => f.blocking).map((f) => f.text).join('; ')})`);
r = await req('POST', '/contracts', { ...body, hiringDraftId: D.id, employeeId: P.id }, T.hr);
ok(r.s === 400 && /no corresponde/.test(msg(r)), `un registro de otra persona no sirve para formalizar → ${r.s}`);
r = await req('POST', '/contracts', { ...body, hiringDraftId: D.id }, T.hr);
ok(r.s === 201 && r.b.laborRegime.code === 'LEY_19378', `con requisitos acreditados y régimen habilitado, la API formaliza → ${r.s} ${msg(r)}`);
await client.query(`update "ContractRegimeProfile" set "hiringStatus" = 'PREPARADO' where code = 'APS'`);
r = await req('POST', '/contracts', { ...body, contractNumber: `APS2-${SFX}`, startDate: '2027-06-01', hiringDraftId: D.id }, T.hr);
ok(r.s === 400 && /preparado/.test(msg(r)), 'restituido PREPARADO, vuelve a bloquearse');
r = await req('POST', '/contracts', { employeeId: P2.id, positionId: 'seed-position-analista', legalEntityId: LE1, laborRegimeId: R.CT, contractTypeId: (await typ(R.CT, 'INDEFINIDO')), staffCategoryId: await cat(R.CT, 'GENERAL'), costCenterId: 'seed-cost-center', matrixId: mx, contractNumber: `CT-${SFX}`, startDate: '2027-03-01', baseSalary: 700000, weeklyHours: 40 }, T.hr);
ok(r.s === 201, `Código del Trabajo (sin requisitos configurados) no exige registro previo → ${r.s} ${msg(r)}`);

console.log('\nIntegridad');
ok((await closedPrint()) === closedBefore, 'nóminas cerradas sin cambios');
const afterC = new Map((await all(`select id, md5(c::text) h from "Contract" c order by id`)).map((x) => [x.id, x.h]));
ok(contractsBefore.every((c) => afterC.get(c.id) === c.h), `contratos existentes sin modificar (${contractsBefore.length})`);
console.log(`\n${pass} OK, ${fail} FALLA`);
if (fail) console.log('Fallas:\n- ' + failures.join('\n- '));
await client.end(); proc.kill();
process.exit(fail ? 1 : 0);
