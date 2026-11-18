// NÓMINA CT — prueba funcional sobre una COPIA AISLADA (nunca la base oficial).
// Fase 1 (cualquier compilación): recálculo del proceso regular de octubre y huella de resultados por
//   colaborador y concepto, para comparar compilaciones (antes y después de MREG) y la base oficial.
// Fase 2 (--ciclo): ciclo completo en un período nuevo: contratación CT, integración, cálculo regular,
//   cierre, modificación contractual retroactiva con Fecha Efectiva, nómina de corrección y diferencias.
// Uso (desde apps/api): node test/nomina-ct.functional.mjs gpr_tmp_<copia> <dist> <salida.json> [--ciclo]
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [db, distArg, outFile] = process.argv.slice(2);
const CYCLE = process.argv.includes('--ciclo');
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '') || !distArg || !outFile) { console.error('Uso: <gpr_tmp_*> <dist> <salida.json> [--ciclo]'); process.exit(2); }
const DIST = path.resolve(api, distArg);
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3601 + Math.floor(Math.random() * 40)), BASE = `http://localhost:${PORT}/api`;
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
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const msg = (r) => (Array.isArray(r.b?.message) ? r.b.message.join('; ') : r.b?.message ?? (typeof r.b === 'string' ? r.b.slice(0, 200) : ''));
const SFX = crypto.randomBytes(3).toString('hex');

const PASSWORD = crypto.randomBytes(18).toString('base64url');
const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
async function user(k, role, codes = []) {
  const id = `nct_${k}_${SFX}`, email = `nct-${k}-${SFX}@prueba.local`;
  await client.query(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, $3, $4, true, now())`, [id, email, bcrypt.hashSync(PASSWORD, 10), role]);
  if (codes.length) {
    const rid = `nct_rol_${k}_${SFX}`;
    await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [rid, `NCT_${k.toUpperCase()}_${SFX}`, `Prueba nómina ${k}`]);
    for (const c of codes) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") select $1, id from "AccessPermission" where code = $2`, [rid, c]);
    await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [id, rid]);
  }
  await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [id, LE1]);
  const l = await req('POST', '/auth/login', { email, password: PASSWORD });
  if (l.b?.accessToken) return l.b.accessToken;
  const st = await req('POST', '/auth/mfa/enroll/start', { mfaToken: l.b.mfaToken });
  const cf = await req('POST', '/auth/mfa/enroll/confirm', { mfaToken: l.b.mfaToken, code: totpAt(st.b.secret, Math.floor(Date.now() / 30000)) });
  if (!cf.b?.accessToken) throw new Error(`login ${k}: ${cf.s} ${msg(cf)}`);
  return cf.b.accessToken;
}
const fingerprint = async (processId) => {
  const rows = await all(`select r."employeeId", d."conceptCode", d.amount::text a from "PayrollResult" r join "PayrollResultDetail" d on d."payrollResultId" = r.id where r."processId" = $1 and r."isCurrent" order by 1, 2, 3`, processId);
  const totals = await all(`select "employeeId", "totalEarnings"::text te, "totalDeductions"::text td, "netAmount"::text na from "PayrollResult" where "processId" = $1 and "isCurrent" order by 1`, processId);
  return { lines: rows.length, totals, hash: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex') };
};
const settle = async (ms = 90000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (!(await one(`select count(*)::int n from "IntegrationEvent" where status in ('PENDING','RETRY')`)).n) return true; await sleep(1000); } return false; };

console.log('\nSesiones (contraseña + TOTP)');
const T = await user('adm', 'ADMIN');
ok(!!T, 'ADMIN de prueba con alcance LE-001');
const out = { db, dist: distArg };

// ── Fase 1: recálculo de octubre ────────────────────────────────────────────────────────────
console.log('\nFASE 1 — Recálculo del proceso regular de octubre 2026 (copia)');
const oct = await one(`select pr.id, pr.status::text s from "PayrollProcess" pr join "PayrollPeriod" pp on pp.id = pr."payrollPeriodId" where pp.year = 2026 and pp.month = 10 and pr.type = 'REGULAR' and pr."legalEntityId" = $1`, LE1);
out.octoberBefore = await fingerprint(oct.id);
// Solo en la copia: se reabre la ventana de cálculo de octubre por el mantenedor de calendarios (PATCH).
const cal = await one(`select c.id from "PayrollCalendar" c join "PayrollPeriod" pp on pp.id = c."payrollPeriodId" where pp.year = 2026 and pp.month = 10 order by c."legalEntityId" nulls last limit 1`);
if (cal) { const w = await req('PATCH', `/payroll-calendars/${cal.id}`, { integrationTo: '2027-12-31', regularTo: '2027-12-31', correctionTo: '2027-12-31', notes: 'Ventana extendida en copia de prueba' }, T); ok(w.s === 200, `ventana de octubre extendida en la copia → ${w.s} ${msg(w)}`); }
let r = await req('POST', `/payroll-processes/${oct.id}/calculate`, { scope: 'GLOBAL', description: 'Recálculo de prueba (copia aislada)' }, T);
ok(r.s === 201 || r.s === 200, `recálculo regular de octubre → ${r.s} ${msg(r)}`);
out.octoberAfter = await fingerprint(oct.id);
out.octoberCalcResponse = { status: r.s, message: msg(r) };
ok(out.octoberAfter.lines > 0, `resultados de octubre: ${out.octoberAfter.totals.length} colaboradores, ${out.octoberAfter.lines} líneas`);

if (CYCLE) {
  // ── Fase 2: ciclo completo sobre octubre 2026 (copia; diciembre no puede cerrarse: falta la UF del 31-12) ──
  console.log('\nFASE 2 — Ciclo CT completo sobre octubre 2026 (copia)');
  const R_CT = (await one(`select id from "LaborRegime" where code = 'CODIGO_TRABAJO'`)).id;
  const dv = (n) => { let s = 0, m = 2; for (const c of String(n).split('').reverse()) { s += Number(c) * m; m = m === 7 ? 2 : m + 1; } const r = 11 - (s % 11); return r === 11 ? '0' : r === 10 ? 'K' : String(r); };
  const num = 50000000 + Math.floor(Math.random() * 9999999);
  const rut = `${num}-${dv(num)}`;
  const emp = (await one(`insert into "Employee" (id, rut, "documentType", "documentNumber", "firstName", "lastName", "updatedAt") values ($1, $2, 'CI', $2, 'Nómina', $3, now()) returning id`, `nct_p_${SFX}`, rut, `CT ${SFX}`)).id;
  // Afiliaciones previsionales y de salud copiadas de un trabajador con nómina (solo en la copia).
  const donor = out.octoberAfter.totals[0]?.employeeId;
  for (const t of ['EmployeeAfp', 'HealthAffiliation']) {
    for (const x of await all(`select id from "${t}" where "employeeId" = $1`, donor)) {
      try { await client.query(`insert into "${t}" select (jsonb_populate_record(null::"${t}", to_jsonb(s) || jsonb_build_object('id', $1::text, 'employeeId', $2::text))).* from "${t}" s where s.id = $3`, [`nct_${t}_${SFX}_${x.id.slice(-6)}`, emp, x.id]); }
      catch (e) { console.log(`  INFO  copia de ${t}: ${e.message}`); }
    }
  }
  ok((await one(`select count(*)::int n from "EmployeeAfp" where "employeeId" = $1`, emp)).n > 0 && (await one(`select count(*)::int n from "HealthAffiliation" where "employeeId" = $1`, emp)).n > 0, 'persona con AFP y salud registradas');
  const mx = (await one(`select id from "ContractMatrix" where code = 'CTR_INDEFINIDO_CODIGO_TRABAJO'`)).id;
  r = await req('POST', '/contracts', { employeeId: emp, positionId: 'seed-position-analista', legalEntityId: LE1, laborRegimeId: R_CT, contractTypeId: (await one(`select id from "ContractType" where "laborRegimeId" = $1 and code = 'INDEFINIDO'`, R_CT)).id,
    staffCategoryId: (await one(`select id from "StaffCategory" where "laborRegimeId" = $1 and code = 'GENERAL'`, R_CT)).id, costCenterId: 'seed-cost-center', matrixId: mx, contractNumber: `NCT-${SFX}`, startDate: '2026-10-01', baseSalary: 900000, weeklyHours: 42 }, T);
  ok(r.s === 201, `contratación CT desde 01-10-2026 (900.000, 42 h) → ${r.s} ${msg(r)}`);
  const K = r.b;
  ok(await settle(), 'integración a la Clase de Datos procesada');
  const snap = async (d) => (await req('GET', `/payroll-data/snapshot?employeeId=${emp}&contractId=${K.id}&date=${d}`, null, T)).b?.contracts?.[K.id] ?? {};
  let s = await snap('2026-10-15');
  ok(s['CTR.SUELDO_BASE']?.value?.value === '900000' && s['CTR.JORNADA_SEMANAL']?.value?.value === '42', 'Clase de Datos: sueldo 900.000 y jornada 42 desde la contratación');
  const ev0 = await one(`select status::text s, "statusReason" r from "IntegrationEvent" where "aggregateId" = $1 order by "occurredAt" desc limit 1`, emp);
  console.log(`  INFO  alta en el Monitor: ${ev0?.s} — ${ev0?.r ?? ''}`);
  r = await req('POST', `/payroll-processes/${oct.id}/calculate`, { scope: 'GLOBAL', description: 'Cálculo con el contratado (copia)' }, T);
  ok(r.s === 201 || r.s === 200, `cálculo regular de octubre con la nueva contratación → ${r.s} ${msg(r)}`);
  const res = await one(`select id, "totalEarnings"::text te, "totalDeductions"::text td, "netAmount"::text na from "PayrollResult" where "processId" = $1 and "employeeId" = $2 and "isCurrent"`, oct.id, emp);
  const sueldo = await one(`select amount::text a from "PayrollResultDetail" where "payrollResultId" = $1 and "conceptCode" ilike '%SUELDO%' order by amount desc limit 1`, res?.id ?? '');
  ok(!!res && Number(sueldo?.a) === 900000 && Number(res.td) > 0, `liquidación del contratado: sueldo 900.000, descuentos legales ${res?.td}, líquido ${res?.na}`);
  const others = (await fingerprint(oct.id)).totals.filter((t) => t.employeeId !== emp);
  ok(JSON.stringify(others) === JSON.stringify(out.octoberAfter.totals), 'los demás trabajadores conservan exactamente sus resultados');
  out.octoberWithHire = await fingerprint(oct.id);
  r = await req('POST', `/payroll-processes/${oct.id}/close`, { reason: 'Cierre de prueba (copia)' }, T);
  ok(r.s === 201 || r.s === 200, `cierre definitivo de octubre (copia) → ${r.s} ${msg(r)}`);
  const closedPrint = await fingerprint(oct.id);
  // Modificación contractual retroactiva con Fecha Efectiva dentro del período cerrado.
  const evType = await one(`select t.id, r.id rid from "EventType" t join "EventReason" r on r."eventTypeId" = t.id where t.code = 'PAY_CHANGE' and r.code = 'REAJUSTE_INDIVIDUAL' and r."isActive" limit 1`);
  r = await req('POST', '/employee-events', { employeeId: emp, contractId: K.id, effectiveDate: '2026-10-15', eventTypeId: evType.id, eventReasonId: evType.rid, description: 'Reajuste retroactivo de prueba', changes: [{ fieldCode: 'BASE_SALARY', oldValue: '900000', newValue: '1000000' }] }, T);
  ok(r.s === 201, `movimiento retroactivo: sueldo 1.000.000 desde 15-10-2026 (período cerrado) → ${r.s} ${msg(r)}`);
  await settle();
  const evStatus = await one(`select status::text s, "statusReason" r from "IntegrationEvent" where "aggregateId" = $1 and "sourceType" = 'EMPLOYEE_EVENT' order by "occurredAt" desc limit 1`, emp);
  out.retroEvent = evStatus;
  console.log(`  INFO  evento retroactivo en el Monitor: ${evStatus?.s} — ${evStatus?.r ?? ''}`);
  s = await snap('2026-10-20');
  const s0 = await snap('2026-10-10');
  ok(s['CTR.SUELDO_BASE']?.value?.value === '1000000' && s0['CTR.SUELDO_BASE']?.value?.value === '900000', 'Fecha Efectiva: 900.000 hasta el 14-10 y 1.000.000 desde el 15-10');
  ok((await fingerprint(oct.id)).hash === closedPrint.hash, 'la nómina cerrada no se modificó por el movimiento retroactivo');
  // Nómina de corrección y cálculo por diferencias.
  r = await req('POST', '/payroll-corrections', { payrollPeriodId: (await one(`select "payrollPeriodId" p from "PayrollProcess" where id = $1`, oct.id)).p, legalEntityId: LE1, laborRegimeId: R_CT, reason: 'Reajuste retroactivo de prueba (copia)' }, T);
  ok(r.s === 201, `nómina de corrección de octubre → ${r.s} ${msg(r)}`);
  const corrId = r.b?.process?.id ?? r.b?.id ?? r.b?.processId;
  if (corrId) {
    r = await req('POST', `/payroll-corrections/${corrId}/employees`, { employeeIds: [emp] }, T);
    ok(r.s === 201 || r.s === 200, `colaborador incorporado a la corrección → ${r.s} ${msg(r)}`);
    r = await req('POST', `/payroll-corrections/${corrId}/calculate`, {}, T);
    ok(r.s === 201 || r.s === 200, `cálculo de la corrección → ${r.s} ${msg(r)}`);
    const cr = await one(`select r.id, r."differenceAmount"::text d, r."netAmount"::text na, r."previousNetAmount"::text pn from "PayrollResult" r where r."processId" = $1 and r."employeeId" = $2 and r."isCurrent"`, corrId, emp);
    const sc = cr ? await one(`select amount::text a from "PayrollResultDetail" where "payrollResultId" = $1 and "conceptCode" ilike '%SUELDO%' order by amount desc limit 1`, cr.id) : null;
    // Octubre (31 días): 14 días a 900.000 y 17 a 1.000.000 si el motor prorratea por días calendario.
    const expected = Math.round(900000 * 14 / 30 + 1000000 * 16 / 30);
    out.correction = { result: cr, sueldo: sc?.a, expectedIf30DayBase: expected };
    // La corrección liquida DIFERENCIAS: (1.000.000 − 900.000) × 16/30 días (15 al 30 en base 30) = 53.333.
    ok(!!cr && Number(sc?.a) === Math.round(100000 * 16 / 30) && Number(cr.d) > 0 && Number(cr.d) === Number(cr.na), `cálculo por diferencias: sueldo ${sc?.a} = 100.000 × 16/30; líquido de la diferencia ${cr?.d} (liquidación original ${cr?.pn})`);
    r = await req('GET', `/payroll-corrections/${corrId}/comparison`, null, T);
    ok(r.s === 200, `comparación de la corrección disponible → ${r.s}`);
    ok((await fingerprint(oct.id)).hash === closedPrint.hash, 'la nómina regular cerrada sigue intacta tras la corrección');
  }
}

out.pass = pass; out.fail = fail;
fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
console.log(`\n${pass} OK, ${fail} FALLA`);
if (fail) console.log('Fallas:\n- ' + failures.join('\n- '));
await client.end(); proc.kill();
process.exit(fail ? 1 : 0);
