// FICHA-ACC — Accesos rápidos de la Ficha del Colaborador, sobre una COPIA AISLADA (nunca la base oficial).
// Escenarios: identidad única con relaciones laboral / honorarios / ambas, prestador externo, contratos
// históricos y simultáneos, varias prestaciones, alcance por empleador, manipulación de identificadores,
// perfiles de consulta y sin Honorarios, estados vacíos, accesos existentes, consultas sin escritura e
// independencia de la nómina laboral respecto de los honorarios.
// El procesador de integración se apaga (INTEGRATION_PROCESSOR=off): su reevaluación periódica de eventos HELD
// escribe por sí sola y ocultaría si una consulta escribe.
// Uso (desde apps/api, con la API compilada en dist_ficha):  node test/ficha-accesos.functional.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const DIST = process.env.FICHA_DIST || 'dist_ficha';
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3351 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;

const proc = spawn(process.execPath, [`${DIST}/main.js`], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999', HONORARIOS_PAGOS_HABILITADOS: 'false', INTEGRATION_PROCESSOR: 'off' } });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
const stop = () => { try { proc.kill(); } catch { /* */ } };
process.on('exit', stop);
let up = false;
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); up = true; break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
if (!up) { console.log(log.slice(-3000)); process.exit(1); }

const tok = (x) => jwt.sign({ sub: x.id, email: x.email, role: x.role ?? 'EMPLOYEE', amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '2h' });
const calls = [];
async function req(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  let b = null; const t = await r.text(); try { b = JSON.parse(t); } catch { b = t; }
  calls.push({ method, p, s: r.status });
  return { s: r.status, b };
}
const get = (p, t) => req('GET', p, null, t);
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const rut = (n) => { let s = 0, m = 2; for (const d of String(n).split('').reverse()) { s += Number(d) * m; m = m === 7 ? 2 : m + 1; } const v = 11 - (s % 11); return `${n}-${v === 11 ? '0' : v === 10 ? 'K' : v}`; };
const SFX = crypto.randomBytes(3).toString('hex');
const id = (k) => `ficha_${k}_${SFX}`;

// ── Datos de prueba (solo en la copia) ─────────────────────────────────────────────────────────
const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const LE2 = (await one(`select id from "LegalEntity" where code <> 'LE-001' order by code limit 1`)).id;
const admin = await one(`select id, email, role from "User" where email = 'admin@gpr.local'`);
const base = 33000000 + Math.floor(Math.random() * 900000);
const contractOf = await one(`select c.* from "Contract" c join "Employee" e on e.id = c."employeeId" where c."legalEntityId" = $1 and not exists (select 1 from hon_contrato h where h."employeeId" = e.id) order by c."createdAt" limit 1`, LE1);
const E_LAB = contractOf.employeeId; // solo contrato de trabajo
const E_BOTH = (await one(`select "employeeId" from hon_contrato h where exists (select 1 from "Contract" c where c."employeeId" = h."employeeId") limit 1`))?.employeeId;
const person = (k, r) => one(`insert into "Employee" (id, rut, "documentType", "documentNumber", "firstName", "lastName", "updatedAt") values ($1, $2, 'CI', $2, 'Prueba', $3, now()) returning id, rut`, id(k), r, `FICHA ${k} ${SFX}`);
const E_EXT = (await person('ext', rut(base + 1))).id;      // profesional externo solo a honorarios
const E_OTHER = (await person('otro', rut(base + 2))).id;  // relación solo con otro empleador
const E_NONE = (await person('nuevo', rut(base + 3))).id;  // recién ingresado, sin relaciones
// Un contrato activado debe estar completo (restricciones hon_contrato_activo_ck / completo_ck): se respetan.
const DOC = (await one(`select id from gd_documento order by "createdAt" limit 1`))?.id;
const DEP = (await one(`select id from "Department" order by "createdAt" limit 1`)).id;
if (!DOC) { console.log('La copia no tiene documentos en gd_documento para respaldar contratos de honorarios'); process.exit(2); }
const hon = (k, emp, le, status, from, to) => one(`insert into hon_contrato (id, "employeeId", "legalEntityId", "departmentId", "responsibleUserId", "serviceObject", activities, deliverables, "economicTerms", "startDate", "endDate", "totalAmount", status, "documentId", "activationRequestedAt", "createdBy", "createdByUserId") values ($1, $2, $3, $4, $5, $6, 'Actividades de prueba', 'Entregables de prueba', 'Pago mensual contra informe', $7, $8, 1200000, $9, $10, now(), 'ficha-test', $5) returning id`, id(k), emp, le, DEP, admin.id, `Servicio de prueba ${k}`, from, to, status, DOC);
const H_BOTH2 = (await hon('h_both2', E_BOTH, LE1, 'FINALIZADO', '2024-01-01', '2024-12-31')).id;
const H_EXT1 = (await hon('h_ext1', E_EXT, LE1, 'VIGENTE', '2026-03-01', '2026-12-31')).id;
await hon('h_ext2', E_EXT, LE1, 'FINALIZADO', '2025-01-01', '2025-12-31');
await hon('h_otro', E_OTHER, LE2, 'VIGENTE', '2026-01-01', '2026-12-31');
await client.query(`insert into hon_obligacion (id, "contractId", "employeeId", "legalEntityId", "periodKey", "grossAmount", "createdBy") values ($1, $2, $3, $4, '2026-10', 100000, 'ficha-test'), ($5, $2, $3, $4, '2026-11', 100000, 'ficha-test')`, [id('ob1'), H_EXT1, E_EXT, LE1, id('ob2')]);
await client.query(`insert into hon_obligacion (id, "contractId", "employeeId", "legalEntityId", "periodKey", "grossAmount", "createdBy") values ($1, $2, $3, $4, '2026-10', 50000, 'ficha-test')`, [id('ob3'), H_BOTH2, E_BOTH, LE1]);
// Dos contratos laborales históricos adicionales para E_LAB (misma posición y condiciones, otras fechas).
for (const [k, from, to, seq] of [['c_h1', '2018-01-01', '2019-12-31', 90], ['c_h2', '2020-01-01', '2021-06-30', 91]]) {
  await client.query(`insert into "Contract" select (jsonb_populate_record(null::"Contract", to_jsonb(c) || jsonb_build_object('id', $1::text, 'contractNumber', $2::text, 'sequenceNumber', $3::int, 'startDate', $4::timestamp, 'endDate', $5::timestamp, 'replacesContractId', null, 'createdAt', now(), 'updatedAt', now()))).* from "Contract" c where c.id = $6`, [id(k), `FT-${SFX}-${seq}`, seq, from, to, contractOf.id]);
}

// Perfiles: consulta, Honorarios, otro empleador y licencias/grupo familiar.
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function profile(k, codes, entities) {
  const roleId = id(`rol_${k}`);
  await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `FICHA_${k.toUpperCase()}_${SFX}`, `Prueba ficha ${k}`]);
  for (const c of codes) { const p = await perm(c); if (!p) throw new Error(`Permiso inexistente ${c}`); await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, p]); }
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', 'EMPLOYEE', true, now()) returning id, email, role`, id(`u_${k}`), `ficha-${k}-${SFX}@prueba.local`);
  await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return tok(user);
}
const T_CONS = await profile('consulta', ['people.view'], [LE1]);
const T_HON = await profile('hon', ['people.view', 'honorarios.view'], [LE1]);
const T_OTHER = await profile('otro', ['people.view', 'honorarios.view', 'medical_leaves.view'], [LE2]);
const T_FULL = await profile('full', ['people.view', 'people.manage', 'honorarios.view', 'medical_leaves.view', 'people.family.view'], [LE1]);
const T_NOSCOPE = await profile('sinalcance', ['people.view', 'honorarios.view'], []);

// Huella de los datos de negocio (para comprobar que las consultas no escriben).
const TABLES = ['Employee', 'Contract', 'hon_contrato', 'hon_obligacion', 'hon_boleta', 'MedicalLeave', 'gp_grupo_familiar', 'ApsEmployeeTrainingYear', 'EmployeeApsTraining', 'PayrollInput', 'PayrollResult', 'IntegrationEvent', 'EmployeeAddress', 'EmployeePhone', 'EmployeeBankAccount', 'BankTransfer'];
async function fingerprint() {
  const out = {};
  for (const t of TABLES) {
    if (!(await one(`select to_regclass($1) r`, `public."${t}"`)).r) continue;
    out[t] = (await one(`select count(*)::int n, coalesce(md5(string_agg(md5(x::text), '' order by md5(x::text))), '') h from "${t}" x`)).h;
  }
  return out;
}
const before = await fingerprint();
const ctx = (emp, t, q = '') => get(`/employees/${emp}/context${q}`, t);
const rutOf = async (emp) => (await one(`select rut from "Employee" where id = $1`, emp)).rut;

console.log('\n1. Colaborador solamente con contrato de trabajo');
let r = await ctx(E_LAB, T_HON);
ok(r.s === 200 && r.b.relationType === 'LABORAL' && r.b.honorarios?.total === 0 && r.b.labor.total === 3, `contexto LABORAL, 0 honorarios, 3 contratos laborales → ${r.s} ${r.b?.relationType}`);
ok(r.b.person.kind === 'PERSONA_NATURAL' && r.b.person.id === E_LAB, 'persona natural identificada por su ID interno');

console.log('\n2. Colaborador con contrato laboral y prestación de honorarios');
r = await ctx(E_BOTH, T_HON);
ok(r.s === 200 && r.b.relationType === 'LABORAL_Y_HONORARIOS' && r.b.honorarios.total === 2 && r.b.honorarios.active === 0, `ambas relaciones reconocidas (honorarios ${r.b?.honorarios?.total}, vigentes ${r.b?.honorarios?.active})`);
const emp1 = r.b.employers.find((e) => e.legalEntityId === LE1);
ok(r.b.employers.length === 1 && emp1?.relations.join(',') === 'LABORAL,HONORARIOS', 'el empleador aparece una vez con ambos tipos de relación');
r = await get(`/contracts?employeeId=${E_BOTH}`, T_HON);
const hb = await get(`/honorarios/contracts?employeeId=${E_BOTH}`, T_HON);
ok(r.s === 200 && r.b.every((c) => c.employeeId === E_BOTH) && hb.s === 200 && hb.b.length === 2 && !r.b.some((c) => hb.b.some((h) => h.id === c.id)), 'Contratos muestra solo los laborales y Honorarios solo los de honorarios (sin mezcla)');

console.log('\n3. Profesional externo exclusivamente a honorarios');
r = await ctx(E_EXT, T_HON);
ok(r.s === 200 && r.b.relationType === 'HONORARIOS' && r.b.labor.total === 0, `contexto HONORARIOS sin contrato laboral → ${r.b?.relationType}`);
r = await get(`/contracts?employeeId=${E_EXT}`, T_HON);
ok(r.s === 200 && r.b.length === 0, 'no se le crea ni atribuye un contrato de trabajo');
r = await get(`/honorarios/providers/${E_EXT}`, T_HON);
ok(r.s === 200 && r.b.contracts.length === 2 && r.b.laborContracts.length === 0, 'registro de prestador: 2 contratos de servicios, sin contrato laboral');

console.log('\n4. Persona jurídica prestadora de servicios');
const juridica = await one(`select count(*)::int n from information_schema.columns where table_name = 'hon_contrato' and column_name in ('providerId', 'supplierId', 'legalPersonRut')`);
ok(juridica.n === 0, 'DEPENDENCIA DOCUMENTADA: GPR no tiene registro de proveedor persona jurídica; los contratos de honorarios exigen una persona natural (employeeId). No se crea relación laboral ficticia.');

console.log('\n5. Varios contratos laborales históricos');
r = await get(`/contracts?employeeId=${E_LAB}`, T_CONS);
ok(r.s === 200 && r.b.length === 3 && r.b.filter((c) => c.validity === 'VIGENTE').length === 1 && r.b.filter((c) => c.validity === 'FINALIZADO').length === 2, `3 contratos: 1 vigente y 2 finalizados → ${r.b?.map?.((c) => c.validity).join(',')}`);

console.log('\n6. Varias prestaciones a honorarios');
r = await get(`/honorarios/obligations?employeeId=${E_EXT}`, T_HON);
ok(r.s === 200 && r.b.length === 2 && r.b.every((o) => o.employeeId === E_EXT), `obligaciones solo de la persona (${r.b?.length})`);
const overlap = await client.query(`insert into hon_contrato (id, "employeeId", "legalEntityId", "startDate", "endDate", status, "createdBy", "createdByUserId") values ($1, $2, $3, '2026-06-01', '2026-07-31', 'BORRADOR', 'ficha-test', $4)`, [id('h_overlap'), E_EXT, LE1, admin.id]).then(() => null, (e) => e.constraint);
ok(overlap === 'hon_contrato_sin_traslape', `se respeta la restricción de vigencias simultáneas del módulo (${overlap})`);
r = await get('/honorarios/obligations', T_HON);
ok(r.s === 200 && r.b.length >= 3, 'sin filtro la cola del módulo no cambia (todas las del alcance)');

console.log('\n7. Colaborador sin antecedentes de honorarios');
r = await get(`/honorarios/contracts?employeeId=${E_LAB}`, T_HON);
const ro = await get(`/honorarios/obligations?employeeId=${E_LAB}`, T_HON);
ok(r.s === 200 && r.b.length === 0 && ro.s === 200 && ro.b.length === 0, 'estado vacío (200 con lista vacía, no error)');

console.log('\n8. Colaborador sin licencias médicas');
r = await get(`/medical-leaves?employeeId=${E_EXT}&page=1&pageSize=20`, T_FULL);
ok(r.s === 200 && r.b.total === 0, `listado vacío → ${r.s} total ${r.b?.total}`);

console.log('\n9. Colaborador sin cargas familiares');
r = await get(`/family-group/employees/${E_EXT}/members`, T_FULL);
ok(r.s === 200 && Array.isArray(r.b.members) && r.b.members.length === 0, `sin integrantes → ${r.s}`);
r = await get(`/family-group/employees/${E_EXT}/members`, T_CONS);
ok(r.s === 403, `sin permiso de datos de terceros (people.family.view) → ${r.s}`);

console.log('\n10. Cambio de colaborador sin arrastrar información');
const a = await ctx(E_LAB, T_HON), b = await ctx(E_EXT, T_HON);
ok(a.b.person.id === E_LAB && b.b.person.id === E_EXT && a.b.person.rut !== b.b.person.rut && b.b.labor.total === 0, 'cada contexto corresponde solo a su persona');
r = await ctx(E_EXT, T_HON, `?rut=${await rutOf(E_LAB)}`);
ok(r.s === 409, `contexto desfasado (ID de una persona con RUN de otra) → ${r.s}`);
r = await ctx(E_EXT, T_HON, `?rut=${await rutOf(E_EXT)}`);
ok(r.s === 200, 'RUN coincidente → 200');

console.log('\n11. Registros de otro empleador');
r = await ctx(E_BOTH, T_OTHER);
ok(r.s === 403, `usuario de otra empresa no abre el contexto → ${r.s}`);
r = await ctx(E_OTHER, T_HON);
ok(r.s === 403, `persona con relaciones solo en otra empresa → ${r.s}`);
r = await ctx(E_OTHER, T_OTHER);
ok(r.s === 200 && r.b.relationType === 'HONORARIOS' && r.b.employers.every((e) => e.legalEntityId === LE2), 'en su empresa sí la ve, solo con esa relación');
r = await get(`/honorarios/contracts?employeeId=${E_BOTH}`, T_OTHER);
ok(r.s === 200 && r.b.length === 0, 'Honorarios filtra por empresa en el backend aunque se pida el ID');
r = await get(`/honorarios/obligations?employeeId=${E_EXT}`, T_OTHER);
ok(r.s === 200 && r.b.length === 0, 'obligaciones de otra empresa: vacío');
r = await get(`/medical-leaves?employeeId=${E_BOTH}`, T_OTHER);
ok(r.s === 200 && r.b.items.every((x) => x.legalEntityId === LE2), 'Licencias filtra por empresa en el backend');
r = await ctx(E_LAB, T_NOSCOPE);
ok(r.s === 403, `cuenta sin empresas asignadas → ${r.s}`);
r = await ctx(E_NONE, T_OTHER);
ok(r.s === 200 && r.b.relationType === 'SIN_RELACION', 'persona recién ingresada sin relaciones: sigue el criterio actual de la ficha');

console.log('\n12. Manipulación de identificadores');
r = await ctx('no-existe', T_HON);
ok(r.s === 404, `ID inexistente → ${r.s}`);
r = await ctx(E_LAB, T_HON, '?rut=11111111-1');
ok(r.s === 409, `RUN ajeno → ${r.s}`);
r = await ctx(E_LAB, T_HON, '?rut=abc');
ok(r.s === 409, `RUN inválido → ${r.s}`);
r = await ctx(`${E_LAB}' or '1'='1`, T_HON);
ok(r.s === 404, `inyección en el ID → ${r.s}`);
r = await get(`/honorarios/obligations?employeeId=${E_OTHER}`, T_HON);
ok(r.s === 200 && r.b.length === 0, 'pedir obligaciones de otra persona fuera del alcance no las revela');

console.log('\n13. Usuario con permisos exclusivamente de consulta');
r = await ctx(E_BOTH, T_CONS);
ok(r.s === 200, 'consulta el contexto');
r = await req('POST', '/employees', { documentType: 'CI', documentNumber: rut(base + 9), firstName: 'X', lastName: 'Y' }, T_CONS);
ok(r.s === 403, `no crea personas → ${r.s}`);
r = await req('PATCH', `/contracts/${contractOf.id}`, { weeklyHours: 40 }, T_CONS);
ok(r.s === 403, `no modifica contratos → ${r.s}`);
r = await req('POST', '/honorarios/contracts', { employeeId: E_LAB, legalEntityId: LE1, startDate: '2026-12-01', endDate: '2026-12-31' }, T_HON);
ok(r.s === 403, `con honorarios.view no crea contratos de honorarios (controles del módulo intactos) → ${r.s}`);

console.log('\n14. Usuario sin autorización para Honorarios');
r = await ctx(E_BOTH, T_CONS);
ok(r.s === 200 && r.b.honorarios === null && r.b.relationType === 'LABORAL' && r.b.employers.every((e) => !e.relations.includes('HONORARIOS')), 'el contexto no revela la existencia de honorarios');
r = await get(`/honorarios/providers/${E_BOTH}`, T_CONS);
const r2 = await get(`/honorarios/obligations?employeeId=${E_BOTH}`, T_CONS);
ok(r.s === 403 && r2.s === 403, `Honorarios rechaza la consulta → ${r.s}/${r2.s}`);

console.log('\n15. Documentos y estados de pago');
r = await get(`/honorarios/obligations?employeeId=${E_EXT}`, T_HON);
ok(r.b.every((o) => typeof o.state === 'string' && Array.isArray(o.requirements) && 'paid' in o && 'inProcess' in o), `cada obligación informa estado de pago y requisitos (${r.b.map((o) => o.state).join(',')})`);
r = await get(`/honorarios/providers/${E_EXT}`, T_HON);
ok(r.s === 200 && Array.isArray(r.b.documents), 'antecedentes documentales disponibles');
r = await get(`/honorarios/contracts/${H_EXT1}`, T_HON);
ok(r.s === 200 && Array.isArray(r.b.transfers ?? []), 'detalle del contrato con transferencias del motor bancario común');

console.log('\n16. Retorno seguro a la ficha');
r = await get(`/employees/${E_EXT}`, T_HON);
const r3 = await ctx(E_EXT, T_HON, `?rut=${r.b.rut}`);
ok(r.s === 200 && r3.s === 200 && r3.b.person.id === E_EXT, 'al volver, la ficha y su contexto se revalidan con la misma persona');

console.log('\n17. Los cinco accesos existentes siguen operando');
ok((await get(`/employees/${E_LAB}/addresses`, T_FULL)).s === 200, 'Domicilios');
ok((await get(`/employees/${E_LAB}/phones`, T_FULL)).s === 200, 'Teléfonos');
r = await get(`/employee-bank-accounts?employeeId=${E_LAB}`, tok(admin));
ok([200, 403].includes(r.s), `Registro bancario responde con su propio control (${r.s})`);
r = await get(`/judicial-retentions/orders?employeeId=${E_LAB}`, T_FULL);
ok(r.s === 403, `Retenciones judiciales exige judicial.view (${r.s})`);
r = await get(`/separations/cases?employeeId=${E_LAB}`, T_FULL);
ok(r.s === 403, `Desvinculación exige finiquito.view (${r.s})`);

console.log('\n18. Las consultas no modifican datos');
for (const emp of [E_LAB, E_BOTH, E_EXT]) { await ctx(emp, T_FULL); await get(`/aps-employee-training-years?employeeId=${emp}`, T_FULL); await get(`/contracts?employeeId=${emp}`, T_FULL); }
const after = await fingerprint();
const changed = Object.keys(before).filter((t) => before[t] !== after[t]);
ok(changed.length === 0, `huella idéntica en ${Object.keys(before).length} tablas de negocio${changed.length ? ` (cambiaron: ${changed.join(', ')})` : ''}`);
ok(calls.filter((c) => c.method !== 'GET').every((c) => c.s >= 400), 'ninguna operación de escritura fue aceptada durante la prueba');

console.log('\n19. Identidad y relaciones entre colaboradores y prestadores');
const dup = await one(`select count(*)::int n from "Employee" where rut = $1`, await rutOf(E_BOTH));
ok(dup.n === 1, 'la persona con ambas relaciones existe una sola vez (sin duplicar)');
const same = await one(`select count(distinct h."employeeId")::int n from hon_contrato h join "Contract" c on c."employeeId" = h."employeeId" where h."employeeId" = $1`, E_BOTH);
ok(same.n === 1, 'contrato laboral y de honorarios apuntan al mismo ID interno');
r = await get(`/employees/${E_BOTH}/context?rut=${encodeURIComponent((await rutOf(E_BOTH)).replace(/^(\d+)-(\w)$/, (m, n, d) => `${Number(n).toLocaleString('es-CL')}-${d}`))}`, T_HON);
ok(r.s === 200, 'el RUN con formato (puntos y guion) se normaliza antes de comparar');
ok((await one(`select count(*)::int n from "Employee" where id like $1`, `ficha_%_${SFX}`)).n === 3, 'no se fusionaron ni crearon personas adicionales');

console.log('\n20. Los honorarios no producen efectos automáticos en la nómina laboral');
const payIn = await one(`select count(*)::int n from "PayrollInput" where "employeeId" = $1`, E_EXT);
const events = await one(`select count(*)::int n from "IntegrationEvent" where "occurredAt" > now() - interval '1 hour' and "aggregateId" in ($1, $2) and "sourceType" not in ('CONTRACT')`, E_EXT, E_BOTH);
ok(payIn.n === 0 && events.n === 0, `sin novedades de nómina ni eventos de integración para los prestadores (${payIn.n}/${events.n})`);
r = await ctx(E_BOTH, T_HON);
ok(r.b.labor.total >= 1 && r.b.honorarios.total === 2, 'el contexto informa ambas relaciones por separado (no suma honorarios a la relación laboral)');

console.log(`\nResultado: ${pass} OK, ${fail} FALLA`);
if (failures.length) { console.log('Fallas:\n - ' + failures.join('\n - ')); }
const errs = log.split('\n').filter((l) => /ERROR|Error:/.test(l) && !/ForbiddenException|NotFoundException|ConflictException/.test(l));
if (errs.length) console.log(`\nErrores en el registro de la API (${errs.length}):\n${errs.slice(0, 10).join('\n')}`);
await client.end(); stop();
process.exit(fail ? 1 : 0);
