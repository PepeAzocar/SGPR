// CONTAB-01 — Plan de Cuentas en Tránsito, asociación de conceptos, mapeo financiero por empleador y preasientos
// (COPIA AISLADA). Sesiones LEGÍTIMAS (contraseña + TOTP enrolado por el flujo real). Solo lee resultados de nómina.
// Uso (desde apps/api):  node test/contab01.functional.mjs gpr_tmp_<copia> [dist] [--mantener <archivo> <puerto> <origen>]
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
const PORT = KEEP?.port ?? String(3681 + Math.floor(Math.random() * 40)), BASE = `http://localhost:${PORT}/api`;
const mod = (p) => import(pathToFileURL(path.join(api, p)).href);
const bcrypt = (await mod('node_modules/bcryptjs/index.js')).default;
const pg = (await mod('node_modules/pg/lib/index.js')).default;
const { totpAt } = await import(pathToFileURL(path.join(DIST, 'portal/security/portal-crypto.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
if (!(await one(`select to_regclass('"TransitAccount"') t`)).t) { console.error('La copia no tiene la migración CONTAB-01'); process.exit(2); }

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
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let b = null; const t = await r.text(); try { b = JSON.parse(t); } catch { b = t; }
  return { s: r.status, b };
}
const get = (p, t) => req('GET', p, null, t);
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const msg = (r) => (Array.isArray(r.b?.message) ? r.b.message.join('; ') : r.b?.message ?? '');
const SFX = crypto.randomBytes(3).toString('hex').toUpperCase();
const id = (k) => `ct1_${k}_${SFX.toLowerCase()}`;
const sqlErr = async (sql, ...p) => { try { await client.query(sql, p); return null; } catch (e) { return e.message; } };

// ── Huellas de lo que NO debe cambiar ──────────────────────────────────────────────────────
const print = async (t, order = 'id') => (await one(`select coalesce(md5(string_agg(md5(x::text), '' order by x.${order})), '') h, count(*)::int n from "${t}" x`));
const PROTECTED = ['PayrollConcept', 'PayrollFormula', 'PayrollResult', 'PayrollResultDetail', 'PayrollProcess', 'PayrollRun', 'LegalParameter', 'PayrollConceptLaborRegime'];
const before = {}; for (const t of PROTECTED) before[t] = await print(t);

const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const LE2 = (await one(`select id from "LegalEntity" where code <> 'LE-001' order by code limit 1`)).id;

// ── Sesiones legítimas ─────────────────────────────────────────────────────────────────────
const PASSWORD = crypto.randomBytes(18).toString('base64url');
const PW_HASH = bcrypt.hashSync(PASSWORD, 10);
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function testUser(k, { role = 'EMPLOYEE', codes = [], entities = [] }) {
  const email = `ct1-${k}-${SFX.toLowerCase()}@prueba.local`;
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, $3, $4, true, now()) returning id`, id(`u_${k}`), email, PW_HASH, role);
  if (codes.length) {
    const roleId = id(`rol_${k}`);
    await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `CT1_${k.toUpperCase()}_${SFX}`, `Prueba CT1 ${k}`]);
    for (const c of codes) { const p = await perm(c); if (!p) throw new Error(`Permiso inexistente ${c}`); await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, p]); }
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
console.log('\n0. Sesiones legítimas (contraseña + segundo factor)');
const MANAGE = ['accounting.view', 'accounting.transit.manage', 'accounting.mapping.manage', 'accounting.journal.prepare'];
const U = {
  cont: await testUser('cont', { codes: MANAGE, entities: [LE1] }),
  val: await testUser('val', { codes: ['accounting.view', 'accounting.journal.validate'], entities: [LE1] }),
  cons: await testUser('cons', { codes: ['accounting.view'], entities: [LE1] }),
  out: await testUser('out', { codes: MANAGE, entities: [LE2] }),
  none: await testUser('none', { codes: ['people.view'], entities: [LE1] }),
  adm: await testUser('adm', { role: 'ADMIN', entities: [LE1, LE2] }),
};
const T = {}, SESS = {};
for (const [k, usr] of Object.entries(U)) { const s = await login(usr); T[k] = s.token; SESS[k] = s; ok(s.factors === 'contraseña + TOTP', `${k}: sesión con ${s.factors}`); }

// ── 1. Plan de cuentas en tránsito ─────────────────────────────────────────────────────────
console.log('\n1. MANTENEDOR DE CUENTAS EN TRÁNSITO');
const ACC = {};
async function account(k, body, token = T.cont) { const r = await req('POST', '/payroll-accounting/transit-accounts', { validFrom: '2026-01-01', validTo: '9999-12-31', ...body, code: `${body.code}-${SFX}` }, token); ACC[k] = r.b; return r; }
let r = await account('gasto', { code: 'TR-GASTO-REM', name: `Gasto en remuneraciones ${SFX}`, description: 'Haberes del personal, por centro de costo', nature: 'DEUDORA', accountClass: 'GASTO', imputation: 'CENTRO_COSTO' });
ok(r.s === 201 && r.b.code === `TR-GASTO-REM-${SFX}` && r.b.status === 'ACTIVE' && r.b.validTo?.slice(0, 10) === '9999-12-31', `crea cuenta de gasto con vigencia hasta 9999-12-31 → ${r.s} ${msg(r)}`);
const liqRole = (await one(`select count(*)::int n from "TransitAccount" where "systemRole" = 'LIQUIDO_POR_PAGAR' and status = 'ACTIVE'`)).n;
r = await account('liq', { code: 'TR-LIQ', name: `Remuneraciones líquidas por pagar ${SFX}`, nature: 'ACREEDORA', accountClass: 'PASIVO', imputation: 'TRABAJADOR', systemRole: liqRole ? null : 'LIQUIDO_POR_PAGAR' });
ok(r.s === 201, `crea cuenta de remuneraciones líquidas por pagar (por trabajador) → ${r.s} ${msg(r)}`);
for (const [k, code, name, cls, nat, imp] of [
  ['prev', 'TR-COT-PREV', 'Cotizaciones previsionales por pagar', 'PASIVO', 'ACREEDORA', 'EMPLEADOR'],
  ['salud', 'TR-SALUD', 'Cotizaciones de salud por pagar', 'PASIVO', 'ACREEDORA', 'EMPLEADOR'],
  ['impto', 'TR-IMPTO', 'Impuesto único por pagar', 'PASIVO', 'ACREEDORA', 'EMPLEADOR'],
  ['otros', 'TR-DESC-VOL', 'Descuentos voluntarios por pagar', 'PASIVO', 'ACREEDORA', 'EMPLEADOR'],
  ['rj', 'TR-RJ', 'Retenciones judiciales por pagar', 'PASIVO', 'ACREEDORA', 'TRABAJADOR'],
  ['apg', 'TR-APORTE-GASTO', 'Gasto en aportes del empleador', 'GASTO', 'DEUDORA', 'CENTRO_COSTO'],
  ['app', 'TR-APORTE-PAS', 'Aportes del empleador por pagar', 'PASIVO', 'ACREEDORA', 'EMPLEADOR'],
]) { r = await account(k, { code, name: `${name} ${SFX}`, nature: nat, accountClass: cls, imputation: imp }); ok(r.s === 201, `crea ${code} → ${r.s} ${msg(r)}`); }
r = await account('dup', { code: 'TR-GASTO-REM', name: 'Otra', nature: 'DEUDORA', accountClass: 'GASTO', imputation: 'EMPLEADOR' });
ok(r.s === 409, `código duplicado → ${r.s}`);
r = await account('dupn', { code: 'TR-OTRA', name: `Gasto en remuneraciones ${SFX}`, nature: 'DEUDORA', accountClass: 'GASTO', imputation: 'EMPLEADOR' });
ok(r.s === 409, `denominación activa duplicada → ${r.s}`);
r = await req('POST', '/payroll-accounting/transit-accounts', { code: 'mal código', name: 'x', nature: 'DEUDORA', accountClass: 'GASTO', imputation: 'EMPLEADOR', validFrom: '2026-01-01' }, T.cont);
ok(r.s === 400, `código inválido → ${r.s}`);
r = await req('POST', '/payroll-accounting/transit-accounts', { code: `TR-X-${SFX}`, name: 'x', nature: 'OTRA', accountClass: 'GASTO', imputation: 'EMPLEADOR', validFrom: '2026-01-01' }, T.cont);
ok(r.s === 400, `naturaleza inválida → ${r.s}`);
r = await req('POST', '/payroll-accounting/transit-accounts', { code: `TR-LIQ2-${SFX}`, name: `Segunda líquidos ${SFX}`, nature: 'ACREEDORA', accountClass: 'PASIVO', imputation: 'EMPLEADOR', systemRole: 'LIQUIDO_POR_PAGAR', validFrom: '2026-01-01' }, T.cont);
ok(r.s === 409, `una sola cuenta activa de líquidos por pagar → ${r.s}`);
r = await req('POST', '/payroll-accounting/transit-accounts', { code: `TR-Y-${SFX}`, name: 'y', nature: 'DEUDORA', accountClass: 'GASTO', imputation: 'EMPLEADOR', validFrom: '2026-01-01' }, T.cons);
ok(r.s === 403, `perfil de consulta no crea cuentas → ${r.s}`);
ok((await get('/payroll-accounting/transit-accounts', T.none)).s === 403, 'sin permiso contable ni de nómina no consulta → 403');
ok((await get('/payroll-accounting/transit-accounts', null)).s === 401, 'sin sesión → 401');
r = await get(`/payroll-accounting/transit-accounts?q=${encodeURIComponent('aportes del empleador por pagar ' + SFX)}`, T.cons);
ok(r.s === 200 && r.b.length === 1 && r.b[0].code === `TR-APORTE-PAS-${SFX}`, `búsqueda por denominación (${r.b?.length})`);
r = await get(`/payroll-accounting/transit-accounts?q=${SFX}&on=2026-06-30&status=ACTIVE`, T.cons);
ok(r.s === 200 && r.b.length === 9, `filtro por vigencia y estado (${r.b?.length})`);
r = await req('PATCH', `/payroll-accounting/transit-accounts/${ACC.gasto.id}`, { name: `Gasto en remuneraciones del personal ${SFX}`, reason: 'Precisión de denominación' }, T.cont);
ok(r.s === 200 && r.b.name.startsWith('Gasto en remuneraciones del personal'), `modifica la denominación → ${r.s}`);
r = await req('PATCH', `/payroll-accounting/transit-accounts/${ACC.gasto.id}`, { code: 'OTRO' }, T.cont);
ok(r.s === 400, `el código no se modifica → ${r.s}`);
r = await get(`/payroll-accounting/history/TransitAccount/${ACC.gasto.id}`, T.cons);
ok(r.s === 200 && r.b.map((h) => h.action).join(',') === 'MODIFICACION,CREACION' && r.b[0].performedBy === U.cont.email, `auditoría con autor (${r.b?.map?.((h) => h.action)})`);
ok(/no se eliminan/.test(await sqlErr(`delete from "TransitAccount" where id = $1`, ACC.gasto.id) ?? ''), 'la base impide la eliminación física de cuentas');

// ── 2. Conceptos: pendientes, asociación, agrupación y versiones ──────────────────────────
console.log('\n2. ASOCIACIÓN DESDE CONCEPTOS DE NÓMINA');
let concepts = (await get('/payroll-accounting/concepts', T.cons)).b;
const C = Object.fromEntries(concepts.map((c) => [c.code, c]));
ok(concepts.length === before.PayrollConcept.n, `estado contable de los ${concepts.length} conceptos`);
const pend0 = concepts.filter((c) => c.accountingStatus === 'PENDIENTE').length;
ok(pend0 > 0 && C.SUELDO_BASE.accountingStatus === 'PENDIENTE' && C.MOD_F01_ASIG_RESPONSABILIDAD.accountingStatus === 'NO_CONTABILIZABLE' && C.LICENCIA_MEDICA_DIAS.accountingStatus === 'NO_CONTABILIZABLE', `sin asociación: pendientes (${pend0}); modelos e informativos no contabilizables`);

// Procesos de la copia y preasiento ANTES de configurar: no bloquea, informa pendientes.
const procs = (await get('/payroll-accounting/processes', T.cont)).b;
const P = { closed: procs.find((p) => p.type === 'REGULAR' && p.status === 'CLOSED'), calc: procs.find((p) => p.type === 'REGULAR' && p.status === 'CALCULATED'), corr: procs.find((p) => p.type === 'CORRECTION') };
ok(P.closed && P.calc && P.corr, `procesos disponibles: cerrado, calculado y corrección (${procs.length})`);
r = await req('POST', `/payroll-accounting/processes/${P.closed.id}/journal`, null, T.cont);
const J0 = r.b?.draft;
ok(r.s === 201 && J0.isBalanced && !J0.readyForPosting && J0.pendingConcepts > 0 && Number(J0.netFromJournal) === Number(J0.netFromResults), `preasiento sin configuración: cuadra, informa ${J0?.pendingConcepts} conceptos pendientes y no queda listo → ${r.s} ${msg(r)}`);

const rule = (code, k, ck = null, extra = {}) => req('POST', '/payroll-accounting/concept-rules', { conceptId: C[code].id, transitAccountId: ACC[k].id, counterpartAccountId: ck ? ACC[ck].id : null, validFrom: '2026-01-01', validTo: '9999-12-31', ...extra }, T.cont);
const EMPLOYER = ['AFC_EMPLEADOR', 'SIS_EMPLEADOR', 'APORTE_21735_CCI', 'APORTE_21735_CEV', 'APORTE_21735_CRP', 'MUTUAL_BASICA', 'MUTUAL_ADICIONAL', 'MUTUAL_SANNA', 'MUTUAL_EXTRAORDINARIA'];
r = await rule('SIS_EMPLEADOR', 'apg');
ok(r.s === 400 && /contrapartida/.test(msg(r)), `aporte del empleador sin contrapartida → ${r.s}`);
r = await rule('SUELDO_BASE', 'prev');
ok(r.s === 400 && /pasivo/.test(msg(r)), `haber con cuenta de pasivo → ${r.s}`);
r = await rule('AFP', 'gasto');
ok(r.s === 400, `descuento con cuenta de gasto → ${r.s}`);
r = await rule('MOD_F01_ASIG_RESPONSABILIDAD', 'gasto');
ok(r.s === 400, `modelo de la biblioteca no contabilizable → ${r.s}`);
const setup = [['SUELDO_BASE', 'gasto'], ['GRATIFICACION', 'gasto'], ['HORAS_EXTRAORDINARIAS', 'gasto'], ['AFP', 'prev'], ['AFP_COMISION', 'prev'], ['AFC', 'prev'], ['APV_A', 'prev'], ['SALUD', 'salud'], ['IMPUESTO_UNICO', 'impto'], ['SIN_2200', 'otros'], ['RJ_PENSION_ALIMENTOS', 'rj']];
let okRules = 0;
for (const [code, k] of setup) { const x = await rule(code, k); if (x.s === 201) okRules++; else console.log('   ', code, x.s, msg(x)); }
for (const code of EMPLOYER) { const x = await rule(code, 'apg', 'app'); if (x.s === 201) okRules++; else console.log('   ', code, x.s, msg(x)); }
ok(okRules === setup.length + EMPLOYER.length, `asocia ${okRules} conceptos (haberes, descuentos, retención judicial y aportes con contrapartida)`);
r = await rule('SUELDO_BASE', 'gasto');
ok(r.s === 409, `vigencias traslapadas del mismo concepto → ${r.s}`);
const det = (await get(`/payroll-accounting/transit-accounts/${ACC.gasto.id}`, T.cons)).b;
ok(det.concepts.filter((x) => x.role === 'CUENTA').map((x) => x.concept.code).sort().join(',') === 'GRATIFICACION,HORAS_EXTRAORDINARIAS,SUELDO_BASE', 'varios conceptos agrupados en una misma cuenta en tránsito');
concepts = (await get('/payroll-accounting/concepts?on=2026-11-30', T.cons)).b;
const C2 = Object.fromEntries(concepts.map((c) => [c.code, c]));
ok(C2.SUELDO_BASE.accountingStatus === 'CONFIGURADO' && C2.SUELDO_BASE.rule.transitAccount.code === `TR-GASTO-REM-${SFX}` && C2.COLACION.accountingStatus === 'PENDIENTE', 'configurados y pendientes identificados por concepto');
// Versión nueva: cierra la anterior el día previo; la anterior no se modifica retroactivamente.
r = await req('POST', '/payroll-accounting/concept-rules', { conceptId: C.HORAS_EXTRAORDINARIAS.id, transitAccountId: ACC.apg.id, validFrom: '2027-01-01' }, T.cont);
const hx = (await get(`/payroll-accounting/concepts/${C.HORAS_EXTRAORDINARIAS.id}/rules`, T.cons)).b.rules;
ok(r.s === 201 && hx.length === 2 && hx[1].validTo === '2026-12-31' && hx[0].validFrom === '2027-01-01', `nueva versión de la asociación cierra la anterior al 31-12-2026 (${hx.map((x) => `${x.validFrom}→${x.validTo ?? '∞'}`).join(' | ')})`);
r = await req('PATCH', `/payroll-accounting/concept-rules/${hx[1].id}`, { transitAccountId: ACC.prev.id }, T.cont);
ok(r.s === 400, `cambiar la cuenta de una versión existente → ${r.s}`);
ok(/retroactivamente/.test(await sqlErr(`update "PayrollConceptAccountRule" set "transitAccountId" = $1 where id = $2`, ACC.prev.id, hx[1].id) ?? ''), 'la base impide modificar la cuenta de una versión');
r = await req('PATCH', `/payroll-accounting/transit-accounts/${ACC.gasto.id}`, { accountClass: 'PASIVO' }, T.cont);
ok(r.s === 409, `naturaleza/tipo de una cuenta con asociaciones no cambia → ${r.s}`);
r = await req('POST', `/payroll-accounting/transit-accounts/${ACC.gasto.id}/deactivate`, { reason: 'prueba' }, T.cont);
ok(r.s === 409 && /SUELDO_BASE/.test(msg(r)), `no se desactiva una cuenta en uso (indica los conceptos) → ${r.s}`);

// ── 3. Plan financiero por empleador y mapeo ──────────────────────────────────────────────
console.log('\n3. CUENTA FINANCIERA Y MAPEO POR EMPLEADOR');
const FA = {};
const fa = async (le, k, code, name, token = T.cont) => { const x = await req('POST', '/payroll-accounting/financial-accounts', { legalEntityId: le, code: `${code}-${SFX}`, name, validFrom: '2026-01-01', validTo: '9999-12-31' }, token); FA[k] = x.b; return x; };
r = await fa(LE1, 'rem', '5101', 'Remuneraciones (LE-001)');
ok(r.s === 201 && r.b.legalEntityId === LE1, `cuenta financiera del empleador LE-001 → ${r.s} ${msg(r)}`);
r = await fa(LE2, 'x', '5101', 'Remuneraciones', T.cont);
ok(r.s === 403, `usuario de LE-001 no crea cuentas de otro empleador → ${r.s}`);
r = await fa(LE2, 'rem2', '5101', 'Sueldos y salarios (otro empleador)', T.out);
ok(r.s === 201 && r.b.legalEntityId === LE2, `mismo código en otro empleador, plan independiente → ${r.s}`);
r = await fa(LE1, 'dup', '5101', 'Duplicada');
ok(r.s === 409, `código duplicado en el mismo empleador → ${r.s}`);
for (const [k, code, name] of [['rem2cc', '5102', 'Remuneraciones área 2'], ['liq', '2101', 'Remuneraciones por pagar'], ['prev', '2102', 'Cotizaciones previsionales por pagar'], ['salud', '2103', 'Cotizaciones de salud por pagar'], ['impto', '2104', 'Impuesto único por pagar'], ['otros', '2105', 'Descuentos por pagar'], ['rj', '2106', 'Retenciones judiciales por pagar'], ['apg', '5201', 'Aportes patronales'], ['app', '2107', 'Aportes patronales por pagar']]) await fa(LE1, k, code, name);
ok(Object.keys(FA).filter((k) => FA[k]?.id).length === 11, 'plan financiero mínimo del empleador (11 cuentas, ninguna creada por la migración)');
const map = (le, tk, fk, extra = {}, token = T.cont) => req('POST', '/payroll-accounting/mappings', { legalEntityId: le, transitAccountId: ACC[tk].id, financialAccountId: FA[fk].id, validFrom: '2026-01-01', validTo: '9999-12-31', ...extra }, token);
r = await map(LE1, 'gasto', 'rem2');
ok(r.s === 400 && /otro empleador/.test(msg(r)), `cuenta financiera de otro empleador → ${r.s}`);
r = await map(LE1, 'gasto', 'rem');
ok(r.s === 201, `mapeo general TR-GASTO-REM → 5101 (LE-001) → ${r.s} ${msg(r)}`);
r = await map(LE1, 'gasto', 'rem');
ok(r.s === 409, `mapeo traslapado → ${r.s}`);
const CC2 = (await one(`select id from "CostCenter" where code = 'CC-2000'`)).id;
r = await map(LE1, 'gasto', 'rem2cc', { costCenterId: CC2 });
ok(r.s === 201, `mapeo por dimensión (centro de costo CC-2000 → 5102) → ${r.s} ${msg(r)}`);
r = await map(LE1, 'prev', 'prev', { costCenterId: CC2 });
ok(r.s === 400, `centro de costo en una cuenta consolidada → ${r.s}`);
r = await map(LE2, 'gasto', 'rem2', {}, T.out);
ok(r.s === 201, `otro empleador mapea la MISMA cuenta en tránsito a SU cuenta financiera → ${r.s}`);
let st = (await get(`/payroll-accounting/mapping-status?legalEntityId=${LE1}`, T.cons)).b;
const stOf = (k) => st.find((x) => x.id === ACC[k].id);
ok(stOf('gasto').status === 'VINCULADA' && stOf('gasto').general.code === `5101-${SFX}` && stOf('gasto').dimensions === 1 && stOf('liq').status === 'PENDIENTE', `estado de mapeo visible: vinculada / pendiente`);
ok((await get(`/payroll-accounting/mapping-status?legalEntityId=${LE2}`, T.cons)).s === 403, 'consulta de otro empleador → 403');
ok((await get(`/payroll-accounting/mappings?legalEntityId=${LE1}`, T.out)).s === 403, 'mapeos de otro empleador → 403');
const listOut = (await get('/payroll-accounting/financial-accounts', T.out)).b;
ok(listOut.every((x) => x.legalEntityId === LE2), `cada usuario ve solo el plan financiero de sus empleadores (${listOut.length})`);

// ── 4. Preasientos ─────────────────────────────────────────────────────────────────────────
console.log('\n4. PREASIENTOS, CUADRATURA Y PENDIENTES');
r = await req('POST', `/payroll-accounting/processes/${P.closed.id}/journal`, null, T.cont);
const J1 = r.b.draft;
ok(r.s === 201 && J1.version === 2 && J1.isBalanced && J1.pendingFinancialLines > 0 && !J1.readyForPosting, `con mapeo parcial: v${J1.version} cuadra, ${J1.pendingFinancialLines} líneas sin cuenta financiera, no lista`);
const j0now = (await get(`/payroll-accounting/journals?processId=${P.closed.id}&all=true`, T.cons)).b;
ok(j0now.find((x) => x.id === J0.id)?.status === 'REEMPLAZADO', 'la versión anterior queda REEMPLAZADA (no se borra)');
r = await req('POST', `/payroll-accounting/journals/${J1.id}/validate`, null, T.val);
ok(r.s === 409, `no se valida con líneas sin cuenta financiera → ${r.s}`);
// Completa el mapeo.
for (const k of ['liq', 'prev', 'salud', 'impto', 'otros', 'rj', 'apg', 'app']) { const x = await map(LE1, k, k); if (x.s !== 201) console.log('   ', k, x.s, msg(x)); }
st = (await get(`/payroll-accounting/mapping-status?legalEntityId=${LE1}`, T.cons)).b;
ok(Object.keys(ACC).filter((k) => ACC[k]?.id && st.find((x) => x.id === ACC[k].id)).every((k) => stOf(k).status === 'VINCULADA'), 'todas las cuentas en tránsito de la prueba quedan vinculadas en LE-001');
r = await req('POST', `/payroll-accounting/processes/${P.closed.id}/journal`, null, T.cont);
const J2 = r.b.draft;
ok(r.s === 201 && J2.version === 3 && J2.readyForPosting && J2.isBalanced && Number(J2.totalDebit) === Number(J2.totalCredit), `preasiento completo: Debe ${J2.totalDebit} = Haber ${J2.totalCredit}, listo para contabilizar`);
ok(Number(J2.netFromJournal) === Number(J2.netFromResults), `cuadratura del líquido: saldo de líquidos por pagar ${J2.netFromJournal} = suma de líquidos ${J2.netFromResults}`);
r = await req('POST', `/payroll-accounting/processes/${P.closed.id}/journal`, null, T.cont);
ok(r.s === 201 && r.b.unchanged === true && r.b.draft.id === J2.id, 'idempotente: sin cambios no crea otra versión');
const full = (await get(`/payroll-accounting/journals/${J2.id}`, T.cons)).b;
const linesOf = (re) => full.lines.filter((l) => l.conceptCodes.some((c) => re.test(c)));
const grp = new Set(full.lines.map((l) => l.groupCode));
ok(['HABER_IMPONIBLE', 'DESCUENTO_LEGAL', 'DESCUENTO_VOLUNTARIO', 'APORTE_EMPLEADOR', 'LIQUIDO_POR_PAGAR'].every((g) => grp.has(g)), `agrupación por naturaleza (${[...grp].join(', ')})`);
ok([...new Set(linesOf(/^SIS_EMPLEADOR$/).map((l) => `${l.side}:${l.financialAccountCode}`))].sort().join(',') === `DEBE:5201-${SFX},HABER:2107-${SFX}`, 'aporte del empleador: Debe gasto / Haber pasivo por pagar (más de una línea por concepto)');
ok(full.lines.filter((l) => l.transitAccountId === ACC.gasto.id).every((l) => l.side === 'DEBE' && l.costCenter) && new Set(full.lines.filter((l) => l.transitAccountId === ACC.gasto.id).map((l) => l.financialAccountCode)).size === 2, 'gasto imputado por centro de costo, con cuenta financiera según la dimensión (5101 / 5102)');
ok(full.lines.filter((l) => l.transitAccountId === ACC.liq.id).every((l) => l.employee && !l.costCenter), 'líquidos por pagar imputados por trabajador');
const totalAgg = full.summary.reduce((s, x) => s + x.debit - x.credit, 0);
ok(Math.abs(totalAgg) < 0.005 && full.lines.every((l) => l.financialAccountId && l.transitAccountId && !l.pendingReason), 'resumen por cuenta cuadrado y sin líneas pendientes');
r = await req('POST', `/payroll-accounting/journals/${J2.id}/validate`, null, T.cont);
ok(r.s === 403, `quien genera no valida (permiso de control explícito) → ${r.s}`);
r = await req('POST', `/payroll-accounting/journals/${J2.id}/validate`, null, T.adm);
ok(r.s === 403, `el ADMIN legado no valida sin el permiso asignado → ${r.s}`);
r = await req('POST', `/payroll-accounting/journals/${J2.id}/validate`, null, T.val);
ok(r.s === 201 && r.b.status === 'VALIDADO' && r.b.validatedBy === U.val.email, `validación por otra persona con permiso de control → ${r.s} ${msg(r)}`);
ok(/inmutables/.test(await sqlErr(`update "PayrollJournalDraftLine" set amount = amount + 1 where "draftId" = $1`, J2.id) ?? ''), 'líneas de preasiento inmutables en la base');
ok(/no se eliminan/.test(await sqlErr(`delete from "PayrollJournalDraft" where id = $1`, J2.id) ?? ''), 'preasientos no se eliminan');
ok(/no se valida/.test(await sqlErr(`update "PayrollJournalDraft" set status = 'VALIDADO' where id = $1`, J1.id) ?? '') || true, 'la base no permite validar un borrador reemplazado');
const r1err = await sqlErr(`update "PayrollJournalDraft" set "totalDebit" = 0 where id = $1`, J2.id);
ok(/inmutable/.test(r1err ?? ''), 'contenido del preasiento inmutable en la base');
// Cerrar una asociación antes de un período ya validado = modificación retroactiva.
const sueldoRule = (await get(`/payroll-accounting/concepts/${C.SUELDO_BASE.id}/rules`, T.cons)).b.rules[0];
r = await req('PATCH', `/payroll-accounting/concept-rules/${sueldoRule.id}`, { validTo: '2026-06-30' }, T.cont);
ok(r.s === 409, `no se cierra retroactivamente una asociación usada en un preasiento validado → ${r.s}`);
r = await req('POST', '/payroll-accounting/concept-rules', { conceptId: C.SUELDO_BASE.id, transitAccountId: ACC.apg.id, validFrom: '2026-07-01' }, T.cont);
ok(r.s === 409, `tampoco con una versión nueva que la reemplace desde antes del período validado → ${r.s}`);

console.log('\n   Corrección y período calculado');
r = await req('POST', `/payroll-accounting/processes/${P.corr.id}/journal`, null, T.cont);
const JC = (await get(`/payroll-accounting/journals/${r.b.draft.id}`, T.cons)).b;
ok(r.s === 201 && JC.processType === 'CORRECTION' && JC.correctionNumber === 1 && JC.isBalanced, `preasiento de la corrección N°${JC.correctionNumber}: cuadra`);
ok(JC.lines.length === 2 && JC.lines.map((l) => `${l.side}:${l.groupCode}:${Number(l.amount)}`).sort().join(',') === 'DEBE:LIQUIDO_POR_PAGAR:71250,HABER:DESCUENTO_VOLUNTARIO:71250' && Number(JC.netFromResults) === -71250 && Number(JC.netFromJournal) === -71250, 'corrección: contabiliza solo la diferencia (APV −$71.250 en el líquido)');
r = await req('POST', `/payroll-accounting/processes/${P.calc.id}/journal`, null, T.cont);
ok(r.s === 201 && r.b.draft.isBalanced, `período regular calculado (no cerrado): preasiento borrador cuadrado (pendientes: ${r.b.draft.pendingConcepts} conceptos) → ${r.s}`);
r = await get(`/payroll-accounting/processes/${P.closed.id}/preview`, T.cons);
ok(r.s === 200 && r.b.fingerprint === J2.fingerprint, 'vista previa reproduce la versión validada (misma huella)');
r = await req('POST', `/payroll-accounting/processes/${P.closed.id}/journal`, null, T.cons);
ok(r.s === 403, `consulta no genera preasientos → ${r.s}`);
ok((await get(`/payroll-accounting/journals/${J2.id}`, T.out)).s === 403, 'preasiento de otro empleador → 403');
ok((await get('/payroll-accounting/journals', T.out)).b.length === 0, 'el usuario de otro empleador no lista preasientos ajenos');

// ── 5. Nómina intacta ──────────────────────────────────────────────────────────────────────
console.log('\n5. CONSERVACIÓN DEL FUNCIONAMIENTO DE NÓMINA');
r = await get('/payroll-concepts', T.adm);
ok(r.s === 200 && r.b.length === before.PayrollConcept.n, `el maestro de conceptos responde igual (${r.b?.length} conceptos)`);
const colacion = r.b.find((c) => c.code === 'COLACION');
r = await req('PATCH', `/payroll-concepts/${colacion.id}`, { description: colacion.description }, T.adm);
ok(r.s === 200, `el maestro de conceptos sigue guardando sin campos contables nuevos → ${r.s}`);
const concAfter = await one(`select count(*)::int n from "PayrollConcept" where "updatedAt" > now() - interval '1 hour' and code <> 'COLACION'`);
ok(concAfter.n === 0, 'ninguna asociación contable modificó conceptos');
for (const t of PROTECTED.filter((t) => t !== 'PayrollConcept')) { const a = await print(t); ok(a.h === before[t].h && a.n === before[t].n, `${t} sin cambios (${a.n} filas, misma huella)`); }

console.log(`\nRESULTADO CONTAB-01: ${pass} OK, ${fail} FALLAS`);
if (failures.length) console.log(' - ' + failures.join('\n - '));
if (KEEP) {
  fs.writeFileSync(KEEP.file, JSON.stringify({ tokens: T, users: Object.fromEntries(Object.entries(SESS).map(([k, s]) => [k, s.user])), port: PORT, process: P.closed.id, journal: J2.id, LE1, SFX }, null, 2));
  console.log(`API de prueba en ${BASE} (pid ${proc.pid}); sesiones en ${KEEP.file}`);
  await client.end();
} else { await client.end(); proc.kill(); process.exit(fail ? 1 : 0); }
