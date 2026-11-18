// MOV-01 — Movimientos laborales, Fecha Efectiva, historial e integración con Nómina, sobre una COPIA
// AISLADA (nunca la base oficial). Usa la API real (compilada en dist_mov) con el PROCESADOR DE
// INTEGRACIÓN ENCENDIDO: los movimientos viajan por el outbox, el monitor los integra en la Clase de
// Datos y se verifica el CONTENIDO integrado (lo que lee el motor) a distintas fechas y cortes.
// Uso (desde apps/api):  node test/movimientos.functional.mjs gpr_tmp_<copia_nueva>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const DIST = process.env.MOV_DIST || 'dist_mov';
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3401 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;

const proc = spawn(process.execPath, [`${DIST}/main.js`], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999', HONORARIOS_PAGOS_HABILITADOS: 'false',
  INTEGRATION_PROCESSOR: 'on', INTEGRATION_POLL_MS: '2500', INTEGRATION_HOLD_RECHECK_MS: '2500', INTEGRATION_RETRY_BASE_MS: '1000', INTEGRATION_EXCEPTION_RECHECK_MS: '600000',
} });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
const stop = () => { try { proc.kill(); } catch { /* */ } };
process.on('exit', stop);
let up = false;
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); up = true; break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
if (!up) { console.log(log.slice(-3000)); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tok = (x) => jwt.sign({ sub: x.id, email: x.email, role: x.role ?? 'EMPLOYEE', amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '2h' });
async function req(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  let b = null; const t = await r.text(); try { b = JSON.parse(t); } catch { b = t; }
  return { s: r.status, b };
}
const get = (p, t) => req('GET', p, null, t);
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const msg = (r) => (Array.isArray(r.b?.message) ? r.b.message.join('; ') : r.b?.message ?? '');
const SFX = crypto.randomBytes(3).toString('hex');
const id = (k) => `mov_${k}_${SFX}`;

// ── Preparación ──────────────────────────────────────────────────────────────────────────────
const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const LE2 = (await one(`select id from "LegalEntity" where code <> 'LE-001' order by code limit 1`)).id;
const linked = (await all(`select "employeeId" from "User" where "employeeId" is not null`)).map((r) => r.employeeId);
const C = await one(`select c.* from "Contract" c where c."legalEntityId" = $1 and c."employeeId" <> all($2::text[]) and (select count(*) from "Contract" x where x."employeeId" = c."employeeId") = 1 order by c."startDate", c.id limit 1`, LE1, linked);
const E = C.employeeId;
const E2c = await one(`select c.* from "Contract" c where c."legalEntityId" = $1 and c."employeeId" <> $2 and c."employeeId" <> all($3::text[]) order by c.id limit 1`, LE1, E, linked);
const BOTH = (await one(`select "employeeId" from hon_contrato limit 1`))?.employeeId ?? null;
const evt = async (code) => (await one(`select id from "EventType" where code = $1`, code)).id;
const rsn = async (ecode, rcode) => (await one(`select r.id from "EventReason" r join "EventType" t on t.id = r."eventTypeId" where t.code = $1 and r.code = $2`, ecode, rcode)).id;
const PAY = await evt('PAY_CHANGE'), HOURS = await evt('HOURS_CHANGE');
const R_REAJ = await rsn('PAY_CHANGE', 'REAJUSTE_INDIVIDUAL'), R_CORR = await rsn('PAY_CHANGE', 'CORRECCION_ADMINISTRATIVA'), R_RED = await rsn('HOURS_CHANGE', 'REDUCCION_DE_HORAS');
const R_OTHER_TYPE = await rsn('HOURS_CHANGE', 'AUMENTO_DE_HORAS');
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function profile(k, codes, entities, role = 'EMPLOYEE') {
  const roleId = id(`rol_${k}`);
  await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `MOV_${k.toUpperCase()}_${SFX}`, `Prueba MOV ${k}`]);
  for (const c of codes) { const p = await perm(c); if (!p) throw new Error(`Permiso inexistente ${c}`); await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, p]); }
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', $3, true, now()) returning id, email, role`, id(`u_${k}`), `mov-${k}-${SFX}@prueba.local`, role);
  await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return tok(user);
}
const T_ADM = await profile('adm', ['people.view', 'people.manage', 'payroll.scope.global', 'people.union.view', 'people.union.manage'], [], 'ADMIN');
const T_RRHH = await profile('rrhh', ['people.view', 'people.manage'], [LE1]);
const T_CONS = await profile('cons', ['people.view'], [LE1]);
const T_OTHER = await profile('otro', ['people.view', 'people.manage'], [LE2]);

const finalOf = async (emp) => all(`select id, "sourceTable", status, classification, "statusReason" from "IntegrationEvent" where "aggregateId" = $1 and status not in ('INTEGRATED','NOT_APPLICABLE','OBSERVED')`, emp);
async function settle(emp, maxMs = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const n = (await one(`select count(*)::int n from "IntegrationEvent" where "aggregateId" = $1 and status in ('PENDING','RETRY')`, emp)).n;
    if (!n) return true;
    await sleep(800);
  }
  return false;
}
const snap = async (date, asOf) => (await get(`/payroll-data/snapshot?employeeId=${E}&contractId=${C.id}&date=${date}${asOf ? `&asOf=${encodeURIComponent(asOf)}` : ''}`, T_ADM)).b;
const sal = async (date, asOf) => { const s = await snap(date, asOf); const v = s?.contracts?.[C.id]?.['CTR.SUELDO_BASE']?.value?.value; return v === undefined ? null : Number(v); };
const hrs = async (date) => { const s = await snap(date); const v = s?.contracts?.[C.id]?.['CTR.JORNADA_SEMANAL']?.value?.value; return v === undefined ? null : Number(v); };
const INST = `CONVENIO-${SFX}`;
const empItem = async (date, code) => { const s = await snap(date); const v = (s?.employee?.[code] ?? s?.employeeInstances?.[INST]?.[code])?.value?.value; return v === undefined ? null : Number(v); };
const event = (effectiveDate, typeId, reasonId, changes, extra = {}) => req('POST', '/employee-events', { employeeId: E, effectiveDate, eventTypeId: typeId, eventReasonId: reasonId, changes, ...extra }, T_RRHH);
const hist = async (q = '', t = T_RRHH) => get(`/employees/${E}/labor-history${q}`, t);
const mvOf = (h, sourceId) => h.b.movements.find((m) => m.sourceId === sourceId);
const closedProcess = await one(`select p.id from "PayrollProcess" p join "PayrollPeriod" pp on pp.id = p."payrollPeriodId" where p.status = 'CLOSED' and p.type = 'REGULAR' and p."legalEntityId" = $1 order by pp.year desc, pp.month desc limit 1`, LE1);
const closedPeriod = closedProcess ? await one(`select pp.year, pp.month from "PayrollProcess" p join "PayrollPeriod" pp on pp.id = p."payrollPeriodId" where p.id = $1`, closedProcess.id) : null;
const resultsPrint = async () => (await one(`select count(*)::int n, coalesce(md5(string_agg(md5(r::text), '' order by r.id)), '') h from "PayrollResult" r where r."processId" = $1`, closedProcess?.id ?? '-')).h;
const resultsBefore = await resultsPrint();
const batchesBefore = (await one(`select count(*)::int n from banco_lote`)).n;
const base0 = Number(C.baseSalary), hours0 = Number(C.weeklyHours);
const midDay = closedPeriod ? `${closedPeriod.year}-${String(closedPeriod.month).padStart(2, '0')}-10` : '2026-11-10';
const prevDay = midDay.replace(/-10$/, '-09');
console.log(`Colaborador ${E} · contrato ${C.id} · sueldo ${base0} · jornada ${hours0} · período cerrado ${closedPeriod ? `${closedPeriod.year}-${closedPeriod.month}` : 'ninguno'}`);
ok(await settle(E), 'cola del colaborador sin pendientes al inicio');

console.log('\n1. Contratación inicial');
let h = await hist();
const hire = mvOf(h, C.id);
ok(h.s === 200 && hire?.source === 'CONTRATO' && hire.effectiveFrom === C.startDate.toISOString().slice(0, 10), `el contrato aparece como movimiento de ingreso con su Fecha Efectiva (${hire?.effectiveFrom})`);
ok(await sal(C.startDate.toISOString().slice(0, 10)) === base0, 'la Clase de Datos tiene el sueldo base desde el inicio del contrato');

console.log('\n33. Relación Evento ↔ Motivo');
let r = await event('2026-12-01', PAY, R_OTHER_TYPE, [{ fieldCode: 'BASE_SALARY', oldValue: String(base0), newValue: String(base0 + 1) }]);
ok(r.s === 400 && /no corresponde/.test(msg(r)), `motivo de otro evento → ${r.s}`);
const futureReason = await one(`insert into "EventReason" (id, code, name, "eventTypeId", "effectiveFrom", "updatedAt") values ($1, $2, 'Motivo futuro de prueba', $3, '2027-06-01', now()) returning id`, id('rfut'), `FUT_${SFX}`, PAY);
r = await event('2026-12-01', PAY, futureReason.id, [{ fieldCode: 'BASE_SALARY', oldValue: String(base0), newValue: String(base0 + 1) }]);
ok(r.s === 400 && /no está vigente al 01-12-2026/.test(msg(r)), `motivo no vigente a la Fecha Efectiva → ${r.s} ${msg(r)}`);
await client.query(`update "EventReason" set "isActive" = false where id = $1`, [R_CORR]);
r = await event('2026-12-01', PAY, R_CORR, [{ fieldCode: 'BASE_SALARY', oldValue: String(base0), newValue: String(base0 + 1) }]);
ok(r.s === 400 && /inactivo/.test(msg(r)), `motivo inactivo → ${r.s}`);
await client.query(`update "EventReason" set "isActive" = true where id = $1`, [R_CORR]);

console.log('\n2. Aumento de renta con Fecha Efectiva futura');
const FUT = '2027-02-01';
r = await event(FUT, PAY, R_REAJ, [{ fieldCode: 'BASE_SALARY', oldValue: String(base0), newValue: String(base0 + 200000) }], { description: 'Reajuste futuro' });
const evFuture = r.b?.id;
ok(r.s === 201 && r.b.retroactive === false, `registrado (${r.s}) y no retroactivo`);
ok(await settle(E), 'integrado por el monitor');
ok(await sal('2027-01-31') === base0 && await sal(FUT) === base0 + 200000, 'la Clase de Datos aplica el cambio solo desde su Fecha Efectiva');

console.log('\n3–4. Aumento retroactivo a mitad de un período ya cerrado');
const knownBefore = new Date().toISOString();
await sleep(1100);
r = await event(midDay, PAY, R_REAJ, [{ fieldCode: 'BASE_SALARY', oldValue: String(base0), newValue: String(base0 + 100000) }], { description: 'Reajuste retroactivo' });
const evRetro = r.b?.id;
ok(r.s === 201 && r.b.retroactive === true, `registrado después del cierre: marcado retroactivo (${r.b?.retroactive})`);
ok(await settle(E), 'integrado por el monitor');
ok(await sal(prevDay) === base0 && await sal(midDay) === base0 + 100000, `tramos dentro del mes: ${prevDay} = ${await sal(prevDay)} / ${midDay} = ${await sal(midDay)}`);
ok(await sal(midDay, knownBefore) === base0, 'según lo conocido antes del registro, el sueldo era el anterior (bitemporal)');
ok(await sal(FUT) === base0 + 200000, 'el aumento futuro posterior no se pierde');

console.log('\n19–21. Movimiento posterior al cierre → corrección controlada, nómina regular preservada');
const retro = await all(`select r.*, p.status pstatus from "IntegrationRetroactivity" r join "PayrollProcess" p on p.id = r."processId" where r."employeeId" = $1 and $2 = any(r."eventIds")`, E, (await one(`select id from "IntegrationEvent" where "sourceId" = $1`, evRetro))?.id ?? '-');
ok(retro.length > 0 && retro.every((x) => x.status === 'PENDING_CORRECTION'), `requerimiento de corrección generado (${retro.map((x) => `${x.itemCode}@${x.pstatus}`).join(', ')})`);
ok(retro.some((x) => x.processId === closedProcess?.id), 'vinculado al proceso cerrado del período afectado');
ok(await resultsPrint() === resultsBefore, 'los resultados de la nómina regular cerrada no cambiaron');
ok((await one(`select count(*)::int n from banco_lote`)).n === batchesBefore, 'no se generó ningún pago por el registro retroactivo');
h = await hist();
const mRetro = mvOf(h, evRetro);
ok(mRetro?.flags.closedPeriodImpact && mRetro.retroactivity.length > 0 && mRetro.flags.registeredAfterEffective, 'el historial muestra el impacto en período cerrado y la corrección pendiente');
const rec0 = await get(`/employees/${E}/reconciliation`, T_RRHH);
ok(rec0.s === 200 && rec0.b.pendingCorrections.length > 0, 'la conciliación informa la corrección pendiente');

console.log('\n6, 17. Cambio de jornada y dos movimientos de distinta naturaleza la misma fecha');
const D2 = '2026-12-15';
const rh = await event(D2, HOURS, R_RED, [{ fieldCode: 'WEEKLY_HOURS', oldValue: String(hours0), newValue: String(hours0 - 4) }]);
const rs1 = await event(D2, PAY, R_REAJ, [{ fieldCode: 'BASE_SALARY', oldValue: String(base0 + 100000), newValue: '8100000' }]);
ok(rh.s === 201 && rs1.s === 201, 'ambos registrados');
ok(await settle(E), 'integrados');
ok(await hrs(D2) === hours0 - 4 && await hrs('2026-12-14') === hours0 && await sal(D2) === 8100000, `ambos rigen desde la misma fecha sin interferir (jornada ${await hrs(D2)}, sueldo ${await sal(D2)})`);

console.log('\n18. Dos movimientos sobre el mismo atributo con la misma Fecha Efectiva');
const rs2 = await event(D2, PAY, R_CORR, [{ fieldCode: 'BASE_SALARY', oldValue: '8100000', newValue: '8200000' }]);
ok(rs2.s === 201 && rs2.b.sequenceNumber > rs1.b.sequenceNumber, `orden determinista por secuencia (${rs1.b.sequenceNumber} → ${rs2.b.sequenceNumber})`);
ok(await settle(E), 'integrado');
ok(await sal(D2) === 8200000, `rige el de mayor secuencia (${await sal(D2)})`);
h = await hist(`?from=${D2}&to=${D2}`);
const sameDay = h.b.movements.filter((m) => m.source === 'EVENTO' && m.changes.some((c) => c.field === 'BASE_SALARY'));
ok(sameDay.length === 2 && sameDay[0].sequence > sameDay[1].sequence, 'el historial los presenta en ese mismo orden');

console.log('\n24. Reversión autorizada (anulación) sin perder la evidencia');
r = await req('PATCH', `/employee-events/${rs2.b.id}/cancel`, null, T_RRHH);
ok(r.s === 200 && r.b.status === 'CANCELLED', `anulado → ${r.s}`);
ok(await settle(E), 'reversión integrada');
ok(await sal(D2) === 8100000, `se restituye el valor anterior (${await sal(D2)})`);
const superseded = await one(`select count(*)::int n from "PayrollDataRecord" where "employeeId" = $1 and "sourceEventId" = $2 and "supersededAt" is not null`, E, rs2.b.id);
ok(superseded.n >= 1, 'el registro integrado del movimiento anulado se conserva como superado (no se borra)');
h = await hist('?onlyRectifications=true');
ok(h.b.movements.some((m) => m.sourceId === rs2.b.id && m.status === 'CANCELLED'), 'el historial conserva el movimiento anulado como rectificación');

console.log('\n11–16. Concepto recurrente (antecedente complementario): alta, superposición, término y modificación');
r = await req('POST', '/hr-supplemental-records', { itemCode: 'DEM.CUOTA', employeeId: E, validFrom: '2026-12-01', numericValue: 1 }, T_RRHH);
ok(r.s !== 403, `PERM-HRS: la ruta de antecedentes complementarios acepta people.manage (llega a las validaciones del módulo) → ${r.s}`);
const ITEM = (await one(`select i.code from "PayrollDataItem" i join "PayrollDataClass" c on c.id = i."classId" where c.code in ('DEM','DTE') and i.scope = 'EMPLOYEE' and i."valueType" = 'DECIMAL' and i."isActive" order by i.code limit 1`)).code;
r = await req('POST', '/hr-supplemental-records', { itemCode: ITEM, employeeId: E, instanceKey: INST, validFrom: '2026-12-01', numericValue: 50000, notes: 'Alta de prueba' }, T_ADM);
const sup1 = r.b?.id;
const tipo = await req('POST', '/hr-supplemental-records', { itemCode: 'DEM.TIPO', employeeId: E, instanceKey: INST, validFrom: '2026-12-01', validTo: '2027-03-31', textValue: 'PRESTAMO', notes: 'Tipo de la cuota' }, T_ADM);
ok(tipo.s === 201, `tipo de la cuota (DEM.TIPO) registrado → ${tipo.s} ${msg(tipo)}`);
ok(r.s === 201, `alta ${ITEM} desde 01-12-2026 → ${r.s} ${msg(r)}`);
r = await req('POST', '/hr-supplemental-records', { itemCode: ITEM, employeeId: E, instanceKey: INST, validFrom: '2027-01-01', numericValue: 60000 }, T_ADM);
ok(r.s === 409 && /superpone/.test(msg(r)), `un tramo superpuesto se rechaza en el origen → ${r.s}`);
r = await req('POST', `/hr-supplemental-records/${sup1}/terminate`, { validTo: '2026-12-31', reason: 'Término por cambio de valor' }, T_ADM);
ok(r.s === 201 && r.b.validTo.startsWith('2026-12-31') && r.b.status === 'ACTIVE', `término con Fecha Efectiva: el registro se conserva (${r.s})`);
r = await req('POST', '/hr-supplemental-records', { itemCode: ITEM, employeeId: E, instanceKey: INST, validFrom: '2027-01-01', numericValue: 60000, notes: 'Nuevo valor' }, T_ADM);
const sup2 = r.b?.id;
ok(r.s === 201, 'modificación = nuevo tramo desde la Fecha Efectiva');
r = await req('POST', `/hr-supplemental-records/${sup2}/terminate`, { validTo: '2027-03-31', reason: 'Término del descuento' }, T_ADM);
ok(r.s === 201, 'término del concepto desde abril');
r = await req('POST', `/hr-supplemental-records/${sup2}/terminate`, { validTo: '2027-06-30', reason: 'Intento de extender' }, T_ADM);
ok(r.s === 400, `el término no extiende la vigencia → ${r.s}`);
ok(await settle(E), 'integrado');
ok(await empItem('2026-11-30', ITEM) === null && await empItem('2026-12-15', ITEM) === 50000 && await empItem('2027-01-15', ITEM) === 60000 && await empItem('2027-04-01', ITEM) === null,
  `noviembre sin concepto, diciembre 50.000, enero 60.000, abril sin concepto (${await empItem('2026-12-15', ITEM)}/${await empItem('2027-01-15', ITEM)}/${await empItem('2027-04-01', ITEM)})`);
ok((await one(`select count(*)::int n from mantenedor_auditoria where entity = 'HrSupplementalRecord' and "entityId" in ($1, $2) and action = 'TERMINO'`, sup1, sup2)).n === 2, 'cada término queda en la bitácora con su motivo y valor anterior');

console.log('\n14–16. Descuento gremial: afiliación, corrección y desafiliación');
const org = await one(`select id from "UnionOrganization" where status = 'ACTIVE' order by "createdAt" limit 1`);
let union = null;
if (org) {
  r = await req('POST', '/unions/affiliations', { contractId: C.id, organizationId: org.id, effectiveFrom: '2026-12-01', reason: 'Afiliación de prueba MOV-01' }, T_ADM);
  union = r.b?.id;
  ok(r.s === 201, `afiliación desde 01-12-2026 → ${r.s} ${msg(r)}`);
  if (union) {
    r = await req('POST', `/unions/affiliations/${union}/correct`, { effectiveFrom: '2026-12-02', reason: 'Rectificación de fecha de afiliación' }, T_ADM);
    ok(r.s === 201 || r.s === 200, `modificación por corrección → ${r.s} ${msg(r)}`);
    const current = (await one(`select id from "UnionAffiliation" where "employeeId" = $1 and status = 'VIGENTE' and "eventType" = 'AFILIACION' order by "createdAt" desc limit 1`, E))?.id;
    r = await req('POST', `/unions/affiliations/${current}/disaffiliate`, { effectiveDate: '2027-01-01', reason: 'Desafiliación de prueba MOV-01' }, T_ADM);
    ok(r.s === 201 || r.s === 200, `término (desafiliación desde 01-01-2027) → ${r.s} ${msg(r)}`);
    ok(await settle(E), 'integrado');
    const s1 = (await snap('2026-12-15')).contracts?.[C.id]?.['SIN.AFILIACION'], s0 = (await snap('2026-12-01')).contracts?.[C.id]?.['SIN.AFILIACION'], s2 = (await snap('2027-01-15')).contracts?.[C.id]?.['SIN.AFILIACION'];
    ok(!!s1 && !s0 && !s2, `afiliado del 02-12-2026 al 31-12-2026 en la Clase de Datos (${s0 ? 'sí' : 'no'}/${s1 ? 'sí' : 'no'}/${s2 ? 'sí' : 'no'})`);
    h = await hist('?source=AFILIACION_SINDICAL');
    ok(h.b.movements.length >= 3 && h.b.movements.some((m) => m.rectifiesId), 'el historial muestra alta, corrección (vinculada a la original) y término');
  }
} else ok(false, 'la copia no tiene organizaciones sindicales activas');

console.log('\n22–23, 35. Situación a fecha, futuros y Fecha Efectiva vs registro');
r = await get(`/employees/${E}/situation?date=${midDay}`, T_RRHH);
const sb = r.b.contracts?.find((c) => c.contractId === C.id)?.items.find((i) => i.itemCode === 'CTR.SUELDO_BASE');
ok(r.s === 200 && r.b.kind === 'HISTORICA' && Number(sb?.value) === base0 + 100000 && sb.knownLater && r.b.reconstructed, `situación histórica reconstruida (sueldo ${sb?.value}, registrado después)`);
r = await get(`/employees/${E}/situation?date=${midDay}&asOf=${encodeURIComponent(knownBefore)}`, T_RRHH);
const sbk = r.b.contracts?.find((c) => c.contractId === C.id)?.items.find((i) => i.itemCode === 'CTR.SUELDO_BASE');
ok(r.s === 200 && Number(sbk?.knownThen) === base0, `según lo conocido entonces: ${sbk?.knownThen}`);
r = await get(`/employees/${E}/situation?date=${FUT}`, T_RRHH);
ok(r.b.kind === 'FUTURA' && Number(r.b.contracts.find((c) => c.contractId === C.id)?.items.find((i) => i.itemCode === 'CTR.SUELDO_BASE')?.value) === base0 + 200000, 'situación futura con el aumento programado');
h = await hist('?onlyFuture=true');
ok(h.b.movements.some((m) => m.sourceId === evFuture), 'consulta de movimientos futuros');
const todayIso = new Date().toISOString().slice(0, 10);
const byEff = await hist(`?from=${midDay}&to=${midDay}`), byReg = await hist(`?dateMode=registered&from=${todayIso}&to=${todayIso}`);
ok(byEff.b.movements.some((m) => m.sourceId === evRetro) && byReg.b.movements.some((m) => m.sourceId === evRetro) && !byEff.b.movements.some((m) => m.sourceId === evFuture), 'se filtra por Fecha Efectiva o por fecha de registro, sin confundirlas');

console.log('\n25–27. Fallo de integración, reintento seguro y procesamiento duplicado');
const rf = await event('2027-03-01', PAY, R_REAJ, [{ fieldCode: 'BASE_SALARY', oldValue: '8100000', newValue: '8300000' }]);
const failed = await client.query(`update "IntegrationEvent" set status = 'FAILED', attempts = 5, "lastError" = 'Fallo simulado (prueba MOV-01)' where "sourceId" = $1 and status = 'PENDING'`, [rf.b.id]);
const evF = await one(`select id, status from "IntegrationEvent" where "sourceId" = $1`, rf.b.id);
ok(failed.rowCount === 1 && evF.status === 'FAILED', 'evento marcado como fallido antes de procesarse (simulación de error técnico)');
await sleep(3000);
ok(await sal('2027-03-15') !== 8300000, 'un evento fallido no se aplica (y no se pierde: queda en la cola)');
h = await hist();
ok(mvOf(h, rf.b.id)?.integration?.status === 'FAILED', 'el historial muestra el error técnico');
r = await req('POST', `/integration/events/${evF.id}/retry`, null, T_ADM);
ok(r.s === 201 || r.s === 200, `reintento → ${r.s} ${msg(r)}`);
ok(await settle(E), 'recuperado');
ok(await sal('2027-03-15') === 8300000 && (await one(`select status from "IntegrationEvent" where id = $1`, evF.id)).status === 'INTEGRATED', 'aplicado una sola vez tras el reintento');
const activeBefore = (await one(`select count(*)::int n, coalesce(md5(string_agg(id, ',' order by id)), '') h from "PayrollDataRecord" where "employeeId" = $1 and "supersededAt" is null`, E));
const dup = await client.query(`insert into "IntegrationEvent" (id, "aggregateType", "aggregateId", "sourceType", "sourceTable", "sourceId", operation, "idempotencyKey", "updatedAt") select $1, "aggregateType", "aggregateId", "sourceType", "sourceTable", "sourceId", operation, "idempotencyKey", now() from "IntegrationEvent" where id = $2 on conflict do nothing`, [id('dup'), evF.id]);
ok(dup.rowCount === 0, 'el mismo movimiento no puede encolarse dos veces (clave de idempotencia)');
r = await req('POST', '/payroll-data/load', { employeeId: E }, T_ADM);
ok(r.s === 201 && r.b.enqueued >= 1, `reprocesamiento completo del colaborador encolado (${r.b?.enqueued})`);
ok(await settle(E), 'reprocesado');
const recon = await one(`select status, classification from "IntegrationEvent" where "aggregateId" = $1 and "sourceTable" = 'PayrollDataLoad' order by sequence desc limit 1`, E);
ok(['INTEGRATED', 'NOT_APPLICABLE'].includes(recon?.status), `el reprocesamiento se ejecutó realmente (${recon?.status} / ${recon?.classification})`);
const notFinal = await finalOf(E);
ok(notFinal.length === 0, `ningún movimiento del colaborador quedó retenido o fallido hasta aquí${notFinal.length ? ` (${notFinal.map((x) => `${x.sourceTable}:${x.status}:${(x.statusReason ?? '').slice(0, 60)}`).join(' | ')})` : ''}`);
const activeAfter = (await one(`select count(*)::int n, coalesce(md5(string_agg(id, ',' order by id)), '') h from "PayrollDataRecord" where "employeeId" = $1 and "supersededAt" is null`, E));
ok(activeAfter.h === activeBefore.h, `reprocesar no duplica ni reemplaza registros (${activeBefore.n} → ${activeAfter.n})`);

console.log('\n29. Persona con contrato laboral y honorarios');
if (BOTH) {
  const hb = await get(`/employees/${BOTH}/labor-history`, T_ADM);
  ok(hb.s === 200 && !hb.b.movements.some((m) => /hon/i.test(m.sourceTable)), 'el historial laboral no incorpora prestaciones a honorarios');
} else ok(true, 'sin persona con honorarios en la copia (cubierto en FICHA-ACC)');

console.log('\n30–31. Consulta desde la ficha y acceso no autorizado');
h = await hist('', T_CONS);
const mv = mvOf(h, evRetro);
ok(h.s === 200 && mv?.event?.code === 'PAY_CHANGE' && mv.reason?.code === 'REAJUSTE_INDIVIDUAL' && mv.changes[0]?.before === String(base0) && mv.integration?.status, 'un perfil de consulta ve evento, motivo, valores y estado de integración');
r = await get(`/employees/${E}/labor-history`, T_OTHER);
ok(r.s === 403, `usuario de otra empresa → ${r.s}`);
r = await get(`/employees/${E}/situation?date=${midDay}`, T_OTHER);
const r2 = await get(`/employees/${E}/reconciliation`, T_OTHER);
ok(r.s === 403 && r2.s === 403, `situación y conciliación también protegidas → ${r.s}/${r2.s}`);
r = await req('POST', '/employee-events', { employeeId: E, effectiveDate: '2027-05-01', eventTypeId: PAY, eventReasonId: R_REAJ, changes: [] }, T_CONS);
ok(r.s === 403, `perfil de consulta no registra movimientos → ${r.s}`);
r = await get(`/employees/${E}/labor-history?rut=11111111-1`, T_RRHH);
ok(r.s === 409, `identidad desfasada → ${r.s}`);

console.log('\n32, 34. Conciliación GP ↔ Clase de Datos y vigencias sin superposiciones');
const rec = await get(`/employees/${E}/reconciliation`, T_RRHH);
ok(rec.s === 200 && rec.b.missingInPayroll.length === 0 && rec.b.staleInPayroll.length === 0 && rec.b.eventsWithoutIntegration.length === 0, `origen y Clase de Datos coinciden (faltantes ${rec.b.missingInPayroll?.length}, obsoletos ${rec.b.staleInPayroll?.length}, conflictos ${rec.b.conflicts?.length})`);
const overl = await one(`select count(*)::int n from "PayrollDataRecord" a join "PayrollDataRecord" b on a."dataItemId" = b."dataItemId" and a.id < b.id and coalesce(a."contractId", '') = coalesce(b."contractId", '') and coalesce(a."instanceKey", '') = coalesce(b."instanceKey", '') and a."employeeId" = b."employeeId" where a."employeeId" = $1 and a."supersededAt" is null and b."supersededAt" is null and a."validFrom" <= coalesce(b."validTo", 'infinity') and b."validFrom" <= coalesce(a."validTo", 'infinity')`, E);
ok(overl.n === 0, 'ningún tramo vigente de la Clase de Datos se superpone con otro del mismo dato y relación');
console.log('\n28. Contratos simultáneos (el segundo contrato se inserta sin integrar: diferencia esperada en la conciliación)');
const otherCat = id('cat');
await client.query(`insert into "StaffCategory" select (jsonb_populate_record(null::"StaffCategory", to_jsonb(s) || jsonb_build_object('id', $1::text, 'code', $2::text, 'name', 'Estamento de prueba MOV-01', 'createdAt', now(), 'updatedAt', now()))).* from "StaffCategory" s where s.id = $3`, [otherCat, `MOV${SFX}`.toUpperCase(), C.staffCategoryId]);
await client.query(`insert into "Contract" select (jsonb_populate_record(null::"Contract", to_jsonb(c) || jsonb_build_object('id', $1::text, 'contractNumber', $2::text, 'sequenceNumber', 77, 'startDate', '2026-12-01'::timestamp, 'endDate', null, 'staffCategoryId', $4::text, 'replacesContractId', null, 'createdAt', now(), 'updatedAt', now()))).* from "Contract" c where c.id = $3`, [id('c2'), `MOV-${SFX}`, C.id, otherCat]);
r = await event('2027-04-01', PAY, R_REAJ, [{ fieldCode: 'BASE_SALARY', oldValue: '8300000', newValue: '8400000' }]);
ok(r.s === 400 && /más de un contrato vigente/.test(msg(r)), `sin indicar el contrato se rechaza por ambigüedad → ${r.s}`);
r = await event('2027-04-01', PAY, R_REAJ, [{ fieldCode: 'BASE_SALARY', oldValue: '8300000', newValue: '8400000' }], { contractId: C.id });
ok(r.s === 201 && r.b.contractId === C.id, 'indicando el contrato se registra sobre esa relación');
h = await hist(`?contractId=${id('c2')}`);
ok(h.b.movements.every((m) => m.contractId === id('c2')) && h.b.movements.length >= 1, 'el filtro por contrato separa las relaciones');

console.log('\n9–10. Prórroga y rectificación de fecha contractual (con la ventana de octubre cerrada)');
r = await req('PATCH', `/contracts/${C.id}`, { startDate: '2026-09-01' }, T_RRHH);
ok(r.s >= 400, `rectificar el inicio de un contrato con nóminas procesadas se rechaza en el origen → ${r.s} ${msg(r).slice(0, 90)}`);
r = await req('PATCH', `/contracts/${C.id}`, { endDate: '2027-12-31' }, T_RRHH);
ok(r.s === 200, `fijar la fecha de término → ${r.s} ${msg(r)}`);
r = await req('PATCH', `/contracts/${C.id}`, { endDate: '2028-06-30' }, T_RRHH);
ok(r.s === 200, `prórroga → ${r.s}`);
await settle(E);
const held = await all(`select status, "statusReason" from "IntegrationEvent" where "sourceTable" = 'Contract' and "sourceId" = $1 and operation = 'UPDATE'`, C.id);
ok(held.length === 2 && held.every((x) => ['INTEGRATED', 'NOT_APPLICABLE'].includes(x.status)), `PRORROGA-FE: fijar y prorrogar el término solo afecta días futuros; octubre (ventana cerrada) no se alcanza y no se retiene (${held.map((x) => x.status).join(',')})`);
ok(!(await snap('2028-07-15')).contracts?.[C.id] && !!(await snap('2028-06-30')).contracts?.[C.id], 'la Clase de Datos refleja el nuevo término (vigente hasta el 30-06-2028)');
h = await hist('?source=TERMINO_CONTRATO');
ok(h.b.movements.some((m) => m.effectiveFrom === '2028-06-30'), 'el historial muestra el término registrado en Gestión de Personas');
h = await hist('?source=CONTRATO');
ok(h.b.movements.some((m) => m.sourceId === C.id && ['INTEGRATED', 'NOT_APPLICABLE'].includes(m.integration?.status)), 'y su estado de integración: integrado');
const recH = await get(`/employees/${E}/reconciliation`, T_RRHH);
ok(!recH.b.missingInPayroll.some((x) => x.itemCode === 'CTR.FECHA_TERMINO') && !recH.b.pendingIntegration.some((x) => x.sourceType === 'CONTRACT'), 'la conciliación no muestra diferencias de la fecha de término');

// Desajuste provocado: un movimiento que llega a la base sin su evento de integración.
const orphan = id('orphan');
await client.query(`insert into "EmployeeEvent" (id, "employeeId", "effectiveDate", "sequenceNumber", "eventTypeId", "eventReasonId", "contractId", "payrollRelevant", retroactive, "updatedAt") values ($1, $2, '2027-06-01', 999, $3, $4, $5, true, false, now())`, [orphan, E, PAY, R_REAJ, C.id]);
await client.query(`insert into "EmployeeEventChange" (id, "employeeEventId", "fieldCode", "oldValue", "newValue") values ($1, $2, 'BASE_SALARY', '8400000', '9999999')`, [id('orch'), orphan]);
const bad = await get(`/employees/${E}/reconciliation`, T_RRHH);
ok(bad.b.status === 'CON_DIFERENCIAS' && bad.b.eventsWithoutIntegration.some((x) => x.id === orphan) && bad.b.missingInPayroll.some((x) => x.itemCode === 'CTR.SUELDO_BASE' && x.value === '9999999'), 'detecta el movimiento sin integrar y el valor que falta en Nómina');
ok(await sal('2027-06-15') !== 9999999, 'el diagnóstico no corrige por su cuenta (no escribe)');

console.log('\nConsultas sin escritura');
const fp = async () => (await one(`select (select coalesce(md5(string_agg(md5(x::text), '' order by x.id)), '') from "PayrollDataRecord" x) || (select coalesce(md5(string_agg(md5(y::text), '' order by y.id)), '') from "EmployeeEvent" y) h`)).h;
const f1 = await fp();
await hist(); await get(`/employees/${E}/situation?date=${midDay}`, T_RRHH); await get(`/employees/${E}/reconciliation`, T_RRHH);
ok(await fp() === f1, 'historial, situación y conciliación no modifican datos');

console.log(`\nResultado: ${pass} OK, ${fail} FALLA`);
if (failures.length) console.log('Fallas:\n - ' + failures.join('\n - '));
const errs = log.split('\n').filter((l) => /\bERROR\b/.test(l) && !/Exception/.test(l));
if (errs.length) console.log(`\nErrores en el registro de la API (${errs.length}):\n${errs.slice(0, 8).join('\n')}`);
await client.end(); stop();
process.exit(fail ? 1 : 0);
