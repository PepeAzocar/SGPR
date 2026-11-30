// ACUM-01 — prueba funcional y E2E (API real) sobre una COPIA AISLADA (nunca la base oficial).
// Acumuladores legales primarios (cuatro cuadrantes) y locales por empresa: creación, composición, circuito
// con segregación, uso desde fórmulas (PRE), ciclos, duplicidades, aislamiento, versiones históricas,
// dependencias, simulación, cuadraturas y cálculo real de nómina (caso aguinaldo 1.000.000 × 15 % = 150.000).
// Uso (desde apps/api): node test/acum01.functional.mjs gpr_tmp_<copia> <dist> <salida.json>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [db, distArg, outFile] = process.argv.slice(2);
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '') || !distArg || !outFile) { console.error('Uso: <gpr_tmp_*> <dist> <salida.json>'); process.exit(2); }
const DIST = path.resolve(api, distArg);
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3681 + Math.floor(Math.random() * 40)), BASE = `http://localhost:${PORT}/api`;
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
let pass = 0, fail = 0; const failures = []; const evidence = [];
const ok = (c, m) => { evidence.push({ ok: !!c, m }); if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const msg = (r) => (Array.isArray(r.b?.message) ? r.b.message.join('; ') : r.b?.message ?? (typeof r.b === 'string' ? r.b.slice(0, 200) : ''));
const SFX = crypto.randomBytes(3).toString('hex');
const PASSWORD = crypto.randomBytes(18).toString('base64url');
const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const LE2 = (await one(`select id from "LegalEntity" where code <> 'LE-001' order by code limit 1`)).id;
const R_CT = (await one(`select id from "LaborRegime" where code = 'CODIGO_TRABAJO'`)).id;

async function user(k, role, codes = [], scope = [LE1]) {
  const id = `acu_${k}_${SFX}`, email = `acu-${k}-${SFX}@prueba.local`;
  await client.query(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, $3, $4, true, now())`, [id, email, bcrypt.hashSync(PASSWORD, 10), role]);
  if (codes.length) {
    const rid = `acu_rol_${k}_${SFX}`;
    await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [rid, `ACU_${k.toUpperCase()}_${SFX}`, `Prueba acumuladores ${k}`]);
    for (const c of codes) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") select $1, id from "AccessPermission" where code = $2`, [rid, c]);
    await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [id, rid]);
  }
  for (const le of scope) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [id, le]);
  const l = await req('POST', '/auth/login', { email, password: PASSWORD });
  if (l.b?.accessToken) return l.b.accessToken;
  const st = await req('POST', '/auth/mfa/enroll/start', { mfaToken: l.b.mfaToken });
  const cf = await req('POST', '/auth/mfa/enroll/confirm', { mfaToken: l.b.mfaToken, code: totpAt(st.b.secret, Math.floor(Date.now() / 30000)) });
  if (!cf.b?.accessToken) throw new Error(`login ${k}: ${cf.s} ${msg(cf)}`);
  return cf.b.accessToken;
}
const settle = async (ms = 90000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (!(await one(`select count(*)::int n from "IntegrationEvent" where status in ('PENDING','RETRY')`)).n) return true; await sleep(1000); } return false; };
const out = { db, dist: distArg };

// ── Huella histórica previa (debe quedar intacta) ─────────────────────────────────────────────────────
const histHash = async () => {
  const a = await all(`select "payrollResultId", "accumulatorCode", "accumulatorVersionId", value::text v, detail::text d from "PayrollResultAccumulator" order by 1, 2`);
  const r = await all(`select id, "totalEarnings"::text, "totalDeductions"::text, "netAmount"::text, "totalPensionable"::text, "totalTaxable"::text from "PayrollResult" order by id`);
  const d = await all(`select "payrollResultId", "conceptCode", amount::text, pensionable, "incomeTaxable" from "PayrollResultDetail" order by 1, 2, 3`);
  return { accumulators: a.length, results: r.length, details: d.length, hash: crypto.createHash('sha256').update(JSON.stringify([a, r, d])).digest('hex') };
};
out.historyBefore = await histHash();

console.log('\nSesiones (contraseña + TOTP)');
const T = await user('prep', 'ADMIN');                                               // prepara (ADMIN, alcance LE-001)
const T3 = await user('adm2', 'ADMIN');                                              // segundo ADMIN (aprueba fórmulas)
const APR = await user('apr', 'EMPLOYEE', ['payroll.view', 'payroll.accumulators.approve']); // aprobador de acumuladores
const APR2 = await user('apr2', 'EMPLOYEE', ['payroll.view', 'payroll.manage', 'payroll.accumulators.approve']); // prepara y aprueba: SoD
const OTRA = await user('otra', 'ADMIN', [], [LE2]);                                 // otra empresa
const GLOB = await user('glob', 'ADMIN', ['payroll.scope.global', 'payroll.view', 'payroll.manage']); // alcance global (comunes y legales)
const GLOBAPR = await user('globapr', 'EMPLOYEE', ['payroll.scope.global', 'payroll.view', 'payroll.accumulators.approve']);
ok(T && T3 && APR && APR2 && OTRA && GLOB && GLOBAPR, 'usuarios de prueba: preparador, aprobador, otra empresa y alcance global');

// ── Fixtures de la copia: diciembre 2026 abierto para LE-001 (noviembre está cerrado) ───────────────────
console.log('\nPreparación — período diciembre 2026 (solo en la copia)');
const oct = await one(`select pr.*, pp.id ppid from "PayrollProcess" pr join "PayrollPeriod" pp on pp.id = pr."payrollPeriodId" where pp.year = 2026 and pp.month = 10 and pr.type = 'REGULAR' and pr."legalEntityId" = $1`, LE1);
let dec = await one(`select id from "PayrollPeriod" where year = 2026 and month = 12`);
if (!dec) dec = await one(`insert into "PayrollPeriod" (id, year, month, status, code, "referenceDate", "updatedAt") values ($1, 2026, 12, 'OPEN', '2026-12', '2026-12-31T03:00:00Z', now()) returning id`, `acu_pp_${SFX}`);
await client.query(`insert into "PayrollCalendar" (id, "payrollPeriodId", "legalEntityId", "laborRegimeId", "integrationFrom", "integrationTo", "regularFrom", "regularTo", "correctionFrom", "correctionTo", "createdBy", "updatedAt") values ($1, $2, $3, $4, '2026-11-01', '2027-12-31', '2026-11-01', '2027-12-31', '2027-01-01', '2027-12-31', 'prueba', now()) on conflict do nothing`, [`acu_cal_${SFX}`, dec.id, LE1, oct.laborRegimeId]);
const decProc = await one(`insert into "PayrollProcess" (id, "legalEntityId", "payrollPeriodId", "laborRegimeId", type, status, description, "createdBy", "updatedAt") values ($1, $2, $3, $4, 'REGULAR', 'PLANNED', 'Diciembre de prueba ACUM-01', 'prueba', now()) returning id`, `acu_proc_${SFX}`, LE1, dec.id, oct.laborRegimeId);
for (const to of ['INTEGRATION_OPEN', 'CALCULATION_OPEN']) { const t = await req('POST', `/payroll-processes/${decProc.id}/transition`, { to, reason: 'Prueba ACUM-01 (copia)' }, T); if (t.s >= 300) console.log(`  INFO  transición ${to}: ${t.s} ${msg(t)}`); }
ok((await one(`select status::text s from "PayrollProcess" where id = $1`, decProc.id)).s === 'CALCULATION_OPEN', 'proceso regular de diciembre 2026 abierto al cálculo (copia)');

// Persona contratada desde el 01-12-2026 con sueldo base 800.000 (AFP y salud copiadas de un trabajador).
const dv = (n) => { let s = 0, m = 2; for (const c of String(n).split('').reverse()) { s += Number(c) * m; m = m === 7 ? 2 : m + 1; } const r = 11 - (s % 11); return r === 11 ? '0' : r === 10 ? 'K' : String(r); };
const num = 51000000 + Math.floor(Math.random() * 9999999), rut = `${num}-${dv(num)}`;
const emp = (await one(`insert into "Employee" (id, rut, "documentType", "documentNumber", "firstName", "lastName", "updatedAt") values ($1, $2, 'CI', $2, 'Aguinaldo', $3, now()) returning id`, `acu_p_${SFX}`, rut, `ACUM ${SFX}`)).id;
const donor = (await one(`select "employeeId" from "PayrollResult" where "processId" = $1 limit 1`, oct.id)).employeeId;
for (const t of ['EmployeeAfp', 'HealthAffiliation']) for (const x of await all(`select id from "${t}" where "employeeId" = $1`, donor)) {
  try { await client.query(`insert into "${t}" select (jsonb_populate_record(null::"${t}", to_jsonb(s) || jsonb_build_object('id', $1::text, 'employeeId', $2::text))).* from "${t}" s where s.id = $3`, [`acu_${t}_${SFX}_${x.id.slice(-6)}`, emp, x.id]); } catch (e) { console.log(`  INFO  ${t}: ${e.message}`); }
}
const mx = (await one(`select id from "ContractMatrix" where code = 'CTR_INDEFINIDO_CODIGO_TRABAJO'`)).id;
let r = await req('POST', '/contracts', { employeeId: emp, positionId: 'seed-position-analista', legalEntityId: LE1, laborRegimeId: R_CT, contractTypeId: (await one(`select id from "ContractType" where "laborRegimeId" = $1 and code = 'INDEFINIDO'`, R_CT)).id,
  staffCategoryId: (await one(`select id from "StaffCategory" where "laborRegimeId" = $1 and code = 'GENERAL'`, R_CT)).id, costCenterId: 'seed-cost-center', matrixId: mx, contractNumber: `ACU-${SFX}`, startDate: '2026-12-01', baseSalary: 800000, weeklyHours: 42 }, T);
ok(r.s === 201, `contratación CT desde 01-12-2026, sueldo base 800.000 → ${r.s} ${msg(r)}`);
ok(await settle(), 'integración a las Clases de Datos procesada');

// ── Conceptos de haberes del caso (imponibles y tributables) y sus fórmulas PRE ─────────────────────────
console.log('\nConceptos y fórmulas del caso');
const C = { RESP: `ASIG_RESP_${SFX}`.toUpperCase(), ANTIG: `ASIG_ANTIG_${SFX}`.toUpperCase(), AGUI: `AGUINALDO_${SFX}`.toUpperCase(), COLA: `COLACION_${SFX}`.toUpperCase() };
const concept = async (code, name, imp, trib, periodicity = 'MENSUAL') => {
  const x = await req('POST', '/payroll-concepts', { code, name, type: 'EARNING', category: imp ? 'TAXABLE' : 'NON_TAXABLE', calculationMode: 'FORMULA', inputMode: 'NONE', pensionTaxable: imp, healthTaxable: imp, afcTaxable: imp, incomeTaxable: trib, laborRegimeIds: [R_CT], periodicity }, T);
  ok(x.s === 201, `concepto ${code} (${imp ? 'imponible' : 'no imponible'} ${trib ? 'tributable' : 'no tributable'}) → ${x.s} ${msg(x)}`);
  return x.b;
};
const cResp = await concept(C.RESP, 'Asignación de responsabilidad (prueba)', true, true);
const cAntig = await concept(C.ANTIG, 'Asignación de antigüedad (prueba)', true, true);
const cAgui = await concept(C.AGUI, 'Aguinaldo de Navidad (prueba)', true, true, 'ANUAL');
const cCola = await concept(C.COLA, 'Colación (prueba)', false, false);
const flagsBefore = await all(`select code, "pensionTaxable", "healthTaxable", "afcTaxable", "incomeTaxable", category::text, "debitAccount", "creditAccount" from "PayrollConcept" where code = any($1) order by code`, Object.values(C).concat(['SUELDO_BASE']));
for (const c of [cResp, cAntig, cAgui, cCola]) { const v = await req('POST', `/payroll-concepts/${c.id}/treatment-validation`, { reference: 'Prueba ACUM-01 (copia)' }, T); if (v.s >= 300) console.log(`  INFO  validación de tratamiento ${c.code}: ${v.s} ${msg(v)}`); }
const FROM = '2026-12-01';
const formula = async (c, expression, extra = {}, approver = T3) => {
  const f = await req('POST', '/payroll-formulas', { conceptId: c.id, formulaExpression: expression, effectiveFrom: FROM, legalEntityId: LE1, laborRegimeId: R_CT, rounding: 'PESO', stage: 'PRE', coverage: { employeeIds: [emp] }, ...extra }, T);
  if (f.s !== 201) return f;
  for (const [p, tk] of [['submit-test', T], ['submit-approval', T], ['approve', approver], ['activate', approver]]) { const s = await req('POST', `/payroll-formulas/${f.b.id}/${p}`, {}, tk); if (s.s >= 300) return { ...s, step: p, id: f.b.id }; }
  return { s: 201, b: f.b };
};
r = await formula(cResp, '120000'); ok(r.s === 201, `fórmula PRE ${C.RESP} = 120.000 activa → ${r.s} ${r.step ?? ''} ${msg(r)}`);
r = await formula(cAntig, '80000'); ok(r.s === 201, `fórmula PRE ${C.ANTIG} = 80.000 activa → ${r.s} ${r.step ?? ''} ${msg(r)}`);
r = await formula(cCola, '50000'); ok(r.s === 201, `fórmula PRE ${C.COLA} = 50.000 activa → ${r.s} ${r.step ?? ''} ${msg(r)}`);

// ── 1. Creación de acumuladores locales desde el mantenedor (API de la pantalla) ────────────────────────
console.log('\n1. Creación del acumulador local');
r = await req('POST', '/accumulators', { code: `BASE_AGUI_${SFX}`.toUpperCase(), name: 'Base aguinaldo de Navidad', purpose: 'Base de cálculo del aguinaldo de Navidad', category: 'BASE', legalEntityId: LE1, laborRegimeId: R_CT }, T);
const ACC = r.b;
ok(r.s === 201 && ACC.kind === 'LOCAL' && ACC.code.startsWith('LOC_') && ACC.legalEntityId === LE1, `acumulador local creado con prefijo reservado: ${ACC?.code} → ${r.s} ${msg(r)}`);
r = await req('POST', '/accumulators', { code: `LOC_X_${SFX}`.toUpperCase(), name: 'Sin empresa', category: 'BASE' }, T);
ok(r.s === 400 && /empresa/.test(msg(r)), `un local sin empresa se rechaza → ${r.s} ${msg(r)}`);
r = await req('POST', '/accumulators', { kind: 'CONFIGURABLE', code: `LOC_Y_${SFX}`.toUpperCase(), name: 'Prefijo reservado', category: 'BASE' }, GLOB);
ok(r.s === 400 && /reservado/.test(msg(r)), `el prefijo LOC_ está reservado a los locales → ${r.s} ${msg(r)}`);
r = await req('POST', '/accumulators', { kind: 'CONFIGURABLE', code: `COMUN_${SFX}`.toUpperCase(), name: 'Común', category: 'BASE' }, T);
ok(r.s === 403, `un configurable común exige alcance global (usuario con una empresa) → ${r.s} ${msg(r)}`);

// ── 2–4. Composición: edición, inclusión/exclusión, factores, signos; validaciones ────────────────────
console.log('\n2–4. Composición, validaciones y circuito');
const members = [{ selector: 'CONCEPTO', value: 'SUELDO_BASE' }, { selector: 'CONCEPTO', value: C.RESP }, { selector: 'CONCEPTO', value: C.ANTIG }];
r = await req('POST', `/accumulators/${ACC.id}/validate`, { effectiveFrom: FROM, stage: 'PRE', members: [...members, { selector: 'MARCA', value: 'IMPONIBLE' }] }, T);
ok(r.s === 201 && r.b.errors.some((e) => /Etapa PRE: solo conceptos explícitos/.test(e)), `etapa PRE con marca se rechaza: ${r.b?.errors?.[0]}`);
r = await req('POST', `/accumulators/${ACC.id}/validate`, { effectiveFrom: FROM, stage: 'PRE', members: [...members, { selector: 'CONCEPTO', value: 'AFP' }] }, T);
ok(r.b.errors?.some((e) => /AFP/.test(e)), `etapa PRE con un concepto legal posterior (AFP) se rechaza: ${r.b?.errors?.find((e) => /AFP/.test(e))}`);
r = await req('POST', `/accumulators/${ACC.id}/versions`, { effectiveFrom: FROM, stage: 'PRE', rounding: 'PESO', notes: 'Caso de aceptación', members: [...members, { selector: 'CONCEPTO', value: C.COLA }] }, T);
ok(r.s === 201 && r.b.versions[0].status === 'DRAFT', `borrador v1 guardado (con colación, se corrige a continuación) → ${r.s} ${msg(r)}`);
const v1 = r.b.versions[0].id;
r = await req('PATCH', `/accumulators/versions/${v1}`, { effectiveFrom: FROM, stage: 'PRE', rounding: 'PESO', notes: 'Caso de aceptación', members }, T);
ok(r.s === 200 && r.b.versions[0].members.length === 3, `edición de la composición del borrador: se quita colación (3 miembros) → ${r.s} ${msg(r)}`);
r = await req('POST', `/accumulators/versions/${v1}/activate`, {}, T);
ok(r.s === 400 && /aprobado/.test(msg(r)), `un local no se activa sin aprobación → ${r.s} ${msg(r)}`);
r = await req('POST', `/accumulators/versions/${v1}/submit`, {}, T);
ok(r.s === 201 && r.b.versions[0].status === 'PENDING_APPROVAL', `enviado a validación → ${r.s} ${msg(r)}`);
// ── 11. Segregación de funciones ──
r = await req('POST', `/accumulators/versions/${v1}/approve`, {}, T);
ok(r.s === 403, `el ADMIN legado sin el permiso explícito no aprueba → ${r.s}`);
r = await req('POST', `/accumulators/versions/${v1}/approve`, {}, APR);
ok(r.s === 201 && r.b.versions[0].status === 'APPROVED' && r.b.versions[0].approvedBy?.startsWith('acu-apr-'), `aprobado por otra persona con payroll.accumulators.approve → ${r.s} ${msg(r)}`);
r = await req('POST', `/accumulators/versions/${v1}/activate`, {}, T);
ok(r.s === 201 && r.b.versions[0].status === 'ACTIVE', `activado (vigente desde ${FROM}) → ${r.s} ${msg(r)}`);
out.accumulator = { id: ACC.id, code: ACC.code, v1 };

// SoD: quien prepara y envía no aprueba aunque tenga el permiso.
r = await req('POST', '/accumulators', { code: `SOD_${SFX}`.toUpperCase(), name: 'Segregación', category: 'INFORMATIVO', legalEntityId: LE1 }, APR2);
const SOD = r.b;
r = await req('POST', `/accumulators/${SOD.id}/versions`, { effectiveFrom: FROM, stage: 'POST', members: [{ selector: 'CUADRANTE', value: 'NO_IMP_NO_TRIB' }] }, APR2);
const sodv = r.b?.versions?.[0]?.id;
await req('POST', `/accumulators/versions/${sodv}/submit`, {}, APR2);
r = await req('POST', `/accumulators/versions/${sodv}/approve`, {}, APR2);
ok(r.s === 403 && /Segregación/.test(msg(r)), `quien preparó y envió no aprueba (segregación por persona) → ${r.s} ${msg(r)}`);
r = await req('POST', `/accumulators/versions/${sodv}/reject`, { reason: 'Prueba de rechazo' }, APR);
ok(r.s === 201 && r.b.versions[0].status === 'REJECTED', `otra persona rechaza con motivo → ${r.s} ${msg(r)}`);

// ── 5–6. Referencia desde fórmulas y prevención de ciclos ──────────────────────────────────────────────
console.log('\n5–6. Referencias desde fórmulas y ciclos');
const TOKEN = `ACUM_${ACC.code}`;
r = await req('POST', '/payroll-formulas/validate', { conceptId: cAgui.id, formulaExpression: `${TOKEN} * 0.15`, effectiveFrom: FROM, stage: 'PRE' }, T);
ok((r.b?.errors ?? []).some((e) => /misma empresa/.test(e)), `una fórmula sin empresa no lee un acumulador local: ${(r.b?.errors ?? []).find((e) => /empresa/.test(e))}`);
r = await req('POST', '/payroll-formulas/validate', { conceptId: cAgui.id, formulaExpression: 'ACUM_HAB_IMP_TRIB * 0.15', effectiveFrom: FROM, legalEntityId: LE1, laborRegimeId: R_CT, stage: 'PRE' }, T);
ok((r.b?.errors ?? []).some((e) => /etapa PRE solo se leen acumuladores locales/.test(e)), 'en PRE no se lee un acumulador legal (todavía no existe): rechazado');
r = await formula(cAgui, `${TOKEN} * 0.15`);
ok(r.s === 201, `fórmula PRE AGUINALDO = ${TOKEN} × 0,15 validada y activa → ${r.s} ${r.step ?? ''} ${msg(r)}`);

// Ciclo: el aguinaldo dentro de su propia base.
r = await req('POST', `/accumulators/${ACC.id}/validate`, { effectiveFrom: '2027-01-01', stage: 'PRE', members: [...members, { selector: 'CONCEPTO', value: C.AGUI }] }, T);
ok((r.b?.errors ?? []).some((e) => /Dependencia circular/.test(e) && e.includes(C.AGUI)), `ciclo directo rechazado antes de activar: ${(r.b?.errors ?? []).find((e) => /circular/.test(e))}`);
// Ciclo indirecto: un acumulador que incluye al aguinaldo, como miembro de la base.
r = await req('POST', '/accumulators', { code: `IND_${SFX}`.toUpperCase(), name: 'Indirecto', category: 'BASE', legalEntityId: LE1, laborRegimeId: R_CT }, T);
const IND = r.b;
r = await req('POST', `/accumulators/${IND.id}/versions`, { effectiveFrom: FROM, stage: 'PRE', members: [{ selector: 'CONCEPTO', value: C.AGUI }] }, T);
r = await req('POST', `/accumulators/${ACC.id}/validate`, { effectiveFrom: '2027-01-01', stage: 'PRE', members: [...members, { selector: 'ACUMULADOR', value: IND.code }] }, T);
ok((r.b?.errors ?? []).some((e) => /Dependencia circular/.test(e) && e.includes(IND.code)), `ciclo indirecto (vía otro acumulador) rechazado: ${(r.b?.errors ?? []).find((e) => /circular/.test(e))}`);
// Duplicación involuntaria.
r = await req('POST', `/accumulators/${IND.id}/validate`, { effectiveFrom: FROM, stage: 'PRE', members: [{ selector: 'ACUMULADOR', value: ACC.code }, { selector: 'CONCEPTO', value: 'SUELDO_BASE' }] }, T);
ok((r.b?.errors ?? []).some((e) => /SUELDO_BASE se sumaría 2 veces/.test(e)), `duplicación involuntaria rechazada: ${(r.b?.errors ?? []).find((e) => /Duplicación/.test(e))}`);

// ── 7. Un concepto en varios acumuladores locales (otro local POST con factor y signo) ──────────────────
r = await req('POST', '/accumulators', { code: `BONO_VAC_${SFX}`.toUpperCase(), name: 'Base bono de vacaciones', purpose: 'Bono de vacaciones', category: 'BASE', legalEntityId: LE1 }, T);
const VAC = r.b;
r = await req('POST', `/accumulators/${VAC.id}/versions`, { effectiveFrom: FROM, stage: 'POST', members: [{ selector: 'CONCEPTO', value: 'SUELDO_BASE', factor: 0.5 }, { selector: 'CONCEPTO', value: C.RESP }, { selector: 'CONCEPTO', value: C.COLA, sign: -1 }] }, T);
const vacv = r.b?.versions?.[0]?.id;
await req('POST', `/accumulators/versions/${vacv}/submit`, {}, T); await req('POST', `/accumulators/versions/${vacv}/approve`, {}, APR);
r = await req('POST', `/accumulators/versions/${vacv}/activate`, {}, T);
ok(r.s === 201, `segundo local (SUELDO_BASE × 0,5 + responsabilidad − colación) activo → ${r.s} ${msg(r)}`);

// ── 13. Simulación (sin escribir nóminas) ─────────────────────────────────────────────────────────────
console.log('\n13. Simulación y análisis de impacto');
const resultsBeforeSim = (await one(`select count(*)::int n from "PayrollResult"`)).n;
r = await req('POST', `/accumulators/versions/${v1}/simulate`, { lines: [{ conceptCode: 'SUELDO_BASE', amount: 800000 }, { conceptCode: C.RESP, amount: 120000 }, { conceptCode: C.ANTIG, amount: 80000 }, { conceptCode: C.COLA, amount: 50000 }] }, T);
const sim = r.b;
ok(r.s === 201 && sim.value === '1000000', `simulación: resultado ${sim?.value} (esperado 1.000.000)`);
ok(sim?.notSelected?.some((x) => x.conceptCode === C.COLA) && sim?.included?.length === 3, 'simulación: conceptos incorporados (3) y no seleccionados (colación)');
ok(sim?.readers?.some((x) => x.concept === C.AGUI && x.simulated === '150000'), `simulación: la fórmula del aguinaldo daría ${sim?.readers?.find((x) => x.concept === C.AGUI)?.simulated} (esperado 150.000)`);
ok(sim?.dependencies?.dependents?.includes(`C:${C.AGUI}`) && sim?.processes?.some((p) => p.id === decProc.id && p.affected), 'impacto: dependientes (aguinaldo) y procesos potencialmente afectados (diciembre)');
ok((await one(`select count(*)::int n from "PayrollResult"`)).n === resultsBeforeSim, 'la simulación no escribió liquidaciones');
out.simulation = sim;

// ── Cálculo real de diciembre ─────────────────────────────────────────────────────────────────────────
console.log('\nCálculo de nómina de diciembre (motor real, copia)');
r = await req('POST', `/payroll-processes/${decProc.id}/calculate`, { scope: 'EMPLOYEE', employeeIds: [emp], description: 'ACUM-01 caso aguinaldo (copia)' }, T);
if (r.s >= 300) r = await req('POST', `/payroll-processes/${decProc.id}/calculate`, { scope: 'GLOBAL', description: 'ACUM-01 caso aguinaldo (copia)' }, T);
ok(r.s === 201 || r.s === 200, `cálculo del proceso de diciembre → ${r.s} ${msg(r)}`);
const res = await one(`select id, "isBlocked", "totalEarnings"::text te, "totalPensionable"::text tp, "totalTaxable"::text tt, "calculationBlocks"::text cb from "PayrollResult" where "processId" = $1 and "employeeId" = $2 and "isCurrent"`, decProc.id, emp);
const lines = Object.fromEntries((await all(`select "conceptCode" c, sum(amount)::text a from "PayrollResultDetail" where "payrollResultId" = $1 group by 1`, res?.id ?? '')).map((x) => [x.c, x.a]));
out.result = { res, lines };
ok(Number(lines.SUELDO_BASE) === 800000 && Number(lines[C.RESP]) === 120000 && Number(lines[C.ANTIG]) === 80000, `líneas: sueldo ${lines.SUELDO_BASE}, responsabilidad ${lines[C.RESP]}, antigüedad ${lines[C.ANTIG]}`);
ok(Number(lines[C.AGUI]) === 150000, `AGUINALDO calculado por el motor con el acumulador local = ${lines[C.AGUI]} (esperado 150.000)`);
const accs = Object.fromEntries((await all(`select "accumulatorCode" c, value::text v, "accumulatorVersionId" vid, kind, detail from "PayrollResultAccumulator" where "payrollResultId" = $1`, res?.id ?? '')).map((x) => [x.c, x]));
ok(Number(accs[ACC.code]?.v) === 1000000 && accs[ACC.code]?.vid === v1 && accs[ACC.code]?.kind === 'LOCAL', `acumulador persistido en la liquidación: ${accs[ACC.code]?.v} con su versión v1 (trazabilidad)`);
ok(Number(accs[VAC.code]?.v) === 400000 + 120000 - 50000, `el mismo concepto en otro local: ${VAC.code} = ${accs[VAC.code]?.v} (800.000 × 0,5 + 120.000 − 50.000)`);
// ── 8. Independencia de los legales y cuadraturas ──
const q = ['HAB_IMP_TRIB', 'HAB_IMP_NO_TRIB', 'HAB_NO_IMP_TRIB', 'HAB_NO_IMP_NO_TRIB'].map((c) => Number(accs[c]?.v ?? NaN));
out.quadrants = q;
ok(q[0] === 800000 + 120000 + 80000 + 150000 && q[3] === 50000, `cuadrantes legales: IT ${q[0]} (incluye el aguinaldo por sus propios atributos), INT ${q[1]}, NIT ${q[2]}, NINT ${q[3]}`);
ok(q.reduce((s, x) => s + x, 0) === Number(res.te), `Σ cuatro cuadrantes = total de haberes de la liquidación (${res.te})`);
const cuad = accs.HAB_IMP_TRIB?.detail?.cuadratura;
ok(cuad?.ok === true && cuad.checks.every((c) => c.ok !== false), `cuadraturas legales y derivadas sin diferencias (${cuad?.checks?.length} controles)`);
const flagsAfter = await all(`select code, "pensionTaxable", "healthTaxable", "afcTaxable", "incomeTaxable", category::text, "debitAccount", "creditAccount" from "PayrollConcept" where code = any($1) order by code`, Object.values(C).concat(['SUELDO_BASE']));
ok(JSON.stringify(flagsAfter) === JSON.stringify(flagsBefore), 'incluir conceptos en acumuladores locales no cambió su imponibilidad, tributabilidad ni clasificación contable');

// ── 9. Protección de versiones históricas y nueva versión ─────────────────────────────────────────────
console.log('\n9. Versiones históricas');
let e = await client.query(`update "PayrollAccumulatorMember" set factor = 2 where "versionId" = $1`, [v1]).then(() => null, (x) => x.message);
ok(/ACUM_VERSION_GUARD/.test(e ?? ''), `la base rechaza modificar la composición de una versión activa: ${e}`);
e = await client.query(`update "PayrollAccumulatorVersion" set "effectiveFrom" = '2026-01-01' where id = $1`, [v1]).then(() => null, (x) => x.message);
ok(/ACUM_VERSION_GUARD/.test(e ?? ''), 'la base rechaza cambiar la vigencia de una versión activa');
e = await client.query(`delete from "PayrollAccumulator" where id = $1`, [ACC.id]).then(() => null, (x) => x.message);
ok(/ACUM_GUARD/.test(e ?? ''), 'la base rechaza la eliminación física de un acumulador usado');
e = await client.query(`update "PayrollAccumulatorAudit" set action = 'X' where "accumulatorId" = $1`, [ACC.id]).then(() => null, (x) => x.message);
ok(/ACUM_AUDIT_GUARD/.test(e ?? ''), 'la auditoría es inmutable');
r = await req('POST', `/accumulators/${ACC.id}/versions`, { effectiveFrom: '2027-01-01', stage: 'PRE', rounding: 'PESO', members: [{ selector: 'CONCEPTO', value: 'SUELDO_BASE' }, { selector: 'CONCEPTO', value: C.RESP }, { selector: 'CONCEPTO', value: C.ANTIG, factor: 0.5 }] }, T);
const v2 = r.b?.versions?.[0]?.id;
await req('POST', `/accumulators/versions/${v2}/submit`, {}, T); await req('POST', `/accumulators/versions/${v2}/approve`, {}, APR);
r = await req('POST', `/accumulators/versions/${v2}/activate`, {}, T);
ok(r.s === 201 && r.b.versions.find((x) => x.id === v1).effectiveTo?.startsWith('2026-12-31'), `v2 desde 2027-01-01 (antigüedad × 0,5); v1 rige hasta el 31-12-2026 → ${r.s} ${msg(r)}`);
r = await req('POST', `/accumulators/versions/${v2}/simulate`, { payrollResultId: res.id }, T);
ok(r.s === 201 && r.b.value === '960000' && r.b.diff.changed.some((x) => x.includes(C.ANTIG)), `simulación de v2 sobre la liquidación real: ${r.b?.value}; diferencias con v1: ${r.b?.diff?.changed?.join(', ')}`);
r = await req('POST', `/payroll-processes/${decProc.id}/calculate`, { scope: 'EMPLOYEE', employeeIds: [emp], description: 'Recálculo tras v2 (copia)' }, T);
if (r.s >= 300) r = await req('POST', `/payroll-processes/${decProc.id}/calculate`, { scope: 'GLOBAL', description: 'Recálculo tras v2 (copia)' }, T);
const res2 = await one(`select id from "PayrollResult" where "processId" = $1 and "employeeId" = $2 and "isCurrent"`, decProc.id, emp);
const acc2 = await one(`select value::text v, "accumulatorVersionId" vid from "PayrollResultAccumulator" where "payrollResultId" = $1 and "accumulatorCode" = $2`, res2.id, ACC.code);
ok(Number(acc2?.v) === 1000000 && acc2?.vid === v1, `diciembre recalculado sigue usando v1 (vigente en el período): ${acc2?.v}`);

// ── 10. Aislamiento entre empresas ────────────────────────────────────────────────────────────────────
console.log('\n10. Aislamiento entre empresas');
r = await req('GET', '/accumulators', null, OTRA);
ok(r.s === 200 && !r.b.some((x) => x.legalEntityId === LE1) && r.b.some((x) => x.kind === 'LEGAL'), 'otra empresa ve los comunes y legales, no los locales de LE-001');
r = await req('GET', `/accumulators/${ACC.id}`, null, OTRA);
ok(r.s === 403, `otra empresa no consulta el local de LE-001 → ${r.s}`);
r = await req('POST', '/payroll-formulas/validate', { conceptId: cAgui.id, formulaExpression: `${TOKEN} * 0.15`, effectiveFrom: FROM, legalEntityId: LE2, stage: 'PRE' }, T);
ok((r.b?.errors ?? []).some((x) => /otra empresa/.test(x)), `una fórmula de otra empresa no lee el local: ${(r.b?.errors ?? []).find((x) => /empresa/.test(x))}`);
r = await req('POST', '/accumulators', { code: ACC.code, name: 'Mismo código en otra empresa', category: 'BASE', legalEntityId: LE2 }, GLOB);
ok(r.s === 201 && r.b.legalEntityId === LE2, `el código es único por empresa: otra empresa puede usar ${ACC.code} → ${r.s} ${msg(r)}`);

// ── 12. Protección de acumuladores con dependencias activas ────────────────────────────────────────────
console.log('\n12. Dependencias activas');
r = await req('POST', `/accumulators/${ACC.id}/inactivate`, { effectiveTo: '2027-03-31', reason: 'Prueba' }, T);
ok(r.s === 400 && /Dependencias vigentes/.test(msg(r)) && msg(r).includes(C.AGUI), `no se inactiva mientras la fórmula del aguinaldo lo lea → ${r.s} ${msg(r)}`);
r = await req('PATCH', `/accumulators/${ACC.id}`, { isActive: false }, T);
ok(r.s === 400, `un acumulador que ya rigió no se desactiva sin fecha → ${r.s} ${msg(r)}`);
r = await req('POST', `/accumulators/${VAC.id}/inactivate`, { effectiveTo: '2027-06-30', reason: 'Fin del beneficio (prueba)' }, T);
ok(r.s === 201 && r.b.versions[0].status === 'INACTIVE' && r.b.versions[0].effectiveTo.startsWith('2027-06-30'), `sin dependencias: inactivado con fecha efectiva 30-06-2027 → ${r.s} ${msg(r)}`);
r = await req('POST', `/accumulators/${ACC.id}/inactivate`, { effectiveTo: '2026-10-31', reason: 'Prueba' }, T);
ok(r.s === 400 && /cerrada|anterior/.test(msg(r)), `no se acorta la vigencia sobre períodos cerrados o anteriores → ${r.s} ${msg(r)}`);

// ── Acumuladores legales: editables con exclusividad y coherencia legal ─────────────────────────────
console.log('\nLegales editables (exclusividad)');
const LEG = await one(`select id from "PayrollAccumulator" where code = 'HAB_IMP_TRIB'`);
r = await req('POST', `/accumulators/${LEG.id}/validate`, { effectiveFrom: '2027-01-01', stage: 'POST', members: [{ selector: 'CUADRANTE', value: 'IMP_TRIB' }, { selector: 'CONCEPTO', value: C.COLA }] }, GLOB);
ok((r.b?.errors ?? []).some((x) => x.includes(C.COLA) && /Definición técnica de haberes/.test(x)), `un haber no imponible no entra a HAB_IMP_TRIB: ${(r.b?.errors ?? [])[0]}`);
r = await req('POST', `/accumulators/${LEG.id}/validate`, { effectiveFrom: '2027-01-01', stage: 'POST', members: [{ selector: 'CUADRANTE', value: 'IMP_TRIB' }, { selector: 'CONCEPTO', value: C.RESP, include: false }] }, GLOB);
ok((r.b?.errors ?? []).some((x) => /Exclusividad/.test(x) && x.includes(C.RESP)), `excluir un haber imponible y tributable lo dejaría sin cuadrante: rechazado`);
r = await req('POST', `/accumulators/${LEG.id}/versions`, { effectiveFrom: '2027-01-01', stage: 'POST', members: [{ selector: 'CUADRANTE', value: 'IMP_TRIB' }, { selector: 'CONCEPTO', value: C.RESP }] }, T);
ok(r.s === 403, `editar un legal exige alcance global → ${r.s}`);
r = await req('POST', `/accumulators/${LEG.id}/versions`, { effectiveFrom: '2027-01-01', stage: 'POST', members: [{ selector: 'CUADRANTE', value: 'IMP_TRIB' }, { selector: 'CONCEPTO', value: C.RESP }] }, GLOB);
ok(r.s === 201 && r.b.versions[0].status === 'DRAFT', `un legal es editable: borrador con su cuadrante y un concepto explícito coherente → ${r.s} ${msg(r)}`);
const legv = r.b?.versions?.[0]?.id;
r = await req('POST', `/accumulators/versions/${legv}/activate`, {}, GLOB);
ok(r.s === 400 && /aprobado/.test(msg(r)), 'un legal se activa solo tras aprobación de otra persona');
await req('POST', `/accumulators/versions/${legv}/submit`, {}, GLOB);
r = await req('POST', `/accumulators/versions/${legv}/approve`, {}, GLOB);
ok(r.s === 403, `quien preparó el legal no lo aprueba (segregación) → ${r.s}`);
r = await req('POST', `/accumulators/versions/${legv}/reject`, { reason: 'Prueba: se conserva la v1' }, GLOBAPR);
ok(r.s === 201, `rechazo del borrador legal por otra persona (la v1 sigue vigente) → ${r.s} ${msg(r)}`);
r = await req('POST', `/accumulators/${(await one(`select id from "PayrollAccumulator" where code = 'BASE_AFP'`)).id}/versions`, { effectiveFrom: '2027-01-01', members: [{ selector: 'CONCEPTO', value: 'SUELDO_BASE' }] }, GLOB);
ok(r.s === 400 && /ruta legal/.test(msg(r)), `un acumulador del SISTEMA (base topada) sigue de solo lectura → ${r.s}`);

// ── Historial y auditoría ──
r = await req('GET', `/accumulators/${ACC.id}/history`, null, T);
const actions = (r.b?.audits ?? []).map((a) => a.action);
ok(['CREAR', 'VERSION', 'EDITAR_BORRADOR', 'ENVIAR', 'APROBAR', 'ACTIVAR', 'SIMULAR'].every((a) => actions.includes(a)) && r.b.usage.some((x) => x.versionId === v1 && x.results >= 1), `historial y auditoría: ${[...new Set(actions)].join(', ')}; v1 usada en ${r.b?.usage?.find((x) => x.versionId === v1)?.results} liquidación(es)`);
r = await req('GET', '/accumulators/dependencies', null, T);
const dep = r.b?.find((x) => x.code === ACC.code);
ok(dep?.readers?.some((x) => x.concept === C.AGUI) && [C.RESP, C.ANTIG, 'SUELDO_BASE'].every((c) => dep.feeds.includes(c)), `dependencias: lo alimentan ${dep?.feeds?.join(', ')}; lo lee ${dep?.readers?.map((x) => x.concept).join(', ')}`);
r = await req('GET', '/payroll-engine/algorithms', null, T);
const catalogVar = (r.b?.variables?.accumulators ?? []).find((x) => x.code === TOKEN && x.legalEntityId === LE1);
ok(!(r.b?.variables?.accumulators ?? []).some((x) => x.code === TOKEN && x.legalEntityId !== LE1), 'el catálogo de variables no muestra locales de empresas fuera del alcance del usuario');
ok(catalogVar?.availableInPre === true && catalogVar.legalEntityId === LE1, `el catálogo de variables de las fórmulas ofrece ${TOKEN} (PRE, empresa LE-001) → ${r.s} ${catalogVar ? JSON.stringify(catalogVar) : msg(r)}`);
// Protección de nóminas cerradas: noviembre 2026 está cerrado en LE-001.
r = await req('POST', '/accumulators', { code: `CERR_${SFX}`.toUpperCase(), name: 'Vigencia en período cerrado', category: 'INFORMATIVO', legalEntityId: LE1 }, T);
const CERR = r.b;
r = await req('POST', `/accumulators/${CERR.id}/versions`, { effectiveFrom: '2026-11-01', stage: 'POST', members: [{ selector: 'CONCEPTO', value: 'SUELDO_BASE' }] }, T);
const cerrv = r.b?.versions?.[0]?.id;
await req('POST', `/accumulators/versions/${cerrv}/submit`, {}, T); await req('POST', `/accumulators/versions/${cerrv}/approve`, {}, APR);
r = await req('POST', `/accumulators/versions/${cerrv}/activate`, {}, T);
ok(r.s === 400 && /nómina cerrada/.test(msg(r)), `no se activa una versión cuya vigencia alcanza una nómina cerrada (noviembre) → ${r.s} ${msg(r)}`);

// ── 13 (regresión) / integridad histórica ──
out.historyAfter = await histHash();
const before = out.historyBefore;
const oldOnly = await all(`select "payrollResultId", "accumulatorCode", "accumulatorVersionId", value::text v, detail::text d from "PayrollResultAccumulator" where "payrollResultId" in (select id from "PayrollResult" where "processId" <> $1) order by 1, 2`, decProc.id);
const resOld = await all(`select id, "totalEarnings"::text, "totalDeductions"::text, "netAmount"::text, "totalPensionable"::text, "totalTaxable"::text from "PayrollResult" where "processId" <> $1 order by id`, decProc.id);
const detOld = await all(`select "payrollResultId", "conceptCode", amount::text, pensionable, "incomeTaxable" from "PayrollResultDetail" where "payrollResultId" in (select id from "PayrollResult" where "processId" <> $1) order by 1, 2, 3`, decProc.id);
const histNow = crypto.createHash('sha256').update(JSON.stringify([oldOnly, resOld, detOld])).digest('hex');
ok(histNow === before.hash, `resultados históricos intactos (${before.results} liquidaciones, ${before.accumulators} acumulados, ${before.details} líneas; huella ${before.hash.slice(0, 12)}…)`);

out.pass = pass; out.fail = fail; out.evidence = evidence;
fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
console.log(`\n${pass} OK, ${fail} FALLA`);
if (fail) { console.log('Fallas:\n- ' + failures.join('\n- ')); console.log(log.split('\n').filter((l) => /rror|Exception/.test(l)).slice(-15).join('\n')); }
await client.end(); proc.kill();
process.exit(fail ? 1 : 0);
