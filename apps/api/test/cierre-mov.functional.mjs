// CIERRE ACC-FIX / MOV-01 — prueba funcional sobre una COPIA AISLADA (nunca la base oficial).
// Sesiones LEGÍTIMAS: usuarios de prueba con contraseña y segundo factor TOTP enrolado por el flujo real
// (/auth/login → /auth/mfa/enroll/start → /auth/mfa/enroll/confirm). No se firman tokens a mano.
// Cubre: PERM-HRS (antecedentes complementarios), PRORROGA-FE (escenarios A–E), dependencia de la cola,
// la retención de octubre y la integración de anexos (centro de costo, cargo/posición).
// Uso (desde apps/api):  node test/cierre-mov.functional.mjs gpr_tmp_<copia_nueva> [dist] [--solo-prorroga]
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const DIST = path.resolve(api, process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : 'dist_cierre');
const ONLY_PRORROGA = process.argv.includes('--solo-prorroga');
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3481 + Math.floor(Math.random() * 40)), BASE = `http://localhost:${PORT}/api`;
const mod = (p) => import(pathToFileURL(path.join(api, p)).href);
const bcrypt = (await mod('node_modules/bcryptjs/index.js')).default;
const pg = (await mod('node_modules/pg/lib/index.js')).default;
const { totpAt } = await import(pathToFileURL(path.join(DIST, 'portal/security/portal-crypto.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;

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
const id = (k) => `cie_${k}_${SFX}`;

// ── Sesiones legítimas: contraseña + enrolamiento TOTP por el flujo real ─────────────────────────
const PASSWORD = crypto.randomBytes(18).toString('base64url'); // solo en memoria de esta ejecución
const PW_HASH = bcrypt.hashSync(PASSWORD, 10);
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function testUser(k, { role = 'EMPLOYEE', codes = [], entities = [] }) {
  const email = `cierre-${k}-${SFX}@prueba.local`;
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, $3, $4, true, now()) returning id`, id(`u_${k}`), email, PW_HASH, role);
  if (codes.length) {
    const roleId = id(`rol_${k}`);
    await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `CIE_${k.toUpperCase()}_${SFX}`, `Prueba cierre ${k}`]);
    for (const c of codes) { const p = await perm(c); if (!p) throw new Error(`Permiso inexistente ${c}`); await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, p]); }
    await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  }
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return { id: user.id, email };
}
async function login(user) {
  const l = await req('POST', '/auth/login', { email: user.email, password: PASSWORD });
  if (l.b?.accessToken) return { token: l.b.accessToken, factors: 'contraseña' };
  if (!l.b?.mfaEnrollmentRequired && !l.b?.mfaRequired) throw new Error(`login ${user.email}: ${l.s} ${msg(l)}`);
  if (l.b.mfaRequired) throw new Error('cuenta ya enrolada');
  const st = await req('POST', '/auth/mfa/enroll/start', { mfaToken: l.b.mfaToken });
  const code = totpAt(st.b.secret, Math.floor(Date.now() / 30000)); // lo que mostraría la aplicación autenticadora
  const cf = await req('POST', '/auth/mfa/enroll/confirm', { mfaToken: l.b.mfaToken, code });
  if (!cf.b?.accessToken) throw new Error(`enrolamiento ${user.email}: ${cf.s} ${msg(cf)}`);
  return { token: cf.b.accessToken, factors: 'contraseña + TOTP' };
}

const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const LE2 = (await one(`select id from "LegalEntity" where code <> 'LE-001' order by code limit 1`)).id;
console.log('\n0. Sesiones legítimas de prueba (contraseña + segundo factor)');
const U = {
  adm: await testUser('adm', { role: 'ADMIN', entities: [LE1] }),
  hr: await testUser('hr', { codes: ['people.view', 'people.manage'], entities: [LE1] }),
  fam: await testUser('fam', { codes: ['people.view', 'people.manage', 'people.family.view', 'people.family.manage'], entities: [LE1] }),
  cons: await testUser('cons', { codes: ['people.view'], entities: [LE1] }),
  pay: await testUser('pay', { codes: ['payroll.view'], entities: [LE1] }),
  util: await testUser('util', { codes: ['utilities.manage', 'utilities.view'], entities: [LE1] }),
  out: await testUser('out', { codes: ['people.view', 'people.manage'], entities: [LE2] }),
};
const T = {};
for (const [k, usr] of Object.entries(U)) { const s = await login(usr); T[k] = s.token; ok(!!s.token && s.factors === 'contraseña + TOTP', `${k}: sesión obtenida con ${s.factors}`); }
const wrong = await req('POST', '/auth/login', { email: U.hr.email, password: PASSWORD + 'x' });
ok(wrong.s === 401, `contraseña incorrecta → 401 (${wrong.s})`);
const second = await req('POST', '/auth/login', { email: U.hr.email, password: PASSWORD });
ok(second.b?.mfaRequired === true && !second.b?.accessToken, 'segundo ingreso exige el código TOTP (sin token antes del segundo factor)');

// ── Utilidades de integración ─────────────────────────────────────────────────────────────────
const contracts = await all(`select c.* from "Contract" c where c."legalEntityId" = $1 order by c."startDate", c.id`, LE1);
const byNumber = (n) => contracts.find((c) => c.contractNumber === n);
const pendingOf = async (emp) => (await one(`select count(*)::int n from "IntegrationEvent" where "aggregateId" = $1 and status in ('PENDING','RETRY')`, emp)).n;
async function settle(emp, maxMs = 60000) { const t0 = Date.now(); while (Date.now() - t0 < maxMs) { if (!(await pendingOf(emp))) return true; await sleep(700); } return false; }
const lastEvent = async (sourceId) => one(`select id, status, classification, "statusReason", "effectiveFrom", "effectiveTo", payload, "impactFrom", "impactTo" from "IntegrationEvent" where "sourceId" = $1 order by "occurredAt" desc limit 1`, sourceId);
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const snapItem = async (emp, cid, date, code, tok = T.adm) => { const s = (await get(`/payroll-data/snapshot?employeeId=${emp}&contractId=${cid}&date=${date}`, tok)).b; return s?.contracts?.[cid]?.[code]?.value?.value ?? null; };
const resultsPrint = async () => (await one(`select count(*)::int n, coalesce(md5(string_agg(md5(r::text), '' order by r.id)), '') h from "PayrollResult" r join "PayrollProcess" p on p.id = r."processId" where p.status = 'CLOSED'`)).h;
const closedBefore = await resultsPrint();

// ── PRORROGA-FE ──────────────────────────────────────────────────────────────────────────────
console.log('\nPRÓRROGAS — Fecha Efectiva y período de impacto (octubre: calculado con ventana cerrada; noviembre: cerrado)');
const KA = byNumber('8888');
ok(!!KA && day(KA.endDate) === '9999-12-31', `contrato de prueba A/D: N° ${KA?.contractNumber}, indefinido desde ${day(KA?.startDate)}`);
ok(await settle(KA.employeeId), 'cola del colaborador A sin pendientes al inicio');
let r = await req('PATCH', `/contracts/${KA.id}`, { endDate: '2027-06-30' }, T.hr);
ok(r.s === 200, `A1. fijar término futuro (indefinido → 30-06-2027) → ${r.s} ${msg(r)}`);
await settle(KA.employeeId);
let ev = await lastEvent(KA.id);
ok(day(ev.effectiveFrom) === '2027-07-01' && ev.payload?.change === 'TERMINO' && ev.payload?.endDate?.before === '9999-12-31' && ev.payload?.endDate?.after === '2027-06-30', `A1. Fecha Efectiva del evento = 01-07-2027 (no el inicio ${day(KA.startDate)}); término anterior y nuevo en el evento`);
ok(ev.status === 'INTEGRATED' || ev.status === 'NOT_APPLICABLE', `A1. integrado sin retención por octubre (${ev.status}: ${ev.statusReason ?? ''})`);
r = await req('PATCH', `/contracts/${KA.id}`, { endDate: '2027-12-31' }, T.hr);
ok(r.s === 200, `A2. prórroga 30-06-2027 → 31-12-2027 → ${r.s}`);
await settle(KA.employeeId);
ev = await lastEvent(KA.id);
ok(day(ev.effectiveFrom) === '2027-07-01' && day(ev.effectiveTo) === '2027-12-31' && ['INTEGRATED', 'NOT_APPLICABLE'].includes(ev.status), `A2. prórroga futura: impacto 01-07-2027..31-12-2027, ${ev.status} (${ev.statusReason ?? ''})`);
ok(await snapItem(KA.employeeId, KA.id, '2026-10-15', 'CTR.FECHA_TERMINO') === '2027-12-31', 'A2. la Clase de Datos refleja el nuevo término');
const supersededEnd = await one(`select count(*)::int n from "PayrollDataRecord" r join "PayrollDataItem" i on i.id = r."dataItemId" where i.code = 'CTR.FECHA_TERMINO' and r."contractId" = $1 and r."supersededAt" is not null`, KA.id);
ok(supersededEnd.n >= 2, `A2. historial conservado: ${supersededEnd.n} versiones anteriores del término quedan como superadas (bitemporal)`);
if (ONLY_PRORROGA) { await client.end(); console.log(`\n${pass} correctas, ${fail} fallidas`); if (fail) console.log('Fallas:\n - ' + failures.join('\n - ')); process.exit(fail ? 1 : 0); }

r = await req('PATCH', `/contracts/${KA.id}`, { endDate: '2027-09-30' }, T.hr);
await settle(KA.employeeId);
ev = await lastEvent(KA.id);
ok(r.s === 200 && day(ev.effectiveFrom) === '2027-10-01' && day(ev.effectiveTo) === '2027-12-31' && ['INTEGRATED', 'NOT_APPLICABLE'].includes(ev.status), `D. término anticipado sin otro cambio (31-12-2027 → 30-09-2027): impacto 01-10..31-12-2027, ${ev.status}`);
ok(ev.payload?.fields?.length === 1 && ev.payload.fields[0] === 'endDate', `D. el evento registra solo el campo modificado (${JSON.stringify(ev.payload?.fields)})`);
ok(await snapItem(KA.employeeId, KA.id, '2026-10-15', 'CTR.SUELDO_BASE') === String(Number(KA.baseSalary)) || Number(await snapItem(KA.employeeId, KA.id, '2026-10-15', 'CTR.SUELDO_BASE')) === Number(KA.baseSalary), 'D. sin cambio de renta: el sueldo de octubre sigue igual');

const KB = byNumber('777');
ok(await settle(KB.employeeId), 'cola del colaborador B sin pendientes al inicio');
r = await req('PATCH', `/contracts/${KB.id}`, { endDate: '2026-10-20' }, T.hr);
await settle(KB.employeeId, 15000);
await sleep(3000);
ev = await lastEvent(KB.id);
ok(r.s === 200 && day(ev.effectiveFrom) === '2026-10-21' && ev.status === 'HELD' && /ventana/i.test(ev.statusReason ?? ''), `B. término dentro de octubre (indefinido → 20-10-2026) cambia días de octubre: RETENIDO por la ventana (${ev.status}: ${(ev.statusReason ?? '').slice(0, 90)})`);
const eventB = ev;

r = await req('PATCH', `/contracts/${byNumber('1201').id}`, { startDate: '2026-10-15' }, T.hr);
ok(r.s === 409 && /retroactivamente/.test(msg(r)), `C. rectificación retroactiva del inicio en un contrato alcanzado por nóminas → 409 (${msg(r).slice(0, 80)})`);
// C2: contrato de prueba aún no alcanzado (2028): la rectificación del inicio impacta solo entre ambos inicios.
const cat = id('cat');
await client.query(`insert into "StaffCategory" select (jsonb_populate_record(null::"StaffCategory", to_jsonb(s) || jsonb_build_object('id', $1::text, 'code', $2::text, 'name', 'Estamento de prueba cierre', 'createdAt', now(), 'updatedAt', now()))).* from "StaffCategory" s where s.id = $3`, [cat, `CIE${SFX}`.toUpperCase(), KA.staffCategoryId]);
const KC = id('kc');
await client.query(`insert into "Contract" select (jsonb_populate_record(null::"Contract", to_jsonb(c) || jsonb_build_object('id', $1::text, 'contractNumber', $2::text, 'sequenceNumber', 91, 'weeklyHours', 40, 'startDate', '2028-02-01'::timestamp, 'endDate', '2028-12-31'::timestamp, 'staffCategoryId', $4::text, 'replacesContractId', null, 'createdAt', now(), 'updatedAt', now()))).* from "Contract" c where c.id = $3`, [KC, `CIE-${SFX}`, KA.id, cat]);
r = await req('POST', '/integration/manual', { employeeIds: [KA.employeeId] }, T.adm);
await settle(KA.employeeId);
r = await req('PATCH', `/contracts/${KC}`, { startDate: '2028-01-15' }, T.hr);
await settle(KA.employeeId);
ev = await lastEvent(KC);
ok(r.s === 200 && ev?.payload?.change === 'INICIO' && day(ev?.effectiveFrom) === '2028-01-15' && day(ev?.effectiveTo) === '2028-01-31' && ['INTEGRATED', 'NOT_APPLICABLE'].includes(ev?.status), `C. rectificación del inicio (01-02-2028 → 15-01-2028) en un contrato no alcanzado: impacto 15-01..31-01-2028, ${ev?.status} (${r.s} ${msg(r)})`);

r = await req('PATCH', `/contracts/${byNumber('1201').id}`, { baseSalary: 3000000 }, T.hr);
ok(r.s === 409, `E. cambio de renta directo en un contrato alcanzado por nóminas → 409 (debe ir por evento o anexo con fecha)`);
const evt = async (code) => (await one(`select id from "EventType" where code = $1`, code)).id;
const rsn = async (ecode, rcode) => (await one(`select r.id from "EventReason" r join "EventType" t on t.id = r."eventTypeId" where t.code = $1 and r.code = $2`, ecode, rcode)).id;
const PAY = await evt('PAY_CHANGE'), R_REAJ = await rsn('PAY_CHANGE', 'REAJUSTE_INDIVIDUAL');
const salary = (emp, cid, date, from, to) => req('POST', '/employee-events', { employeeId: emp, contractId: cid, effectiveDate: date, eventTypeId: PAY, eventReasonId: R_REAJ, changes: [{ fieldCode: 'BASE_SALARY', oldValue: String(from), newValue: String(to) }] }, T.hr);
r = await salary(KA.employeeId, KA.id, '2026-10-10', Number(KA.baseSalary), Number(KA.baseSalary) + 100000);
await settle(KA.employeeId, 15000); await sleep(3000);
const evE = await one(`select status, "statusReason", "effectiveFrom" from "IntegrationEvent" where "sourceTable" = 'EmployeeEvent' and "aggregateId" = $1 order by "occurredAt" desc limit 1`, KA.employeeId);
ok(r.s === 201 && evE?.status === 'HELD' && /ventana/i.test(evE.statusReason ?? ''), `E. cambio de renta con Fecha Efectiva 10-10-2026 (efecto remuneracional real en octubre) → RETENIDO por la ventana (${evE?.status})`);

console.log('\nDEPENDENCIA EN LA COLA (secuencia por colaborador)');
r = await salary(KB.employeeId, KB.id, '2027-01-01', Number(KB.baseSalary), Number(KB.baseSalary) + 1);
await sleep(6000);
const behind = await one(`select status from "IntegrationEvent" where "sourceTable" = 'EmployeeEvent' and "aggregateId" = $1 order by "occurredAt" desc limit 1`, KB.employeeId);
ok(r.s === 201 && behind.status !== 'INTEGRATED', `un movimiento posterior del mismo colaborador (renta 01-01-2027) espera tras la retención de B (${behind.status}): el plan del agregado incluye el término ya registrado en el origen`);
ok((await one(`select status from "IntegrationEvent" where id = $1`, eventB.id)).status === 'HELD', 'la retención B no se libera sola ni se marca como integrada');
const otherEmp = byNumber('1201');
r = await salary(otherEmp.employeeId, otherEmp.id, '2027-01-01', Number(otherEmp.baseSalary), Number(otherEmp.baseSalary) + 1);
await settle(otherEmp.employeeId);
const indep = await one(`select status from "IntegrationEvent" where "sourceTable" = 'EmployeeEvent' and "aggregateId" = $1 order by "occurredAt" desc limit 1`, otherEmp.employeeId);
ok(['INTEGRATED', 'NOT_APPLICABLE'].includes(indep.status), `un movimiento de OTRO colaborador no queda bloqueado por la retención (${indep.status})`);

console.log('\nRETENCIÓN OFICIAL DE OCTUBRE (copiada desde gpr)');
const irma = byNumber('8749');
const heldIrma = await one(`select id, status, "statusReason" from "IntegrationEvent" where "aggregateId" = $1 and "sourceTable" = 'IntegrationManual' order by "occurredAt" desc limit 1`, irma.employeeId);
const recIrma = (await get(`/employees/${irma.employeeId}/reconciliation`, T.adm)).b;
const pendingItems = [...new Set((recIrma?.missingInPayroll ?? []).map((m) => `${m.itemCode} ${m.validFrom}${m.replaces ? ` (reemplaza ${m.replaces.value})` : ''}`))];
console.log(`  · evento ${heldIrma?.id}: ${heldIrma?.status} — ${heldIrma?.statusReason?.slice(0, 120)}`);
console.log(`  · diferencias que retiene: ${pendingItems.join('; ') || 'ninguna'}; obsoletos: ${(recIrma?.staleInPayroll ?? []).map((s) => s.itemCode).join(', ') || 'ninguno'}`);
ok(!!heldIrma, 'la reintegración manual del 04-11 está identificada y diagnosticada (ver diferencias)');

if (!ONLY_PRORROGA) {
  console.log('\nPERM-HRS — antecedentes complementarios');
  const E = KA.employeeId;
  r = await get(`/hr-supplemental-records/items`, T.cons);
  ok(r.s === 200 && !r.b.some((i) => i.code.startsWith('AFA.PAGO_')), `catálogo (people.view) → ${r.s}; sin AFA.PAGO_* (se originan en Asignación Familiar)`);
  r = await get(`/hr-supplemental-records?employeeId=${E}`, T.cons);
  ok(r.s === 200, `consulta con people.view → ${r.s}`);
  r = await get(`/hr-supplemental-records?employeeId=${E}`, T.pay);
  ok(r.s === 403, `consulta solo con payroll.view → ${r.s} (la consulta exige people.view)`);
  const dem = { employeeId: E, itemCode: 'DEM.TIPO', textValue: undefined, validFrom: '2027-01-01', instanceKey: `CIE-${SFX}` };
  const demType = await one(`select "allowedValues" from "PayrollDataItem" where code = 'DEM.TIPO'`);
  dem.textValue = demType?.allowedValues?.[0] ?? 'OTRO';
  r = await req('POST', '/hr-supplemental-records', dem, T.cons);
  ok(r.s === 403, `alta con solo people.view → ${r.s}`);
  r = await req('POST', '/hr-supplemental-records', dem, T.util);
  ok(r.s === 403, `alta con utilities.manage (sin people.manage) → ${r.s} (antes de la corrección: permitido)`);
  r = await req('POST', '/hr-supplemental-records', dem, T.out);
  ok(r.s === 403, `alta para un colaborador de otra empresa → ${r.s}`);
  r = await req('POST', '/hr-supplemental-records', dem, T.hr);
  ok(r.s === 201, `alta con people.manage → ${r.s} ${msg(r)}`);
  const recId = r.b?.id;
  const audA = await one(`select action, "performedBy", after::text from mantenedor_auditoria where "entityId" = $1 and action = 'ALTA'`, recId).catch(() => null);
  ok(!!audA && audA.performedBy === U.hr.email, `auditoría del alta (${audA?.action}, ${audA?.performedBy})`);
  const outEv = await one(`select "effectiveFrom", operation from "IntegrationEvent" where "sourceId" = $1 order by "occurredAt" limit 1`, recId);
  ok(day(outEv?.effectiveFrom) === '2027-01-01' && outEv.operation === 'CREATE', `evento de integración con Fecha Efectiva ${day(outEv?.effectiveFrom)}`);
  r = await get(`/hr-supplemental-records?employeeId=${E}`, T.out);
  ok(r.s === 403, `consulta de un colaborador de otra empresa → ${r.s}`);
  r = await req('POST', `/hr-supplemental-records/${recId}/terminate`, { validTo: '2027-03-31', reason: 'Término de prueba' }, T.out);
  ok(r.s === 403, `término de un registro ajeno (otra empresa) por ruta directa → ${r.s}`);
  r = await req('POST', `/hr-supplemental-records/${recId}/terminate`, { validTo: '2027-03-31', reason: 'Término de prueba' }, T.cons);
  ok(r.s === 403, `término con solo people.view → ${r.s}`);
  r = await req('POST', `/hr-supplemental-records/${recId}/terminate`, { validTo: '2027-03-31', reason: 'Término de prueba' }, T.hr);
  const audT = await one(`select action, reason from mantenedor_auditoria where "entityId" = $1 and action = 'TERMINO'`, recId);
  ok(r.s === 201 && audT?.reason === 'Término de prueba', `término con Fecha Efectiva (people.manage) → ${r.s}; auditoría con motivo`);
  r = await req('POST', `/hr-supplemental-records/${recId}/cancel`, { reason: 'Anulación de prueba' }, T.hr);
  const audC = await one(`select action, reason from mantenedor_auditoria where "entityId" = $1 and action = 'ANULACION'`, recId);
  ok(r.s === 201 && audC?.reason === 'Anulación de prueba', `anulación (people.manage) → ${r.s}; auditoría con motivo`);
  r = await req('POST', '/hr-supplemental-records', { employeeId: E, itemCode: 'AFA.PAGO_MES', numericValue: 50000, validFrom: '2027-01-01' }, T.adm);
  ok(r.s === 400 && /Asignación Familiar/.test(msg(r)), `AFA.PAGO_MES por la ruta directa (incluso ADMIN) → ${r.s}: no se elude la aprobación de Asignación Familiar`);
  r = await req('POST', '/hr-supplemental-records', { employeeId: E, itemCode: 'AFA.CARGAS', numericValue: 1, validFrom: '2027-01-01' }, T.hr);
  ok(r.s === 403, `cargas familiares (AFA.CARGAS) sin permiso de Grupo Familiar → ${r.s}`);
  r = await req('POST', '/hr-supplemental-records', { employeeId: E, itemCode: 'AFA.CARGAS', numericValue: 1, validFrom: '2027-01-01' }, T.fam);
  ok(r.s === 201, `cargas familiares con people.family.manage → ${r.s} ${msg(r)}`);
  r = await get(`/hr-supplemental-records?employeeId=${E}`, T.hr);
  ok(r.s === 200 && !r.b.some((x) => x.dataItem.dataClass.code === 'AFA'), 'sin permiso de Grupo Familiar no se entregan antecedentes de cargas familiares');
  r = await get(`/hr-supplemental-records?employeeId=${E}`, T.fam);
  ok(r.s === 200 && r.b.some((x) => x.dataItem.dataClass.code === 'AFA'), 'con permiso de Grupo Familiar sí se entregan');

  console.log('\nANEXOS — centro de costo, cargo y posición');
  const K = byNumber('1201');
  const ccNew = (await one(`select id from "CostCenter" where id <> $1 and code = 'CC-1000'`, K.costCenterId))?.id;
  const posNew = (await one(`select p.id, p."departmentId" from "Position" p where p.id <> $1 and p."departmentId" is not null order by p.code limit 1`, K.positionId));
  r = await req('POST', `/contracts/${K.id}/annexes`, { annexTypeId: 'annextype_general', effectiveFrom: '2027-02-01', costCenterId: ccNew, eventReasonId: (await one(`select id from "EventReason" where code = 'TRASLADO' limit 1`)).id, description: 'Traslado de prueba (cierre)' }, T.hr);
  ok(r.s === 201, `anexo de traslado registrado por la API existente → ${r.s} ${msg(r)}`);
  const annexId = r.b?.id;
  await settle(K.employeeId);
  const ccAfter = await snapItem(K.employeeId, K.id, '2027-02-15', 'CTR.CENTRO_COSTO');
  ok(ccAfter === K.costCenterId, `HALLAZGO: el anexo no imputa el centro de costo a la Clase de Datos (sigue ${ccAfter === K.costCenterId ? 'el del contrato' : ccAfter}): la captura de valores imputables no existe`);
  // Configuración de la versión del motivo con el SERVICIO EXISTENTE (no publicado en la API), sobre la copia.
  process.env.DATABASE_URL = u.toString();
  const { PrismaService } = await import(pathToFileURL(path.join(DIST, 'prisma/prisma.service.js')).href);
  const { EventReasonConfigService } = await import(pathToFileURL(path.join(DIST, 'event-reason-config/event-reason-config.service.js')).href);
  const prisma = new PrismaService(); await prisma.$connect?.();
  const cfg = new EventReasonConfigService(prisma);
  const field = (code, label, target, source) => ({ code, label, dataType: 'ENTITY_REFERENCE', sortOrder: 1, visible: true, required: true, editable: true, showPrevious: true, captureNew: true, dataSource: source, impactsContract: true, imputationTarget: target, documentVariable: code.toLowerCase() });
  const versionFor = async (reasonCode, fields) => {
    const reason = await one(`select id from "EventReason" where code = $1 limit 1`, reasonCode);
    const v = await cfg.createVersion(reason.id, { effectiveFrom: '2026-01-01', notes: 'Configuración de prueba (cierre MOV-01)' }, U.adm.email);
    const withFields = await cfg.replaceFields(v.id, fields, U.adm.email);
    return { reasonId: reason.id, version: withFields ?? v };
  };
  let vT, vP;
  try {
    vT = await versionFor('TRASLADO', [field('CENTRO_COSTO', 'Centro de costo', 'CONTRACT_COST_CENTER', 'COST_CENTER')]);
    vP = await versionFor('PROMOCION', [field('POSICION', 'Posición (define cargo y área)', 'CONTRACT_POSITION', 'POSITION')]);
    ok(true, 'versiones de motivo TRASLADO (centro de costo) y PROMOCION (posición/cargo) configuradas con las reglas existentes');
  } catch (e) { ok(false, `configuración de versiones de motivo: ${e.message}`); }
  if (vT && vP) {
    const fieldOf = async (versionId) => one(`select id, code, "dataType", "documentVariable", "imputationTarget" from "EventReasonField" where "versionId" = $1`, versionId);
    const fT = await fieldOf((await one(`select id from "EventReasonVersion" where "eventReasonId" = $1 order by "versionNumber" desc limit 1`, vT.reasonId)).id);
    const fP = await fieldOf((await one(`select id from "EventReasonVersion" where "eventReasonId" = $1 order by "versionNumber" desc limit 1`, vP.reasonId)).id);
    const ins = (f, versionTable, annex, prevRef, newRef, from) => client.query(`insert into "AgreementEventValue" (id, "contractId", "contractAnnexId", "versionId", "fieldId", "fieldCode", "dataType", "documentVariable", "imputationTarget", "previousValue", "previousReferenceId", "newValue", "newReferenceId", "effectiveFrom", "createdBy") select $1, $2::text, $3, "versionId", id, code, "dataType", "documentVariable", "imputationTarget", $4, $4, $5, $5, $6::timestamp, 'prueba-cierre' from "EventReasonField" where id = $7`, [id(`v_${f.code}`), null, annex, prevRef, newRef, from, f.id]);
    await ins(fT, null, annexId, K.costCenterId, ccNew, '2027-02-01');
    // MREG-05: la captura del valor ya existe: la nueva posición se registra por la API (antes se insertaba a mano).
    const annexP = await req('POST', `/contracts/${K.id}/annexes`, { annexTypeId: 'annextype_general', effectiveFrom: '2027-03-01', eventReasonId: vP.reasonId, values: { [fP.code]: posNew.id }, description: 'Promoción de prueba (cierre)' }, T.hr);
    ok(annexP.s === 201 && annexP.b?.eventValues?.some((x) => x.imputationTarget === 'CONTRACT_POSITION'), `anexo de promoción registrado con la nueva posición capturada → ${annexP.s} ${msg(annexP)}`);
    await req('POST', '/integration/manual', { employeeIds: [K.employeeId] }, T.adm);
    ok(await settle(K.employeeId), 'reintegración del colaborador procesada');
    const at = async (d, code) => snapItem(K.employeeId, K.id, d, code);
    ok(await at('2027-01-31', 'CTR.CENTRO_COSTO') === K.costCenterId && await at('2027-02-01', 'CTR.CENTRO_COSTO') === ccNew, 'centro de costo: el anterior hasta 31-01-2027 y el nuevo desde la Fecha Efectiva 01-02-2027');
    ok(await at('2027-02-28', 'CTR.POSICION') === K.positionId && await at('2027-03-01', 'CTR.POSICION') === posNew.id, 'posición (y con ella el cargo): la anterior hasta 28-02-2027 y la nueva desde 01-03-2027');
    ok(await at('2027-03-01', 'CTR.AREA') === posNew.departmentId, 'el área sigue al departamento de la nueva posición desde 01-03-2027');
    const prov = await one(`select r."sourceTable", r."sourceEventType" from "PayrollDataRecord" r join "PayrollDataItem" i on i.id = r."dataItemId" where i.code = 'CTR.CENTRO_COSTO' and r."contractId" = $1 and r."supersededAt" is null and r."validFrom" = '2027-02-01'`, K.id);
    ok(prov?.sourceTable === 'AgreementEventValue' && prov?.sourceEventType === 'ContractAnnex', `trazabilidad: el tramo nuevo proviene del anexo (${prov?.sourceTable}/${prov?.sourceEventType})`);
    const h = (await get(`/employees/${K.employeeId}/labor-history`, T.hr)).b;
    ok(h.movements.some((m) => m.source === 'ANEXO' || /anexo/i.test(m.sourceLabel ?? '')), 'el Historial Laboral muestra los anexos como movimientos');
  }
  await prisma.$disconnect?.();
}

console.log('\nINTEGRIDAD');
ok(await resultsPrint() === closedBefore, 'los resultados de las nóminas cerradas no cambiaron');
await client.end();
console.log(`\n${pass} correctas, ${fail} fallidas`);
if (fail) { console.log('Fallas:\n - ' + failures.join('\n - ')); process.exit(1); }
process.exit(0);
