// MNT-01 (cierre) — Pruebas funcionales y de SEGURIDAD sobre una COPIA AISLADA (nunca la base oficial).
// Alcance por empresa obligatorio (centros de costo y demás mantenedores, rutas alternativas, historiales, ORG-DEL,
// Estructura), permisos MASTERDATA por operación, asignación desde Seguridad, competencias y requisitos estructurados
// de Cargos (con conservación del texto libre) y que ninguna respuesta sea 5xx.
// Uso (desde apps/api):  node test/mnt01-cierre.functional.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3201 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const { workbook } = await import(pathToFileURL(path.join(api, 'dist/common/utils/xlsx.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;
const exec = (sql, ...p) => client.query(sql, p);

// Estado inicial: ningún permiso MASTERDATA asignado (no se otorgan automáticamente, tampoco a ADMIN).
const assignedAtStart = (await one(`select count(*)::int n from "AccessRolePermission" rp join "AccessPermission" p on p.id = rp."permissionId" where p.module = 'MASTERDATA'`)).n;
const cargoTextBefore = (await one(`select md5(coalesce(string_agg(id || '|' || coalesce(competencies, '') || '|' || coalesce("educationRequirements", ''), '#' order by id), '')) h from "Cargo"`)).h;

// ── Preparación EN LA COPIA ───────────────────────────────────────────────────────
const le1 = await one(`select id from "LegalEntity" where code = 'LE-001'`), leD = await one(`select id from "LegalEntity" where code = 'DEMO-GPR'`);
const userA = await one(`select id, email, role from "User" where email = 'operador_01@gmail.com'`);   // alcance LE-001
const userB = await one(`select id, email, role from "User" where email = 'pmartinez@gmail.com'`);     // sin alcance asignado
for (const x of [userA, userB]) { await exec(`delete from "UserAccessRole" where "userId" = $1`, x.id); await exec(`delete from "UserLegalEntityScope" where "userId" = $1`, x.id); }
await exec(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, userA.id, le1.id);
const role = async (code, perms, who) => {
  const id = 'role_' + code.toLowerCase();
  await exec(`insert into "AccessRole" (id, code, name, "isActive", "updatedAt") values ($1, $2, $2, true, now()) on conflict (code) do nothing`, id, code);
  for (const p of perms) await exec(`insert into "AccessRolePermission" ("roleId", "permissionId") select $1, id from "AccessPermission" where code = $2 on conflict do nothing`, id, p);
  for (const w of who) await exec(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2) on conflict do nothing`, w.id, id);
  return id;
};
const P = (cat, ops) => ops.map((o) => `masterdata.${cat}.${o}`);
await role('CIERRE_ORG', [...P('org', ['view', 'create', 'update', 'export', 'import']), ...P('positions', ['view', 'create', 'update', 'status', 'delete'])], [userA, userB]);
await role('CIERRE_ORG_STATUS', P('org', ['status']), [userA]);
await role('CIERRE_PEOPLE_VIEW', ['people.view'], [userB]);
const emptyRole = await role('CIERRE_ASIGNABLE', [], []);

const proc = spawn(process.execPath, ['dist/main.js'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999' } });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
const stop = () => { try { proc.kill(); } catch { /* */ } };
process.on('exit', stop);
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const admin = await one(`select id, email, role from "User" where email = 'admin@gpr.local'`);
const tok = (x) => jwt.sign({ sub: x.id, email: x.email, role: x.role, amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '1h' });
const TA = tok(admin), TAu = tok(userA), TB = tok(userB);
const statuses = [];
async function req(method, p, body, token = TAu, raw = false) {
  // Reintento único: tras una pausa larga (recuperación local síncrona) el servidor cierra la conexión keep-alive.
  const doFetch = () => fetch((raw ? `http://localhost:${PORT}` : BASE) + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const r = await doFetch().catch(() => doFetch());
  let b = null; try { b = await r.json(); } catch { /* */ }
  statuses.push({ method, p, s: r.status, m: b?.message });
  return { s: r.status, b };
}
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; console.log('  FALLA ' + m); } };
const ids = (r) => (Array.isArray(r.b) ? r.b.map((x) => x.id) : []);

const ccD = await one(`select id, code from "CostCenter" where "legalEntityId" = $1 order by code limit 1`, leD.id);
const ccC = await one(`select id from "CostCenter" where "legalEntityId" is null limit 1`);
const ccL = await one(`select id from "CostCenter" where "legalEntityId" = $1 limit 1`, le1.id);

console.log('\n1. Centros de costo: alcance obligatorio en consulta, alta, modificación, eliminación e importación');
let r = await req('GET', '/cost-centers');
ok(r.s === 200 && !ids(r).includes(ccD.id) && (!ccC || ids(r).includes(ccC.id)) && (!ccL || ids(r).includes(ccL.id)), `listado: ${r.b?.length} visibles; sin centros de DEMO-GPR, con los propios y comunes`);
r = await req('GET', `/cost-centers/${ccD.id}`);
ok(r.s === 403, `consultar un centro de otra empresa → ${r.s}`);
r = await req('POST', '/cost-centers', { code: 'ZZ-CC-D', name: 'Ajeno', legalEntityId: leD.id, effectiveFrom: '2026-01-01' });
ok(r.s === 403, `crear en otra empresa → ${r.s}: ${r.b?.message}`);
r = await req('POST', '/cost-centers', { code: 'ZZ-CC-X', name: 'Padre ajeno', legalEntityId: le1.id, parentId: ccD.id, effectiveFrom: '2026-01-01' });
ok(r.s === 403, `crear con centro padre de otra empresa → ${r.s}`);
r = await req('POST', '/cost-centers', { code: 'ZZ-CC-1', name: 'Propio', legalEntityId: le1.id, effectiveFrom: '2026-01-01' });
ok(r.s === 201, `crear en su empresa → ${r.s}`);
const own = r.b?.id;
r = await req('PATCH', `/cost-centers/${own}`, { legalEntityId: leD.id });
ok(r.s === 403, `trasladar su centro a otra empresa → ${r.s}`);
r = await req('PATCH', `/cost-centers/${own}`, { legalEntityId: null });
ok(r.s === 403, `convertirlo en común (todas las empresas) → ${r.s}`);
r = await req('PATCH', `/cost-centers/${own}`, { name: 'Propio editado' });
ok(r.s === 200, `modificar el propio → ${r.s}`);
r = await req('PATCH', `/cost-centers/${ccD.id}`, { name: 'X' });
ok(r.s === 403, `modificar uno de otra empresa → ${r.s}`);
r = await req('PATCH', `/cost-centers/${ccD.id}`, { status: 'INACTIVE' });
ok(r.s === 403, `desactivar uno de otra empresa (con permiso de estado) → ${r.s}`);
r = await req('GET', `/cost-centers/${ccD.id}`, null, TA);
ok(r.s === 200, `ADMIN (excepción legada documentada) no es bloqueado por alcance → ${r.s}`);
r = await req('POST', `/org-objects/costCenter/${ccD.id}/execute`, { mode: 'DEACTIVATE' });
ok(r.s === 403, `ORG-DEL desactivar centro de otra empresa → ${r.s}`);
r = await req('GET', `/org-objects/costCenter/${ccD.id}/impact`);
ok(r.s === 403, `ORG-DEL análisis de impacto de otra empresa → ${r.s}`);
r = await req('POST', '/master-data/cost-centers/import/preview', { fileBase64: workbook([{ name: 'D', rows: [['Código [code]', 'Denominación [name]', 'Empresa [legalEntityId]', 'Vigencia desde [effectiveFrom]', 'Centro de costo padre [parentId]'], ['ZZ-CC-2', 'Imp', 'LE-001', '2026-01-01', ccD.code]] }]).toString('base64'), mode: 'CREATE' });
ok(r.s === 201 && r.b.filas[0].errores.some((e) => /otra empresa|fuera de su alcance/.test(e)), `importación con padre de otra empresa → error por fila: ${r.b?.filas?.[0]?.errores?.join(' | ')}`);
r = await req('GET', `/master-data/cost-centers/dependencies/${ccD.id}`);
ok(r.s === 403, `dependencias de otra empresa → ${r.s}`);

console.log('\n2. Rutas alternativas (mayúsculas, barras, codificación) y historiales');
r = await req('POST', '/api/COST-CENTERS', { code: 'ZZ-CC-M', name: 'Mayúsculas', legalEntityId: leD.id, effectiveFrom: '2026-01-01' }, TAu, true);
ok(r.s === 403 || r.s === 404, `POST /api/COST-CENTERS a otra empresa → ${r.s}`);
r = await req('PATCH', `/api//cost-centers/${ccD.id}`, { name: 'X' }, TAu, true);
ok(r.s === 403 || r.s === 404, `PATCH con barra repetida → ${r.s}`);
r = await req('GET', `/api/Cost-Centers/${ccD.id}`, null, TAu, true);
ok(r.s === 403 || r.s === 404, `GET con otras mayúsculas → ${r.s}`);
r = await req('GET', `/master-data-history/CostCenter/${own}`);
ok(r.s === 200 && Array.isArray(r.b) && r.b.length >= 2, `historial de su centro con permiso granular de consulta → ${r.s} (${r.b?.length} eventos)`);
r = await req('GET', `/master-data-history/CostCenter/${ccD.id}`);
ok(r.s === 404, `historial de un centro de otra empresa → ${r.s}`);
r = await req('GET', `/maintainer-audit/banks/x`);
ok(r.s === 403, `bitácora de un área no autorizada → ${r.s}`);
r = await req('GET', `/maintainer-audit/business-units/x`);
ok(r.s === 200, `bitácora de un área autorizada (granular) → ${r.s}`);

console.log('\n3. La misma regla en los demás mantenedores con empresa');
const bandD = await one(`select id from "SalaryBand" where "legalEntityId" = $1 limit 1`, leD.id);
r = await req('GET', '/salary-bands');
ok(r.s === 200 && (!bandD || !ids(r).includes(bandD.id)), 'bandas salariales: listado sin otras empresas');
r = await req('POST', '/salary-bands', { code: 'ZZ-B', name: 'Banda ajena', legalEntityId: leD.id, currency: 'CLP', minValue: 1, referenceValue: 2, maxValue: 3, effectiveFrom: '2026-01-01' });
ok(r.s === 403, `banda en otra empresa → ${r.s}`);
const wpD = await one(`select id from "PositionCatalogItem" where "catalogType" = 'WORKPLACE' and "legalEntityId" = $1 limit 1`, leD.id);
r = await req('GET', '/position-catalogs/WORKPLACE');
ok(r.s === 200 && (!wpD || !ids(r).includes(wpD.id)), 'establecimientos: listado sin otras empresas');
r = await req('POST', '/position-catalogs/WORKPLACE', { code: 'ZZ-WP', name: 'Ajeno', legalEntityId: leD.id, effectiveFrom: '2026-01-01' });
ok(r.s === 403, `establecimiento en otra empresa → ${r.s}`);
r = await req('GET', '/legal-entities');
ok(r.s === 200 && ids(r).includes(le1.id) && !ids(r).includes(leD.id), 'entidades legales: solo las de su alcance');
r = await req('GET', `/legal-entities/${leD.id}`);
ok(r.s === 403, `entidad legal de otra empresa → ${r.s}`);
const buD = await one(`select id from "BusinessUnit" where "legalEntityId" = $1 limit 1`, leD.id);
if (buD) { r = await req('GET', '/business-units'); ok(r.s === 200 && !ids(r).includes(buD.id), 'unidades de negocio: sin otras empresas'); }
r = await req('GET', '/cost-centers', null, TB);
ok(r.s === 200 && !r.b.some((c) => c.legalEntityId), `usuario sin empresas asignadas: solo centros comunes (${r.b?.length})`);
r = await req('POST', '/cost-centers', { code: 'ZZ-CC-B', name: 'Sin alcance', legalEntityId: le1.id, effectiveFrom: '2026-01-01' }, TB);
ok(r.s === 403, `usuario sin empresas asignadas no crea en una empresa → ${r.s}`);
r = await req('GET', '/org-units', null, TB);
ok(r.s === 200 && Array.isArray(r.b) && !r.b.some((x) => x.legalEntityId), `Estructura: usuario sin empresas no ve unidades de empresas (${r.b?.length})`);
r = await req('GET', `/cost-centers`, null, TA);
ok(r.s === 200 && ids(r).includes(ccD.id), 'ADMIN conserva la vista completa (excepción documentada)');

console.log('\n4. Permisos MASTERDATA por operación');
r = await req('DELETE', `/cost-centers/${own}`);
ok(r.s === 403, `eliminar sin masterdata.org.delete → ${r.s}`);
r = await req('POST', `/org-objects/costCenter/${own}/execute`, { mode: 'DELETE' });
ok(r.s === 403, `ORG-DEL eliminar sin permiso → ${r.s}`);
r = await req('POST', `/org-objects/costCenter/${own}/execute`, { mode: 'DEACTIVATE' });
ok(r.s === 201, `desactivar con masterdata.org.status → ${r.s}`);
r = await req('PATCH', `/cost-centers/${own}`, { status: 'ACTIVE' });
ok(r.s === 200, `reactivar con masterdata.org.status → ${r.s}`);
r = await req('POST', '/banks', { code: 'ZZ', name: 'X' });
ok(r.s === 403, `crear en un área sin permiso → ${r.s}`);
r = await req('POST', '/master-data/cost-centers/export', { format: 'csv' }, TB);
ok(r.s === 201 && !Buffer.from(r.b.base64, 'base64').toString().includes(ccD.code), 'exportación respeta el alcance (sin empresas: solo comunes)');

console.log('\n5. Seguridad → Define Roles y perfiles');
r = await req('GET', '/security/permissions', null, TA);
const md = (r.b ?? []).filter((p) => p.module === 'MASTERDATA');
ok(r.s === 200 && md.length === 57 && md.some((p) => p.code === 'masterdata.org.import') && md.some((p) => p.code === 'masterdata.org.export'), `permisos MASTERDATA disponibles: ${md.length} (incluye importar y exportar)`);
// IDN-01: administrar Seguridad exige identidad; el administrador inicial la regulariza (una vez) antes de asignar.
// IDN-01 (cierre): el administrador inicial se verifica UNA vez con el procedimiento local excepcional (en la copia).
const verifyInitial = (dbUrl, rutValue) => spawnSync(process.execPath, ['dist/security/recovery-cli.js', '--email', 'admin@gpr.local', '--motivo', 'Prueba: verificación inicial excepcional', '--verificar-inicial', rutValue, '--documento', 'CEDULA_IDENTIDAD', '--evidencia', 'Cédula revisada en persona (prueba en copia aislada)'], { cwd: api, env: { ...process.env, DATABASE_URL: dbUrl, JWT_SECRET: SECRET }, encoding: 'utf8' });
if (!(await one(`select "personRut" from "User" where id = $1`, admin.id)).personRut) {
  const v = verifyInitial(u.toString(), '33333333-3');
  ok(v.status === 0, `el administrador inicial verifica su identidad (procedimiento local excepcional) → exit ${v.status} ${v.status ? v.stderr : ''}`);
}
r = await req('PUT', `/security/roles/${emptyRole}/permissions`, { permissions: ['masterdata.org.import', 'masterdata.org.export', 'masterdata.org.view', 'masterdata.org.create'] }, TA);
ok(r.s === 200 && r.b.permissions.includes('masterdata.org.import'), `asignación manual a un rol → ${r.s}`);
ok((await one(`select count(*)::int n from "SecurityAuditLog" where detail ->> 'rol' = 'CIERRE_ASIGNABLE'`)).n === 1, 'la asignación queda en la bitácora de seguridad');
ok(assignedAtStart === 0, `antes de la prueba no había permisos MASTERDATA asignados (${assignedAtStart})`);

console.log('\n6. Cargos: competencias y requisitos de formación estructurados');
const mk = async (type, code, name) => (await req('POST', `/position-catalogs/${type}`, { code, name, effectiveFrom: '2026-01-01' })).b.id;
const c1 = await mk('COMPETENCY', 'ZZ-C1', 'Liderazgo'), c2 = await mk('COMPETENCY', 'ZZ-C2', 'Comunicación'), c3 = await mk('COMPETENCY', 'ZZ-C3', 'Análisis');
const e1 = await mk('EDUCATION_REQUIREMENT', 'ZZ-E1', 'Título profesional');
r = await req('POST', '/cargos', { code: 'ZZ-CARGO', name: 'Cargo estructurado', effectiveFrom: '2026-01-01', competencies: 'Texto libre que se conserva', competencyIds: [c1, c2], educationRequirementIds: [e1] }, TA);
ok(r.s === 201 && r.b.competencyIds.length === 2 && r.b.educationRequirementItems[0]?.code === 'ZZ-E1' && r.b.competencies === 'Texto libre que se conserva', 'alta con asociaciones estructuradas y texto libre conservado');
const cargo = r.b.id;
r = await req('PATCH', `/cargos/${cargo}`, { competencyIds: [e1] }, TA);
ok(r.s === 400, `elemento de otro catálogo → ${r.s}: ${r.b?.message}`);
const wrongClass = (await one(`select id from "PositionCatalogItem" where "catalogType" = 'COMPETENCY' and id = $1`, c3)).id;
r = await req('PATCH', `/cargos/${cargo}`, { classificationId: wrongClass }, TA);
ok(r.s === 400, `clasificación con elemento de otro catálogo → ${r.s}`);
await req('PATCH', `/position-catalogs/COMPETENCY/${c1}`, { status: 'INACTIVE' });
r = await req('PATCH', `/cargos/${cargo}`, { competencyIds: [c1, c3] }, TA);
ok(r.s === 200 && r.b.competencyIds.includes(c1) && r.b.competencyIds.includes(c3) && !r.b.competencyIds.includes(c2), 'se conserva la asociación a un elemento ya inactivo, se agrega y se quita');
r = await req('PATCH', `/cargos/${cargo}`, { competencyIds: [c1, c3, c2], educationRequirementIds: [] }, TA);
ok(r.s === 200 && r.b.educationRequirementIds.length === 0, 'quitar todos los requisitos');
await req('PATCH', `/position-catalogs/COMPETENCY/${c2}`, { status: 'INACTIVE' });
const c4 = await mk('COMPETENCY', 'ZZ-C4', 'Inactiva nueva'); await req('PATCH', `/position-catalogs/COMPETENCY/${c4}`, { status: 'INACTIVE' });
r = await req('PATCH', `/cargos/${cargo}`, { competencyIds: [c1, c3, c2, c4] }, TA);
ok(r.s === 400 && /inactivo/.test(r.b?.message), `nueva asociación a un elemento inactivo → ${r.s}`);
const h = await all(`select changes from "MasterDataHistory" where entity = 'Cargo' and "entityId" = $1 and action = 'MODIFICACION' and changes ? 'competencias' order by "performedAt"`, cargo);
ok(h.length >= 2 && JSON.stringify(h.at(-1).changes).includes('ZZ-C2'), `historial de asociaciones (códigos antes/después): ${h.length} cambios`);
ok((await one(`select competencies from "Cargo" where id = $1`, cargo)).competencies === 'Texto libre que se conserva', 'el texto libre no se modifica al cambiar asociaciones');
r = await req('GET', `/master-data/pos.COMPETENCY/dependencies/${c3}`);
ok(r.s === 200 && !r.b.eliminable && r.b.bloqueos.some((b) => /cargos/.test(b.detalle)), `competencia en uso: no eliminable (${r.b?.bloqueos?.[0]?.detalle})`);
const cD = (await req('POST', '/position-catalogs/COMPETENCY', { code: 'ZZ-CD', name: 'De DEMO', legalEntityId: leD.id, effectiveFrom: '2026-01-01' }, TA)).b.id;
r = await req('PATCH', `/cargos/${cargo}`, { competencyIds: [c1, c3, c2, cD] }, TAu);
ok(r.s === 403, `usuario con alcance LE-001 asocia una competencia de DEMO → ${r.s}`);
r = await req('POST', '/master-data/cargos/export', { format: 'csv', ids: [cargo] }, TAu);
const csv = r.s === 201 ? Buffer.from(r.b.base64, 'base64').toString('utf8') : '';
ok(/ZZ-C1; ZZ-C2; ZZ-C3/.test(csv) && csv.includes('[competencyIds]'), 'exportación con competencias por código');
const file = workbook([{ name: 'D', rows: [['Código [code]', 'Denominación [name]', 'Vigencia desde [effectiveFrom]', 'Competencias (códigos) [competencyIds]', 'Requisitos de formación (códigos) [educationRequirementIds]'],
  ['ZZ-CARGO-I', 'Importado', '2026-01-01', 'ZZ-C3', 'ZZ-E1'], ['ZZ-CARGO-J', 'Con error', '2026-01-01', 'ZZ-C3; NO-EXISTE', null], ['ZZ-CARGO-K', 'Inactiva', '2026-01-01', 'ZZ-C4', null]] }]).toString('base64');
r = await req('POST', '/master-data/cargos/import/preview', { fileBase64: file, mode: 'CREATE' });
ok(r.s === 201 && r.b.resumen.crear === 1 && r.b.filas[1].errores.some((e) => /NO-EXISTE/.test(e)) && r.b.filas[2].errores.some((e) => /inactivo/.test(e)), `importación valida códigos de competencias: ${JSON.stringify(r.b?.resumen)}`);
const row = r.b.filas[0];
r = await req('POST', '/cargos', row.payload);
ok(r.s === 201 && r.b.competencyItems[0]?.code === 'ZZ-C3' && r.b.educationRequirementItems[0]?.code === 'ZZ-E1', 'fila importada con asociaciones');
const imported = r.b.id;
for (const id of [cargo, imported]) { r = await req('POST', `/org-objects/cargo/${id}/execute`, { mode: 'DELETE' }, TA); ok(r.s === 201, `eliminar cargo de prueba con asociaciones (ORG-DEL) → ${r.s}`); }
ok((await one(`select count(*)::int n from "CargoCatalogItem" where "cargoId" = any($1::text[])`, [cargo, imported])).n === 0, 'asociaciones eliminadas en cascada, sin huérfanos');
for (const id of [c1, c2, c3, c4, e1]) { r = await req('DELETE', `/master-data/pos.${id === e1 ? 'EDUCATION_REQUIREMENT' : 'COMPETENCY'}/records/${id}`); ok(r.s === 200, `limpieza de catálogo → ${r.s}`); }
await req('DELETE', `/master-data/pos.COMPETENCY/records/${cD}`, null, TA);
r = await req('DELETE', `/cost-centers/${own}`, null, TA);
ok(r.s === 200, 'limpieza del centro de prueba');

console.log('\n7. Integridad');
const textAfter = (await one(`select md5(coalesce(string_agg(id || '|' || coalesce(competencies, '') || '|' || coalesce("educationRequirements", ''), '#' order by id), '')) h from "Cargo"`)).h;
ok(textAfter === cargoTextBefore, 'los textos libres de todos los cargos existentes quedaron idénticos');
ok((await one(`select count(*)::int n from "PositionCatalogItem" where code like 'ZZ-%'`)).n === 0 && (await one(`select count(*)::int n from "Cargo" where code like 'ZZ-%'`)).n === 0 && (await one(`select count(*)::int n from "CostCenter" where code like 'ZZ-%'`)).n === 0, 'sin objetos de prueba');
const s5 = statuses.filter((s) => s.s >= 500);
ok(s5.length === 0, `ninguna respuesta 5xx (${statuses.length} solicitudes)`);
if (s5.length) console.log(s5, log.slice(-4000));
await client.end(); stop();
console.log(`\nResultado: ${pass} OK, ${fail} fallas`);
process.exit(fail ? 1 : 0);
