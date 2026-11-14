// ORG-DEL / ORG-IMP — Prueba funcional sobre una COPIA AISLADA (nunca sobre la base oficial).
//
// Requisitos: API compilada (npm run build), copia gpr_tmp_* restaurada desde un respaldo que contenga la
// EMPRESA DEMOSTRACIÓN GPR (con sus registros PRUEBA) y con la migración 20261219090000 aplicada.
// Uso (desde apps/api):  node test/org-structure.functional.mjs gpr_tmp_orgdel
//
// Ejercita el servicio como lo hace el controlador (sin HTTP, sin tokens): eliminación simple, con subordinados,
// reasignación, desactivación, traslado, protección de historia laboral/remuneracional, atomicidad, bitácora,
// separación por empleador, reconstrucción y compatibilidad con Importar / Exportar.
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL, fileURLToPath } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db; process.env.DATABASE_URL = u.toString();
process.chdir(api);
const imp = (p) => import(pathToFileURL(path.join(api, p)).href);
const { NestFactory } = await imp('node_modules/@nestjs/core/index.js');
const { AppModule } = await imp('dist/app.module.js');
const { OrgDeleteService } = await imp('dist/org-delete/org-delete.service.js');
const { OrgImportService } = await imp('dist/org-import/org-import.service.js');
const { OrgUnitsService } = await imp('dist/org-units/org-units.service.js');
const { PrismaService } = await imp('dist/prisma/prisma.service.js');
const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
const del = app.get(OrgDeleteService), im = app.get(OrgImportService), units = app.get(OrgUnitsService), prisma = app.get(PrismaService);
const admin = await prisma.user.findUnique({ where: { email: 'admin@gpr.local' } });
const user = { userId: admin.id, email: admin.email, role: admin.role, employeeId: admin.employeeId, accessRoles: [], permissions: [] };
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  OK    ' + msg); } else { fail++; console.log('  FALLA ' + msg); } };
const rejects = async (fn, re, msg) => { try { await fn(); ok(false, msg + ' (no rechazó)'); } catch (e) { const m = JSON.stringify(e.response ?? e.message); ok(re.test(m), msg + ' → ' + m.slice(0, 140)); } };
const unit = (code) => prisma.department.findUnique({ where: { code } });
const cc = (code) => prisma.costCenter.findUnique({ where: { code } });
const le = await prisma.legalEntity.findUnique({ where: { code: 'DEMO-GPR' } });
const count = async (sql, ...p) => (await prisma.$queryRawUnsafe(sql, ...p))[0].n;
// Huella de todo lo AJENO a la empresa DEMO (debe quedar idéntico al final).
const foreignHash = async () => (await prisma.$queryRawUnsafe(`select md5(string_agg(x, '|' order by x)) h from (
  select 'D'||row_to_json(d)::text x from "Department" d where "legalEntityId" is distinct from $1
  union all select 'C'||row_to_json(c)::text from "CostCenter" c where "legalEntityId" is distinct from $1
  union all select 'P'||row_to_json(p)::text from "Position" p where "legalEntityId" is distinct from $1
  union all select 'K'||row_to_json(k)::text from "Contract" k
  union all select 'R'||row_to_json(r)::text from "PayrollResult" r
  union all select 'RD'||row_to_json(r)::text from "PayrollResultDetail" r
  union all select 'DR'||row_to_json(r)::text from "PayrollDataRecord" r
  union all select 'G'||row_to_json(g)::text from "Cargo" g where code not like 'DEMO-%'
  union all select 'V'||row_to_json(v)::text from "OrgUnitVersion" v where "legalEntityId" is distinct from $1) s`, le.id))[0].h;
const before = await foreignHash();
const exportBefore = await im.exportPackage(le.id, user, 'PRUEBA');

console.log('\n1. Eliminación simple de un objeto sin dependencias (Clínica Dental)');
let i = await del.impact('unit', (await unit('DEMO-SAL-DIR-DENTAL')).id, user);
ok(i.opciones.eliminar && !i.subordinados.length && !i.referenciasProtegidas.length, 'impacto: eliminable, sin subordinados ni referencias protegidas');
let r = await del.execute('unit', i.id, { mode: 'DELETE' }, user);
ok(r.unidadesEliminadas === 1 && !(await unit('DEMO-SAL-DIR-DENTAL')), 'unidad eliminada físicamente');
ok(await count(`select count(*)::int n from "OrgUnitVersion" where "unitId" = $1`, i.id) === 0, 'historial propio purgado (sin huérfanos)');
ok(await count(`select count(*)::int n from "MasterDataHistory" where entity = 'Department' and "entityId" = $1 and action = 'ELIMINACION' and "performedBy" = 'admin@gpr.local'`, i.id) === 1, 'bitácora ELIMINACION con usuario y copia del registro');
ok((await cc('DEMO-CC-DENTAL')).responsibleUnitId === null, 'centro de costo DEMO-CC-DENTAL quedó sin unidad responsable (sin referencia colgante)');

console.log('\n2. Reconstrucción: el código liberado se vuelve a crear');
const re = await units.create({ legalEntityId: le.id, level: 4, parentId: (await unit('DEMO-SAL-DIR')).id, code: 'DEMO-SAL-DIR-DENTAL', name: 'Clínica Dental', effectiveFrom: '2026-01-01', location: 'Clínica Dental', reason: 'Reconstrucción de prueba' }, user);
ok(!!re?.id && (await unit('DEMO-SAL-DIR-DENTAL')).level === 4, 'unidad recreada con el mismo código');

console.log('\n3. Protección: unidad con contrato y posición con contrato vigente (registros PRUEBA)');
i = await del.impact('unit', (await unit('DEMO-ADM-DAF-CON')).id, user);
ok(!i.opciones.eliminar && !i.opciones.eliminarConSubordinados && i.referenciasProtegidas.some((p) => p.tabla === 'Contract'), 'Contabilidad: no eliminable (contratos en sus posiciones)');
ok(!i.opciones.desactivar && i.contratosVigentes > 0, 'Contabilidad: no desactivable mientras haya contrato vigente');
await rejects(async () => del.execute('unit', i.id, { mode: 'CASCADE' }, user), /no está disponible/, 'ejecución forzada de eliminación rechazada');
const pruebaPos = await prisma.position.findFirst({ where: { code: 'PRUEBA-DEMO-POS-CON' } });
i = await del.impact('position', pruebaPos.id, user);
ok(!i.opciones.eliminar && i.referenciasProtegidas.some((p) => /Contract|PayrollDataRecord/.test(p.tabla)), 'posición con contrato: protegida');

console.log('\n4. Eliminación con subordinados (CESFAM Los Acacios + 8 dependencias)');
const aca = await unit('DEMO-SAL-DIR-CESFAM-ACA');
i = await del.impact('unit', aca.id, user);
ok(!i.opciones.eliminar && i.opciones.eliminarConSubordinados && i.subordinados.length === 8, 'impacto: 8 subordinados, eliminación conjunta disponible');
r = await del.execute('unit', aca.id, { mode: 'CASCADE' }, user);
ok(r.unidadesEliminadas === 9, '9 unidades eliminadas en una transacción');
ok(await count(`select count(*)::int n from "Department" where code like 'DEMO-SAL-DIR-CESFAM-ACA%'`) === 0, 'sin unidades remanentes del CESFAM');
ok((await unit('DEMO-SAL-DIR-CESFAM-ARO')) && (await count(`select count(*)::int n from "Department" d join "Department" p on p.id = d."parentId" where p.code = 'DEMO-SAL-DIR-CESFAM-ARO'`)) === 8, 'el otro CESFAM quedó intacto (estructuras independientes)');

console.log('\n5. Reasignar dependencias y eliminar (Dirección de TI → Dirección de Operaciones)');
const dti = await unit('DEMO-ADM-DTI'), dop = await unit('DEMO-ADM-DOP');
i = await del.impact('unit', dti.id, user);
ok(i.opciones.reasignar && i.destinosReasignacion.some((t) => t.id === dop.id) && !i.destinosReasignacion.some((t) => t.codigo === 'DEMO-SG'), 'destinos compatibles: mismo nivel y misma empresa');
await rejects(async () => del.execute('unit', dti.id, { mode: 'REASSIGN', targetId: (await unit('DEMO-SG')).id }, user), /destino compatible/, 'destino de otro nivel rechazado');
r = await del.execute('unit', dti.id, { mode: 'REASSIGN', targetId: dop.id }, user);
ok(r.unidadesTrasladadas === 6 && r.unidadesEliminadas === 1, '6 dependencias trasladadas y la dirección eliminada');
ok((await prisma.department.findUnique({ where: { code: 'DEMO-ADM-DTI-HON' } })).parentId === dop.id, 'el área Honorarios (con contrato de honorarios PRUEBA) cambió de dirección sin perder su contrato');
ok((await cc('DEMO-CC-ADM-DTI')).responsibleUnitId === dop.id, 'el centro de costo de TI pasó a responsabilidad de Operaciones');

console.log('\n6. Trasladar unidad (Modificar jerarquía)');
const pat = await unit('DEMO-EDU-DIR-COL-PAT'), sal = await unit('DEMO-SAL-DIR');
r = await del.move(pat.id, { parentId: sal.id }, user);
ok((await unit('DEMO-EDU-DIR-COL-PAT')).parentId === sal.id && r.nuevoNivel === 4, 'Colegio Patagonia trasladado bajo Dirección de Salud (sigue en N4)');
const ase = await unit('DEMO-SG-ASE');
r = await del.move(ase.id, { parentId: (await unit('DEMO-ADM-DPE')).id }, user);
ok((await unit('DEMO-SG-ASE')).level === 4, 'Asesor trasladado de N2 a N4 (cambio de nivel)');
r = await del.move(ase.id, { parentId: (await unit('DEMO-SG')).id }, user);
ok((await unit('DEMO-SG-ASE')).level === 2, 'Asesor devuelto a N2');
await rejects(async () => del.move((await unit('DEMO-ADM')).id, { parentId: (await unit('DEMO-ADM-DOP')).id }, user), /circular/, 'traslado bajo una subordinada rechazado (ciclo)');
await rejects(async () => del.move((await unit('DEMO-SAL-DIR')).id, { parentId: (await unit('DEMO-ADM-DOP')).id }, user), /modelo aprobado/, 'traslado que excede 5 niveles rechazado');
await rejects(async () => del.move((await unit('DEMO-ADM-DOP')).id, { parentId: (await prisma.department.findUnique({ where: { code: 'DEPT-001' } })).id }, user), /otra empresa/, 'traslado bajo una unidad de otra empresa rechazado');
const pos = await prisma.position.findFirst({ where: { code: 'DEMO-POS-COL-PAT-DIR' } });
ok(pos.departmentId === pat.id, 'las posiciones del colegio acompañan a su unidad');

console.log('\n7. Desactivar (cierre de vigencia) con subordinados');
const val = await unit('DEMO-EDU-DIR-COL-VAL');
r = await del.execute('unit', val.id, { mode: 'DEACTIVATE', date: '2026-12-31' }, user);
ok(r.unidadesDesactivadas === 7 && r.posicionesDesactivadas === 3, '7 unidades y 3 posiciones desactivadas');
const vv = await unit('DEMO-EDU-DIR-COL-VAL');
ok(vv.status === 'INACTIVE' && vv.effectiveTo?.toISOString().startsWith('2026-12-31'), 'estado INACTIVE con fecha de cierre');
ok(await count(`select count(*)::int n from "OrgUnitVersion" where "unitId" = $1`, val.id) >= 2, 'historial conservado (versión de desactivación)');
const actives = (await prisma.department.findMany({ where: { legalEntityId: le.id, status: 'ACTIVE' } })).map((d) => d.code);
ok(!actives.includes('DEMO-EDU-DIR-COL-VAL'), 'no aparece entre las unidades vigentes');

console.log('\n8. Centros de costo');
i = await del.impact('costCenter', (await cc('DEMO-CC-COL-MET')).id, user);
ok(i.opciones.eliminar && i.referenciasEstructurales.length > 0, 'CC de colegio: eliminable, informa unidades y posiciones asignadas');
r = await del.execute('costCenter', i.id, { mode: 'DELETE' }, user);
ok(r.centrosCostoEliminados === 1 && (await unit('DEMO-EDU-DIR-COL-MET')).costCenterId === null, 'CC eliminado; la unidad quedó sin centro de costo');
i = await del.impact('costCenter', (await cc('DEMO-CC-CESFAM-ARO')).id, user);
ok(!i.opciones.eliminar && i.referenciasProtegidas.some((p) => p.tabla === 'hon_imputacion'), 'CC con imputación de honorarios: protegido');
i = await del.impact('costCenter', (await cc('DEMO-CC-SAL-DIR')).id, user);
ok(!i.opciones.eliminarConSubordinados && i.opciones.reasignar, 'CC Salud: subordinado protegido impide eliminación conjunta; se ofrece reasignar');
r = await del.execute('costCenter', i.id, { mode: 'REASSIGN', targetId: (await cc('DEMO-CC-EDU-DIR')).id }, user);
ok(r.centrosCostoTrasladados >= 1 && (await cc('DEMO-CC-CESFAM-ARO')).parentId === (await cc('DEMO-CC-EDU-DIR')).id, 'CC subordinados trasladados y CC Salud eliminado');
i = await del.impact('costCenter', (await prisma.costCenter.findUnique({ where: { code: 'CC-1000' } })).id, user);
ok(!i.opciones.eliminar && i.referenciasProtegidas.some((p) => p.tabla === 'Contract'), 'CC real de Imaginadem: protegido');

console.log('\n9. Establecimientos');
const wMet = await prisma.positionCatalogItem.findFirst({ where: { code: 'DEMO-EST-COL-MET' } });
r = await del.execute('workplace', wMet.id, { mode: 'DELETE' }, user);
ok(r.establecimientosEliminados === 1 && (await prisma.position.findFirst({ where: { code: 'DEMO-POS-COL-MET-DIR' } })).establishmentId === null, 'establecimiento eliminado; sus posiciones quedaron sin establecimiento');
i = await del.impact('workplace', (await prisma.positionCatalogItem.findFirst({ where: { code: 'DEMO-EST-CESFAM-ARO' } })).id, user);
ok(!i.opciones.eliminar && i.opciones.desactivar, 'establecimiento con contrato de honorarios: protegido, desactivable');
r = await del.execute('workplace', i.id, { mode: 'DEACTIVATE' }, user);
ok(r.desactivados === 1, 'establecimiento desactivado');

console.log('\n10. Cargos');
const utp = await prisma.cargo.findUnique({ where: { code: 'DEMO-CAR-JEFE-UTP' } });
i = await del.impact('cargo', utp.id, user);
ok(!i.opciones.eliminar && i.opciones.reasignar, 'cargo en uso: requiere reasignar sus posiciones');
r = await del.execute('cargo', utp.id, { mode: 'REASSIGN', targetId: (await prisma.cargo.findUnique({ where: { code: 'DEMO-CAR-DIR-ESC' } })).id }, user);
ok(r.cargosEliminados === 1 && r.posicionesReasignadas === 1, 'posición reasignada y cargo eliminado');
i = await del.impact('cargo', (await prisma.cargo.findUnique({ where: { code: 'CARGO-ANALISTA-REM' } })).id, user);
ok(!i.opciones.eliminar, 'cargo real de Imaginadem en uso: no eliminable');

console.log('\n11. Posiciones');
const pMet = await prisma.position.findFirst({ where: { code: 'DEMO-POS-COL-MET-SUB' } });
r = await del.execute('position', pMet.id, { mode: 'DELETE' }, user);
ok(r.posicionesEliminadas === 1 && await count(`select count(*)::int n from "PositionVersion" where "positionId" = $1`, pMet.id) === 0, 'posición eliminada con su historial propio');
ok(await count(`select count(*)::int n from "MasterDataHistory" where entity = 'Position' and "entityId" = $1 and action = 'ELIMINACION'`, pMet.id) === 1, 'bitácora ELIMINACION de la posición');

console.log('\n12. Denominación de nivel');
r = await del.deleteLevelLabel(le.id, 5, user);
const lv = await units.levels(le.id, user);
ok(lv.find((l) => l.level === 5)?.configured === false, 'denominación N5 eliminada; el nivel vuelve a su nombre estándar');

console.log('\n13. Atomicidad: una falla a mitad de la operación no deja cambios');
await prisma.$executeRawUnsafe(`create or replace function _test_fail() returns trigger language plpgsql as $$ begin if new."responsibleUnitId" is null and old."responsibleUnitId" is not null then raise exception 'FALLA_INYECTADA'; end if; return new; end $$`);
await prisma.$executeRawUnsafe(`create trigger _test_fail before update on "CostCenter" for each row execute function _test_fail()`);
const aro = await unit('DEMO-SAL-DIR-CESFAM-ARO');
const nBefore = await count(`select count(*)::int n from "Department"`);
try { await del.execute('unit', aro.id, { mode: 'CASCADE' }, user); ok(false, 'debió fallar'); } catch (e) { ok(/FALLA_INYECTADA|no está disponible/.test(String(e.message) + JSON.stringify(e.response ?? '')), 'la operación falló'); }
ok(await count(`select count(*)::int n from "Department"`) === nBefore, 'sin cambios parciales: todas las unidades siguen');
await prisma.$executeRawUnsafe(`drop trigger _test_fail on "CostCenter"`); await prisma.$executeRawUnsafe(`drop function _test_fail()`);

console.log('\n14. Separación por empleador e historia real');
for (const code of ['DEPT-001', 'TEST-N2-003']) {
  const d = await prisma.department.findUnique({ where: { code } });
  i = await del.impact('unit', d.id, user);
  ok(!i.opciones.eliminar && !i.opciones.eliminarConSubordinados && i.referenciasProtegidas.length > 0, `${code} (Imaginadem): protegida por historia laboral/remuneracional`);
}
const scoped = { ...user, role: 'EMPLOYEE' };
await prisma.userLegalEntityScope.deleteMany({ where: { userId: admin.id, legalEntityId: le.id } }).catch(() => {});
await rejects(async () => del.impact('unit', (await unit('DEMO-SG')).id, scoped), /No tiene acceso/, 'usuario con alcance solo Imaginadem no opera objetos DEMO');

console.log('\n15. Compatibilidad con Importar / Exportar');
const after = await im.exportPackage(le.id, user, 'PRUEBA');
ok(after.unidades.length < exportBefore.unidades.length && !after.unidades.some((x) => x.code.startsWith('DEMO-SAL-DIR-CESFAM-ACA')), 'la exportación refleja las eliminaciones');
const plan = await im.preview(exportBefore, user);
ok(plan.resumen.unidades.crear === 10 && !plan.ejecutable, 'la importación del paquete original detecta lo eliminado (por crear) y lo modificado (conflictos) sin escribir');
const planAfter = await im.preview(after, user);
ok(planAfter.ejecutable && Object.values(planAfter.resumen).every((c) => c.crear === 0), 'el paquete actual coincide con la base (0 por crear, 0 conflictos)');

console.log('\n16. Datos ajenos a la empresa DEMO');
ok((await foreignHash()) === before, 'huella de Imaginadem, contratos, liquidaciones y datos de nómina: IDÉNTICA');

await app.close();
console.log(`\nResultado: ${pass} OK · ${fail} fallas`);
process.exit(fail ? 1 : 0);
