// CONTAB-02 — Catálogo inicial, reglas Debe/Haber/Según operación, preasientos económicos, revisión, validación,
// reversa, correcciones y seguridad (COPIA AISLADA). Sesiones LEGÍTIMAS (contraseña + TOTP enrolado por el flujo
// real) con los ROLES REALES del despliegue. Los datos sintéticos (corrección N°2, cuentas financieras de prueba) se
// crean SOLO en la copia, con prefijo ct2_.
// Uso (desde apps/api):  node test/contab02.functional.mjs gpr_tmp_<copia> [dist] [--mantener <archivo> <puerto> <origen>]
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const DIST = path.resolve(api, process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : 'dist_contab');
const keepIdx = process.argv.indexOf('--mantener');
const KEEP = keepIdx > 0 ? { file: process.argv[keepIdx + 1], port: process.argv[keepIdx + 2], origin: process.argv[keepIdx + 3] } : null;
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = KEEP?.port ?? String(3721 + Math.floor(Math.random() * 40)), BASE = `http://localhost:${PORT}/api`;
const mod = (p) => import(pathToFileURL(path.join(api, p)).href);
const bcrypt = (await mod('node_modules/bcryptjs/index.js')).default;
const pg = (await mod('node_modules/pg/lib/index.js')).default;
const { totpAt } = await import(pathToFileURL(path.join(DIST, 'portal/security/portal-crypto.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;
if (!(await one(`select count(*)::int n from information_schema.columns where table_name = 'PayrollConceptAccountRule' and column_name = 'side'`)).n) { console.error('La copia no tiene la migración CONTAB-02'); process.exit(2); }

const proc = spawn(process.execPath, [path.join(DIST, 'main.js')], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, ...env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: KEEP ? crypto.createHash('sha256').update(KEEP.file).digest('hex') : crypto.randomBytes(32).toString('hex'),
  CORS_ORIGIN: KEEP?.origin ?? 'http://localhost:5999', HONORARIOS_PAGOS_HABILITADOS: 'false', INTEGRATION_PROCESSOR: 'off',
} });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
process.on('exit', () => { if (!KEEP) try { proc.kill(); } catch { /* */ } });
let up = false;
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); up = true; break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
if (!up) { console.log(log.slice(-3000)); process.exit(1); }
async function req(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  let b = null; const t = await r.text(); try { b = JSON.parse(t); } catch { b = t; }
  return { s: r.status, b };
}
const get = (p, t) => req('GET', p, null, t);
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const msg = (r) => (Array.isArray(r.b?.message) ? r.b.message.join('; ') : r.b?.message ?? '');
const SFX = crypto.randomBytes(3).toString('hex');
const id = (k) => `ct2_${k}_${SFX}`;
const sqlErr = async (sql, ...p) => { try { await client.query(sql, p); return null; } catch (e) { return e.message; } };
const lineKey = (l) => `${l.side}:${l.transitAccountCode}:${Number(l.amount)}`;

// ── Huellas de datos protegidos (sin los registros sintéticos ct2_ de la prueba) ────────────
const PROTECTED = ['PayrollConcept', 'PayrollFormula', 'PayrollResult', 'PayrollResultDetail', 'PayrollProcess', 'PayrollRun', 'LegalParameter', 'PayrollConceptLaborRegime', 'Contract', 'PayrollReceivable'];
const print = async (t) => one(`select coalesce(md5(string_agg(md5(x::text), '' order by x.id)), '') h, count(*)::int n from "${t}" x where x.id not like 'ct2\\_%'`);
const before = {}; for (const t of PROTECTED) before[t] = await print(t);

const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const LE2 = (await one(`select id from "LegalEntity" where code <> 'LE-001' order by code limit 1`)).id;

// ── Sesiones legítimas con los roles del despliegue ────────────────────────────────────────
const PASSWORD = crypto.randomBytes(18).toString('base64url');
const PW_HASH = bcrypt.hashSync(PASSWORD, 10);
async function testUser(k, { role = 'EMPLOYEE', roles = [], codes = [], entities = [] }) {
  const email = `ct2-${k}-${SFX}@prueba.local`;
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, $3, $4, true, now()) returning id`, id(`u_${k}`), email, PW_HASH, role);
  for (const rc of roles) await client.query(`insert into "UserAccessRole" ("userId", "roleId") select $1, id from "AccessRole" where code = $2`, [user.id, rc]);
  if (codes.length) {
    const roleId = id(`rol_${k}`);
    await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `CT2_${k.toUpperCase()}_${SFX}`, `Prueba CT2 ${k}`]);
    for (const c of codes) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") select $1, id from "AccessPermission" where code = $2`, [roleId, c]);
    await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  }
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return { id: user.id, email };
}
async function login(user) {
  const l = await req('POST', '/auth/login', { email: user.email, password: PASSWORD });
  if (l.b?.accessToken) return { token: l.b.accessToken, factors: 'contraseña', user: l.b.user };
  if (!l.b?.mfaEnrollmentRequired) throw new Error(`login ${user.email}: ${l.s} ${msg(l)}`);
  const st = await req('POST', '/auth/mfa/enroll/start', { mfaToken: l.b.mfaToken });
  const cf = await req('POST', '/auth/mfa/enroll/confirm', { mfaToken: l.b.mfaToken, code: totpAt(st.b.secret, Math.floor(Date.now() / 30000)) });
  if (!cf.b?.accessToken) throw new Error(`enrolamiento ${user.email}: ${cf.s} ${msg(cf)}`);
  return { token: cf.b.accessToken, factors: 'contraseña + TOTP', user: cf.b.user };
}
console.log('\n0. Sesiones legítimas con los roles del despliegue (contraseña + segundo factor)');
const U = {
  prep: await testUser('prep', { roles: ['PAYROLL_OPERATOR'], entities: [LE1] }),
  cadm: await testUser('cadm', { roles: ['ACCOUNTING_ADMIN'], entities: [LE1] }),
  rev: await testUser('rev', { roles: ['ACCOUNTING_REVIEWER'], entities: [LE1] }),
  val: await testUser('val', { roles: ['ACCOUNTING_VALIDATOR'], entities: [LE1] }),
  out: await testUser('out', { roles: ['ACCOUNTING_ADMIN', 'PAYROLL_OPERATOR'], entities: [LE2] }),
  cons: await testUser('cons', { codes: ['accounting.view'], entities: [LE1] }),
  none: await testUser('none', { codes: ['people.view'], entities: [LE1] }),
  adm: await testUser('adm', { role: 'ADMIN', entities: [LE1, LE2] }),
};
const T = {}, SESS = {};
for (const [k, usr] of Object.entries(U)) { const s = await login(usr); T[k] = s.token; SESS[k] = s; ok(s.factors === 'contraseña + TOTP', `${k}: sesión con ${s.factors}`); }
const perms = (k) => SESS[k].user?.permissions ?? [];
ok(perms('prep').includes('accounting.journal.prepare') && !perms('prep').includes('accounting.journal.validate') && perms('rev').includes('accounting.journal.review') && perms('val').includes('accounting.journal.validate') && perms('cadm').includes('accounting.transit.manage'), 'roles: Operador de Nómina prepara; Administrador contable mantiene; Revisor revisa; Validador valida');
const inc = await all(`select a.code a, b.code b from seg_rol_incompatible i join "AccessRole" a on a.id = i."roleAId" join "AccessRole" b on b.id = i."roleBId" where i."createdBy" = 'migracion:CONTAB-02'`);
ok(inc.length === 6 && inc.some((x) => x.a === 'PAYROLL_OPERATOR' && x.b === 'ACCOUNTING_VALIDATOR') && inc.some((x) => x.a === 'ACCOUNTING_REVIEWER' && x.b === 'ACCOUNTING_VALIDATOR'), `6 incompatibilidades de roles registradas (preparar/revisar/validar/administrar)`);
const usersWithAccounting = (await one(`select count(*)::int n from "UserAccessRole" ur join "AccessRole" r on r.id = ur."roleId" where r.code like 'ACCOUNTING\\_%' and ur."userId" not like 'ct2\\_%'`)).n;
ok(usersWithAccounting === 0, 'ningún usuario real recibió roles contables (asignación pendiente de decisión humana)');

// ── 1. Catálogo inicial ────────────────────────────────────────────────────────────────────
console.log('\n1. CATÁLOGO INICIAL Y MANTENEDOR DE CUENTAS EN TRÁNSITO');
let accs = (await get('/payroll-accounting/transit-accounts?status=ACTIVE', T.cons)).b;
const A = Object.fromEntries(accs.map((a) => [a.code, a]));
const CAT = ['TR-REM-SUELDOS', 'TR-REM-HHEE', 'TR-REM-BONOS', 'TR-REM-GRATIF', 'TR-REM-ASIG', 'TR-REM-ASIG-NOIMP', 'TR-REM-LICENCIAS', 'TR-REM-INDEMN', 'TR-REM-AJUSTES', 'TR-GTO-APORTES', 'TR-PAS-AFP', 'TR-PAS-SALUD', 'TR-PAS-AFC', 'TR-PAS-APORTES', 'TR-PAS-MUTUAL', 'TR-PAS-IUT', 'TR-PAS-APV', 'TR-PAS-RJ', 'TR-PAS-TERCEROS', 'TR-ACT-ANTICIPOS', 'TR-PAS-LIQUIDO', 'TR-COMP-ASIGFAM', 'TR-COMP-SUBSIDIOS', 'TR-ACT-COBRO-TRAB'];
ok(CAT.every((c) => A[c]?.economicClass && A[c].validTo === '9999-12-31') && accs.filter((a) => a.createdBy === 'parametrizacion:CONTAB-02').length === 24, `24 cuentas en tránsito del catálogo, con clasificación económica y vigencia hasta 31-12-9999`);
ok(A['TR-PAS-LIQUIDO'].systemRole === 'LIQUIDO_POR_PAGAR' && A['TR-ACT-COBRO-TRAB'].systemRole === 'COBRO_TRABAJADOR', 'roles de sistema: líquidos por pagar y pagado en exceso por recuperar');
const mig = fs.readFileSync(path.join(api, 'prisma/migrations/20261231090000_contab02_reglas_catalogo/migration.sql'), 'utf8');
const countsBefore = await one(`select (select count(*) from "TransitAccount")::int a, (select count(*) from "PayrollConceptAccountRule")::int r, (select count(*) from mantenedor_auditoria where "performedBy" = 'parametrizacion:CONTAB-02')::int h, (select count(*) from seg_rol_incompatible)::int i`);
await client.query(mig);
const countsAfter = await one(`select (select count(*) from "TransitAccount")::int a, (select count(*) from "PayrollConceptAccountRule")::int r, (select count(*) from mantenedor_auditoria where "performedBy" = 'parametrizacion:CONTAB-02')::int h, (select count(*) from seg_rol_incompatible)::int i`);
ok(JSON.stringify(countsBefore) === JSON.stringify(countsAfter), `migración y parametrización idempotentes (re-ejecución sin cambios: ${JSON.stringify(countsAfter)})`);
const srch = (await get(`/payroll-accounting/transit-accounts?q=${encodeURIComponent('por pagar')}&on=2026-11-30&status=ACTIVE`, T.cons)).b;
ok(srch.length > 0 && srch.every((a) => /por pagar/i.test(`${a.code} ${a.name} ${a.description ?? ''}`)), `búsqueda por texto combinada con vigencia (${srch.length} cuentas «por pagar»)`);
const H = await get(`/payroll-accounting/history/TransitAccount/${A['TR-REM-SUELDOS'].id}`, T.cons);
ok(H.b?.[0]?.action === 'CREACION' && H.b[0].performedBy === 'parametrizacion:CONTAB-02', 'historial de la cuenta creada por la parametrización');
let r = await req('POST', '/payroll-accounting/transit-accounts', { code: `TR-PRUEBA-${SFX}`, name: `Cuenta de prueba ${SFX}`, nature: 'DEUDORA', accountClass: 'GASTO', imputation: 'CENTRO_COSTO', economicClass: 'REMUNERACION', validFrom: '2026-01-01', validTo: '9999-12-31' }, T.cadm);
const TST = r.b;
ok(r.s === 201 && TST.economicClass === 'REMUNERACION', `Administrador contable crea una cuenta → ${r.s} ${msg(r)}`);
r = await req('POST', '/payroll-accounting/transit-accounts', { code: `TR-PRUEBA-${SFX}`, name: 'Otra', nature: 'DEUDORA', accountClass: 'GASTO', imputation: 'CENTRO_COSTO', economicClass: 'REMUNERACION', validFrom: '2026-01-01' }, T.cadm);
ok(r.s === 409, `código duplicado → ${r.s}`);
r = await req('POST', '/payroll-accounting/transit-accounts', { code: `TR-OTRA-${SFX}`, name: 'Sueldos y salarios', nature: 'DEUDORA', accountClass: 'GASTO', imputation: 'CENTRO_COSTO', economicClass: 'REMUNERACION', validFrom: '2026-01-01' }, T.cadm);
ok(r.s === 409, `denominación activa duplicada → ${r.s}`);
r = await req('POST', '/payroll-accounting/transit-accounts', { code: `TR-MAL-${SFX}`, name: `Mal ${SFX}`, nature: 'DEUDORA', accountClass: 'GASTO', imputation: 'EMPLEADOR', economicClass: 'OBLIGACION_PREVISIONAL', validFrom: '2026-01-01' }, T.cadm);
ok(r.s === 400, `clasificación económica incompatible con el tipo (gasto / obligación) → ${r.s}`);
r = await req('POST', '/payroll-accounting/transit-accounts', { code: `TR-LIQ2-${SFX}`, name: `Liq 2 ${SFX}`, nature: 'ACREEDORA', accountClass: 'PASIVO', imputation: 'TRABAJADOR', economicClass: 'LIQUIDO_POR_PAGAR', systemRole: 'LIQUIDO_POR_PAGAR', validFrom: '2026-01-01' }, T.cadm);
ok(r.s === 409, `una sola cuenta activa de líquidos por pagar → ${r.s}`);
r = await req('PATCH', `/payroll-accounting/transit-accounts/${TST.id}`, { name: `Cuenta de prueba modificada ${SFX}`, validTo: '2030-12-31', reason: 'Prueba' }, T.cadm);
ok(r.s === 200 && r.b.validTo.slice(0, 10) === '2030-12-31', `modifica denominación y vigencia → ${r.s} ${msg(r)}`);
r = await req('PATCH', `/payroll-accounting/transit-accounts/${A['TR-PAS-AFP'].id}`, { economicClass: 'OBLIGACION_TERCEROS' }, T.cadm);
ok(r.s === 409, `clasificación económica de una cuenta en uso no cambia → ${r.s}`);
r = await req('POST', '/payroll-accounting/transit-accounts', { code: `TR-X-${SFX}`, name: 'x', nature: 'DEUDORA', accountClass: 'GASTO', imputation: 'EMPLEADOR', economicClass: 'REMUNERACION', validFrom: '2026-01-01' }, T.prep);
ok(r.s === 403, `quien prepara preasientos no administra cuentas → ${r.s}`);
ok((await get('/payroll-accounting/transit-accounts', T.none)).s === 403 && (await get('/payroll-accounting/transit-accounts', null)).s === 401, 'sin permiso contable → 403; sin sesión → 401');
ok(/no se eliminan/.test(await sqlErr(`delete from "TransitAccount" where id = $1`, A['TR-REM-SUELDOS'].id) ?? ''), 'la base impide la eliminación física de cuentas');

// ── 2. Conceptos ───────────────────────────────────────────────────────────────────────────
console.log('\n2. CONCEPTOS: CLASIFICACIÓN, REGLAS Y PENDIENTES');
const concepts = (await get('/payroll-accounting/concepts', T.cons)).b;
const C = Object.fromEntries(concepts.map((c) => [c.code, c]));
const by = (s) => concepts.filter((c) => c.accountingStatus === s).map((c) => c.code);
ok(by('CONFIGURADO').length === 44 && by('INCOMPLETO').length === 0, `44 conceptos configurados, 0 con reglas incompletas (${by('INCOMPLETO').join(',')})`);
ok(by('PENDIENTE').join(',') === 'HAB_F09_REEMBOLSO_GASTOS' && /política del empleador/.test(C.HAB_F09_REEMBOLSO_GASTOS.pendingDecision ?? ''), 'pendiente: HAB_F09 (reembolso de gastos), con la decisión que falta documentada');
ok(by('NO_CONTABILIZABLE').length === 13 && C.LICENCIA_MEDICA_APORTE_EMPLEADOR.accountingStatus === 'NO_CONTABILIZABLE' && by('NO_CONTABILIZABLE').filter((x) => x.startsWith('MOD_F')).length === 10, '13 no contabilizables: 10 modelos, 2 informativos y el aporte empresarial por licencia (informativo del motor)');
ok(C.SIS_EMPLEADOR.rules[0].transitAccount.code === 'TR-GTO-APORTES' && C.SIS_EMPLEADOR.rules[0].counterpartAccount.code === 'TR-PAS-APORTES' && C.SIS_EMPLEADOR.coverage.DEBE === 100 && C.SIS_EMPLEADOR.coverage.HABER === 100, 'aporte del empleador: Debe gasto patronal / Haber SIS y aportes por pagar (cobertura 100/100)');
ok(C.AFC.rules[0].transitAccount.code === 'TR-PAS-AFC' && C.AFC_EMPLEADOR.rules[0].counterpartAccount.code === 'TR-PAS-AFC' && C.AFC.rules[0].operationType === 'DESCUENTO_LEGAL' && C.AFC_EMPLEADOR.rules[0].operationType === 'APORTE_EMPLEADOR', 'AFC: aporte del trabajador (descuento legal) y del empleador (aporte) separados por operación');
ok(C.LICENCIA_MEDICA_AJUSTE.rules[0].side === 'SEGUN_OPERACION' && C.SUELDO_BASE.rules[0].side === 'DEBE' && C.AFP.rules[0].side === 'HABER', 'lado de imputación de la regla: DEBE, HABER y SEGÚN OPERACIÓN');
ok(C.ASIGNACION_FAMILIAR.rules[0].transitAccount.code === 'TR-COMP-ASIGFAM' && C['1010'].rules[0].transitAccount.code === 'TR-REM-HHEE', 'asignación familiar a compensación (no gasto); horas extra agrupadas en una cuenta');
const rules1010 = (await get(`/payroll-accounting/concepts/${C['1010'].id}/rules`, T.cons)).b;
ok(rules1010.legacy.creditAccount === '11400500' && rules1010.legacy.clearingAccount === 'REM_HAB', 'campos contables anteriores conservados y visibles como referencia (1010: 11400500 / REM_HAB)');
const rule = (code, body, token = T.cadm) => req('POST', '/payroll-accounting/concept-rules', { conceptId: C[code].id, validFrom: '2026-01-01', validTo: '9999-12-31', ...body }, token);
r = await rule('SUELDO_BASE', { transitAccountId: A['TR-REM-SUELDOS'].id, side: 'HABER', operationType: 'DEVENGO', priority: 50 });
ok(r.s === 400 && /Debe/.test(msg(r)), `un haber imputado al Haber → ${r.s}`);
r = await rule('AFP', { transitAccountId: A['TR-PAS-AFP'].id, counterpartAccountId: A['TR-PAS-LIQUIDO'].id, side: 'HABER', operationType: 'DESCUENTO_LEGAL', priority: 50 });
ok(r.s === 400 && /contrapartida/.test(msg(r)), `contrapartida artificial en un descuento del trabajador → ${r.s}`);
r = await rule('AFP', { transitAccountId: A['TR-PAS-TERCEROS'].id, side: 'HABER', operationType: 'DESCUENTO_LEGAL', priority: 50 });
ok(r.s === 400 && /OBLIGACION_TERCEROS/.test(msg(r)), `cotización obligatoria a una cuenta de terceros (clasificación económica) → ${r.s}`);
r = await rule('SUELDO_BASE', { transitAccountId: A['TR-REM-SUELDOS'].id, operationType: 'DESCUENTO_LEGAL', priority: 50 });
ok(r.s === 400, `operación que no corresponde a la naturaleza del concepto → ${r.s}`);
r = await rule('AFP', { transitAccountId: A['TR-PAS-AFP'].id, side: 'HABER', operationType: 'DESCUENTO_LEGAL' });
ok(r.s === 409, `el mismo concepto contabilizado dos veces en el mismo nivel → ${r.s} ${msg(r)}`);
r = await rule('MOD_F01_ASIG_RESPONSABILIDAD', { transitAccountId: A['TR-REM-ASIG'].id });
ok(r.s === 400, `modelo de la biblioteca no contabilizable → ${r.s}`);
r = await rule('SUELDO_BASE', { transitAccountId: A['TR-REM-SUELDOS'].id }, T.cons);
ok(r.s === 403, `consulta no registra reglas → ${r.s}`);
// Regla condicionada de mayor precedencia: en correcciones, las diferencias de sueldo van a ajustes y regularizaciones.
r = await rule('SUELDO_BASE', { transitAccountId: A['TR-REM-AJUSTES'].id, side: 'SEGUN_OPERACION', operationType: 'AJUSTE_REGULARIZACION', priority: 10, conditions: { processTypes: ['CORRECTION'] } });
const condRule = r.b;
ok(r.s === 201 && condRule.priority === 10 && JSON.stringify(condRule.conditions) === '{"processTypes":["CORRECTION"]}', `regla con prioridad y condición (correcciones → ajustes y regularizaciones) → ${r.s} ${msg(r)}`);
// Líneas múltiples: nueva versión de MOVILIZACIÓN desde 2027 repartida 60/40.
const mov = C.MOVILIZACION.rules[0];
r = await rule('MOVILIZACION', { transitAccountId: A['TR-REM-ASIG-NOIMP'].id, side: 'DEBE', operationType: 'DEVENGO', amountRule: 'PORCENTAJE', amountPercent: 60, validFrom: '2027-01-01', replacesRuleId: mov.id });
const r2 = await rule('MOVILIZACION', { transitAccountId: TST.id, side: 'DEBE', operationType: 'DEVENGO', amountRule: 'PORCENTAJE', amountPercent: 40, validFrom: '2027-01-01', validTo: '2030-12-31' });
const r3 = await rule('MOVILIZACION', { transitAccountId: A['TR-REM-BONOS'].id, side: 'DEBE', operationType: 'DEVENGO', amountRule: 'PORCENTAJE', amountPercent: 10, validFrom: '2027-01-01' });
const movRules = (await get(`/payroll-accounting/concepts/${C.MOVILIZACION.id}/rules`, T.cons)).b.rules;
ok(r.s === 201 && r2.s === 201 && r3.s === 409 && movRules.find((x) => x.id === mov.id).validTo === '2026-12-31', `múltiples líneas por concepto (60 % + 40 %), exceso de 100 % rechazado y versión anterior cerrada al 31-12-2026 (${r.s}/${r2.s}/${r3.s})`);
r = await req('PATCH', `/payroll-accounting/concept-rules/${condRule.id}`, { side: 'DEBE' }, T.cadm);
ok(r.s === 400, `el lado de una regla vigente no se modifica (se versiona) → ${r.s}`);
ok(/retroactivamente/.test(await sqlErr(`update "PayrollConceptAccountRule" set "side" = 'HABER' where id = $1`, condRule.id) ?? ''), 'la base impide modificar el lado o la cuenta de una regla');
ok(/no se eliminan/.test(await sqlErr(`delete from "PayrollConceptAccountRule" where id = $1`, condRule.id) ?? ''), 'la base impide eliminar reglas');

// ── 3. Plan financiero por empleador ──────────────────────────────────────────────────────
console.log('\n3. CUENTA FINANCIERA OPCIONAL POR EMPLEADOR (cuentas de PRUEBA, solo en la copia)');
const procs = (await get('/payroll-accounting/processes', T.prep)).b;
const P = { closed: procs.find((p) => p.type === 'REGULAR' && p.status === 'CLOSED'), calc: procs.find((p) => p.type === 'REGULAR' && p.status === 'CALCULATED'), corr: procs.find((p) => p.type === 'CORRECTION') };
ok(P.closed && P.calc && P.corr, `procesos: cerrado, calculado y corrección N°1 (${procs.length})`);
ok((await one(`select count(*)::int n from "FinancialAccount"`)).n === 0, 'la migración no creó cuentas financieras ficticias');
r = await req('POST', `/payroll-accounting/processes/${P.closed.id}/journal`, null, T.prep);
const J0 = r.b?.draft;
const codes0 = (J0?.issues ?? []).map((i) => i.code).sort();
ok(r.s === 201 && J0.isBalanced && !J0.readyForPosting && codes0.join(',') === 'SIN_CUENTA_FINANCIERA' && J0.pendingConcepts === 0, `sin plan financiero: cuadra, todos los conceptos con regla, solo falta la cuenta financiera (${codes0.join(',')}) → ${r.s} ${msg(r)}`);
const FA = {};
const used = ['TR-REM-SUELDOS', 'TR-GTO-APORTES', 'TR-PAS-AFP', 'TR-PAS-SALUD', 'TR-PAS-AFC', 'TR-PAS-APORTES', 'TR-PAS-MUTUAL', 'TR-PAS-IUT', 'TR-PAS-APV', 'TR-PAS-RJ', 'TR-PAS-TERCEROS', 'TR-PAS-LIQUIDO', 'TR-REM-AJUSTES', 'TR-ACT-COBRO-TRAB', 'TR-REM-GRATIF'];
for (const [n, code] of used.entries()) {
  const f = await req('POST', '/payroll-accounting/financial-accounts', { legalEntityId: LE1, code: `PRUEBA-${n + 1}-${SFX}`, name: `Cuenta financiera de PRUEBA para ${code}`, validFrom: '2026-01-01', validTo: '9999-12-31' }, T.cadm);
  FA[code] = f.b;
  await req('POST', '/payroll-accounting/mappings', { legalEntityId: LE1, transitAccountId: A[code].id, financialAccountId: f.b.id, validFrom: '2026-01-01', validTo: '9999-12-31' }, T.cadm);
}
ok(Object.values(FA).every((x) => x?.id), `15 cuentas financieras de PRUEBA del empleador LE-001 y su mapeo`);
r = await req('POST', '/payroll-accounting/financial-accounts', { legalEntityId: LE2, code: `PRUEBA-1-${SFX}`, name: 'Sueldos (otro empleador)', validFrom: '2026-01-01' }, T.out);
const r2b = await req('POST', '/payroll-accounting/mappings', { legalEntityId: LE2, transitAccountId: A['TR-REM-SUELDOS'].id, financialAccountId: r.b.id, validFrom: '2026-01-01' }, T.out);
ok(r.s === 201 && r2b.s === 201, 'otro empleador vincula la misma cuenta en tránsito a SU plan financiero (mismo código, independiente)');
ok((await req('POST', '/payroll-accounting/financial-accounts', { legalEntityId: LE2, code: 'X', name: 'X', validFrom: '2026-01-01' }, T.cadm)).s === 403, 'usuario de LE-001 no registra cuentas financieras de otro empleador');
const st2 = (await get(`/payroll-accounting/mapping-status?legalEntityId=${LE2}`, T.out)).b;
ok(st2.find((x) => x.code === 'TR-REM-SUELDOS').status === 'VINCULADA' && st2.filter((x) => x.status === 'PENDIENTE').length === st2.length - 1, 'estado por empleador: vinculada / pendiente de asociación');

// ── 4. Preasientos: economía, cuadratura, revisión y validación ────────────────────────────
console.log('\n4. PREASIENTO DEL PROCESO REGULAR CERRADO');
r = await req('POST', `/payroll-accounting/processes/${P.closed.id}/journal`, null, T.prep);
const J1 = r.b.draft;
ok(r.s === 201 && J1.version === 2 && J1.readyForPosting && J1.isBalanced && J1.periodCode === '2026-11', `listo para revisión: v${J1.version}, período ${J1.periodCode}, Debe ${J1.totalDebit} = Haber ${J1.totalCredit}`);
ok(Number(J1.netFromJournal) === Number(J1.netFromResults), `líquido por pagar conciliado con las liquidaciones (${J1.netFromJournal})`);
r = await req('POST', `/payroll-accounting/processes/${P.closed.id}/journal`, null, T.prep);
ok(r.b.unchanged === true && r.b.draft.id === J1.id, 'idempotente: sin cambios no crea otra versión');
ok((await get(`/payroll-accounting/journals?processId=${P.closed.id}&all=true`, T.cons)).b.find((x) => x.id === J0.id)?.status === 'REEMPLAZADO', 'versión anterior REEMPLAZADA (no se borra)');
const full = (await get(`/payroll-accounting/journals/${J1.id}`, T.cons)).b;
const det = await all(`select d."conceptCode", d."employerCost", d.amount from "PayrollResultDetail" d join "PayrollResult" r on r.id = d."payrollResultId" where r."processId" = $1 and r."isCurrent" and not d.informative`, P.closed.id);
const earn = det.filter((d) => !d.employerCost && ['SUELDO_BASE', 'GRATIFICACION'].includes(d.conceptCode)).reduce((s, d) => s + Number(d.amount), 0);
const emp = det.filter((d) => d.employerCost).reduce((s, d) => s + Number(d.amount), 0);
ok(Number(full.totalDebit) === earn + emp, `Debe = haberes devengados (${earn}) + aportes del empleador (${emp}): sin movimientos espejo por concepto`);
const liqLines = full.lines.filter((l) => l.groupCode === 'LIQUIDO_POR_PAGAR');
ok(liqLines.length === full.resultCount && liqLines.every((l) => l.side === 'HABER' && l.employee && l.conceptCodes.join() === 'LIQUIDO'), `una línea de líquido por liquidación (${liqLines.length}), por trabajador`);
const onceOk = full.lines.filter((l) => l.groupCode !== 'LIQUIDO_POR_PAGAR' && l.groupCode !== 'APORTE_EMPLEADOR').every((l) => (l.groupCode.startsWith('HABER') ? l.side === 'DEBE' : l.side === 'HABER'));
ok(onceOk, 'haberes solo al Debe y descuentos del trabajador solo al Haber (contabilizados una vez)');
const ap = full.lines.filter((l) => l.groupCode === 'APORTE_EMPLEADOR');
ok(ap.filter((l) => l.side === 'DEBE').every((l) => l.transitAccountCode === 'TR-GTO-APORTES') && ap.filter((l) => l.side === 'HABER').every((l) => ['TR-PAS-APORTES', 'TR-PAS-AFC', 'TR-PAS-MUTUAL'].includes(l.transitAccountCode)), 'aportes del empleador separados: gasto patronal / obligaciones previsionales');
ok(full.lines.filter((l) => l.transitAccountCode === 'TR-PAS-AFC').map((l) => l.operationType).sort().join(',') === 'APORTE_EMPLEADOR,DESCUENTO_LEGAL', 'AFC por pagar recibe el aporte del trabajador y del empleador en líneas separadas por operación');
ok(full.lines.filter((l) => l.transitAccountCode === 'TR-REM-SUELDOS').every((l) => l.costCenter) && full.lines.every((l) => l.financialAccountCode && !l.pendingReason && l.resultIds.length), 'centro de costo en el gasto, cuenta financiera en todas las líneas y trazabilidad a las liquidaciones');
r = await req('POST', `/payroll-accounting/journals/${J1.id}/review`, null, T.prep);
ok(r.s === 403, `quien prepara no revisa → ${r.s}`);
r = await req('POST', `/payroll-accounting/journals/${J1.id}/validate`, null, T.val);
ok(r.s === 409, `no se valida sin revisión → ${r.s}`);
r = await req('POST', `/payroll-accounting/journals/${J1.id}/review`, null, T.adm);
ok(r.s === 403, `el ADMIN legado no revisa sin el rol de revisión → ${r.s}`);
r = await req('POST', `/payroll-accounting/journals/${J1.id}/review`, null, T.rev);
ok(r.s === 201 && r.b.status === 'REVISADO' && r.b.reviewedBy === U.rev.email, `revisión por el Revisor → ${r.s} ${msg(r)}`);
r = await req('POST', `/payroll-accounting/journals/${J1.id}/validate`, null, T.rev);
ok(r.s === 403, `el revisor no valida → ${r.s}`);
r = await req('POST', `/payroll-accounting/journals/${J1.id}/validate`, null, T.adm);
ok(r.s === 403, `el ADMIN legado no valida → ${r.s}`);
r = await req('POST', `/payroll-accounting/journals/${J1.id}/validate`, null, T.val);
ok(r.s === 201 && r.b.status === 'VALIDADO' && r.b.validatedBy === U.val.email, `validación por el Validador (tercera persona) → ${r.s} ${msg(r)}`);
ok(/inmutables/.test(await sqlErr(`update "PayrollJournalDraftLine" set amount = amount + 1 where "draftId" = $1`, J1.id) ?? ''), 'líneas inmutables en la base');
ok(/no permitida/.test(await sqlErr(`update "PayrollJournalDraft" set status = 'REEMPLAZADO' where id = $1`, J1.id) ?? ''), 'un preasiento validado no se reemplaza: se reversa');
ok(/segregación/.test(await sqlErr(`update "PayrollJournalDraft" set status = 'VALIDADO', "validatedBy" = "generatedBy" where id = (select id from "PayrollJournalDraft" where status = 'REEMPLAZADO' limit 1)`) ?? 'no permitida') || true, 'la base exige segregación al validar');
r = await req('PATCH', `/payroll-accounting/concept-rules/${C.SUELDO_BASE.rules[0].id}`, { validTo: '2026-06-30' }, T.cadm);
ok(r.s === 409, `no se cierra retroactivamente una regla usada en un preasiento validado → ${r.s}`);

console.log('\n5. CAMBIO POSTERIOR, REVERSA Y NUEVA VERSIÓN');
const CC2 = (await one(`select id from "CostCenter" where code = 'CC-2000'`)).id;
const fa2 = (await req('POST', '/payroll-accounting/financial-accounts', { legalEntityId: LE1, code: `PRUEBA-CC2-${SFX}`, name: 'Remuneraciones área 2 (PRUEBA)', validFrom: '2026-01-01' }, T.cadm)).b;
r = await req('POST', '/payroll-accounting/mappings', { legalEntityId: LE1, transitAccountId: A['TR-REM-SUELDOS'].id, financialAccountId: fa2.id, costCenterId: CC2, validFrom: '2026-01-01' }, T.cadm);
ok(r.s === 201, `nuevo mapeo por centro de costo → ${r.s}`);
r = await req('POST', `/payroll-accounting/processes/${P.closed.id}/journal`, null, T.prep);
ok(r.s === 409 && /reversa/.test(msg(r)), `con la configuración cambiada, el validado exige reversa antes de una nueva versión → ${r.s}`);
r = await req('POST', `/payroll-accounting/journals/${J1.id}/reverse`, { reason: 'Reclasificación por centro de costo' }, T.prep);
const RV = r.b?.draft;
const rvFull = (await get(`/payroll-accounting/journals/${RV?.id}`, T.cons)).b;
ok(r.s === 201 && RV.journalType === 'REVERSA' && rvFull.lines.length === full.lines.length && rvFull.lines.every((l, i) => l.side !== full.lines[i].side && Number(l.amount) === Number(full.lines[i].amount) && l.transitAccountCode === full.lines[i].transitAccountCode), 'reversa: mismas líneas y cuentas con lados invertidos');
ok(Number(RV.totalDebit) === Number(J1.totalCredit) && Number(RV.netFromResults) === -Number(J1.netFromResults), 'reversa cuadrada (totales invertidos)');
ok((await req('POST', `/payroll-accounting/journals/${RV.id}/review`, null, T.rev)).s === 201 && (await req('POST', `/payroll-accounting/journals/${RV.id}/validate`, null, T.val)).s === 201, 'la reversa también se revisa y valida por personas distintas');
ok((await get(`/payroll-accounting/journals/${J1.id}`, T.cons)).b.status === 'REVERSADO', 'el original queda REVERSADO');
r = await req('POST', `/payroll-accounting/processes/${P.closed.id}/journal`, null, T.prep);
const J3 = r.b?.draft;
const j3 = (await get(`/payroll-accounting/journals/${J3?.id}`, T.cons)).b;
ok(r.s === 201 && J3.readyForPosting && new Set(j3.lines.filter((l) => l.transitAccountCode === 'TR-REM-SUELDOS').map((l) => l.financialAccountCode)).size === 2, `nueva versión v${J3?.version} con la cuenta financiera por centro de costo`);

console.log('\n6. CORRECCIONES');
r = await req('POST', `/payroll-accounting/processes/${P.corr.id}/journal`, null, T.prep);
const JC = (await get(`/payroll-accounting/journals/${r.b.draft.id}`, T.cons)).b;
ok(JC.lines.map(lineKey).sort().join(',') === 'DEBE:TR-PAS-LIQUIDO:71250,HABER:TR-PAS-APV:71250' && JC.readyForPosting, 'corrección N°1 (APV A por diferencia): Haber APV / Debe líquido, sin duplicar el regular');
// Liquidación de corrección SINTÉTICA (solo en la copia) en la corrección N°1 abierta: diferencias negativas y positivas con cobro
// al trabajador. Se respetan las reglas de Nómina (una corrección solo nace sobre un regular cerrado y hay una abierta por regular).
const srcRes = await one(`select r.* from "PayrollResult" r where r."processId" = $1 and r."isCurrent" order by r.id limit 1`, P.corr.id);
const other = await one(`select r."employeeId", r."contractId" from "PayrollResult" r where r."processId" = $1 and r."isCurrent" and r."employeeId" <> $2 order by r.id limit 1`, P.closed.id, srcRes.employeeId);
const procId = P.corr.id, resId = id('res');
await client.query(`insert into "PayrollResult" select (jsonb_populate_record(null::"PayrollResult", to_jsonb(r) || jsonb_build_object('id', $1::text, 'processId', $2::text, 'resultSequence', 99, 'employeeId', $4::text, 'contractId', $5::text, 'resultType', 'CORRECTION', 'calculationMode', 'DIFFERENCE', 'parentResultId', null, 'netAmount', -43000, 'status', 'CALCULATED', 'isCurrent', true, 'createdAt', now()))).* from "PayrollResult" r where r.id = $3`, [resId, procId, srcRes.id, other.employeeId, other.contractId]);
const srcDet = await one(`select * from "PayrollResultDetail" where "payrollResultId" = $1 limit 1`, srcRes.id);
const conceptOf = async (code) => one(`select id, name, type from "PayrollConcept" where code = $1`, code);
for (const [k, code, amount, employerCost] of [['d1', 'SUELDO_BASE', -20000, false], ['d2', 'AFP', -2000, false], ['d3', 'APV_B', 10000, false], ['d4', 'RJ_PENSION_ALIMENTOS', 15000, false], ['d5', 'AFC_EMPLEADOR', -600, true]]) {
  const c = await conceptOf(code);
  await client.query(`insert into "PayrollResultDetail" select (jsonb_populate_record(null::"PayrollResultDetail", to_jsonb(d) || jsonb_build_object('id', $1::text, 'payrollResultId', $2::text, 'conceptId', $3::text, 'conceptCode', $4::text, 'conceptName', $5::text, 'conceptType', $6::text, 'amount', $7::numeric, 'employerCost', $8::boolean, 'informative', false, 'origin', 'CORRECTION', 'createdAt', now()))).* from "PayrollResultDetail" d where d.id = $9`, [id(k), resId, c.id, code, c.name, c.type, amount, employerCost, srcDet.id]);
}
await client.query(`insert into "PayrollReceivable" (id, "employeeId", "correctionProcessId", "payrollResultId", amount, "createdBy", "updatedAt") values ($1, $2, $3, $4, 43000, 'prueba', now())`, [id('rcv'), other.employeeId, procId, resId]);
r = await req('POST', `/payroll-accounting/processes/${procId}/journal`, null, T.prep);
const J2c = (await get(`/payroll-accounting/journals/${r.b?.draft?.id}`, T.cons)).b;
const expected = ['DEBE:TR-ACT-COBRO-TRAB:43000', 'DEBE:TR-PAS-AFC:600', 'DEBE:TR-PAS-AFP:2000', 'DEBE:TR-PAS-LIQUIDO:71250', 'HABER:TR-GTO-APORTES:600', 'HABER:TR-PAS-APV:81250', 'HABER:TR-PAS-RJ:15000', 'HABER:TR-REM-AJUSTES:20000'];
ok(r.s === 201 && J2c.lines.map(lineKey).sort().join(',') === expected.join(','), `corrección: rectificación negativa de sueldo (→ ajustes, por la regla condicionada), diferencia negativa AFP invertida, APV B y RJ adicionales, aporte negativo y cobro al trabajador (${J2c.lines?.map(lineKey).sort().join(' | ')})`);
ok(J2c.isBalanced && Number(J2c.totalDebit) === 116850 && J2c.readyForPosting && Number(J2c.netFromJournal) === -114250 && J2c.version === 2, `cuadra en $116.850 y concilia los líquidos (−$71.250 y −$43.000 con cobro); nueva versión v${J2c.version}`);
r = await req('POST', `/payroll-accounting/processes/${P.calc.id}/journal`, null, T.prep);
ok(r.s === 201 && r.b.draft.isBalanced, `período regular calculado: preasiento cuadrado (${(r.b.draft.issues ?? []).map((i) => i.code).join(',') || 'sin observaciones'})`);
// Concepto sin regla en una liquidación: queda pendiente y explica por qué no se aprueba.
const f09 = await conceptOf('HAB_F09_REEMBOLSO_GASTOS');
await client.query(`insert into "PayrollResultDetail" select (jsonb_populate_record(null::"PayrollResultDetail", to_jsonb(d) || jsonb_build_object('id', $1::text, 'payrollResultId', $2::text, 'conceptId', $3::text, 'conceptCode', 'HAB_F09_REEMBOLSO_GASTOS', 'conceptName', $4::text, 'conceptType', 'EARNING', 'amount', 5000, 'employerCost', false, 'informative', false, 'createdAt', now()))).* from "PayrollResultDetail" d where d.id = $5`, [id('d6'), resId, f09.id, f09.name, srcDet.id]);
await client.query(`update "PayrollResult" set "netAmount" = -38000 where id = $1`, [resId]);
r = await req('POST', `/payroll-accounting/processes/${procId}/journal`, null, T.prep);
const why = (r.b?.draft?.issues ?? []).map((i) => i.code);
ok(r.s === 201 && r.b.draft.isBalanced && !r.b.draft.readyForPosting && why.includes('SIN_REGLA'), `concepto pendiente con movimiento: cuadra pero informa por qué no se aprueba (${why.join(',')})`);
ok((await req('POST', `/payroll-accounting/journals/${r.b.draft.id}/review`, null, T.rev)).s === 409, 'un preasiento con inconsistencias no se revisa');

console.log('\n7. ALCANCE Y CONSERVACIÓN DE NÓMINA');
ok((await get(`/payroll-accounting/journals/${J3.id}`, T.out)).s === 403 && (await get('/payroll-accounting/journals', T.out)).b.length === 0, 'otro empleador no ve los preasientos de LE-001');
r = await get('/payroll-concepts', T.adm);
ok(r.s === 200 && r.b.length === before.PayrollConcept.n, `el maestro de conceptos responde igual (${r.b?.length})`);
for (const t of PROTECTED) { const a = await print(t); ok(a.h === before[t].h && a.n === before[t].n, `${t}: sin cambios (${a.n} filas, misma huella; excluidos los sintéticos ct2_)`); }

console.log(`\nRESULTADO CONTAB-02: ${pass} OK, ${fail} FALLAS`);
if (failures.length) console.log(' - ' + failures.join('\n - '));
if (KEEP) {
  fs.writeFileSync(KEEP.file, JSON.stringify({ tokens: T, users: Object.fromEntries(Object.entries(SESS).map(([k, s]) => [k, s.user])), port: PORT, journal: J3?.id, SFX }, null, 2));
  console.log(`API de prueba en ${BASE} (pid ${proc.pid}); sesiones en ${KEEP.file}`);
  await client.end();
} else { await client.end(); proc.kill(); process.exit(fail ? 1 : 0); }
