// MREG-02 a MREG-05 — prueba funcional integral sobre una COPIA AISLADA con las migraciones MREG aplicadas.
// Sesiones LEGÍTIMAS (contraseña + TOTP enrolado por el flujo real). Los empleadores de prueba (municipal,
// SLEP, particular subvencionado) y el contrato APS de integración se crean SOLO en la copia.
// Uso (desde apps/api):  node test/mreg05.functional.mjs gpr_tmp_<copia> [dist]
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const DIST = path.resolve(api, process.argv[3] ?? 'dist_mreg');
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3561 + Math.floor(Math.random() * 40)), BASE = `http://localhost:${PORT}/api`;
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
const id = (k) => `mr5_${k}_${SFX}`;
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const has = (arr, re) => (arr ?? []).some((x) => re.test(x));

// ── Empleadores de prueba por naturaleza jurídica (solo en la copia) ─────────────────────────
const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const LE2 = (await one(`select id from "LegalEntity" where code <> 'LE-001' order by code limit 1`)).id;
async function employer(k, nature) {
  const nid = id(`le_${k}`);
  await client.query(`insert into "LegalEntity" select (jsonb_populate_record(null::"LegalEntity", to_jsonb(l) || jsonb_build_object('id', $1::text, 'code', $2::text, 'name', $3::text, 'employerNature', $4::text, 'rut', null, 'createdAt', now(), 'updatedAt', now()))).* from "LegalEntity" l where l.id = $5`, [nid, `MR5-${k}-${SFX}`, `Empleador prueba ${k}`, nature, LE1]);
  return nid;
}
const LM = await employer('MUN', 'MUNICIPALIDAD'), LS = await employer('SLEP', 'SLEP'), LP = await employer('PSUB', 'PARTICULAR_SUBVENCIONADO');

// ── Sesiones legítimas ────────────────────────────────────────────────────────────────────────
const PASSWORD = crypto.randomBytes(18).toString('base64url');
const PW_HASH = bcrypt.hashSync(PASSWORD, 10);
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function testUser(k, { role = 'EMPLOYEE', codes = [], entities = [] }) {
  const email = `mr5-${k}-${SFX}@prueba.local`;
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, $3, $4, true, now()) returning id`, id(`u_${k}`), email, PW_HASH, role);
  if (codes.length) {
    const roleId = id(`rol_${k}`);
    await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `MR5_${k.toUpperCase()}_${SFX}`, `Prueba MR5 ${k}`]);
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

// ── Código del Trabajo ──────────────────────────────────────────────────────────────────────
console.log('\nCÓDIGO DEL TRABAJO — sigue operativo');
ok(profiles.CT.formalizationEnabled && profiles.CT.modalities.map((m) => m.contractType.code).join(',') === 'INDEFINIDO,PLAZO_FIJO,POR_OBRA_O_FAENA', 'CT operativo con sus modalidades verificadas (art. 159)');
const ctBody = (extra = {}) => ({ employeeId: P.id, positionId: 'seed-position-analista', legalEntityId: LE1, laborRegimeId: R.CT, contractTypeId: await0.ind, staffCategoryId: await0.gen, costCenterId: 'seed-cost-center',
  matrixId: (await0.mx), contractNumber: `MR5-${SFX}-${Math.floor(Math.random() * 1e6)}`, startDate: '2027-03-01', baseSalary: 650000, weeklyHours: 40, ...extra });
const await0 = { ind: await typ(R.CT, 'INDEFINIDO'), gen: await cat(R.CT, 'GENERAL'), mx: (await one(`select id from "ContractMatrix" where code = 'CTR_INDEFINIDO_CODIGO_TRABAJO'`)).id };
let r = await req('POST', '/contracts', ctBody(), T.hr);
ok(r.s === 201, `CT: contratación inicial por el flujo vigente → ${r.s} ${msg(r)}`);
const K = r.b;
r = await req('PATCH', `/contracts/${K.id}`, { endDate: '2027-12-31' }, T.hr);
ok(r.s === 200, `CT: término/prórroga (fija término 31-12-2027) → ${r.s}`);
r = await review(LE1, R.CT, await0.ind, { startDate: '2027-03-01', weeklyHours: 43, positionId: 'x', costCenterId: 'y', staffCategoryId: await0.gen });
ok(r.s === 201 && has(r.b.review.errors, /43 horas exceden 42/), 'CT: la revisión aplica la jornada vigente a la fecha (42 h desde 26-04-2026, Ley 21.561)');

// ── Estatuto Docente ────────────────────────────────────────────────────────────────────────
console.log('\nESTATUTO DOCENTE (Ley 19.070)');
const ED = { tit: await typ(R.ED, 'TITULAR'), con: await typ(R.ED, 'CONTRATA'), ind: await typ(R.ED, 'INDEFINIDO'), pf: await typ(R.ED, 'PLAZO_FIJO'), rep: await typ(R.ED, 'REEMPLAZO'), doc: await cat(R.ED, 'DOCENTE') };
const edMods = (n) => profiles.ED.modalities.filter((m) => !m.employerNatures.length || m.employerNatures.includes(n)).map((m) => m.contractType.code).sort().join(',');
ok(edMods('MUNICIPALIDAD') === 'CONTRATA,TITULAR' && edMods('PARTICULAR_SUBVENCIONADO') === 'INDEFINIDO,PLAZO_FIJO,REEMPLAZO', 'calidad por tipo de empleador: municipal titular/contrata; particular indefinido/plazo fijo/reemplazo (arts. 25 y 79)');
const edBase = { startDate: '2027-03-01', weeklyHours: 44, teachingHours: 28.5, staffCategoryId: ED.doc, positionId: 'seed-position-analista', costCenterId: 'seed-cost-center', establishment: 'Escuela de prueba (RBD 1234)' };
r = await review(LM, R.ED, ED.con, edBase);
ok(r.s === 201 && has(r.b.review.errors, /indique la fecha de término/) && has(r.b.review.errors, /causal/), 'contrata: exige período de vigencia y causal (arts. 25 y 29)');
r = await review(LM, R.ED, ED.con, { ...edBase, endDate: '2027-12-31', cause: 'REEMPLAZO_TITULAR' });
ok(r.s === 201 && r.b.review.errors.length === 0 && has(r.b.review.warnings, /registre la dotación vigente.*tope de 20%/), `contrata completa: sin errores; advierte el tope del 20% (art. 26) (${r.b.review.errors.join('; ')})`);
ok(r.b.review.pendingRequirements.some((q) => q.code === 'SELECCION_CONTRATA') && r.b.review.formalizable === false && r.b.review.regimeStatus === 'EN_PREPARACION', 'requisito de selección pendiente; formalización bloqueada (régimen en preparación)');
ok(r.b.instruments.some((i) => i.code === 'DECRETO_ALCALDICIO' && i.signatureMode === 'SEGUN_NORMATIVA') && !r.b.instruments.some((i) => i.code === 'CONTRATO'), 'municipal: instrumento decreto alcaldicio (art. 29), sin firma electrónica impuesta');
r = await review(LM, R.ED, ED.tit, { ...edBase, weeklyHours: 45, teachingHours: 30 });
ok(has(r.b.review.errors, /45 horas exceden 44/) && has(r.b.review.errors, /docencia de aula máxima es 29.15/), 'jornada máxima 44 h y docencia de aula proporcional (arts. 68 y 69)');
r = await review(LP, R.ED, ED.tit, edBase);
ok(r.s === 201 && has(r.b.review.errors, /no corresponde a un empleador de naturaleza PARTICULAR_SUBVENCIONADO/), 'la titularidad no corresponde a un particular subvencionado');
r = await review(LP, R.ED, ED.rep, { ...edBase, endDate: '2027-06-30' });
ok(has(r.b.review.errors, /persona reemplazada/) && has(r.b.review.errors, /causa de la ausencia/), 'reemplazo particular: docente reemplazado y causa (art. 79 d)');
ok(r.b.instruments.some((i) => i.code === 'CONTRATO'), 'particular: instrumento contrato de trabajo');
r = await req('POST', '/contracts', { ...ctBody(), legalEntityId: LM, laborRegimeId: R.ED, contractTypeId: ED.tit, staffCategoryId: ED.doc }, T.adm);
ok(r.s === 400 && /preparado/.test(msg(r)), `formalización docente bloqueada también por API (ADMIN) → ${r.s}`);

// ── APS ─────────────────────────────────────────────────────────────────────────────────────
console.log('\nATENCIÓN PRIMARIA (Ley 19.378)');
const APS = { ind: await typ(R.APS, 'INDEFINIDO'), pf: await typ(R.APS, 'PLAZO_FIJO'), rep: await typ(R.APS, 'REEMPLAZO'), gen: await cat(R.APS, 'GENERAL') };
ok(profiles.APS.modalities.map((m) => m.contractType.code).join(',') === 'INDEFINIDO,PLAZO_FIJO,REEMPLAZO' && profiles.APS.contractTypes.filter((t) => ['TITULAR', 'CONTRATA', 'SUPLENTE'].includes(t.code)).every((t) => !t.isActive), 'modalidades de la ley (art. 14); TITULAR/CONTRATA/SUPLENTE desactivados');
const apsBase = { startDate: '2027-03-01', staffCategoryId: APS.gen, positionId: 'seed-position-analista', costCenterId: 'seed-cost-center', facilityId: 'x' };
r = await review(LM, R.APS, APS.ind, { ...apsBase, weeklyHours: 20, apsCategoryId: await apsCat('D'), level: 16 });
ok(has(r.b.review.errors, /20 horas son menos de 22/) && has(r.b.review.errors, /nivel 16 está fuera del rango 1/), 'categoría D con jornada parcial < 22 h y nivel fuera de 1–15 (arts. 15 y 37)');
r = await review(LM, R.APS, APS.ind, { ...apsBase, weeklyHours: 20, apsCategoryId: await apsCat('C'), level: 15 });
ok(r.b.review.errors.length === 0, `categoría C con 20 h: válida (la ley limita solo D, E y F) (${r.b.review.errors.join('; ')})`);
ok(r.b.review.pendingRequirements.some((q) => q.code === 'CONCURSO_PUBLICO') && r.b.review.pendingRequirements.some((q) => q.code === 'SALUD_COMPATIBLE'), 'requisitos de ingreso del art. 13 y concurso del indefinido pendientes');
r = await review(LM, R.APS, APS.rep, { ...apsBase, weeklyHours: 44, apsCategoryId: await apsCat('A'), level: 15, replacedName: 'Titular X', absenceCause: 'VACACIONES' });
ok(has(r.b.review.errors, /causa debe ser IMPEDIMENTO, ENFERMEDAD, AUSENCIA_AUTORIZADA/), 'reemplazo APS: causa legal (impedimento, enfermedad o ausencia autorizada)');
r = await review(LM, R.APS, APS.pf, { ...apsBase, weeklyHours: 44, apsCategoryId: await apsCat('B'), level: 10 });
ok(has(r.b.review.errors, /indique la fecha de término/) && has(r.b.review.warnings, /registre la dotación vigente.*tope de 20%/), 'plazo fijo APS: exige término y advierte el 20% de la dotación');
r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LS, laborRegimeId: R.APS }, T.hr);
ok(r.s === 201 && has(r.b.blockers, /no se aplica a un empleador de naturaleza SLEP/), 'APS no se aplica a un Servicio Local de Educación');

// Integración temporal de categoría y nivel (contrato APS creado SOLO en la copia para probar la Clase de Datos).
const KA = id('kaps');
await client.query(`insert into "Contract" select (jsonb_populate_record(null::"Contract", to_jsonb(c) || jsonb_build_object('id', $1::text, 'contractNumber', $2::text, 'legalEntityId', $3::text, 'laborRegimeId', $4::text, 'contractTypeId', $5::text, 'staffCategoryId', $6::text, 'startDate', '2027-01-01'::timestamp, 'endDate', null, 'weeklyHours', 44, 'matrixId', null, 'replacesContractId', null, 'createdAt', now(), 'updatedAt', now()))).* from "Contract" c where c.id = $7`,
  [KA, `APS-${SFX}`, LM, R.APS, APS.ind, APS.gen, K.id]);
// Establecimiento APS de prueba del empleador municipal (solo en la copia).
const ftype = (await one(`select id from "ApsFacilityType" limit 1`))?.id ?? (await one(`insert into "ApsFacilityType" select (jsonb_populate_record(null::"ApsFacilityType", jsonb_build_object('id', $1::text, 'code', $2::text, 'name', 'CESFAM', 'isActive', true, 'createdAt', now(), 'updatedAt', now()))).* returning id`, id('ft'), `FT-${SFX}`)).id;
const commune = (await one(`select id from "Commune" limit 1`)).id;
const fac = (await one(`insert into "ApsHealthFacility" ("id", "administrativeEntityId", "code", "name", "facilityTypeId", "urbanRural", "communeId", "effectiveFrom", "updatedAt") values ($1, $2, $3, 'CESFAM de prueba', $4, 'URBAN', $5, '2000-01-01', now()) returning id`, id('fac'), LM, `F-${SFX}`, ftype, commune)).id;
const apsProfile = (from, catCode, level) => req('POST', `/contracts/${KA}/aps-profile`, { effectiveFrom: from, categoryId: catCode, careerLevel: level, facilityId: fac, weeklyHours: 44, baseSalaryAmount: 900000 }, T.hr);
if (fac) {
  r = await apsProfile('2027-01-01', await apsCat('B'), 15);
  ok(r.s === 201 && day(r.b.effectiveFrom) === '2027-01-01', `perfil APS v1 con Fecha Efectiva 01-01-2027 → ${r.s} ${msg(r)}`);
  r = await apsProfile('2027-07-01', await apsCat('B'), 14);
  ok(r.s === 201 && r.b.version === 2, `perfil APS v2 (cambio de nivel desde 01-07-2027): versionado sin conflicto de unicidad → ${r.s} ${msg(r)}`);
  const v1 = await one(`select "effectiveTo", status from "ApsContractProfile" where "contractId" = $1 and version = 1`, KA);
  ok(day(v1.effectiveTo) === '2027-06-30' && v1.status === 'SUPERSEDED', 'la versión anterior se cierra el día previo (sin sobrescribir)');
  r = await apsProfile('2027-05-01', await apsCat('B'), 13);
  ok(r.s === 400 && /después de la vigente/.test(msg(r)), 'una versión no puede regir antes de la vigente');
  r = await req('POST', `/contracts/${KA}/aps-profile`, { categoryId: await apsCat('B'), careerLevel: 99, facilityId: fac, weeklyHours: 44, baseSalaryAmount: 1 }, T.hr);
  ok(r.s === 400, 'sin Fecha Efectiva o con nivel 99 → rechazado');
  const settle = async (emp, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (!(await one(`select count(*)::int n from "IntegrationEvent" where "aggregateId" = $1 and status in ('PENDING','RETRY')`, emp)).n) return true; await sleep(700); } return false; };
  ok(await settle(P.id), 'Monitor de Integración procesa los cambios de perfil');
  const ev = await all(`select status, "effectiveFrom" from "IntegrationEvent" where "sourceType" = 'CONTRACT_PROFILE' and "sourceId" = $1 order by "occurredAt"`, KA);
  ok(ev.length === 2 && ev.every((e) => ['INTEGRATED', 'NOT_APPLICABLE'].includes(e.status)) && day(ev[1].effectiveFrom) === '2027-07-01', `Clase de Movimiento: 2 eventos de perfil integrados, con su Fecha Efectiva (${ev.map((e) => e.status).join(',')})`);
  const snap = async (d) => (await get(`/payroll-data/snapshot?employeeId=${P.id}&contractId=${KA}&date=${d}`, T.adm)).b?.contracts?.[KA] ?? {};
  const s1 = await snap('2027-03-15'), s2 = await snap('2027-08-15');
  ok(s1['CTR.NIVEL']?.value?.value === '15' && s2['CTR.NIVEL']?.value?.value === '14' && s1['CTR.CATEGORIA_FUNCIONARIA']?.value?.value === (await apsCat('B')), 'Clase de Datos: CTR.NIVEL 15 en marzo y 14 en agosto; CTR.CATEGORIA_FUNCIONARIA por Fecha Efectiva');
  ok(s1['CTR.REGIMEN']?.value?.value === R.APS && s1['CTR.CALIDAD']?.value?.value === APS.ind, 'Clase de Datos: régimen y calidad contractual del contrato APS');
  const dup = (await one(`select count(*)::int n from "PayrollDataRecord" r join "PayrollDataItem" i on i.id = r."dataItemId" where r."contractId" = $1 and i.code = 'CTR.NIVEL' and r."supersededAt" is null`, KA).catch(() => ({ n: -1 }))).n;
  ok(dup === 2, `sin duplicados por reprocesamiento (2 tramos vigentes de CTR.NIVEL: ${dup})`);
  r = await req('POST', `/contracts/${KA}/annexes`, { annexTypeId: 'annextype_general', effectiveFrom: '2027-09-01', description: 'x' }, T.hr);
  ok(r.s === 403 && /no están habilitadas/.test(msg(r)), 'anexos del Código del Trabajo no se aplican a un contrato de régimen preparado');
} else ok(false, 'no hay establecimiento APS en la copia para probar el perfil');

// ── Asistentes ──────────────────────────────────────────────────────────────────────────────
console.log('\nASISTENTES DE LA EDUCACIÓN (Ley 19.464 / Ley 21.109)');
r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LM, laborRegimeId: R.AEP }, T.hr);
ok(r.s === 201 && has(r.b.blockers, /no se aplica a un empleador de naturaleza MUNICIPALIDAD/), 'municipal: la Ley 21.109 no se aplica (pertenecer a Educación no determina el régimen)');
r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LS, laborRegimeId: R.AE }, T.hr);
ok(r.s === 201 && has(r.b.blockers, /no se aplica a un empleador de naturaleza SLEP/), 'SLEP: corresponde la Ley 21.109, no la 19.464');
ok(profiles.AE.staffCategories.map((c) => c.code).sort().join(',') === 'PARADOCENCIA,PROFESIONAL,SERVICIOS_AUXILIARES' && profiles.AEP.staffCategories.map((c) => c.code).sort().join(',') === 'ADMINISTRATIVA,AUXILIAR,PROFESIONAL,TECNICA', 'clasificación funcional por ley (19.464 art. 2; 21.109 art. 5)');
const AEP = { pf: await typ(R.AEP, 'PLAZO_FIJO'), aux: await cat(R.AEP, 'AUXILIAR') };
r = await review(LS, R.AEP, AEP.pf, { startDate: '2027-03-01', weeklyHours: 45, staffCategoryId: AEP.aux, positionId: 'p', costCenterId: 'c' });
ok(has(r.b.review.errors, /45 horas exceden 44/) && has(r.b.review.errors, /fecha de término/) && has(r.b.review.errors, /Funciones según el perfil/), 'Ley 21.109: 44 h (art. 39), plazo fijo con término y contenido del contrato (art. 23)');
ok(r.b.review.pendingRequirements.map((q) => q.code).sort().join(',') === 'IDONEIDAD_PSICOLOGICA,INHABILIDADES' && r.b.instruments.some((i) => i.code === 'CONTRATO'), 'inhabilidades e idoneidad psicológica pendientes (art. 4); instrumento: contrato');
const AE = { ind: await typ(R.AE, 'INDEFINIDO'), par: await cat(R.AE, 'PARADOCENCIA') };
r = await review(LM, R.AE, AE.ind, { startDate: '2027-03-01', weeklyHours: 44, staffCategoryId: AE.par, positionId: 'p', costCenterId: 'c' });
ok(r.b.review.errors.length === 0 && has(r.b.review.warnings, /44 horas exceden 42.*pendiente de validación/) && has(r.b.review.warnings, /Modalidad .*pendiente de validación/), 'Ley 19.464: Código del Trabajo como regla pendiente de validación: advierte, no bloquea');

// ── Registros incompletos (borradores) ──────────────────────────────────────────────────────
console.log('\nREGISTROS INCOMPLETOS — seguridad y auditoría');
r = await req('POST', '/contract-regimes/drafts', { legalEntityId: LM, laborRegimeId: R.ED, employeeId: P.id, contractTypeId: ED.con, data: { ...edBase, endDate: '2027-12-31' } }, T.hr);
ok(r.s === 201 && r.b.status === 'BORRADOR' && has(r.b.current.review.errors, /causal/), `registro incompleto docente creado con su revisión → ${r.s}`);
const D = r.b;
r = await req('PATCH', `/contract-regimes/drafts/${D.id}`, { data: { ...edBase, endDate: '2027-12-31', cause: 'TRANSITORIA', requirementChecks: { SELECCION_CONTRATA: true, TOPE_CONTRATADOS: true } } }, T.hr);
ok(r.s === 200 && r.b.current.review.recordStatus === 'REGISTRO_COMPLETO' && r.b.current.review.formalizable === false, 'registro completo, pero el régimen sigue sin formalizarse');
ok((await get(`/contract-regimes/drafts?employeeId=${P.id}`, T.hr)).b.some((d) => d.id === D.id) && !(await get('/contract-regimes/drafts', T.out)).b.some((d) => d.id === D.id), 'listado de registros: visible en su empresa, oculto para otra empresa');
r = await get(`/contract-regimes/drafts/${D.id}`, T.out);
ok(r.s === 403, `registro de otra empresa por URL directa → ${r.s}`);
r = await req('POST', '/contract-regimes/drafts', { legalEntityId: LM, laborRegimeId: R.ED, employeeId: P.id, data: {} }, T.cons);
ok(r.s === 403, 'perfil de consulta no registra contrataciones');
r = await req('POST', '/contract-regimes/drafts', { legalEntityId: LE1, laborRegimeId: (await reg('HONORARIOS')), employeeId: P.id, data: {} }, T.hr);
ok(r.s === 400 && /Honorarios/.test(msg(r)), 'Honorarios no se registra como contratación laboral');
r = await req('POST', '/contract-regimes/drafts', { legalEntityId: LM, laborRegimeId: R.ED, employeeId: P.id, data: { weeklyHours: 'x' } }, T.hr);
ok(r.s === 400, 'datos fuera de la lista cerrada o mal tipados → rechazados');
const P3 = await person('self');
const self = await testUser('self', { codes: ['people.view', 'people.manage'], entities: ALL });
await client.query(`update "User" set "personRut" = $2 where id = $1`, [self.id, P3.rut]);
const TS = (await login(self)).token;
r = await req('POST', '/contract-regimes/drafts', { legalEntityId: LM, laborRegimeId: R.ED, employeeId: P3.id, data: {} }, TS);
ok(r.s === 403 && /Segregación/.test(msg(r)), 'nadie registra su propia contratación');
r = await req('DELETE', `/contract-regimes/drafts/${D.id}`, { reason: '' }, T.hr);
ok(r.s === 400, 'descarte exige motivo');
r = await req('DELETE', `/contract-regimes/drafts/${D.id}`, { reason: 'Prueba MR5' }, T.hr);
ok(r.s === 200 && r.b.status === 'DESCARTADO', 'descarte lógico (no se borra)');
const aud = await all(`select action from "mantenedor_auditoria" where entity = 'ContractHiringDraft' and "entityId" = $1 order by "performedAt"`, D.id);
ok(aud.map((a) => a.action).join(',') === 'ALTA,MODIFICACION,ANULACION', `auditoría del registro (${aud.map((a) => a.action).join(',')})`);
ok((await one(`select count(*)::int n from "IntegrationEvent" where "sourceTable" = 'ContractHiringDraft'`)).n === 0, 'un registro incompleto no genera movimientos de integración');

// ── MREG-05: anexos con captura de centro de costo / posición ───────────────────────────────
console.log('\nANEXOS — captura de cambios por motivo configurado (MREG-05)');
const tras = await one(`select r.id from "EventReason" r where r.code = 'TRASLADO' and r."isActive" and r.scope in ('ANNEX', 'CONTRACT_AND_ANNEX') and r."managementMode" = 'GENERAL' limit 1`);
const cc2 = (await one(`select id from "CostCenter" where status = 'ACTIVE' and id <> 'seed-cost-center' limit 1`)).id;
r = await req('POST', `/event-reason-config/${tras.id}/versions`, { effectiveFrom: '2027-01-01' }, T.hr);
ok(r.s === 403, `RRHH sin permiso de Utilidades no configura motivos → ${r.s}`);
r = await req('POST', `/event-reason-config/${tras.id}/versions`, { effectiveFrom: '2027-01-01', notes: 'Traslado: nuevo centro de costo' }, T.util);
ok(r.s === 201, `versión del motivo Traslado (Utilidades) → ${r.s} ${msg(r)}`);
const ver = r.b;
r = await req('PUT', `/event-reason-config/versions/${ver.id}/fields`, { fields: [{ code: 'NUEVO_CENTRO_COSTO', label: 'Nuevo centro de costo', dataType: 'ENTITY_REFERENCE', sortOrder: 0, visible: true, required: true, editable: true, showPrevious: true, captureNew: true, dataSource: 'COST_CENTER', impactsContract: true, imputationTarget: 'CONTRACT_COST_CENTER' }] }, T.util);
ok(r.s === 200, `campo con imputación al centro de costo del contrato → ${r.s} ${msg(r)}`);
ok((await one(`select count(*)::int n from "mantenedor_auditoria" where entity = 'EventReasonConfig' and "entityId" in ($1, $2)`, tras.id, ver.id)).n >= 2, 'cambios de configuración auditados');
r = await get(`/event-reason-usage/${tras.id}/form?scope=ANNEX&at=2027-05-01&contractId=${K.id}`, T.hr);
ok(r.s === 200 && r.b.fields[0]?.code === 'NUEVO_CENTRO_COSTO' && r.b.fields[0].previous?.referenceId === 'seed-cost-center', 'formulario del anexo: campo del motivo con su valor anterior');
r = await req('POST', `/contracts/${K.id}/annexes`, { annexTypeId: 'annextype_general', effectiveFrom: '2027-05-01', eventReasonId: tras.id, values: {}, description: 'x' }, T.hr);
ok(r.s === 400 && /Nuevo centro de costo/.test(msg(r)), 'el campo obligatorio del motivo se valida');
r = await req('POST', `/contracts/${K.id}/annexes`, { annexTypeId: 'annextype_general', effectiveFrom: '2027-05-01', values: { NUEVO_CENTRO_COSTO: cc2 } }, T.hr);
ok(r.s === 400, 'valores sin motivo → rechazados');
r = await req('POST', `/contracts/${K.id}/annexes`, { annexTypeId: 'annextype_general', effectiveFrom: '2027-05-01', eventReasonId: tras.id, values: { NUEVO_CENTRO_COSTO: cc2 }, description: 'Traslado MR5' }, T.hr);
ok(r.s === 201 && r.b.eventValues?.[0]?.imputationTarget === 'CONTRACT_COST_CENTER' && r.b.eventValues[0].previousLabel && r.b.eventValues[0].newLabel, `anexo de traslado con valor anterior y nuevo → ${r.s} ${msg(r)}`);
const settle2 = async (emp, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (!(await one(`select count(*)::int n from "IntegrationEvent" where "aggregateId" = $1 and status in ('PENDING','RETRY')`, emp)).n) return true; await sleep(700); } return false; };
await settle2(P.id);
const sn = async (d) => (await get(`/payroll-data/snapshot?employeeId=${P.id}&contractId=${K.id}&date=${d}`, T.adm)).b?.contracts?.[K.id] ?? {};
const before = await sn('2027-04-30'), after = await sn('2027-05-01');
ok(before['CTR.CENTRO_COSTO']?.value?.value === 'seed-cost-center' && after['CTR.CENTRO_COSTO']?.value?.value === cc2 && after['CTR.CENTRO_COSTO']?.sourceTable === 'AgreementEventValue', 'Clase de Datos: CTR.CENTRO_COSTO cambia desde la Fecha Efectiva del anexo, con su origen');
r = await get(`/contracts/${K.id}/annexes`, T.out);
ok(r.s === 403, `anexos de otra empresa → ${r.s}`);
r = await get(`/employees/${P.id}/labor-history`, T.hr);
const hist = Array.isArray(r.b) ? r.b : r.b?.items ?? r.b?.movements ?? [];
ok(hist.some((m) => m.source === 'ANEXO' && m.effectiveFrom === '2027-05-01'), 'Historial Laboral registra el anexo con su Fecha Efectiva');

// ── Integridad ──────────────────────────────────────────────────────────────────────────────
console.log('\nIntegridad');
ok((await closedPrint()) === closedBefore, 'nóminas cerradas sin cambios');
const afterC = new Map((await all(`select id, md5(c::text) h from "Contract" c order by id`)).map((x) => [x.id, x.h]));
ok(contractsBefore.every((c) => afterC.get(c.id) === c.h), `contratos existentes sin modificar (${contractsBefore.length})`);

console.log(`\n${pass} OK, ${fail} FALLA`);
if (fail) console.log('Fallas:\n- ' + failures.join('\n- '));
await client.end(); proc.kill();
process.exit(fail ? 1 : 0);
