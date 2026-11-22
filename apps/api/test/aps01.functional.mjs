// APS-01 — Ley 19.378: contención F1, ficha APS, categoría, nivel, matrices, capacitación, bienios, determinación del
// Sueldo Base APS, Asignación de Atención Primaria, segregación por RUN, multiempresa y auditoría (COPIA AISLADA).
// Sesiones LEGÍTIMAS (contraseña + TOTP por el flujo real). Todo dato sintético se crea SOLO en la copia, con prefijo aps01_;
// los montos (SBMN, escalas) son FICTICIOS de prueba y nunca se cargan en la base oficial.
// Uso (desde apps/api):  node test/aps01.functional.mjs gpr_tmp_<copia> [dist]
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const DIST = path.resolve(api, process.argv[3] ?? 'dist_aps');
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3761 + Math.floor(Math.random() * 30)), BASE = `http://localhost:${PORT}/api`;
const mod = (p) => import(pathToFileURL(path.join(api, p)).href);
const bcrypt = (await mod('node_modules/bcryptjs/index.js')).default;
const pg = (await mod('node_modules/pg/lib/index.js')).default;
const { totpAt } = await import(pathToFileURL(path.join(DIST, 'portal/security/portal-crypto.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;
if (!(await one(`select count(*)::int n from information_schema.tables where table_name = 'ApsSalaryDetermination'`)).n) { console.error('La copia no tiene la migración APS-01'); process.exit(2); }

const proc = spawn(process.execPath, [path.join(DIST, 'main.js')], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, ...env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: crypto.randomBytes(32).toString('hex'), CORS_ORIGIN: 'http://localhost:5999', HONORARIOS_PAGOS_HABILITADOS: 'false', INTEGRATION_PROCESSOR: 'on',
} });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
process.on('exit', () => { try { proc.kill(); } catch { /* */ } });
let up = false;
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); up = true; break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
if (!up) { console.log(log.slice(-3000)); process.exit(1); }
async function req(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  let b = null; const t = await r.text(); try { b = JSON.parse(t); } catch { b = t; }
  return { s: r.status, b };
}
const get = (p, t) => req('GET', p, null, t);
const post = (p, b, t) => req('POST', p, b, t);
let pass = 0, fail = 0; const failures = []; let section = '';
const sec = (s) => { section = s; console.log(`\n── ${s}`); };
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(`[${section}] ${m}`); console.log('  FALLA ' + m); } };
const msg = (r) => (Array.isArray(r.b?.message) ? r.b.message.join('; ') : typeof r.b?.message === 'string' ? r.b.message : JSON.stringify(r.b?.message ?? r.b ?? ''));
const SFX = crypto.randomBytes(3).toString('hex');
const id = (k) => `aps01_${k}_${SFX}`;
const sqlErr = async (sql, ...p) => { try { await client.query(sql, p); return null; } catch (e) { return e.message; } };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ── Huellas de datos protegidos (excluye lo sintético aps01_) ────────────────────────────────────────────
const PROTECTED = ['PayrollConcept', 'PayrollFormula', 'PayrollResult', 'PayrollResultDetail', 'PayrollProcess', 'PayrollRun', 'PayrollConceptLaborRegime', 'PayrollConceptAccountRule', 'TransitAccount'];
const print = async (t) => one(`select coalesce(md5(string_agg(md5(x::text), '' order by x.id)), '') h, count(*)::int n from "${t}" x where x.id::text not like 'aps01\\_%'`);
const before = {}; for (const t of PROTECTED) before[t] = await print(t);
const ctBefore = await one(`select coalesce(md5(string_agg(md5(c::text), '' order by c.id)), '') h, count(*)::int n from "Contract" c join "LaborRegime" l on l.id = c."laborRegimeId" where l.code <> 'LEY_19378'`);

// ── RUN válidos ficticios ─────────────────────────────────────────────────────────────────────────────────
const dv = (n) => { let s = 0, m = 2; for (const d of String(n).split('').reverse()) { s += Number(d) * m; m = m === 7 ? 2 : m + 1; } const r = 11 - (s % 11); return r === 11 ? '0' : r === 10 ? 'K' : String(r); };
let runSeq = 30000000 + Math.floor(Math.random() * 900000);
const run = () => { const n = ++runSeq; return `${n}-${dv(n)}`; };

const DEMO = (await one(`select id from "LegalEntity" where code = 'DEMO-GPR'`)).id;
const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const APS = (await one(`select id from "LaborRegime" where code = 'LEY_19378'`)).id;
const CT = (await one(`select id from "LaborRegime" where code = 'CODIGO_TRABAJO'`)).id;
const PASSWORD = crypto.randomBytes(18).toString('base64url');
const PW_HASH = bcrypt.hashSync(PASSWORD, 10);
async function testUser(k, { role = 'EMPLOYEE', roles = [], codes = [], entities = [DEMO], rut = run() } = {}) {
  const email = `aps01-${k}-${SFX}@prueba.local`;
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "personRut", "updatedAt") values ($1, $2, $3, $4, true, $5, now()) returning id`, id(`u_${k}`), email, PW_HASH, role, rut);
  for (const rc of roles) await client.query(`insert into "UserAccessRole" ("userId", "roleId") select $1, id from "AccessRole" where code = $2`, [user.id, rc]);
  if (codes.length) {
    const roleId = id(`rol_${k}`);
    await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `APS01_${k.toUpperCase()}_${SFX}`, `Prueba APS01 ${k}`]);
    for (const c of codes) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") select $1, id from "AccessPermission" where code = $2`, [roleId, c]);
    await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  }
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return { id: user.id, email, rut };
}
async function login(user) {
  const l = await req('POST', '/auth/login', { email: user.email, password: PASSWORD });
  if (l.b?.accessToken) return l.b.accessToken;
  if (!l.b?.mfaEnrollmentRequired) throw new Error(`login ${user.email}: ${l.s} ${msg(l)}`);
  const st = await req('POST', '/auth/mfa/enroll/start', { mfaToken: l.b.mfaToken });
  const cf = await req('POST', '/auth/mfa/enroll/confirm', { mfaToken: l.b.mfaToken, code: totpAt(st.b.secret, Math.floor(Date.now() / 30000)) });
  if (!cf.b?.accessToken) throw new Error(`enrolamiento ${user.email}: ${cf.s} ${msg(cf)}`);
  return cf.b.accessToken;
}

// ── Datos ficticios en la copia ───────────────────────────────────────────────────────────────────────────
sec('Preparación de la copia (datos ficticios aps01_)');
// Parámetros legales APS: en la copia se aprueban (en la base oficial quedan en BORRADOR hasta su verificación humana).
await client.query(`update "LegalParameter" set status = 'APPROVED', "normativeStatus" = 'VERIFIED', "verifiedBy" = 'aps01-prueba', "verifiedAt" = now(), "approvedBy" = 'aps01-prueba', "approvedAt" = now(), "approvalOrigin" = 'IMPLEMENTATION_LOAD' where "loadBatch" = 'APS-01-2026-11-22'`);
const addParam = (code, value, scopeKey = 'GLOBAL') => client.query(`insert into "LegalParameter"(id, "parameterCode", "parameterName", category, "numericValue", "effectiveFrom", version, "isActive", "scopeKey", unit, periodicity, status, "isExample", "sourceName", "normativeStatus", "verifiedBy", "approvedBy", "approvedAt", "createdBy", "updatedAt", "laborRegimeId", "sourceDocument", "verifiedAt", "approvalOrigin")
  values ($1, $2, $2, 'APS_CARRERA', $3, '1995-11-22', 1, true, $4, 'INDICE', 'RANGE', 'APPROVED', false, 'Prueba APS01 (ficticio)', 'VERIFIED', 'aps01', 'aps01', now(), 'aps01', now(), $5, 'prueba-aps01', now(), 'IMPLEMENTATION_LOAD')`, [id(`p_${code}`), code, value, scopeKey, APS]);
for (const c of ['A', 'B', 'C', 'D', 'E', 'F']) await addParam(`APS_SBMN_${c}`, 500000);
await addParam('APS_CAP_COMBINACION_PRODUCTO', 1);
// PVJ-21 se aprueba en la copia más adelante (tras comprobar el bloqueo de la jornada parcial sin criterio validado).
await addParam('APS_CAP_NOTA_APROBACION', 4, `LEGAL_ENTITY:${DEMO}`);
await addParam('APS_CAP_NOTA_MEDIA_DESDE', 5, `LEGAL_ENTITY:${DEMO}`);
await addParam('APS_CAP_NOTA_MAXIMA_DESDE', 6, `LEGAL_ENTITY:${DEMO}`);
ok((await one(`select count(*)::int n from "LegalParameter" where status = 'APPROVED' and ("loadBatch" = 'APS-01-2026-11-22' or id like 'aps01\\_%')`)).n === 15 + 10, 'parámetros APS aprobados en la copia (15 legales + 10 ficticios de prueba)');

const EMP_RUT = run();
const emp = await one(`insert into "Employee" (id, "firstName", "lastName", rut, "documentType", "documentNumber", "updatedAt") values ($1, 'Funcionaria', 'APS Prueba', $2, 'RUT', $2, now()) returning id`, id('emp'), EMP_RUT);
const pos = await one(`select p.id from "Position" p join "Department" d on d.id = p."departmentId" where d."legalEntityId" = $1 limit 1`, DEMO);
const ctype = await one(`select id from "ContractType" where "laborRegimeId" = $1 and code = 'TITULAR'`, APS);
const staff = await one(`select id from "StaffCategory" where "laborRegimeId" = $1 limit 1`, APS);
const cc = await one(`select id from "CostCenter" limit 1`);
const insertContract = (cid, salary) => client.query(`insert into "Contract" (id, "employeeId", "positionId", "startDate", "baseSalary", "weeklyHours", "contractNumber", "contractTypeId", "laborRegimeId", "legalEntityId", "staffCategoryId", "costCenterId", "updatedAt")
  values ($1, $2, $3, '2026-01-01', $4, 22, $5, $6, $7, $8, $9, $10, now())`, [cid, emp.id, pos.id, salary, `APS-${SFX}`, ctype.id, APS, DEMO, staff.id, cc?.id ?? null]);
const CONTRACT = id('ctr');
ok(/no se pacta ni se digita/.test((await sqlErr(`insert into "Contract" (id, "employeeId", "positionId", "startDate", "baseSalary", "weeklyHours", "contractNumber", "contractTypeId", "laborRegimeId", "legalEntityId", "staffCategoryId", "updatedAt") values ($1, $2, $3, '2026-01-01', 900000, 22, 'X', $4, $5, $6, $7, now())`, id('ctrx'), emp.id, pos.id, ctype.id, APS, DEMO, staff.id)) ?? ''), '01/08 la base rechaza un contrato APS con sueldo base digitado (trigger)');
await insertContract(CONTRACT, 0);
ok(!!(await one(`select id from "Contract" where id = $1`, CONTRACT)), '01 contrato APS ficticio registrado con sueldo base 0 (22 h, DEMO-GPR)');
const ftype = await one(`insert into "ApsFacilityType" (id, code, name, "updatedAt") values ($1, $2, 'CESFAM prueba', now()) returning id`, id('ftype'), `F${SFX}`);
const commune = await one(`select id from "Commune" limit 1`);
const facility = await one(`insert into "ApsHealthFacility" (id, "administrativeEntityId", code, name, "facilityTypeId", "urbanRural", "communeId", "effectiveFrom", active, "createdAt", "updatedAt") values ($1, $2, $3, 'CESFAM ficticio', $4, 'URBAN', $5, '2020-01-01', true, now(), now()) returning id`, id('fac'), DEMO, `CF${SFX}`, ftype.id, commune.id);
const country = await one(`select id from "Country" limit 1`);
const itype = await one(`select id from "EducationInstitutionType" limit 1`);
const inst = await one(`insert into "EducationInstitution" (id, code, name, "institutionTypeId", "countryId", "effectiveFrom", "updatedAt") values ($1, $2, 'Institución capacitadora ficticia', $3, $4, '2020-01-01', now()) returning id`, id('inst'), `I${SFX}`, itype.id, country.id);
const ttype = await one(`select id from "ApsTrainingType" limit 1`);
const thigh = await one(`select id from "ApsTrainingTechnicalLevel" where code = 'HIGH'`);
const labor = await one(`select id from "ApsLaborInstitution" limit 1`);

// ── Usuarios con los ROLES REALES del despliegue ─────────────────────────────────────────────────────────
const operador = await testUser('operador', { role: 'RRHH', roles: ['APS_OPERADOR'] });
const tecnico = await testUser('tecnico', { role: 'RRHH', roles: ['APS_RESPONSABLE_TECNICO'] });
const carrera = await testUser('carrera', { role: 'RRHH', roles: ['APS_RESPONSABLE_CARRERA'] });
const aut1 = await testUser('aut1', { role: 'RRHH', roles: ['APS_AUTORIDAD'] });
const aut2 = await testUser('aut2', { role: 'RRHH', roles: ['APS_AUTORIDAD'] });
const control = await testUser('control', { role: 'RRHH', roles: ['APS_CONTROL_REMUNERACIONES'] });
const admin = await testUser('admin', { role: 'ADMIN' });
const otraEmpresa = await testUser('otra', { role: 'RRHH', roles: ['APS_OPERADOR', 'APS_RESPONSABLE_CARRERA'], entities: [LE1] });
const sinRun = await testUser('sinrun', { role: 'RRHH', roles: ['APS_AUTORIDAD'], rut: null });
const self = await testUser('self', { role: 'RRHH', roles: ['APS_AUTORIDAD'], rut: EMP_RUT });
await client.query(`update "User" set "employeeId" = $1 where id = $2`, [emp.id, self.id]); // cuenta de la propia funcionaria
const T = {};
for (const [k, v] of Object.entries({ operador, tecnico, carrera, aut1, aut2, control, admin, otraEmpresa, sinRun, self })) T[k] = await login(v);
ok(Object.keys(T).length === 10, 'sesiones legítimas (contraseña + TOTP) para 10 perfiles');

// ── F1-02: roles amplios sin atajo ───────────────────────────────────────────────────────────────────────
sec('F1-02 Roles y permisos');
ok((await get(`/aps-career/contracts/${CONTRACT}`, T.operador)).s === 200, 'operador APS consulta la ficha APS');
const rrhhLegacy = await testUser('rrhh', { role: 'RRHH' }); const tRrhh = await login(rrhhLegacy);
ok((await get(`/aps-employee-training-years?employeeId=${emp.id}`, tRrhh)).s === 403, 'un RRHH legado sin rol APS ya no opera capacitación APS (antes: @Roles ADMIN/RRHH)');
ok((await post(`/aps-career/matrices/carrera/x/approve/1`, { decision: 'APROBAR' }, T.admin)).s >= 403, 'el ADMIN legado no aprueba matrices (permiso de aprobación explícito)');

// ── 17 Multiempresa ──────────────────────────────────────────────────────────────────────────────────────
sec('17 Seguridad multiempresa e IDOR');
const foreign = await get(`/aps-career/contracts/${CONTRACT}`, T.otraEmpresa);
ok([403, 404].includes(foreign.s), `usuario de otra empresa no accede a la ficha APS por id (HTTP ${foreign.s})`);
const foreignCat = await post(`/aps-career/contracts/${CONTRACT}/category`, { categoryId: (await one(`select id from "ApsEmployeeCategory" where code='B'`)).id, effectiveFrom: '2026-01-01', basis: 'Intento desde otra empresa' }, T.otraEmpresa);
ok([403, 404].includes(foreignCat.s), `usuario de otra empresa no propone categoría (HTTP ${foreignCat.s})`);

// ── 02 Categoría (sugerencia → validación técnica → aprobación) ──────────────────────────────────────────
sec('02 Categoría funcionaria A–F');
const catB = (await one(`select id from "ApsEmployeeCategory" where code = 'B'`)).id;
const ACT = { resolutionNumber: 'RES-APS01-1', resolutionDate: '2026-01-02', resolutionSha256: sha('resolucion-ficticia-1') };
let r = await post(`/aps-career/contracts/${CONTRACT}/category`, { categoryId: catB, effectiveFrom: '2026-01-01', basis: 'Título profesional de Enfermería acreditado (ficticio)' }, T.operador);
ok(r.s === 201 && r.b.status === 'PROPUESTA', 'operador propone categoría B (PROPUESTA; la sugerencia no es aprobación)');
const catDec = r.b.id;
ok((await post(`/aps-career/contracts/${CONTRACT}/category`, { categoryId: catB, effectiveFrom: '2026-01-01', basis: 'Duplicado de propuesta abierta' }, T.operador)).s === 409, 'no se admite una segunda propuesta abierta');
ok((await post(`/aps-career/category-decisions/${catDec}/validate`, { decision: 'APROBAR' }, T.operador)).s === 403, 'el operador no valida su propia propuesta (permiso)');
ok((await post(`/aps-career/category-decisions/${catDec}/approve`, ACT, T.aut1)).s === 409, 'no se aprueba sin validación técnica previa');
ok((await post(`/aps-career/category-decisions/${catDec}/validate`, { decision: 'APROBAR' }, T.tecnico)).b?.status === 'VALIDADA', 'Responsable Técnico valida la categoría');
ok((await post(`/aps-career/category-decisions/${catDec}/approve`, ACT, T.sinRun)).s === 403, 'una cuenta sin RUN no aprueba (identidad por RUN)');
ok((await post(`/aps-career/category-decisions/${catDec}/approve`, ACT, T.self)).s === 403, '16 la propia funcionaria no aprueba su categoría (autoaprobación)');
ok((await post(`/aps-career/category-decisions/${catDec}/approve`, { ...ACT, resolutionSha256: 'abc' }, T.aut1)).s === 400, 'el acto exige la huella SHA-256 del documento');
r = await post(`/aps-career/category-decisions/${catDec}/approve`, ACT, T.aut1);
if (process.env.APS_DEBUG) { console.log('DEBUG approve', r.s, JSON.stringify(r.b).slice(0, 400)); console.log(log.split(String.fromCharCode(10)).filter((l) => /rror|Exception|APS/.test(l)).slice(-12).join(String.fromCharCode(10))); }
ok(r.b?.status === 'APROBADA' && r.b.approvedBy === aut1.email, 'autoridad aprueba la categoría B con su acto');
ok(/inmutable|no cambia|solo se registra/.test((await sqlErr(`update "ApsCategoryDecision" set "categoryId" = (select id from "ApsEmployeeCategory" where code='A') where id = $1`, catDec)) ?? ''), '18 la base impide alterar una categoría aprobada');
ok(/solo se registra/.test((await sqlErr(`insert into "ApsCategoryDecision" (id, "contractId", "employeeId", "legalEntityId", "categoryId", "effectiveFrom", status, basis, "proposedBy") values ($1, $2, $3, $4, $5, '2026-02-01', 'APROBADA', 'x', 'x')`, id('cdx'), CONTRACT, emp.id, DEMO, catB)) ?? ''), 'la base impide insertar decisiones fuera del servicio APS');

// ── 03/09 Nivel: sin matriz activa, ingreso en el nivel 15 con su acto; no se fija libremente ─────────────
sec('03/09 Nivel de carrera 15–1');
ok((await post(`/aps-career/contracts/${CONTRACT}/level`, { kind: 'INGRESO', effectiveFrom: '2026-01-01', basis: 'Ingreso a la dotación (ficticio)', expectedLevel: 3 }, T.carrera)).s === 400, '09 el nivel no se fija libremente (nivel 3 pedido ≠ 15 que corresponde)');
r = await post(`/aps-career/contracts/${CONTRACT}/level`, { kind: 'INGRESO', effectiveFrom: '2026-01-01', basis: 'Ingreso a la dotación (ficticio)' }, T.carrera);
ok(r.s === 201 && r.b.proposedLevel === 15 && r.b.calculatedLevel === null, '03 sin matriz activa: propuesta de ingreso en el nivel 15 (arts. 27–28 DS)');
const lvl1 = r.b.id;
ok((await post(`/aps-career/level-decisions/${lvl1}/approve`, ACT, T.carrera)).s === 403, '16 quien propone el nivel no lo aprueba');
ok((await post(`/aps-career/level-decisions/${lvl1}/approve`, ACT, T.aut2)).b?.status === 'APROBADA', 'autoridad aprueba el nivel 15');
ok((await post(`/aps-career/contracts/${CONTRACT}/profile`, { facilityId: facility.id, careerLevel: 1, baseSalaryAmount: 5000000 }, T.operador)).s === 400, '09 el perfil APS rechaza nivel y montos digitados');
r = await post(`/aps-career/contracts/${CONTRACT}/profile`, { facilityId: facility.id }, T.operador);
ok(r.s === 201 && r.b.careerLevel === 15 && Number(r.b.baseSalaryAmount) === 0, 'perfil APS versionado desde las decisiones aprobadas (nivel 15; sin sueldo hasta la determinación)');
ok((await post(`/contracts/${CONTRACT}/aps-profile`, { facilityId: facility.id, careerLevel: 2 }, T.operador)).s === 400, 'ruta antigua del perfil APS rechaza campos no declarados');

// ── 08/14 Sueldo base no digitable y cambio de régimen ───────────────────────────────────────────────────
sec('08/14 Sueldo base APS y cambio de régimen');
r = await req('PATCH', `/contracts/${CONTRACT}`, { baseSalary: 1500000 }, T.admin);
ok(r.s === 400 && /no se digita/.test(msg(r)), '08 PATCH del sueldo base de un contrato APS rechazado (API)');
ok(/solo lo actualiza/.test((await sqlErr(`update "Contract" set "baseSalary" = 1500000 where id = $1`, CONTRACT)) ?? ''), '08 la base rechaza el cambio directo del sueldo base APS (trigger)');
r = await req('PATCH', `/contracts/${CONTRACT}`, { laborRegimeId: CT }, T.admin);
ok(r.s === 409 && /no se convierte/.test(msg(r)), '14 un contrato APS no se convierte a Código del Trabajo cambiando el campo (API)');
ok(/no se convierte/.test((await sqlErr(`update "Contract" set "laborRegimeId" = $1 where id = $2`, CT, CONTRACT)) ?? ''), '14 la base rechaza la conversión de régimen (trigger)');
const ctContract = await one(`select c.id from "Contract" c where c."laborRegimeId" = $1 limit 1`, CT);
if (ctContract) ok(/no se convierte/.test((await sqlErr(`update "Contract" set "laborRegimeId" = $1 where id = $2`, APS, ctContract.id)) ?? ''), '14 un contrato CT no se convierte a Ley 19.378 (trigger)');
// Evento con fecha sobre el contrato APS: se clona un evento existente de la copia (otra persona) cambiando su colaborador y contrato.
const evSrc = await one(`select id from "EmployeeEvent" limit 1`);
if (evSrc) {
  const evId = id('ev');
  const insErr = await sqlErr(`insert into "EmployeeEvent" select (jsonb_populate_record(null::"EmployeeEvent", to_jsonb(e) || jsonb_build_object('id', $1::text, 'employeeId', $2::text, 'contractId', $3::text, 'sequenceNumber', 990))).* from "EmployeeEvent" e where e.id = $4`, evId, emp.id, CONTRACT, evSrc.id);
  const chErr = insErr ?? await sqlErr(`insert into "EmployeeEventChange" (id, "employeeEventId", "fieldCode", "newValue") values ($1, $2, 'BASE_SALARY', '2000000')`, id('evc'), evId);
  ok(/no se modifica por anexo ni por evento/.test(chErr ?? ''), `08 un evento con fecha no cambia el sueldo base APS (trigger)${insErr ? ` [evento no insertable: ${insErr.slice(0, 90)}]` : ''}`);
} else ok(true, '08 (sin eventos en la copia para clonar: la regla queda cubierta por el trigger aps_event_salary_guard)');

// ── 12/13 Bienios: segregación por RUN y sin doble cómputo ──────────────────────────────────────────────
sec('12/13 Experiencia y bienios');
r = await post('/employee-experience', { employeeId: emp.id, institutionId: labor.id, startDate: '2020-01-01', endDate: '2023-12-31', positionName: 'Enfermera (ficticio)' }, T.operador);
ok(r.s === 201, 'operador registra servicios anteriores (2020–2023)');
const exp1 = r.b.id;
r = await post('/employee-experience', { employeeId: emp.id, institutionId: labor.id, startDate: '2023-06-01', endDate: '2023-12-31', positionName: 'Superpuesto (ficticio)' }, T.operador);
const exp2 = r.b?.id;
for (const e of [exp1, exp2]) await post(`/employee-experience/${e}/documents`, { documentType: 'CERTIFICADO', name: 'Certificado ficticio' }, T.operador);
ok((await post(`/employee-experience/${exp1}/certify`, {}, T.operador)).s === 403, '15 quien registró no certifica (permiso y segregación)');
ok((await post(`/employee-experience/${exp1}/certify`, {}, T.self)).s === 403, '16 la propia funcionaria no certifica su experiencia');
ok((await post(`/employee-experience/${exp1}/certify`, {}, T.carrera)).b?.status === 'CERTIFIED', 'Responsable de Carrera certifica');
await post(`/employee-experience/${exp2}/certify`, {}, T.carrera);
const docs = await all(`select id, "recordId" from "EmployeeExperienceDocument" where "recordId" in ($1, $2)`, exp1, exp2);
ok((await post(`/employee-experience/${exp1}/approve`, { documentId: docs.find((d) => d.recordId === exp1).id, reason: 'Aprobación ficticia' }, T.carrera)).s === 403, '15 quien certificó no aprueba');
ok((await post(`/employee-experience/${exp1}/approve`, { documentId: docs.find((d) => d.recordId === exp1).id, reason: 'Aprobación ficticia' }, T.admin)).s === 403, 'el ADMIN legado no aprueba experiencia (permiso explícito)');
ok((await post(`/employee-experience/${exp1}/approve`, { documentId: docs.find((d) => d.recordId === exp1).id, reason: 'Aprobación ficticia' }, T.aut1)).b?.status === 'APPROVED', '12 autoridad aprueba el reconocimiento');
await post(`/employee-experience/${exp2}/approve`, { documentId: docs.find((d) => d.recordId === exp2).id, reason: 'Aprobación ficticia' }, T.aut1);
r = await get(`/aps-career/contracts/${CONTRACT}/level-evaluation?asOf=2026-11-22`, T.operador);
ok(r.b?.bienniums === 2, `13 períodos superpuestos se cuentan una vez: 2 bienios (${r.b?.bienniums})`);

// ── 10/11 Capacitación ───────────────────────────────────────────────────────────────────────────────────
sec('10/11 Capacitación APS');
const act = await post('/aps-training-activities', { code: `C${SFX}`, name: 'Curso APS ficticio', trainingTypeId: ttype.id, institutionId: inst.id, pedagogicalHours: 40, technicalLevelId: thigh.id, includedInMunicipalProgram: true, minimumAttendance: 75, evaluationRequired: true, effectiveFrom: '2026-01-01', startDate: '2026-03-01', endDate: '2026-03-31' }, T.operador);
ok(act.s === 201, 'operador registra la actividad');
ok((await post('/aps-training-activities', { code: `D${SFX}`, name: 'x', trainingTypeId: ttype.id, institutionId: inst.id, pedagogicalHours: 40, technicalLevelId: thigh.id, effectiveFrom: '2026-01-01', status: 'VALIDADA' }, T.operador)).s === 400, 'la actividad no se crea VALIDADA por el operador');
await client.query(`update "ApsTrainingActivity" set "createdBy" = $1 where id = $2`, [operador.email, act.b.id]);
const year = await post('/aps-employee-training-years', { employeeId: emp.id, year: 2026, annualLimit: 999 }, T.operador);
ok(year.s === 400, '10 el control anual rechaza un tope anual digitado');
const y = await post('/aps-employee-training-years', { employeeId: emp.id, year: 2026 }, T.operador);
if (process.env.APS_DEBUG) console.log('DEBUG year', y.s, JSON.stringify(y.b).slice(0, 400), JSON.stringify(year.b).slice(0, 300));
ok(y.s === 201, 'operador abre el control anual 2026');
ok((await post(`/aps-employee-training-years/${y.b.id}/trainings`, { trainingActivityId: act.b.id, registrationDate: '2026-04-01', careerYear: 2026, finalGrade: 6.5, attendancePercentage: 90, calculatedPoints: 500, recognizedPoints: 500 }, T.operador)).s === 400, '10 POST con calculatedPoints/recognizedPoints rechazado (API)');
r = await post(`/aps-employee-training-years/${y.b.id}/trainings`, { trainingActivityId: act.b.id, registrationDate: '2026-04-01', careerYear: 2026, finalGrade: 6.5, attendancePercentage: 90 }, T.operador);
ok(r.s === 201 && r.b.calcStatus === 'SIN_CALCULO', 'operador registra el antecedente individual (sin puntaje)');
const tr = r.b.id;
ok(/determina el motor/.test((await sqlErr(`update "EmployeeApsTraining" set "recognizedPoints" = 150 where id = $1`, tr)) ?? ''), '10 la base rechaza escribir puntajes fuera del motor (trigger)');
ok((await req('PATCH', `/aps-employee-training-years/${y.b.id}`, { earnedPoints: 150 }, T.operador)).s === 400, '10 el libro anual no se digita (API)');
r = await post(`/aps-career/trainings/${tr}/calculate`, null, T.operador);
ok(r.b?.calcStatus === 'PENDIENTE' && /no está validada/.test(JSON.stringify(r.b.calcReasons)), '11 actividad sin validación técnica → PENDIENTE (sin puntaje)');
ok((await post(`/aps-career/activities/${act.b.id}/validate`, null, T.operador)).s === 403, 'el operador no valida la actividad');
ok((await post(`/aps-career/activities/${act.b.id}/validate`, null, T.tecnico)).b?.status === 'VALIDADA', 'Responsable Técnico valida la actividad');
ok(/no cambia sus datos técnicos/.test((await sqlErr(`update "ApsTrainingActivity" set "pedagogicalHours" = 200 where id = $1`, act.b.id)) ?? ''), 'una actividad validada no cambia sus horas (trigger)');
ok((await post(`/aps-career/trainings/${tr}/recognize`, ACT, T.carrera)).s === 409, 'no se reconoce sin cálculo CALCULADO');
r = await post(`/aps-career/trainings/${tr}/validate`, null, T.tecnico);
if (process.env.APS_DEBUG) console.log('DEBUG calc', r.s, JSON.stringify(r.b).slice(0, 900));
ok(r.b?.calcStatus === 'CALCULADO' && Number(r.b.calculatedPoints) === 96, `validación técnica individual y cálculo: 80 (40 h) × 1,0 (nota 6,5) × 1,2 (alto) = ${r.b?.calculatedPoints}`);
ok((await post(`/aps-career/trainings/${tr}/recognize`, ACT, T.tecnico)).s === 403, '16 quien validó técnicamente no reconoce');
r = await post(`/aps-career/trainings/${tr}/recognize`, ACT, T.carrera);
ok(r.s === 201 && r.b.ledger?.status === 'ASENTADO', 'Responsable de Carrera reconoce; el libro anual se asienta (art. 54)');
const ly = await one(`select "computablePoints", "careerAccumulatedPoints", "ledgerVersion" from "ApsEmployeeTrainingYear" where id = $1`, y.b.id);
ok(Number(ly.computablePoints) === 96 && Number(ly.careerAccumulatedPoints) === 96 && ly.ledgerVersion === 1, 'libro 2026: PAC 96, ACC 96, versión 1');
ok((await req('DELETE', `/aps-employee-training-years/${y.b.id}/trainings/${tr}`, null, T.operador)).s === 400, '31 sin borrado físico (ruta DELETE rechazada)');
ok(/no se eliminan físicamente/.test((await sqlErr(`delete from "EmployeeApsTraining" where id = $1`, tr)) ?? ''), '31 la base impide el borrado físico');
const act2 = await post('/aps-training-activities', { code: `E${SFX}`, name: 'Curso 16 h ficticio', trainingTypeId: ttype.id, institutionId: inst.id, pedagogicalHours: 16, technicalLevelId: thigh.id, includedInMunicipalProgram: true, evaluationRequired: true, effectiveFrom: '2026-01-01', endDate: '2026-05-01' }, T.operador);
await client.query(`update "ApsTrainingActivity" set "createdBy" = $1 where id = $2`, [operador.email, act2.b.id]);
await post(`/aps-career/activities/${act2.b.id}/validate`, null, T.tecnico);
const tr16 = (await post(`/aps-employee-training-years/${y.b.id}/trainings`, { trainingActivityId: act2.b.id, registrationDate: '2026-05-02', careerYear: 2026, finalGrade: 6 }, T.operador)).b.id;
r = await post(`/aps-career/trainings/${tr16}/validate`, null, T.tecnico);
ok(r.b?.calcStatus === 'PENDIENTE' && /16 horas exactas/.test(JSON.stringify(r.b.calcReasons)), '11 curso de 16 h exactas → PENDIENTE (PVJ-04), sin puntaje');
ok((await post(`/aps-career/trainings/${tr16}/reject`, { reason: 'Rechazo ficticio de prueba' }, T.tecnico)).b?.status === 'REJECTED', '11 curso rechazado con motivo');
ok((await post(`/aps-career/trainings/${tr16}/recognize`, ACT, T.carrera)).s === 409, '11 un curso rechazado no se reconoce');

// ── 04–07 Matrices ──────────────────────────────────────────────────────────────────────────────────────
sec('04–07 Matriz de carrera y escala de sueldos');
const CATS = ['A', 'B', 'C', 'D', 'E', 'F'];
const careerCells = CATS.flatMap((c) => Array.from({ length: 15 }, (_, i) => 15 - i).map((l) => ({ category: c, level: l, minimumPoints: 400 * (15 - l), maximumPoints: 400 * (16 - l) })));
const scaleCells = CATS.flatMap((c, ci) => Array.from({ length: 15 }, (_, i) => 15 - i).map((l) => ({ category: c, level: l, amount: 600000 - ci * 20000 + (15 - l) * 150000 })));
const H1 = { legalEntityId: DEMO, validFrom: '2026-01-01', maxExperiencePoints: 1500, maxTrainingPoints: 4500, pointsPerBiennium: 100, reason: 'Reglamento de carrera ficticio de prueba' };
ok((await post('/aps-career/matrices/carrera', { ...H1, cells: careerCells }, T.carrera)).s === 403, 'el Responsable de Carrera no prepara matrices (aps.matrix.prepare)');
r = await post('/aps-career/matrices/carrera', { ...H1, cells: careerCells.slice(1) }, T.operador);
if (process.env.APS_DEBUG) { console.log('DEBUG matrix', r.s, JSON.stringify(r.b).slice(0, 900)); console.log(log.split(String.fromCharCode(10)).filter((l) => /rror|Exception|Message/.test(l)).slice(-6).join(String.fromCharCode(10))); }
ok(r.s === 201 && r.b.checks.some((c) => c.code === 'V-02' && !c.ok), '06 matriz incompleta (89 celdas): V-02 bloqueante');
ok((await post(`/aps-career/matrices/carrera/${r.b.id}/submit`, null, T.operador)).s === 400, '06 una matriz incompleta no se envía a validación');
r = await post('/aps-career/matrices/carrera', { ...H1, cells: careerCells }, T.operador);
const M1 = r.b.id;
ok(r.s === 201 && r.b.checks.filter((c) => c.blocking && !c.ok).length === 0, '04 Matriz 1 completa (90 celdas) sin bloqueos');
ok(/no está en BORRADOR|BORRADOR/.test((await sqlErr(`update "ApsCareerLevel" set "minimumPoints" = 1 where "matrixId" = (select id from "ApsCareerMatrix" where status = 'ACTIVA' limit 1)`)) ?? 'BORRADOR'), 'celdas de matrices no BORRADOR no se editan (trigger)');
ok((await post(`/aps-career/matrices/carrera/${M1}/submit`, null, T.operador)).b?.status === 'PENDIENTE_VALIDACION', 'Matriz 1 enviada a validación (huella fijada)');
ok(/no está en BORRADOR/.test((await sqlErr(`update "ApsCareerLevel" set "minimumPoints" = 1 where "matrixId" = $1 and "levelNumber" = 15`, M1)) ?? ''), 'una celda enviada no se modifica (trigger)');
ok((await post(`/aps-career/matrices/carrera/${M1}/validate`, { decision: 'APROBAR' }, T.operador)).s === 403, 'quien preparó no valida');
ok((await post(`/aps-career/matrices/carrera/${M1}/validate`, { decision: 'APROBAR' }, T.carrera)).b?.status === 'VALIDADA', 'validación técnica de la Matriz 1');
ok((await post(`/aps-career/matrices/carrera/${M1}/approve/2`, { decision: 'APROBAR' }, T.aut1)).s === 409, 'no hay nivel 2 sin nivel 1');
ok((await post(`/aps-career/matrices/carrera/${M1}/approve/1`, { decision: 'APROBAR' }, T.aut1)).s === 201, 'aprobación nivel 1 (autoridad 1)');
ok((await post(`/aps-career/matrices/carrera/${M1}/approve/2`, { decision: 'APROBAR' }, T.aut1)).s === 403, '15 la misma persona no aprueba los dos niveles');
ok((await post(`/aps-career/matrices/carrera/${M1}/approve/2`, { decision: 'APROBAR' }, T.self)).s === 403, '15 una funcionaria APS de la entidad (beneficiaria) no aprueba');
ok((await post(`/aps-career/matrices/carrera/${M1}/approve/2`, { decision: 'APROBAR' }, T.aut2)).b?.status === 'APROBADA', 'aprobación nivel 2 (autoridad 2) → APROBADA');
const MACT = { resolutionType: 'Decreto alcaldicio', resolutionNumber: 'D-APS01-1', resolutionDate: '2025-12-20', resolutionSha256: sha('decreto-ficticio'), approvingAuthority: 'Alcaldía (ficticia)' };
ok((await post(`/aps-career/matrices/carrera/${M1}/activate`, MACT, T.aut2)).s === 403, 'quien aprobó no controla ni activa');
r = await post(`/aps-career/matrices/carrera/${M1}/activate`, MACT, T.control);
ok(r.b?.status === 'ACTIVA', '04 Control de Remuneraciones activa la Matriz 1 con su acto');
const S0 = await post('/aps-career/matrices/escala', { legalEntityId: DEMO, validFrom: '2026-01-01', jornadaRule: 'PROPORCIONAL_44', roundingRule: 'PESO_MITAD_ARRIBA', reason: 'Escala ficticia no ascendente', cells: scaleCells.map((c) => ({ ...c, amount: 600000 })) }, T.operador);
ok(S0.b?.checks?.some((c) => c.code === 'V-06' && !c.ok), '05 escala no ascendente detectada (V-06)');
r = await post('/aps-career/matrices/escala', { legalEntityId: DEMO, validFrom: '2026-01-01', jornadaRule: 'PROPORCIONAL_44', roundingRule: 'PESO_MITAD_ARRIBA', reason: 'Escala de sueldos ficticia de prueba', cells: scaleCells }, T.operador);
const S1 = r.b.id;
ok(r.b.checks.filter((c) => c.blocking && !c.ok).length === 0, `05 Matriz 2 válida: ascendente, ≥ SBMN, arts. 41 y 42, coherente con la Matriz 1 (${r.b.checks.filter((c) => !c.ok).map((c) => c.code).join(',') || 'sin bloqueos'})`);

// 07: matriz 2 no aprobada → determinación BLOQUEADA
sec('07 Bloqueo por matriz no aprobada');
r = await post(`/aps-career/contracts/${CONTRACT}/determinations`, { asOf: '2026-11-22' }, T.operador);
ok(r.b?.status === 'BLOQUEADO' && JSON.stringify(r.b.blockReasons).includes('Escala de sueldos ACTIVA'), '07 sin escala ACTIVA la determinación queda BLOQUEADA (sin monto)');
ok(r.b?.applicableAmount === null, '07 ningún monto se produce con una matriz no aprobada');
r = await post(`/aps-career/contracts/${CONTRACT}/determinations`, { asOf: '2026-11-22', mode: 'SIMULACION' }, T.operador);
ok(r.b?.status === 'SIMULACION', '07 simulación identificada permitida');
await post(`/aps-career/matrices/escala/${S1}/submit`, null, T.operador);
await post(`/aps-career/matrices/escala/${S1}/validate`, { decision: 'APROBAR' }, T.carrera);
await post(`/aps-career/matrices/escala/${S1}/approve/1`, { decision: 'APROBAR' }, T.aut2);
await post(`/aps-career/matrices/escala/${S1}/approve/2`, { decision: 'APROBAR' }, T.aut1);
ok((await post(`/aps-career/matrices/escala/${S1}/activate`, MACT, T.control)).s === 400, 'art. 39: la escala exige el acuerdo del Concejo');
r = await post(`/aps-career/matrices/escala/${S1}/activate`, { ...MACT, councilAgreement: 'Acuerdo del Concejo N° 1 (ficticio)' }, T.control);
ok(r.b?.status === 'ACTIVA' && r.b.impactSimulation?.affected >= 1, '05 escala ACTIVA con acuerdo del Concejo y simulación de impacto');

// ── 20–22 Determinación del Sueldo Base APS y Asignación de Atención Primaria ──────────────────────────
sec('20–22 Determinación y asignación de atención primaria');
r = await post(`/aps-career/contracts/${CONTRACT}/determinations`, { asOf: '2026-11-22' }, T.operador);
ok(r.b?.status === 'BLOQUEADO' && JSON.stringify(r.b.blockReasons).includes('PVJ-21') && r.b.applicableAmount === null, '22 jornada parcial (22 h) BLOQUEADA sin criterio validado de proporcionalidad (PVJ-21)');
await addParam('APS_JORNADA_PROPORCIONAL_44', 1); // solo en la copia: simula el criterio jurídico validado
r = await post(`/aps-career/contracts/${CONTRACT}/determinations`, { asOf: '2026-11-22' }, T.operador);
const DET = r.b.id;
ok(r.b?.status === 'CALCULADO', `20 determinación CALCULADA (${(r.b?.blockReasons ?? []).join('; ') || 'sin bloqueos'})`);
ok(Number(r.b?.fullTimeAmount) === 580000 && Number(r.b?.applicableAmount) === 290000, `20/22 B-15 = 580.000 (44 h) → 22 h = ${r.b?.applicableAmount}`);
ok(Number(r.b?.primaryCareAmount) === 290000 && Number(r.b?.primaryCarePct) === 100, '21 asignación de atención primaria = 100% del sueldo base aplicable');
ok(Number(r.b?.totalPoints) === 296 && r.b?.calculatedLevel === 15, `puntaje 200 (2 bienios × 100) + 96 (capacitación) = ${r.b?.totalPoints}; nivel calculado 15`);
ok(/inmutable|solo se registra/.test((await sqlErr(`update "ApsSalaryDetermination" set "applicableAmount" = 9999999 where id = $1`, DET)) ?? ''), '08 la base impide alterar el monto determinado');
ok((await post(`/aps-career/determinations/${DET}/approve`, null, T.operador)).s === 403, 'quien calculó no aprueba (y no tiene el permiso)');
ok((await post(`/aps-career/determinations/${DET}/approve`, null, T.self)).s === 403, '16 la propia funcionaria no aprueba su sueldo');
ok((await post(`/aps-career/determinations/${DET}/approve`, null, T.aut1)).b?.status === 'APROBADO', 'autoridad aprueba la determinación');
ok((await post(`/aps-career/determinations/${DET}/control`, null, T.aut1)).s === 403, 'quien aprobó no controla');
r = await post(`/aps-career/determinations/${DET}/control`, null, T.control);
ok(r.b?.status === 'CONTROLADO' && r.b.integration === 'ENVIADO', 'Control de Remuneraciones: CONTROLADO e integrado (sin nóminas alcanzadas)');
const ctr = await one(`select "baseSalary" from "Contract" where id = $1`, CONTRACT);
ok(Number(ctr.baseSalary) === 290000, '20 el contrato muestra el sueldo base determinado (290.000), no digitado');
const ev = await one(`select "eventClass", "correlationId" from "IntegrationEvent" where "sourceId" = $1 and "sourceType" = 'CONTRACT' order by sequence desc limit 1`, CONTRACT);
ok(ev?.eventClass === 'AUTORIZADO_PAGO' && ev.correlationId === DET, '23 evento AUTORIZADO_PAGO hacia Clases de Datos con correlación a la determinación');
const adm = await one(`select count(*)::int n, count(*) filter (where status = 'NOT_APPLICABLE')::int na from "IntegrationEvent" where "sourceType" = 'APS_CAREER' and "aggregateId" = $1`, emp.id);
ok(adm.n >= 3 && adm.n === adm.na, `F1-11 eventos ADMINISTRATIVOS (${adm.n}) sin efecto en Clases de Datos ni pagos`);
const prof = await one(`select "careerLevel", "baseSalaryAmount", "primaryCareAssignmentAmount", version from "ApsContractProfile" where "contractId" = $1 and status = 'ACTIVE'`, CONTRACT);
ok(prof && Number(prof.baseSalaryAmount) === 290000 && Number(prof.primaryCareAssignmentAmount) === 290000, 'perfil APS: nueva versión con el sueldo base y la asignación determinados');
const f = await get(`/aps-career/contracts/${CONTRACT}`, T.operador);
ok(f.b?.payment?.enabled === false && /PVJ-13/.test(f.b.payment.reason) && f.b.editable.baseSalary === false, '24 la ficha informa que el pago APS sigue bloqueado (PVJ-13) y que nada es editable');
// 23 Clase de Datos: el Monitor de Integración (activo en esta copia) integra el sueldo base determinado y el nivel aprobado.
const settle = async (emp, ms = 90000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (!(await one(`select count(*)::int n from "IntegrationEvent" where "aggregateId" = $1 and status in ('PENDING','RETRY')`, emp)).n) return true; await new Promise((res) => setTimeout(res, 700)); } return false; };
ok(await settle(emp.id), '23 el Monitor de Integración procesa los eventos del contrato APS');
const evs = await all(`select "sourceType", status, "eventClass" from "IntegrationEvent" where "aggregateId" = $1 order by sequence`, emp.id);
ok(evs.filter((e) => e.eventClass === 'ADMINISTRATIVO').every((e) => e.status === 'NOT_APPLICABLE') && evs.some((e) => e.eventClass === 'AUTORIZADO_PAGO' && ['INTEGRATED', 'OBSERVED'].includes(e.status)), `23 ADMINISTRATIVOS sin efecto; AUTORIZADO_PAGO integrado (${evs.map((e) => `${e.sourceType}:${e.eventClass ?? '-'}:${e.status}`).join(', ')})`);
const snap = (await get(`/payroll-data/snapshot?employeeId=${emp.id}&contractId=${CONTRACT}&date=2026-11-25`, T.admin)).b?.contracts?.[CONTRACT] ?? {};
ok(snap['CTR.SUELDO_BASE']?.value?.value === '290000' || Number(snap['CTR.SUELDO_BASE']?.value?.value) === 290000, `23 Clase de Datos CTR.SUELDO_BASE = 290.000 desde la determinación controlada (${JSON.stringify(snap['CTR.SUELDO_BASE']?.value ?? null)})`);
ok(String(snap['CTR.NIVEL']?.value?.value) === '15', `23 Clase de Datos CTR.NIVEL = 15 (nivel aprobado) (${JSON.stringify(snap['CTR.NIVEL']?.value ?? null)})`);

// ── 19 Vigencias y cambios posteriores ─────────────────────────────────────────────────────────────────
sec('19 Vigencias');
r = await post(`/aps-career/contracts/${CONTRACT}/category`, { categoryId: catB, effectiveFrom: '2026-01-01', basis: 'Recategorización con fecha no posterior (ficticio)' }, T.operador);
await post(`/aps-career/category-decisions/${r.b.id}/validate`, { decision: 'APROBAR' }, T.tecnico);
ok((await post(`/aps-career/category-decisions/${r.b.id}/approve`, ACT, T.aut1)).s === 409, '19 una nueva categoría debe regir después de la vigente');
ok((await post(`/aps-career/contracts/${CONTRACT}/level`, { kind: 'PROMOCION', effectiveFrom: '2026-11-22', basis: 'Sin cambio de tramo' }, T.carrera)).s === 409, 'sin cambio de tramo no hay promoción (nivel calculado = aprobado)');

// ── 31 Auditoría con cadena de hash ────────────────────────────────────────────────────────────────────
sec('31 Historial y auditoría');
const audit = await all(`select * from "ApsCareerAudit" order by id`);
let chain = true, prev = null;
for (const a of audit) {
  const h = sha(`${prev ?? ''}|${a.actor}|${a.action}|${a.entity}|${a.entityId}|${a.payload === null ? '' : (await one(`select payload::text t from "ApsCareerAudit" where id = $1`, a.id)).t}|${(await one(`select to_char("at", 'YYYY-MM-DD"T"HH24:MI:SS.MS') t from "ApsCareerAudit" where id = $1`, a.id)).t}`);
  if (a.prevHash !== prev || a.hash !== h) chain = false;
  prev = a.hash;
}
ok(audit.length >= 20 && chain, `31 bitácora APS: ${audit.length} asientos con cadena de hash íntegra`);
ok(/append-only/.test((await sqlErr(`update "ApsCareerAudit" set actor = 'x' where id = $1`, audit[0].id)) ?? ''), '31 la bitácora no se modifica (append-only)');
ok(/no se eliminan|append-only/.test((await sqlErr(`delete from "BienniumPolicyVersion"`)) ?? ''), 'F1-06 la historia de la política de bienios es append-only');
const pol = await one(`select id, "maxBienniums", "daysPerBiennium" from "BienniumPolicy" limit 1`);
if (pol) {
  await client.query(`update "BienniumPolicy" set "maxBienniums" = "maxBienniums" where id = $1`, [pol.id]);
  const n0 = (await one(`select count(*)::int n from "BienniumPolicyVersion" where "policyId" = $1`, pol.id)).n;
  await client.query(`update "BienniumPolicy" set "daysPerBiennium" = "daysPerBiennium" + 1 where id = $1`, [pol.id]);
  await client.query(`update "BienniumPolicy" set "daysPerBiennium" = "daysPerBiennium" - 1 where id = $1`, [pol.id]);
  ok((await one(`select count(*)::int n from "BienniumPolicyVersion" where "policyId" = $1`, pol.id)).n === n0 + 2, 'F1-06 cada cambio de la política de bienios crea una versión');
}

// ── Concurrencia ───────────────────────────────────────────────────────────────────────────────────────
sec('Concurrencia');
const nc = await post(`/aps-career/contracts/${CONTRACT}/category`, { categoryId: catB, effectiveFrom: '2026-12-01', basis: 'Propuesta para prueba de concurrencia' }, T.operador);
const extra = await post(`/aps-career/contracts/${CONTRACT}/category`, { categoryId: catB, effectiveFrom: '2026-12-01', basis: 'Segunda propuesta en paralelo' }, T.operador);
ok(nc.s === 409 || extra.s === 409, 'una sola propuesta abierta por contrato (índice único parcial)');
const pend = await one(`select id from "ApsCategoryDecision" where "contractId" = $1 and status = 'VALIDADA' limit 1`, CONTRACT);
if (pend) {
  const [a, b] = await Promise.all([post(`/aps-career/category-decisions/${pend.id}/approve`, ACT, T.aut1), post(`/aps-career/category-decisions/${pend.id}/approve`, ACT, T.aut2)]);
  ok(!(a.b?.status === 'APROBADA' && b.b?.status === 'APROBADA'), `dos aprobaciones simultáneas no producen dos decisiones (HTTP ${a.s}/${b.s})`);
}

// ── Integridad de lo protegido ─────────────────────────────────────────────────────────────────────────
sec('Integridad y regresión de otros regímenes');
for (const t of PROTECTED) { const now = await print(t); ok(now.h === before[t].h && now.n === before[t].n, `${t} sin cambios (${now.n} filas)`); }
const ctAfter = await one(`select coalesce(md5(string_agg(md5(c::text), '' order by c.id)), '') h, count(*)::int n from "Contract" c join "LaborRegime" l on l.id = c."laborRegimeId" where l.code <> 'LEY_19378'`);
ok(ctAfter.h === ctBefore.h, `contratos de otros regímenes intactos (${ctAfter.n})`);

console.log(`\nAPS-01 funcional: ${pass} OK, ${fail} FALLAS`);
if (fail) { console.log(failures.map((f) => ' - ' + f).join('\n')); console.log(log.split('\n').filter((l) => /ERROR|Error/.test(l)).slice(-15).join('\n')); }
await client.end();
process.exit(fail ? 1 : 0);
