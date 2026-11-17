// MNT-01 — Prueba funcional HTTP de los mantenedores de datos maestros sobre una COPIA AISLADA (nunca la base oficial).
//
// Levanta la API compilada en un puerto propio, contra la copia gpr_tmp_* indicada, con secreto de sesión aleatorio.
// En la COPIA prepara un usuario de prueba (operador_01) sin sus roles previos y con perfiles granulares MNT_TEST_*,
// para comprobar: registro y capacidades, CRUD completo, eliminación con y sin dependencias, desactivación, vigencias,
// referencias inactivas, importación (plantilla, validación, vista previa, duplicados, CREATE/UPSERT, informe),
// exportación filtrada (Excel y CSV) con alcance por empresa, permisos por operación y área, parámetros sensibles,
// compatibilidad con los permisos existentes (ADMIN) y que ninguna respuesta sea 5xx.
// Requisitos: copia restaurada desde gpr con la migración 20261220090000 aplicada.
// Uso (desde apps/api):  node test/master-data.functional.mjs gpr_tmp_mnt
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3151 + Math.floor(Math.random() * 40));
const SECRET = crypto.randomBytes(32).toString('hex');
const BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const { workbook } = await import(pathToFileURL(path.join(api, 'dist/common/utils/xlsx.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const exec = (sql, ...p) => client.query(sql, p);

// ── Preparación EN LA COPIA: usuario de prueba con perfiles granulares ─────────────────────────────
const op = await one(`select id, email, role from "User" where email = 'operador_01@gmail.com'`);
const le1 = await one(`select id from "LegalEntity" where code = 'LE-001'`), leDemo = await one(`select id from "LegalEntity" where code = 'DEMO-GPR'`);
await exec(`delete from "UserAccessRole" where "userId" = $1`, op.id);
await exec(`delete from "UserLegalEntityScope" where "userId" = $1`, op.id);
const role = async (code, perms) => {
  const id = 'role_' + code.toLowerCase();
  await exec(`insert into "AccessRole" (id, code, name, "isActive", "updatedAt") values ($1, $2, $2, true, now()) on conflict (code) do nothing`, id, code);
  for (const p of perms) await exec(`insert into "AccessRolePermission" ("roleId", "permissionId") select $1, id from "AccessPermission" where code = $2 on conflict do nothing`, id, p);
  await exec(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2) on conflict do nothing`, op.id, id);
};
const ops7 = (cat, list) => list.map((o) => `masterdata.${cat}.${o}`);
await role('MNT_TEST_POS', ops7('positions', ['view', 'create', 'update', 'delete', 'status', 'import', 'export']));
await role('MNT_TEST_ORG', ops7('org', ['view', 'create', 'update', 'import', 'export']));
await role('MNT_TEST_LEGAL', ops7('legal', ['view', 'create']));
await exec(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2) on conflict do nothing`, op.id, le1.id);

const proc = spawn(process.execPath, ['dist/main.js'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999' } });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
const stop = () => { try { proc.kill(); } catch { /* */ } };
process.on('exit', stop);
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }

const admin = await one(`select id, email, role from "User" where email = 'admin@gpr.local'`);
const other = await one(`select id, email, role from "User" where role = 'EMPLOYEE' and email <> $1 and id not in (select "userId" from "UserAccessRole") limit 1`, op.email)
  ?? await one(`select id, email, role from "User" where email = 'jazocar.ramos@gmail.com'`);
const tok = (usr) => jwt.sign({ sub: usr.id, email: usr.email, role: usr.role, amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '1h' });
const TA = tok(admin), TO = tok(op), TN = tok(other);
const statuses = [];
async function req(method, p, body, token = TO, headers = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: body ? JSON.stringify(body) : undefined });
  let b = null; try { b = await r.json(); } catch { /* sin cuerpo */ }
  statuses.push({ method, p, s: r.status, m: b?.message });
  return { s: r.status, b };
}
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; console.log('  FALLA ' + m); } };
const xlsx = (rows) => workbook([{ name: 'Datos', rows }]).toString('base64');
const hist = async (id) => (await client.query(`select action from "MasterDataHistory" where "entityId" = $1 order by "performedAt"`, [id])).rows.map((r) => r.action);

console.log('\n1. Registro y capacidades');
let r = await req('GET', '/master-data/registry', null, TA);
const regA = r.b; const mA = (k) => regA.maintainers.find((m) => m.key === k);
ok(r.s === 200 && regA.maintainers.length >= 50 && regA.categories.length === 8, `registro: ${regA.maintainers?.length} mantenedores en ${regA.categories?.length} áreas`);
ok(mA('banks').can.create && mA('banks').can.update && mA('banks').can.delete && mA('cargos').can.delete, 'ADMIN conserva crear/modificar/eliminar (permisos existentes, sin cambios)');
ok(!mA('banks').can.import && !mA('banks').can.export && !mA('cargos').can.import, 'ADMIN no recibe implícitamente importar/exportar (permisos nuevos sin asignar)');
r = await req('GET', '/master-data/registry', null, TO);
const regO = r.b; const mO = (k) => regO.maintainers.find((m) => m.key === k);
ok(mO('pos.COMPETENCY')?.can.create && mO('pos.COMPETENCY')?.can.import && mO('pos.COMPETENCY')?.can.export, 'perfil granular: Competencias con crear, importar y exportar');
ok(mO('cargos')?.can.create && mO('cargos')?.can.import && !mO('cargos')?.can.delete, 'perfil granular: Cargos con crear e importar, sin eliminar');
ok(!mO('banks') || !mO('banks').can.create, 'perfil granular: sin permisos sobre Bancos');
r = await req('GET', '/master-data/registry', null, TN);
ok(r.s === 200 && !r.b.maintainers.some((m) => m.can.create || m.can.import || m.can.export), `usuario sin perfiles (${other.email}): sin operaciones de escritura, importación ni exportación`);

console.log('\n2. CRUD completo con permisos granulares (Competencias, catálogo nuevo)');
r = await req('POST', '/position-catalogs/COMPETENCY', { code: 'ZZ-COMP-1', name: 'Trabajo en equipo', effectiveFrom: '2026-01-01' });
ok(r.s === 201 && r.b?.id, `crear → ${r.s}`);
const c1 = r.b.id;
r = await req('POST', '/position-catalogs/COMPETENCY', { code: 'ZZ-COMP-1', name: 'Duplicado', effectiveFrom: '2026-01-01' });
ok(r.s === 409, `código duplicado → ${r.s}: ${r.b?.message}`);
r = await req('PATCH', `/position-catalogs/COMPETENCY/${c1}`, { name: 'Trabajo en equipo y colaboración' });
ok(r.s === 200, `modificar → ${r.s}`);
r = await req('PATCH', `/position-catalogs/COMPETENCY/${c1}`, { effectiveFrom: '2026-05-01', effectiveTo: '2026-01-01' });
ok(r.s >= 400 && r.s < 500, `vigencia hasta anterior a desde → ${r.s}`);
r = await req('PATCH', `/position-catalogs/COMPETENCY/${c1}`, { status: 'INACTIVE' });
ok(r.s === 200, `desactivar → ${r.s}`);
r = await req('PATCH', `/position-catalogs/COMPETENCY/${c1}`, { status: 'ACTIVE' });
ok(r.s === 200, `reactivar → ${r.s}`);
r = await req('GET', '/position-catalogs/COMPETENCY');
ok(r.s === 200 && r.b.some((x) => x.id === c1), 'consultar/listar');
r = await req('GET', `/master-data/pos.COMPETENCY/dependencies/${c1}`);
ok(r.s === 200 && r.b.eliminable, 'sin dependencias: eliminable');
r = await req('DELETE', `/master-data/pos.COMPETENCY/records/${c1}`, null, TO, { 'X-Change-Reason': encodeURIComponent('Creado por error') });
ok(r.s === 200 && !(await one(`select 1 x from "PositionCatalogItem" where id = $1`, c1)), `eliminar definitivamente → ${r.s}`);
const h = await hist(c1);
ok(h.includes('CREACION') && h.includes('MODIFICACION') && h.includes('DESACTIVACION') && h.includes('REACTIVACION') && h.includes('ELIMINACION'), `trazabilidad: ${h.join(', ')}`);
const del = await one(`select "performedBy" from "MasterDataHistory" where "entityId" = $1 and action = 'ELIMINACION'`, c1);
ok(del.performedBy === op.email, 'la eliminación registra el usuario');

console.log('\n3. Eliminación bloqueada por dependencias → informa y permite desactivar');
r = await req('POST', '/position-catalogs/OCCUPATIONAL_FAMILY', { code: 'ZZ-FAM-1', name: 'Familia de prueba', effectiveFrom: '2026-01-01' });
const fam = r.b.id;
r = await req('POST', '/cargos', { code: 'ZZ-CARGO-1', name: 'Cargo de prueba', occupationalFamilyId: fam, effectiveFrom: '2026-01-01' });
ok(r.s === 201, `cargo con familia (permiso granular de Estructura) → ${r.s}`);
const cargo1 = r.b.id;
r = await req('GET', `/master-data/pos.OCCUPATIONAL_FAMILY/dependencies/${fam}`);
ok(r.s === 200 && !r.b.eliminable && r.b.bloqueos.some((b) => b.tabla === 'Cargo') && r.b.puedeDesactivar, `dependencias: ${r.b?.bloqueos?.map((b) => b.detalle).join('; ')}`);
r = await req('DELETE', `/master-data/pos.OCCUPATIONAL_FAMILY/records/${fam}`);
ok(r.s === 409 && Array.isArray(r.b.motivos) && r.b.motivos.length, `eliminar → ${r.s}: ${r.b?.message?.slice(0, 90)}`);
ok(!!(await one(`select 1 x from "PositionCatalogItem" where id = $1`, fam)), 'el registro se conserva');
r = await req('DELETE', `/position-catalogs/OCCUPATIONAL_FAMILY/${fam}`);
ok(r.s === 200 && (await one(`select status from "PositionCatalogItem" where id = $1`, fam)).status === 'INACTIVE', 'desactivar (cierre de vigencia) permitido');
r = await req('DELETE', `/cargos/${cargo1}`);
ok(r.s === 403, `eliminar un cargo sin el permiso de eliminación → ${r.s}`);

console.log('\n4. Importación masiva de Cargos (plantilla, validación, vista previa, confirmación, informe)');
r = await req('GET', '/master-data/cargos/template');
ok(r.s === 200 && Buffer.from(r.b.base64, 'base64').subarray(0, 2).toString() === 'PK', 'plantilla oficial .xlsx');
r = await req('GET', '/master-data/cargos/template', null, TA);
ok(r.s === 403 && /masterdata\.org\.import/.test(r.b.message), `ADMIN sin permiso explícito de importación → ${r.s}`);
// La familia debe estar dentro del alcance del operador (común o de su empresa): con catálogos de otras empresas
// (p. ej. DEMO) la importación la rechaza correctamente por alcance.
const famOk = (await one(`select code from "PositionCatalogItem" where "catalogType" = 'OCCUPATIONAL_FAMILY' and status = 'ACTIVE' and ("legalEntityId" is null or "legalEntityId" = $1) order by code limit 1`, le1.id)).code;
const H = ['Código [code]', 'Denominación [name]', 'Familia ocupacional [occupationalFamilyId]', 'Vigencia desde [effectiveFrom]', 'Estado [status]', 'Competencias [competencies]'];
const file = xlsx([H,
  ['ZZ-IMP-1', 'Analista importado', famOk, '2026-01-01', 'ACTIVO', 'Trabajo en equipo'],
  ['ZZ-IMP-2', 'Técnico importado', null, 45658, 'ACTIVO', null],
  ['ZZ-IMP-1', 'Duplicado en archivo', null, '2026-01-01', 'ACTIVO', null],
  ['ZZ-CARGO-1', 'Ya existe', null, '2026-01-01', 'ACTIVO', null],
  ['ZZ-IMP-3', 'Familia inexistente', 'NO-EXISTE', '2026-01-01', 'ACTIVO', null],
  ['ZZ-IMP-4', 'Familia inactiva', 'ZZ-FAM-1', '2026-01-01', 'ACTIVO', null],
  ['ZZ-IMP-5', null, null, 'fecha mala', 'X', null]]);
r = await req('POST', '/master-data/cargos/import/preview', { fileBase64: file, mode: 'CREATE' });
const pv = r.b; const row = (n) => pv.filas.find((x) => x.fila === n);
ok(r.s === 201 && pv.resumen.filas === 7 && pv.resumen.crear === 2 && pv.resumen.errores === 5, `vista previa: ${JSON.stringify(pv.resumen)}`);
ok(row(4).errores.some((e) => /duplicado/i.test(e)), 'duplicado dentro del archivo');
ok(row(5).errores.some((e) => /ya existe/i.test(e)), 'código existente no se sobrescribe en «Crear»');
ok(row(6).errores.some((e) => /no existe/.test(e)) && row(7).errores.some((e) => /inactivo/.test(e)), 'referencia inexistente e inactiva');
ok(row(8).errores.length >= 3, `errores por fila: ${row(8).errores.join(' | ')}`);
ok(row(3).payload.effectiveFrom === '2025-01-01', 'fecha de Excel convertida');
const results = [];
for (const x of pv.filas.filter((f) => f.accion !== 'ERROR')) { const c = await req('POST', pv.recurso, x.payload); results.push({ fila: x.fila, ok: c.s === 201, accion: x.accion, id: c.b?.id, error: c.s === 201 ? null : c.b?.message }); }
ok(results.every((x) => x.ok), 'filas válidas creadas por el endpoint oficial');
r = await req('POST', '/master-data/cargos/import/report', { token: pv.token, results });
ok(r.s === 201 && r.b.creadas === 2, `informe registrado: ${r.b?.creadas} creadas`);
r = await req('POST', '/master-data/cargos/import/report', { token: pv.token, results });
ok(r.s === 400, 'el informe no se puede registrar dos veces');
const imp1 = await one(`select c.code, f.code fam, c.competencies from "Cargo" c left join "PositionCatalogItem" f on f.id = c."occupationalFamilyId" where c.code = 'ZZ-IMP-1'`);
ok(imp1?.fam === famOk && imp1.competencies === 'Trabajo en equipo', 'referencias resueltas por código');
ok((await one(`select count(*)::int n from "MasterDataHistory" where entity = 'Cargo' and action = 'CREACION' and "performedBy" = $1 and changes ->> 'code' like 'ZZ-IMP-%'`, op.email)).n === 2, 'cada alta quedó en la bitácora con el usuario');
ok((await one(`select count(*)::int n from "MasterDataHistory" where entity = 'ImportacionMaestros' and "performedBy" = $1`, op.email)).n === 1, 'bitácora de la importación');
r = await req('POST', '/master-data/cargos/import/preview', { fileBase64: xlsx([H, ['ZZ-IMP-1', 'Analista actualizado', null, null, null, null]]), mode: 'UPSERT' });
ok(r.s === 201 && r.b.filas[0].accion === 'ACTUALIZAR' && r.b.filas[0].id, 'modalidad explícita «Crear y actualizar»: detecta la actualización');
const up = r.b.filas[0];
r = await req('PATCH', `/cargos/${up.id}`, up.payload);
ok(r.s === 200 && (await one(`select name from "Cargo" where code = 'ZZ-IMP-1'`)).name === 'Analista actualizado', 'actualización aplicada; celdas vacías no borran');
r = await req('POST', '/master-data/pos.COMPETENCY/import/preview', { fileBase64: 'no-es-excel', mode: 'CREATE' });
ok(r.s === 400, `archivo inválido → ${r.s}`);

console.log('\n5. Exportación filtrada (Excel y CSV) y alcance por empresa');
r = await req('POST', '/master-data/cargos/export', { format: 'csv', ids: [cargo1] });
const csv = r.s === 201 ? Buffer.from(r.b.base64, 'base64').toString('utf8') : '';
ok(r.s === 201 && r.b.registros === 1 && csv.includes('Código [code]') && csv.includes('ZZ-CARGO-1') && csv.includes('ZZ-FAM-1'), 'CSV con el filtro aplicado y referencias por código (reimportable)');
r = await req('POST', '/master-data/pos.COMPETENCY/export', { format: 'xlsx' });
ok(r.s === 201 && Buffer.from(r.b.base64, 'base64').subarray(0, 2).toString() === 'PK', 'Excel');
r = await req('POST', '/master-data/cost-centers/export', { format: 'csv' });
const ccTotal = (await one(`select count(*)::int n from "CostCenter"`)).n, ccScope = (await one(`select count(*)::int n from "CostCenter" where "legalEntityId" is null or "legalEntityId" = $1`, le1.id)).n;
ok(r.s === 201 && r.b.registros === ccScope && ccScope < ccTotal, `alcance por empresa: ${r.b?.registros} de ${ccTotal} centros (solo su empresa y comunes)`);
r = await req('POST', '/master-data/banks/export', { format: 'csv' });
ok(r.s === 403, `exportar sin permiso de esa área → ${r.s}`);
r = await req('POST', '/master-data/banks/export', { format: 'csv' }, TA);
ok(r.s === 403, `ADMIN sin permiso explícito de exportación → ${r.s}`);
const ccFile = xlsx([['Código [code]', 'Denominación [name]', 'Empresa [legalEntityId]', 'Vigencia desde [effectiveFrom]'], ['ZZ-CC-1', 'Centro ajeno', 'DEMO-GPR', '2026-01-01']]);
r = await req('POST', '/master-data/cost-centers/import/preview', { fileBase64: ccFile, mode: 'CREATE' });
ok(r.s === 403 || (r.s === 201 && r.b.filas[0].errores.some((e) => /alcance/.test(e))), `importar en otra empresa → bloqueado (${r.s})`);

console.log('\n6. Permisos por operación, área y parámetros sensibles');
r = await req('POST', '/banks', { code: 'ZZ', name: 'Banco prueba' });
ok(r.s === 403, `crear en un área no autorizada → ${r.s}`);
r = await req('POST', '/position-catalogs/COMPETENCY', { code: 'ZZ-X', name: 'Sin permiso', effectiveFrom: '2026-01-01' }, TN);
ok(r.s === 403, `usuario sin perfil → ${r.s} (la creación rápida tampoco elude la autorización)`);
r = await req('POST', '/economic-indicators', { period: '2099-01-01', ufValue: 1, utmValue: 1, minWage: 1, afpHealthCapUf: 1 });
ok(r.s === 403, `tabla legal sensible sin masterdata.sensitive → ${r.s}`);
r = await req('PATCH', `/legal-entities/${le1.id}`, { name: 'X' });
ok(r.s === 403, `entidad legal (otra área) → ${r.s}`);
r = await req('DELETE', `/master-data/pos.COMPETENCY/records/no-existe`);
ok(r.s === 404, `registro inexistente → ${r.s}`);
r = await req('GET', '/master-data/no-existe/template');
ok(r.s === 404, `mantenedor inexistente → ${r.s}`);

console.log('\n7. Compatibilidad: ADMIN opera como antes');
r = await req('POST', '/banks', { code: 'ZZB', name: 'Banco de prueba ADMIN' }, TA);
ok(r.s === 201, `ADMIN crea un banco → ${r.s}`);
r = await req('GET', `/master-data/banks/dependencies/${r.b.id}`, null, TA);
ok(r.s === 200 && r.b.eliminable, 'sin dependencias');
r = await req('DELETE', `/banks/${r.b.id}`, null, TA);
ok(r.s === 200, `ADMIN elimina el banco por su endpoint oficial → ${r.s}`);

console.log('\n8. Limpieza e integridad');
for (const code of ['ZZ-IMP-1', 'ZZ-IMP-2', 'ZZ-CARGO-1']) { const c = await one(`select id from "Cargo" where code = $1`, code); if (c) { const d = await req('POST', `/org-objects/cargo/${c.id}/execute`, { mode: 'DELETE' }, TA); ok(d.s === 201, `eliminar ${code} (ORG-DEL) → ${d.s}`); } }
r = await req('DELETE', `/master-data/pos.OCCUPATIONAL_FAMILY/records/${fam}`);
ok(r.s === 200, 'familia sin dependencias tras eliminar el cargo → eliminable');
ok((await one(`select count(*)::int n from "PositionCatalogItem" where code like 'ZZ-%'`)).n === 0 && (await one(`select count(*)::int n from "Cargo" where code like 'ZZ-%'`)).n === 0, 'sin objetos de prueba');
const s5 = statuses.filter((s) => s.s >= 500);
ok(s5.length === 0, `ninguna respuesta 5xx (${statuses.length} solicitudes)`);
if (s5.length) console.log(s5, log.slice(-4000));
await client.end(); stop();
console.log(`\nResultado: ${pass} OK, ${fail} fallas`);
process.exit(fail ? 1 : 0);
