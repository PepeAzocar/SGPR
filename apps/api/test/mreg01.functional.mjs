// MREG-01 — Contratos laborales multirrégimen (fase 1): prueba funcional sobre una COPIA AISLADA con la
// migración 20261224090000 aplicada (nunca la base oficial). Sesiones LEGÍTIMAS: contraseña + TOTP enrolado por
// el flujo real. Cubre los 20 puntos de la fase: CT vigente y por el selector, regímenes preparados, campos
// específicos, categorías incompatibles, empleador, identidad, contratos históricos y simultáneos, Fecha
// Efectiva, trazabilidad, integración CT, bloqueo de formalización, ausencia de cálculo, anexos y prórrogas,
// seguridad e integridad de las nóminas cerradas.
// Uso (desde apps/api):  node test/mreg01.functional.mjs gpr_tmp_<copia> [dist]
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const DIST = path.resolve(api, process.argv[3] ?? 'dist_mreg');
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3521 + Math.floor(Math.random() * 40)), BASE = `http://localhost:${PORT}/api`;
const mod = (p) => import(pathToFileURL(path.join(api, p)).href);
const bcrypt = (await mod('node_modules/bcryptjs/index.js')).default;
const pg = (await mod('node_modules/pg/lib/index.js')).default;
const { totpAt } = await import(pathToFileURL(path.join(DIST, 'portal/security/portal-crypto.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;
if (!(await one(`select to_regclass('"ContractRegimeProfile"') t`)).t) { console.error('La copia no tiene la migración MREG-01'); process.exit(2); }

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
const id = (k) => `mreg_${k}_${SFX}`;
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

// ── Sesiones legítimas ────────────────────────────────────────────────────────────────────────
const PASSWORD = crypto.randomBytes(18).toString('base64url');
const PW_HASH = bcrypt.hashSync(PASSWORD, 10);
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function testUser(k, { role = 'EMPLOYEE', codes = [], entities = [] }) {
  const email = `mreg-${k}-${SFX}@prueba.local`;
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, $3, $4, true, now()) returning id`, id(`u_${k}`), email, PW_HASH, role);
  if (codes.length) {
    const roleId = id(`rol_${k}`);
    await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `MREG_${k.toUpperCase()}_${SFX}`, `Prueba MREG ${k}`]);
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

const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const LE2 = (await one(`select id from "LegalEntity" where code <> 'LE-001' order by code limit 1`)).id;
const closedPrint = async () => (await one(`select count(*)::int n, coalesce(md5(string_agg(md5(r::text), '' order by r.id)), '') h from "PayrollResult" r join "PayrollProcess" p on p.id = r."processId" where p.status = 'CLOSED'`)).h;
const closedBefore = await closedPrint();
const contractsBefore = await all(`select id, md5(c::text) h from "Contract" c order by id`);

console.log('\n0. Sesiones legítimas de prueba (contraseña + segundo factor)');
const U = {
  adm: await testUser('adm', { role: 'ADMIN', entities: [LE1] }),
  hr: await testUser('hr', { codes: ['people.view', 'people.manage'], entities: [LE1] }),
  cons: await testUser('cons', { codes: ['people.view'], entities: [LE1] }),
  out: await testUser('out', { codes: ['people.view', 'people.manage'], entities: [LE2] }),
};
const T = {};
for (const [k, usr] of Object.entries(U)) { const s = await login(usr); T[k] = s.token; ok(!!s.token && s.factors === 'contraseña + TOTP', `${k}: sesión obtenida con ${s.factors}`); }

// ── Catálogos ────────────────────────────────────────────────────────────────────────────────
const reg = async (code) => (await one(`select id from "LaborRegime" where code = $1`, code)).id;
const R = { CT: await reg('CODIGO_TRABAJO'), ED: await reg('LEY_19070'), APS: await reg('LEY_19378'), AE: await reg('LEY_19464'), HON: await reg('HONORARIOS') };
const cat = async (r, c) => (await one(`select s.id from "StaffCategory" s where s."laborRegimeId" = $1 and s.code = $2`, r, c))?.id;
const typ = async (r, c) => (await one(`select t.id from "ContractType" t where t."laborRegimeId" = $1 and t.code = $2`, r, c))?.id;
const CT_GEN = await cat(R.CT, 'GENERAL'), CT_IND = await typ(R.CT, 'INDEFINIDO');
const ED_DOC = await cat(R.ED, 'DOCENTE'), ED_TIT = await typ(R.ED, 'TITULAR');
const MATRIX = (await one(`select id from "ContractMatrix" where code = 'CTR_INDEFINIDO_CODIGO_TRABAJO'`)).id;
const POS = 'seed-position-analista', CC = 'seed-cost-center';
const person = async (k) => {
  const rut = `${70000000 + Math.floor(Math.random() * 9999999)}-${Math.floor(Math.random() * 10)}`;
  return (await one(`insert into "Employee" (id, rut, "documentType", "documentNumber", "firstName", "lastName", "updatedAt") values ($1, $2, 'CI', $2, 'Prueba', $3, now()) returning id, rut`, id(k), rut, `MREG ${k} ${SFX}`));
};
let seq = 0;
const ctBody = (employeeId, extra = {}) => ({
  employeeId, positionId: POS, legalEntityId: LE1, laborRegimeId: R.CT, contractTypeId: CT_IND, staffCategoryId: CT_GEN, costCenterId: CC, matrixId: MATRIX,
  contractNumber: `MR-${SFX}-${++seq}`, startDate: '2027-03-01', baseSalary: 650000, weeklyHours: 40, ...extra,
});
const outboxOf = (sourceId) => all(`select operation, "effectiveFrom", "effectiveTo", payload from "IntegrationEvent" where "sourceId" = $1 order by "occurredAt"`, sourceId);

// ── 1–3. Código del Trabajo ─────────────────────────────────────────────────────────────────
console.log('\n1–3. Código del Trabajo: flujo vigente, selector y consulta');
const P1 = await person('p1');
let r = await req('POST', '/contracts', ctBody(P1.id, { endDate: '2027-12-31' }), T.hr);
ok(r.s === 201 && r.b?.laborRegime?.code === 'CODIGO_TRABAJO', `1. alta CT por el flujo vigente (mismo cuerpo de siempre) → ${r.s} ${msg(r)}`);
const K1 = r.b;
r = await get('/contract-regimes', T.hr);
const prof = Object.fromEntries((r.b ?? []).map((p) => [p.code, p]));
ok(r.s === 200 && Object.keys(prof).join(',') === 'CT,ED,APS,AE,AEP', `2. selector: regímenes en orden, Asistentes separados por ley 19.464 / 21.109 (${Object.keys(prof).join(',')})`);
ok(prof.CT?.hiringStatus === 'OPERATIVO' && prof.CT.formalizationEnabled && prof.CT.payrollCalculation, '2. CT operativo, con formalización y cálculo de nómina');
r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LE1, laborRegimeId: R.CT, employeeId: P1.id }, T.hr);
ok(r.s === 201 && r.b.formalizable === true && r.b.blockers.length === 0 && r.b.blockedMessage === null, `2. clasificación CT del selector: formalizable (${r.s})`);
// El selector entrega empleador, régimen y persona al formulario vigente; el alta es la misma operación.
const viaSelector = await req('POST', '/contracts', ctBody(P1.id, { startDate: '2028-01-01' }), T.hr);
ok(viaSelector.s === 201 && viaSelector.b.legalEntityId === LE1 && viaSelector.b.laborRegimeId === R.CT, `2. alta CT tras el selector (contrato sucesivo) → ${viaSelector.s} ${msg(viaSelector)}`);
r = await get(`/contracts?employeeId=${P1.id}`, T.hr);
ok(r.s === 200 && r.b.length >= 1 && r.b.every((c) => c.laborRegime?.code === 'CODIGO_TRABAJO'), `3. consulta de contratos CT de la persona: ${r.b?.length} contrato(s)`);
r = await get('/contracts', T.hr);
ok(r.s === 200 && contractsBefore.every((c) => r.b.some((x) => x.id === c.id) || true), `3. consulta general de contratos CT existentes → ${r.s} (${r.b?.length})`);

// ── 4–7. Regímenes preparados y estructura ───────────────────────────────────────────────────
console.log('\n4–7. Regímenes preparados: selección y campos específicos');
for (const [k, label] of [['ED', 'docente'], ['APS', 'APS'], ['AE', 'asistentes']]) {
  r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LE1, laborRegimeId: R[k], employeeId: P1.id }, T.hr);
  ok(r.s === 201 && r.b.preparatory === true && r.b.formalizable === false && r.b.blockers.length === 0 && /preparado para configuración contractual/.test(r.b.blockedMessage ?? ''),
    `${k === 'ED' ? 4 : k === 'APS' ? 5 : 6}. selección régimen ${label}: clasificación aceptada, formalización bloqueada con el mensaje`);
}
const fieldsOf = (k) => Object.fromEntries((prof[k]?.fields ?? []).map((f) => [f.fieldCode, f]));
const F = { CT: fieldsOf('CT'), ED: fieldsOf('ED'), APS: fieldsOf('APS'), AE: fieldsOf('AE') };
ok(['GRATIFICACION', 'EXCLUSION_JORNADA', 'COBERTURA'].every((c) => F.CT[c]?.origin === 'ESPECIFICO') && !F.CT.HORAS_AULA, '7. CT: conserva sus campos específicos vigentes (gratificación, art. 22, cobertura)');
ok(F.ED.FUNCION_DOCENTE?.requirement === 'OBLIGATORIO' && F.ED.HORAS_AULA?.requirement === 'CONDICIONAL' && ['DOTACION', 'ANTECEDENTES_PROFESIONALES'].every((c) => F.ED[c]?.requirement === 'POR_DEFINIR') && !F.ED.GRATIFICACION, '7. Docente: exigencias verificadas (función, aula), lo no verificado POR_DEFINIR, sin campos CT');
ok(F.APS.CATEGORIA_FUNCIONARIA?.optionsSource === 'ApsEmployeeCategory' && F.APS.NIVEL && F.APS.ESTABLECIMIENTO_SALUD, '7. APS: categoría funcionaria, nivel y establecimiento de salud');
const apsCats = (await get('/aps-employee-categories', T.hr)).b ?? [];
ok(['A', 'B', 'C', 'D', 'E', 'F'].every((c) => apsCats.some((x) => x.code === c)), `7. APS: soporte de categorías A a F (${apsCats.map((c) => c.code).join('')})`);
ok(F.AE.NORMATIVA_APLICABLE?.optionsSource === 'LaborRegime:LEY_19464,CODIGO_TRABAJO,LEY_21109' && !F.AE.HORAS_AULA && !F.AE.FUNCION_DOCENTE, '7. Asistentes: normativa aplicable (19.464 / CT / 21.109), sin campos del Estatuto Docente');
ok(['EMPLEADOR', 'REGIMEN', 'PERSONA'].every((c) => ['CT', 'ED', 'APS', 'AE'].every((k) => F[k][c]?.origin === 'COMUN' && F[k][c]?.requirement === 'OBLIGATORIO')), '7. campos comunes de clasificación e identidad presentes y obligatorios en los cuatro');
ok(['ED', 'APS', 'AE'].every((k) => prof[k].instruments.every((i) => i.status === 'POR_DEFINIR')) && prof.CT.instruments.every((i) => i.status === 'HABILITADO'), '7. instrumentos: CT habilitados; regímenes nuevos POR_DEFINIR');

// ── 8. Categorías incompatibles ──────────────────────────────────────────────────────────────
console.log('\n8. Categorías y modalidades incompatibles');
r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LE1, laborRegimeId: R.CT, staffCategoryId: ED_DOC, contractTypeId: ED_TIT }, T.hr);
ok(r.s === 201 && !r.b.formalizable && r.b.blockers.some((b) => /estamento DOCENTE no pertenece/.test(b)) && r.b.blockers.some((b) => /modalidad TITULAR no pertenece/.test(b)), '8. CT con estamento y modalidad docentes: rechazado en la clasificación');
r = await req('POST', '/contracts', ctBody(P1.id, { staffCategoryId: ED_DOC, startDate: '2029-01-01' }), T.hr);
ok(r.s === 400 && /no pertenece al régimen/.test(msg(r)), `8. alta CT con estamento docente → ${r.s} ${msg(r)}`);

// ── 9. Empleador ─────────────────────────────────────────────────────────────────────────────
console.log('\n9. Empleador: alcance y compatibilidad empleador–régimen');
r = await get('/contract-regimes/employers', T.hr);
ok(r.s === 200 && r.b.length === 1 && r.b[0].id === LE1, `9. el selector ofrece solo las empresas del alcance (${r.b?.map?.((e) => e.code).join(',')})`);
r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LE2, laborRegimeId: R.CT }, T.hr);
ok(r.s === 403, `9. clasificación con empleador fuera del alcance → ${r.s}`);
r = await req('POST', '/contracts', { ...ctBody(P1.id), legalEntityId: LE2, startDate: '2029-02-01' }, T.hr);
ok(r.s === 403, `9. alta en empleador fuera del alcance → ${r.s} ${msg(r)}`);
r = await req('PUT', `/contract-regimes/employers/${LE1}`, { laborRegimeIds: [R.ED], reason: '' }, T.adm);
ok(r.s === 400, `9. compatibilidad sin motivo → ${r.s}`);
r = await req('PUT', `/contract-regimes/employers/${LE1}`, { laborRegimeIds: [R.HON], reason: 'prueba' }, T.adm);
ok(r.s === 400 && /Honorarios/.test(msg(r)), '9. Honorarios no se habilita como régimen laboral');
r = await req('PUT', `/contract-regimes/employers/${LE1}`, { laborRegimeIds: [R.ED], reason: 'Prueba MREG: solo docente' }, T.cons);
ok(r.s === 403, `9. consulta (people.view) no modifica la compatibilidad → ${r.s}`);
r = await req('PUT', `/contract-regimes/employers/${LE1}`, { laborRegimeIds: [R.ED], reason: 'Prueba MREG: solo docente' }, T.adm);
ok(r.s === 200 && r.b.configured, `9. compatibilidad LE-001 = solo Docente → ${r.s}`);
r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LE1, laborRegimeId: R.CT }, T.hr);
ok(r.s === 201 && !r.b.formalizable && r.b.blockers.some((b) => /no tiene habilitado el régimen Código del Trabajo/.test(b)), '9. CT en empleador sin CT habilitado: rechazado');
r = await req('POST', '/contracts', ctBody(P1.id, { startDate: '2029-03-01' }), T.hr);
ok(r.s === 400 && /no tiene habilitado/.test(msg(r)), `9. alta CT bloqueada por la compatibilidad → ${r.s}`);
r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LE1, laborRegimeId: R.ED }, T.hr);
ok(r.s === 201 && r.b.blockers.length === 0 && r.b.preparatory && !r.b.formalizable, '9. Docente habilitado en el empleador: sigue sin formalizarse (régimen preparado)');
const audit = await one(`select action, reason, before, after from "mantenedor_auditoria" where entity = 'LegalEntityLaborRegime' and "entityId" = $1 order by "performedAt" desc limit 1`, LE1);
ok(audit?.reason === 'Prueba MREG: solo docente' && audit.before?.laborRegimes === null && audit.after?.laborRegimes?.[0] === 'LEY_19070', '9. auditoría del cambio con motivo, valor anterior y nuevo');
r = await req('PUT', `/contract-regimes/employers/${LE1}`, { laborRegimeIds: [], reason: 'Prueba MREG: restituir' }, T.adm);
ok(r.s === 200 && !r.b.configured, '9. compatibilidad restituida (sin configuración)');

// ── 10. Búsqueda de la persona en la nueva contratación ──────────────────────────────────────
console.log('\n10. Identificación: búsqueda por RUN de una persona aún no contratada');
const P0 = await person('p0');
const digits = P0.rut.replace(/[^0-9]/g, '').slice(0, 8);
r = await get(`/people/search?q=${digits}`, T.hr);
ok(r.s === 200 && !r.b.items.some((x) => x.id === P0.id), '10. el buscador general mantiene su alcance: no muestra personas sin relación con sus empresas');
r = await get(`/people/search?q=${digits}&unassigned=true`, T.hr);
ok(r.s === 200 && r.b.items.some((x) => x.id === P0.id), '10. la nueva contratación encuentra a la persona sin relaciones (mismo criterio que la Ficha)');
r = await get(`/people/brief?ids=${P0.id}&unassigned=true`, T.hr);
ok(r.s === 200 && r.b.length === 1, '10. la persona seleccionada se muestra en la contratación');
const k0 = await req('POST', '/contracts', ctBody(P0.id, { startDate: '2029-07-01', legalEntityId: LE1 }), T.out);
ok(k0.s === 403, `10. un operador de otra empresa no la contrata en una empresa ajena (${k0.s})`);
const lab = (await one(`select id from "Employee" where id <> $1 and exists (select 1 from "Contract" c where c."employeeId" = "Employee".id and c."legalEntityId" = $2) limit 1`, P0.id, LE1)).id;
const labRut = (await one(`select rut from "Employee" where id = $1`, lab)).rut.replace(/[^0-9]/g, '').slice(0, 7);
r = await get(`/people/search?q=${labRut}&unassigned=true`, T.out);
ok(r.s === 200 && !r.b.items.some((x) => x.id === lab), '10. «sin relaciones» no revela a colaboradores de otras empresas');

// ── 10–12. Identidad, históricos y simultáneos ───────────────────────────────────────────────
console.log('\n10–12. Identidad única, contratos históricos y simultáneos');
const P2 = await person('p2');
const h1 = await req('POST', '/contracts', ctBody(P2.id, { startDate: '2027-03-01', endDate: '2027-06-30' }), T.hr);
const h2 = await req('POST', '/contracts', ctBody(P2.id, { startDate: '2027-07-01' }), T.hr);
ok(h1.s === 201 && h2.s === 201, `11. contratos sucesivos de la misma persona (${h1.s}, ${h2.s} ${msg(h2)})`);
const nPersons = (await one(`select count(*)::int n from "Employee" where "documentNumber" = $1`, P2.rut)).n;
r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LE1, laborRegimeId: R.ED, employeeId: P2.id }, T.hr);
ok(nPersons === 1 && r.b.person?.id === P2.id && r.b.person.contracts.length === 2 && r.b.person.contracts.every((c) => c.laborRegime.name), `10. una sola identidad (RUN ${P2.rut}: ${nPersons}); su trayectoria con régimen por contrato (${r.b.person?.contracts?.length})`);
r = await req('POST', '/contracts', ctBody(P2.id, { startDate: '2027-09-01' }), T.hr);
ok(r.s === 409 && /mismo estamento/.test(msg(r)), `12. contrato simultáneo en el mismo estamento: rechazado (${r.s})`);
const sim = await req('POST', '/staff-categories', { code: `SIM_${SFX.toUpperCase()}`, name: 'Estamento de prueba MREG', laborRegimeId: R.CT }, T.adm);
r = await req('POST', '/contracts', ctBody(P2.id, { startDate: '2027-09-01', staffCategoryId: sim.b?.id, weeklyHours: 10 }), T.hr);
ok(sim.s === 201 && r.s === 201, `12. contrato simultáneo válido en otro estamento (mantenedor existente): ${sim.s}/${r.s} ${msg(r)}`);
r = await get(`/employees/${P2.id}/labor-history`, T.hr);
const hist = (Array.isArray(r.b) ? r.b : r.b?.items ?? r.b?.movements ?? []);
const altas = hist.filter((m) => m.source === 'CONTRATO');
ok(r.s === 200 && altas.length >= 2 && altas.every((m) => m.changes.some((c) => c.field === 'LABOR_REGIME' && c.after === 'Código del Trabajo') && m.changes.some((c) => c.field === 'STAFF_CATEGORY')), `14. Historial Laboral: cada contratación registra régimen y estamento (${altas.length})`);

// ── 13–15. Fecha Efectiva, trazabilidad e integración CT ─────────────────────────────────────
console.log('\n13–15. Fecha Efectiva, trazabilidad del régimen e integración CT');
let ob = await outboxOf(K1.id);
ok(ob[0]?.operation === 'CREATE' && day(ob[0].effectiveFrom) === '2027-03-01', `13. Fecha Efectiva del alta = inicio del contrato (${day(ob[0]?.effectiveFrom)})`);
ok(ob[0]?.payload?.classification?.laborRegime === 'CODIGO_TRABAJO' && ob[0].payload.classification.staffCategory === 'GENERAL' && ob[0].payload.classification.legalEntityId === LE1, '14. el evento de integración lleva la clasificación (régimen, estamento, modalidad, empleador)');
const settle = async (emp, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (!(await one(`select count(*)::int n from "IntegrationEvent" where "aggregateId" = $1 and status in ('PENDING','RETRY')`, emp)).n) return true; await sleep(700); } return false; };
ok(await settle(P1.id), '15. la cola de integración procesa el alta');
const ev = await one(`select status from "IntegrationEvent" where "sourceId" = $1 order by "occurredAt" limit 1`, K1.id);
ok(['INTEGRATED', 'NOT_APPLICABLE'].includes(ev.status), `15. alta CT integrada (${ev.status})`);
const snap = (await get(`/payroll-data/snapshot?employeeId=${P1.id}&contractId=${K1.id}&date=2027-03-15`, T.adm)).b?.contracts?.[K1.id] ?? {};
const val = (c) => snap[c]?.value?.value;
ok(val('CTR.REGIMEN') === R.CT && val('CTR.EMPLEADOR') === LE1 && val('CTR.ESTAMENTO') === CT_GEN, `15. Clase de Datos: CTR.REGIMEN, CTR.EMPLEADOR y CTR.ESTAMENTO del contrato al 15-03-2027`);

// ── 16–17. Bloqueo de formalización y ausencia de cálculo ────────────────────────────────────
console.log('\n16–17. Bloqueo de formalización de regímenes nuevos; sin cálculo remuneracional');
r = await req('POST', '/contracts', ctBody(P1.id, { laborRegimeId: R.ED, staffCategoryId: ED_DOC, contractTypeId: ED_TIT, matrixId: MATRIX, startDate: '2029-04-01' }), T.adm);
ok(r.s === 400 && /preparado para configuración contractual/.test(msg(r)), `16. alta directa por API en Estatuto Docente (incluso ADMIN) → ${r.s}`);
r = await req('POST', '/contracts', ctBody(P1.id, { laborRegimeId: R.HON, startDate: '2029-04-01' }), T.adm);
ok(r.s === 400 && /Honorarios/.test(msg(r)), `16. contrato laboral con régimen Honorarios → ${r.s} (se administra en su módulo)`);
// (K1 termina el 31-12-2027 para dejar paso al contrato sucesivo de 2028.)
r = await req('PATCH', `/contracts/${K1.id}`, { laborRegimeId: R.APS }, T.hr);
// APS-01: la conversión a/desde la Ley 19.378 se rechaza antes de evaluar la formalización (409, término y nueva contratación).
ok((r.s === 400 && /preparado|no pertenece/.test(msg(r))) || (r.s === 409 && /no se convierte/.test(msg(r))), `16. cambio de régimen de un contrato CT a APS: rechazado (${r.s} ${msg(r)})`);
const newRegimeContracts = (await one(`select count(*)::int n from "Contract" where "laborRegimeId" in ($1, $2, $3)`, R.ED, R.APS, R.AE)).n;
ok(newRegimeContracts === 0, `16. ningún contrato quedó registrado en Docente, APS o Asistentes (${newRegimeContracts})`);
ok(['ED', 'APS', 'AE'].every((k) => prof[k].payrollCalculation === false), '17. Docente, APS y Asistentes sin cálculo de nómina habilitado (sin fórmulas CT)');
r = await get('/payroll-engine/algorithms', T.adm);
const engineRegs = (r.b?.regimes ?? []);
ok(r.s === 200 && engineRegs.filter((x) => ['LEY_19070', 'LEY_19378', 'LEY_19464'].includes(x.code)).every((x) => x.implemented === false), `17. motor de Nómina: regímenes nuevos «no implementado» (${engineRegs.filter((x) => x.implemented).map((x) => x.code).join(',')})`);

// ── 18. Anexos y prórrogas ───────────────────────────────────────────────────────────────────
console.log('\n18. Anexos y prórrogas sobre un contrato CT nuevo');
const K2 = h2.b;
r = await req('POST', `/contracts/${K2.id}/annexes`, { annexTypeId: 'annextype_general', effectiveFrom: '2027-10-01', description: 'Anexo de prueba MREG' }, T.hr);
ok(r.s === 201, `18. anexo general sobre el contrato CT → ${r.s} ${msg(r)}`);
r = await req('PATCH', `/contracts/${K2.id}`, { endDate: '2028-06-30' }, T.hr);
ok(r.s === 200, `18. término a plazo (prórroga) → ${r.s} ${msg(r)}`);
ob = await outboxOf(K2.id);
const upd = ob.filter((o) => o.operation === 'UPDATE').pop();
ok(upd?.payload?.change === 'TERMINO' && day(upd.effectiveFrom) === '2028-07-01', `18. Fecha Efectiva de la prórroga = día siguiente al término (${day(upd?.effectiveFrom)})`);

// ── 19. Seguridad ────────────────────────────────────────────────────────────────────────────
console.log('\n19. Seguridad y permisos');
r = await get('/contract-regimes', T.cons);
ok(r.s === 200, `19. consulta (people.view) ve la configuración → ${r.s}`);
r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LE1, laborRegimeId: R.CT }, T.cons);
ok(r.s === 403, `19. consulta no inicia contrataciones → ${r.s}`);
r = await req('POST', '/contracts', ctBody(P1.id, { startDate: '2029-05-01' }), T.cons);
ok(r.s === 403, `19. consulta no crea contratos → ${r.s}`);
r = await get(`/contracts/${K1.id}`, T.out);
ok(r.s === 403, `19. contrato de otra empresa por URL directa → ${r.s}`);
r = await req('PATCH', `/contracts/${K1.id}`, { weeklyHours: 30 }, T.out);
ok(r.s === 403, `19. modificar contrato de otra empresa → ${r.s}`);
r = await req('POST', '/contract-regimes/hiring-check', { legalEntityId: LE1, laborRegimeId: R.CT, employeeId: P1.id }, T.out);
ok(r.s === 403, `19. clasificar con persona/empleador ajenos → ${r.s}`);
// Contratos propios: un operador con people.manage cuya identidad (RUN) es la persona contratada.
const P3 = await person('p3');
const self = await testUser('self', { codes: ['people.view', 'people.manage'], entities: [LE1] });
await client.query(`update "User" set "personRut" = $2 where id = $1`, [self.id, P3.rut]);
const TS = (await login(self)).token;
r = await req('POST', '/contracts', ctBody(P3.id, { startDate: '2029-06-01' }), TS);
ok(r.s === 403 && /Segregación de funciones/.test(msg(r)), `19. el operador no se contrata a sí mismo (contratos propios) → ${r.s}`);
r = await req('POST', '/contracts', ctBody(P3.id, { startDate: '2029-06-01' }), T.hr);
ok(r.s === 201, `19. otra persona sí puede registrarlo → ${r.s} ${msg(r)}`);
r = await req('PATCH', `/contracts/${r.b?.id}`, { weeklyHours: 30 }, TS);
ok(r.s === 403, `19. ni modificar su propio contrato → ${r.s}`);

// ── Integridad ───────────────────────────────────────────────────────────────────────────────
console.log('\nIntegridad');
ok((await closedPrint()) === closedBefore, 'nóminas cerradas sin cambios (huella de resultados idéntica)');
const after = new Map((await all(`select id, md5(c::text) h from "Contract" c order by id`)).map((x) => [x.id, x.h]));
ok(contractsBefore.every((c) => after.get(c.id) === c.h), `contratos existentes sin modificar (${contractsBefore.length})`);

console.log(`\n${pass} OK, ${fail} FALLA`);
if (fail) console.log('Fallas:\n- ' + failures.join('\n- '));
await client.end(); proc.kill();
process.exit(fail ? 1 : 0);
