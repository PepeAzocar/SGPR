// ORG-DEL (corrección 2026-11-14) — Prueba funcional HTTP sobre una COPIA AISLADA (nunca sobre la base oficial).
//
// Levanta la API compilada (dist) en un puerto propio, apuntando a la copia gpr_tmp_* indicada, con un secreto de
// sesión aleatorio, y ejercita por HTTP: creación, modificación, eliminación definitiva (con historial de versiones
// propio), unidades subordinadas (bloqueo, reasignación y eliminación en conjunto), dependencias protegidas,
// desactivación, permisos, códigos HTTP (nunca 500 ante un conflicto funcional), referencias huérfanas e integridad
// del resto de la estructura.
// Requisitos: copia restaurada desde un respaldo de gpr con la EMPRESA DEMOSTRACIÓN GPR y la migración 20261219090000.
// Uso (desde apps/api):  node test/org-delete-http.functional.mjs gpr_tmp_orgdel
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3101 + Math.floor(Math.random() * 50));
const SECRET = crypto.randomBytes(32).toString('hex');
const BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;

const proc = spawn(process.execPath, ['dist/main.js'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999' } });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
const stop = () => { try { proc.kill(); } catch { /* */ } };
process.on('exit', stop);
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }

const admin = await one(`select id, email, role from "User" where email = 'admin@gpr.local'`);
const emp = await one(`select id, email, role from "User" where role <> 'ADMIN' and "isActive" order by email limit 1`);
const tok = (usr) => jwt.sign({ sub: usr.id, email: usr.email, role: usr.role, amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '1h' });
const TA = tok(admin), TE = emp ? tok(emp) : null;
const statuses = [];
async function req(method, p, body, token = TA) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  let b = null; try { b = await r.json(); } catch { /* sin cuerpo */ }
  statuses.push({ method, p, s: r.status, m: b?.message });
  return { s: r.status, b };
}
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; console.log('  FALLA ' + m); } };
const unit = (code) => one(`select * from "Department" where code = $1`, code);
const versions = async (id) => (await one(`select count(*)::int n from "OrgUnitVersion" where "unitId" = $1`, id)).n;
const le = await one(`select id from "LegalEntity" where code = 'DEMO-GPR'`);
const sg = await unit('DEMO-SG');
const exec = (id, mode, extra = {}, token = TA) => req('POST', `/org-objects/unit/${id}/execute`, { mode, ...extra }, token);
const impact = (id, token = TA) => req('GET', `/org-objects/unit/${id}/impact`, null, token);
const create = (code, name, parentId, level) => req('POST', '/org-units', { legalEntityId: le.id, level, parentId, code, name, effectiveFrom: '2026-11-01', reason: 'Prueba ORG-DEL' });
const TOUCH = ['DEMO-SG-ASE'];
// Huella de toda la estructura ajena a los objetos de la prueba (debe quedar idéntica).
const hash = async () => (await one(`select md5(string_agg(x, '|' order by x)) h from (
  select 'D'||row_to_json(d)::text x from "Department" d where coalesce(code,'') not like 'ZZ-%' and not (coalesce(code,'') = any($1::text[]))
  union all select 'V'||row_to_json(v)::text from "OrgUnitVersion" v where coalesce(code,'') not like 'ZZ-%' and not (coalesce(code,'') = any($1::text[]))
  union all select 'P'||row_to_json(p)::text from "Position" p
  union all select 'C'||row_to_json(c)::text from "CostCenter" c
  union all select 'K'||row_to_json(k)::text from "Contract" k
  union all select 'R'||row_to_json(r)::text from "PayrollResult" r
  union all select 'DR'||row_to_json(r)::text from "PayrollDataRecord" r) s`, TOUCH)).h;
const before = await hash();

console.log('\n1. Creación y modificación de una unidad de prueba');
let r = await create('ZZ-PRUEBA-A', 'Unidad de prueba A', sg.id, 2);
ok(r.s === 201 && r.b?.id, `creación → ${r.s}`);
const A = await unit('ZZ-PRUEBA-A');
r = await req('PATCH', `/org-units/${A.id}`, { name: 'Unidad de prueba A (editada)', reason: 'Prueba de edición' });
ok(r.s === 200, `modificación → ${r.s}`);
ok((await versions(A.id)) >= 2, `historial de versiones generado por creación y edición: ${await versions(A.id)}`);

console.log('\n2. Eliminación definitiva de una unidad sin dependencias pero con historial propio');
r = await impact(A.id);
ok(r.s === 200 && r.b.opciones.eliminar && r.b.historialPropio >= 2 && !r.b.referenciasProtegidas.length, `impacto: eliminable, historialPropio=${r.b?.historialPropio}`);
r = await exec(A.id, 'DELETE');
ok(r.s === 201 && r.b.unidadesEliminadas === 1, `DELETE → ${r.s} ${JSON.stringify(r.b).slice(0, 120)}`);
ok(!(await unit('ZZ-PRUEBA-A')) && (await versions(A.id)) === 0, 'unidad y su historial propio eliminados');
const mdh = await all(`select entity, action, "performedBy" from "MasterDataHistory" where "entityId" = $1 and action = 'ELIMINACION' order by entity`, A.id);
ok(mdh.length === 2 && mdh.every((m) => m.performedBy === admin.email) && mdh.map((m) => m.entity).join() === 'Department,OrgUnitVersion', 'bitácora: copia de la unidad y de su historial purgado, con el usuario');

console.log('\n3. DEMO-SG-ASE Asesor (caso reportado)');
// Si la unidad ya fue eliminada en la base de origen (p. ej., por el usuario desde la interfaz), se crea una equivalente:
// unidad N2 sin dependencias, con el historial generado solo por su creación.
let ase = await unit('DEMO-SG-ASE');
if (!ase) { TOUCH.push('ZZ-ASE'); await create('ZZ-ASE', 'Asesor (equivalente)', sg.id, 2); ase = await unit('ZZ-ASE'); }
ok(!!ase, `la unidad existe en la copia (${ase?.code})`);
r = await impact(ase.id);
ok(r.s === 200 && r.b.opciones.eliminar === true && r.b.subordinados.length === 0 && r.b.referenciasProtegidas.length === 0, `impacto: eliminable (historial propio ${r.b?.historialPropio})`);
r = await exec(ase.id, 'DELETE');
ok(r.s === 201 && r.b.unidadesEliminadas === 1, `DELETE → ${r.s} (antes: 500 Internal server error)`);
ok(!(await unit(ase.code)), `${ase.code} ya no existe`);
r = await req('GET', '/org-units/tree');
const treeTxt = JSON.stringify(r.b);
ok(r.s === 200 && !treeTxt.includes(ase.id) && treeTxt.includes(sg.id), 'organigrama (árbol) sin la unidad eliminada y con su unidad superior');
r = await req('GET', '/org-units');
ok(r.s === 200 && !JSON.stringify(r.b).includes(ase.id), 'listado de unidades sin la unidad eliminada');
r = await req('GET', `/org-units/${ase.id}`);
ok(r.s === 404, `consulta de la unidad eliminada → ${r.s}`);

console.log('\n4. Unidad con subordinadas: nunca se eliminan ni trasladan sin elección explícita');
await create('ZZ-PADRE', 'Padre de prueba', sg.id, 2); const P = await unit('ZZ-PADRE');
await create('ZZ-HIJA', 'Hija de prueba', P.id, 3); const H = await unit('ZZ-HIJA');
r = await impact(P.id);
ok(r.s === 200 && r.b.subordinados.length === 1 && r.b.subordinados[0].codigo === 'ZZ-HIJA', 'impacto identifica la unidad subordinada');
ok(!r.b.opciones.eliminar && r.b.opciones.eliminarConSubordinados && r.b.opciones.reasignar && r.b.opciones.desactivar, 'alternativas: eliminar en conjunto, reasignar o desactivar (no eliminar sola)');
r = await exec(P.id, 'DELETE');
ok(r.s === 409 && typeof r.b.message === 'string' && JSON.stringify(r.b.motivos).includes('subordinados'), `DELETE simple → ${r.s}: ${r.b?.message}`);
ok(!!(await unit('ZZ-PADRE')) && (await unit('ZZ-HIJA')).parentId === P.id, 'nada cambió: padre e hija intactos');
const target = (await impact(P.id)).b.destinosReasignacion.find((t) => t.codigo !== 'ZZ-PADRE');
r = await exec(P.id, 'REASSIGN', { targetId: 'no-existe' });
ok(r.s === 400, `reasignar a destino inválido → ${r.s}`);
r = await exec(P.id, 'REASSIGN', { targetId: target.id });
ok(r.s === 201 && r.b.unidadesTrasladadas === 1 && r.b.unidadesEliminadas === 1, `REASSIGN a ${target.codigo} → ${r.s}`);
ok((await unit('ZZ-HIJA')).parentId === target.id && !(await unit('ZZ-PADRE')), 'la hija pasó al destino elegido y el padre se eliminó');
r = await exec(H.id, 'DELETE');
ok(r.s === 201, 'limpieza de la hija');

await create('ZZ-PADRE2', 'Padre 2', sg.id, 2); const P2 = await unit('ZZ-PADRE2');
await create('ZZ-HIJA2', 'Hija 2', P2.id, 3); await create('ZZ-NIETA2', 'Nieta 2', (await unit('ZZ-HIJA2')).id, 4);
r = await exec(P2.id, 'CASCADE');
ok(r.s === 201 && r.b.unidadesEliminadas === 3, `CASCADE (elección explícita) → ${r.s}, ${r.b?.unidadesEliminadas} unidades`);
ok(!(await unit('ZZ-PADRE2')) && !(await unit('ZZ-HIJA2')) && !(await unit('ZZ-NIETA2')), 'subárbol eliminado completo');

console.log('\n5. Dependencias que obligan a conservar la unidad');
const prot = await one(`select d.id, d.code from "Department" d join "Position" p on p."departmentId" = d.id join "Contract" k on k."positionId" = p.id order by d.level desc limit 1`);
if (prot) {
  const snap = await one(`select md5(row_to_json(d)::text) h from "Department" d where id = $1`, prot.id);
  r = await impact(prot.id);
  ok(r.s === 200 && r.b.referenciasProtegidas.length > 0 && !r.b.opciones.eliminar && !r.b.opciones.eliminarConSubordinados, `impacto ${prot.code}: protegida (${r.b.referenciasProtegidas.map((x) => `${x.cantidad} ${x.etiqueta}`).join(', ')})`);
  r = await exec(prot.id, 'DELETE');
  ok(r.s === 409 && JSON.stringify(r.b.motivos).includes('conservarse'), `DELETE → ${r.s}: motivos informados`);
  r = await exec(prot.id, 'CASCADE');
  ok(r.s === 409, `CASCADE → ${r.s}`);
  ok((await one(`select md5(row_to_json(d)::text) h from "Department" d where id = $1`, prot.id)).h === snap.h, 'la unidad protegida quedó intacta');
} else ok(false, 'no hay unidad con contratos en la copia');

console.log('\n6. Desactivación (cierre de vigencia) y posterior eliminación de un objeto de prueba');
await create('ZZ-DESACT', 'Unidad a desactivar', sg.id, 2); const D = await unit('ZZ-DESACT');
r = await exec(D.id, 'DEACTIVATE', { date: '2026-11-30' });
const d2 = await unit('ZZ-DESACT');
ok(r.s === 201 && d2.status === 'INACTIVE' && d2.effectiveTo?.toISOString?.().startsWith('2026-11-30'), `DEACTIVATE → ${r.s}, estado ${d2.status}`);
r = await exec(D.id, 'DEACTIVATE');
ok(r.s === 409, `desactivar una unidad ya inactiva → ${r.s}`);
r = await exec(D.id, 'DELETE');
ok(r.s === 201 && !(await unit('ZZ-DESACT')), 'una unidad inactiva sin dependencias puede eliminarse definitivamente');

console.log('\n7. Permisos, segregación y códigos HTTP');
await create('ZZ-PERM', 'Permisos', sg.id, 2); const X = await unit('ZZ-PERM');
if (TE) {
  r = await exec(X.id, 'DELETE', {}, TE);
  ok(r.s === 403, `usuario no administrador (${emp.role}) → ${r.s}`);
  ok(!!(await unit('ZZ-PERM')), 'la unidad sigue existiendo');
}
r = await fetch(`${BASE}/org-objects/unit/${X.id}/execute`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"mode":"DELETE"}' });
ok(r.status === 401, `sin sesión → ${r.status}`);
r = await exec('no-existe', 'DELETE');
ok(r.s === 404, `unidad inexistente → ${r.s}`);
r = await req('POST', `/org-objects/zzz/${X.id}/execute`, { mode: 'DELETE' });
ok(r.s === 400, `tipo no reconocido → ${r.s}`);
r = await exec(X.id, 'BORRAR');
ok(r.s === 400, `operación no reconocida → ${r.s}`);
r = await exec(X.id, 'DELETE');
ok(r.s === 201, 'limpieza');

console.log('\n8. Integridad final');
ok((await hash()) === before, 'el resto de la estructura, posiciones, contratos y nómina quedaron idénticos');
const orphans = await one(`select
  (select count(*) from "OrgUnitVersion" v where not exists (select 1 from "Department" d where d.id = v."unitId"))::int ver,
  (select count(*) from "Department" d where d."parentId" is not null and not exists (select 1 from "Department" p where p.id = d."parentId"))::int par,
  (select count(*) from "CostCenter" c where c."responsibleUnitId" is not null and not exists (select 1 from "Department" d where d.id = c."responsibleUnitId"))::int cc,
  (select count(*) from "PositionCatalogItem" w where w."catalogType" = 'WORKPLACE' and w.attributes ? 'unidadOrganizacionalId' and not exists (select 1 from "Department" d where d.id = w.attributes ->> 'unidadOrganizacionalId'))::int wp`);
ok(orphans.ver === 0 && orphans.par === 0 && orphans.cc === 0 && orphans.wp === 0, `sin referencias huérfanas ${JSON.stringify(orphans)}`);
ok((await one(`select count(*)::int n from "Department" where code like 'ZZ-%'`)).n === 0, 'no quedaron objetos de prueba');
const s500 = statuses.filter((s) => s.s >= 500);
ok(s500.length === 0, `ninguna respuesta 5xx (${statuses.length} solicitudes)`);
if (s500.length) console.log(s500, log.slice(-3000));

await client.end(); stop();
console.log(`\nResultado: ${pass} OK, ${fail} fallas`);
process.exit(fail ? 1 : 0);
