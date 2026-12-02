// PROF-ESP-01 — Asociación de muchos a muchos entre Profesiones y Especialidades: prueba funcional HTTP sobre una COPIA
// AISLADA (nunca la base oficial). Levanta la API compilada (carpeta DIST) en un puerto propio con un secreto JWT
// aleatorio y ejercita: carga inicial (relaciones existentes conservadas), permisos, varias profesiones por especialidad,
// duplicados y vigencias, exclusividad, transversalidad, edición/desactivación/historial (sin eliminación), y el filtro y
// la validación de compatibilidad en Posiciones (incluida la conservación de requisitos ya guardados).
// Uso (desde apps/api):  PRE_MD5=<huella catálogo> DIST=dist_profesp node test/profesp.functional.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3581 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const CATALOG_MD5 = `select md5(string_agg(concat_ws('|', id, "catalogType", code, name, description, "legalEntityId", attributes::text, status, "effectiveFrom", "effectiveTo", "parentId"), ',' order by id)) h from "PositionCatalogItem"`;

// Huella previa a cualquier escritura de la prueba (la API aún no se levanta).
const md5After = (await one(CATALOG_MD5)).h;
const reqBefore = (await one(`select count(*)::int n, md5(string_agg(concat_ws('|', "positionId", "catalogItemId", mandatory, notes), ',' order by id)) h from "PositionProfessionalRequirement"`));

const proc = spawn(process.execPath, [path.join(process.env.DIST || 'dist', 'main.js')], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999', INTEGRATION_PROCESSOR: 'off', HONORARIOS_PAGOS_HABILITADOS: 'false',
} });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
process.on('exit', () => { try { proc.kill(); } catch { /* */ } });
let up = false;
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); up = true; break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
if (!up) { console.log(log.slice(-3000)); process.exit(1); }

const tok = (x) => jwt.sign({ sub: x.id, email: x.email, role: x.role, amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '1h' });
async function call0(method, p, token, body) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let b = null; try { b = JSON.parse(text); } catch { b = null; }
  return { s: r.status, b, msg: JSON.stringify(b?.message ?? text).slice(0, 300) };
}
// DOC-02: documento de origen ficticio de prueba en cada registro de posición (test/helpers/doc02-origin.mjs).
const call = (await import('./helpers/doc02-origin.mjs')).withOrigin(call0, BASE, client);
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const SFX = crypto.randomBytes(3).toString('hex').toUpperCase();

const LE = (await one(`select id from "LegalEntity" where code = 'DEMO-GPR'`)).id;
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function profile(k, codes, entities, role = 'EMPLOYEE') {
  const roleId = `profesp_rol_${k}_${SFX}`;
  await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `PROFESP_${k.toUpperCase()}_${SFX}`, `Prueba PROF-ESP ${k}`]);
  for (const c of codes) { const id = await perm(c); if (id) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, id]); }
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', $3, true, now()) returning id, email, role`, `profesp_u_${k}_${SFX}`, `profesp-${k}-${SFX.toLowerCase()}@prueba.local`, role);
  await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return tok(user);
}
const ADM = await profile('adm', ['people.view', 'people.manage'], [LE], 'ADMIN');
const VIEWER = await profile('view', ['people.view'], [LE], 'EMPLOYEE');
const hasGranular = !!(await perm('masterdata.positions.view')) && !!(await perm('masterdata.positions.update'));
const GV = hasGranular ? await profile('gview', ['masterdata.positions.view'], [LE], 'EMPLOYEE') : null;

console.log('\n1. Carga inicial: relaciones existentes conservadas');
ok(!process.env.PRE_MD5 || process.env.PRE_MD5 === md5After, 'el catálogo de profesiones/especialidades es idéntico al de la base de origen tras la migración (ningún registro modificado)');
const spec = await one(`select count(*)::int n from "PositionCatalogItem" where "catalogType" = 'PROFESSIONAL_SPECIALTY' and "parentId" is not null`);
const linksN = await one(`select count(*)::int n, count(distinct "specialtyId")::int s from "ProfessionSpecialty"`);
ok(linksN.n === spec.n && linksN.s === spec.n, `cada especialidad existente tiene su asociación inicial (${linksN.n}/${spec.n})`);
const mism = await one(`select count(*)::int n from "PositionCatalogItem" s left join "ProfessionSpecialty" l on l."specialtyId" = s.id and l."professionId" = s."parentId" and l.status = s.status and l."effectiveFrom" = s."effectiveFrom" and l."effectiveTo" is not distinct from s."effectiveTo" where s."catalogType" = 'PROFESSIONAL_SPECIALTY' and l.id is null`);
ok(mism.n === 0, 'la asociación inicial replica profesión, estado y vigencia de la relación existente');
const hist0 = await one(`select count(*)::int n from "MasterDataHistory" where entity = 'ProfessionSpecialty' and action = 'CREACION' and "performedBy" = 'PROF-ESP-01 (migración)'`);
ok(hist0.n === spec.n, `el historial registra el punto de partida de cada asociación (${hist0.n})`);

console.log('\n2. Permisos');
ok((await call('GET', '/profession-specialties')).s === 401, 'sin sesión: 401');
ok((await call('GET', '/profession-specialties?status=ACTIVE', VIEWER)).s === 200, 'usuario de consulta lista asociaciones: 200');
const P1 = (await call('POST', '/position-catalogs/PROFESSION', ADM, { code: `PE1-${SFX}`, name: `Profesión prueba uno ${SFX}`, effectiveFrom: '2026-01-01' })).b?.id;
const P2 = (await call('POST', '/position-catalogs/PROFESSION', ADM, { code: `PE2-${SFX}`, name: `Profesión prueba dos ${SFX}`, effectiveFrom: '2026-01-01' })).b?.id;
const P3 = (await call('POST', '/position-catalogs/PROFESSION', ADM, { code: `PE3-${SFX}`, name: `Profesión prueba tres ${SFX}`, effectiveFrom: '2026-01-01' })).b?.id;
ok(P1 && P2 && P3, 'crea tres profesiones de prueba en el mantenedor existente');
ok((await call('POST', '/profession-specialties', VIEWER, { professionId: P1, specialtyId: P1, effectiveFrom: '2026-01-01' })).s === 403, 'usuario de consulta no asocia: 403');
if (GV) {
  ok((await call('GET', '/profession-specialties', GV)).s === 200, 'permiso granular masterdata.positions.view consulta asociaciones: 200');
  ok((await call('POST', '/profession-specialties', GV, { professionId: P1, specialtyId: P1, effectiveFrom: '2026-01-01' })).s === 403, 'permiso granular solo de consulta no asocia: 403');
}

console.log('\n3. Muchos a muchos: una especialidad con varias profesiones');
let r = await call('POST', '/position-catalogs/PROFESSIONAL_SPECIALTY', ADM, { code: `SE1-${SFX}`, name: `Especialidad compartida ${SFX}`, parentId: P1, effectiveFrom: '2026-01-01' });
const S1 = r.b?.id;
ok(r.s === 201, `crea especialidad con profesión principal (${r.s} ${r.s !== 201 ? r.msg : ''})`);
let L = (await call('GET', `/profession-specialties?specialtyId=${S1}`, ADM)).b ?? [];
ok(L.length === 1 && L[0].professionId === P1 && L[0].status === 'ACTIVE', 'la profesión principal queda asociada automáticamente');
r = await call('POST', '/profession-specialties', ADM, { professionId: P2, specialtyId: S1, effectiveFrom: '2026-03-01', notes: 'Compartida' });
ok(r.s === 201, `asocia la misma especialidad a una segunda profesión (${r.s} ${r.s !== 201 ? r.msg : ''})`);
const L12 = r.b?.id;
const byP2 = (await call('GET', `/position-catalogs/PROFESSIONAL_SPECIALTY?professionId=${P2}`, ADM)).b ?? [];
ok(byP2.some((x) => x.id === S1) && byP2.find((x) => x.id === S1).professionsOfSpecialty.length === 2, 'el mantenedor de especialidades filtra por profesión asociada y muestra ambas profesiones');
const p1row = ((await call('GET', '/position-catalogs/PROFESSION', ADM)).b ?? []).find((x) => x.id === P1);
ok(p1row?._count?.specialtiesOfProfession === 1, 'la profesión informa su cantidad de especialidades asociadas');
r = await call('POST', '/position-catalogs/PROFESSIONAL_SPECIALTY', ADM, { code: `SE2-${SFX}`, name: `Especialidad segunda ${SFX}`, parentId: P1, effectiveFrom: '2026-01-01' });
const S2 = r.b?.id;
ok(((await call('GET', `/profession-specialties?professionId=${P1}`, ADM)).b ?? []).length === 2, 'una profesión tiene varias especialidades');

console.log('\n4. Duplicados y vigencias');
r = await call('POST', '/profession-specialties', ADM, { professionId: P2, specialtyId: S1, effectiveFrom: '2026-06-01' });
ok(r.s === 400 && /Ya existe una asociación activa/.test(r.msg), `rechaza duplicado activo superpuesto (${r.s})`);
r = await call('POST', '/profession-specialties', ADM, { professionId: P3, specialtyId: S1, effectiveFrom: '2026-06-01', effectiveTo: '2026-05-01' });
ok(r.s === 400, 'rechaza vigencia hasta anterior a desde');
r = await call('POST', '/profession-specialties', ADM, { professionId: S2, specialtyId: S1, effectiveFrom: '2026-06-01' });
ok(r.s === 400 && /Profesiones/.test(r.msg), 'rechaza una «profesión» que no pertenece al catálogo de Profesiones');
r = await call('POST', '/profession-specialties', ADM, { professionId: P1, specialtyId: P2, effectiveFrom: '2026-06-01' });
ok(r.s === 400 && /Especialidades/.test(r.msg), 'rechaza una «especialidad» que no pertenece al catálogo de Especialidades');
await client.query(`select 1`);
let dbErr = ''; try { await client.query(`insert into "ProfessionSpecialty" (id, "professionId", "specialtyId", "effectiveFrom") values ('psp_t_${SFX}', $1, $2, '2026-06-01')`, [P2, S1]); } catch (e) { dbErr = e.message; }
ok(/ORG_GUARD/.test(dbErr), 'la base también rechaza el duplicado superpuesto (escritura directa)');

console.log('\n5. Exclusiva y transversal');
r = await call('POST', '/position-catalogs/PROFESSIONAL_SPECIALTY', ADM, { code: `SEX-${SFX}`, name: `Especialidad exclusiva ${SFX}`, parentId: P1, effectiveFrom: '2026-01-01', attributes: { alcance: 'EXCLUSIVA' } });
const SX = r.b?.id;
ok(r.s === 201, `crea especialidad exclusiva (${r.s} ${r.s !== 201 ? r.msg : ''})`);
r = await call('POST', '/profession-specialties', ADM, { professionId: P2, specialtyId: SX, effectiveFrom: '2026-06-01' });
ok(r.s === 400 && /exclusiva/.test(r.msg), `exclusiva: rechaza una segunda profesión en el mismo período (${r.s})`);
r = await call('PATCH', `/position-catalogs/PROFESSIONAL_SPECIALTY/${S1}`, ADM, { attributes: { alcance: 'EXCLUSIVA' } });
ok(r.s === 400 && /más de una profesión/.test(r.msg), 'no se marca exclusiva una especialidad con dos profesiones activas simultáneas');
r = await call('PATCH', `/position-catalogs/PROFESSIONAL_SPECIALTY/${S1}`, ADM, { attributes: { alcance: 'OTRO' } });
ok(r.s === 400, 'rechaza un alcance no reconocido');
r = await call('POST', '/position-catalogs/PROFESSIONAL_SPECIALTY', ADM, { code: `STR-${SFX}`, name: `Especialidad transversal ${SFX}`, parentId: P1, effectiveFrom: '2026-01-01', attributes: { alcance: 'TRANSVERSAL' } });
const ST = r.b?.id;
ok(r.s === 201 && r.b?.attributes?.alcance === 'TRANSVERSAL', 'crea especialidad transversal');

console.log('\n6. Edición, desactivación e historial (sin eliminación)');
r = await call('PATCH', `/profession-specialties/${L12}`, ADM, { effectiveTo: '2027-12-31', notes: 'Vigencia acotada', professionId: P3 });
ok(r.s === 200 && r.b?.professionId === P2 && String(r.b?.effectiveTo).startsWith('2027-12-31'), 'modifica vigencia y observación; la profesión de la asociación no cambia');
r = await call('DELETE', `/profession-specialties/${L12}`, ADM);
ok(r.s === 200 && r.b?.status === 'INACTIVE' && r.b?.effectiveTo, 'desactiva la asociación (estado inactivo y vigencia cerrada)');
ok(!!(await one(`select id from "ProfessionSpecialty" where id = $1`, L12)), 'la asociación desactivada se conserva');
dbErr = ''; try { await client.query(`delete from "ProfessionSpecialty" where id = $1`, [L12]); } catch (e) { dbErr = e.message; }
ok(/no se eliminan/.test(dbErr), 'la base impide eliminar asociaciones');
const h = (await call('GET', `/master-data-history/ProfessionSpecialty/${L12}`, ADM)).b ?? [];
ok(['CREACION', 'MODIFICACION', 'DESACTIVACION'].every((a) => h.some((x) => x.action === a)), `historial con creación, modificación y desactivación (${h.map((x) => x.action).join(',')})`);
ok(h.every((x) => x.performedBy === `profesp-adm-${SFX.toLowerCase()}@prueba.local`), 'el historial registra al usuario que hizo cada cambio');
r = await call('PATCH', `/profession-specialties/${L12}`, ADM, { status: 'ACTIVE', effectiveTo: '' });
ok(r.s === 200 && r.b?.status === 'ACTIVE', 'reactiva la asociación');
await call('PATCH', `/position-catalogs/PROFESSION/${P3}`, ADM, { status: 'INACTIVE' });
r = await call('POST', '/profession-specialties', ADM, { professionId: P3, specialtyId: S1, effectiveFrom: '2026-06-01' });
ok(r.s === 400 && /inactiva/.test(r.msg), 'no se asocia una profesión inactiva');
await call('PATCH', `/position-catalogs/PROFESSION/${P3}`, ADM, { status: 'ACTIVE' });

console.log('\n7. Posiciones: compatibilidad de especialidades con profesiones exigidas');
const unitId = (await one(`select id from "Department" where code = 'DEMO-SG'`)).id;
const CARGO = (await one(`select id, "occupationalFamilyId" f, "responsibilityLevelId" n from "Cargo" where code = 'DEMO-SECGEN'`));
const pos = (code, extra = {}) => ({ code: `${code}-${SFX}`, title: `Prueba ${code}`, departmentId: unitId, cargoId: CARGO.id, effectiveFrom: '2026-11-30', occupationalFamilyId: CARGO.f, responsibilityLevelId: CARGO.n, ...extra });
const req = (...ids) => ids.map((catalogItemId) => ({ catalogItemId, mandatory: true }));
r = await call('POST', '/positions', ADM, pos('PE-A', { professionalRequirements: req(P2, S1) }));
ok(r.s === 201, `especialidad asociada a la profesión exigida (segunda profesión): 201 (${r.s} ${r.s !== 201 ? r.msg : ''})`);
const PA = r.b?.id;
r = await call('POST', '/positions', ADM, pos('PE-B', { professionalRequirements: req(S1) }));
ok(r.s === 400 && /requiere exigir primero una profesión/.test(r.msg), 'especialidad sin profesión exigida: 400');
r = await call('POST', '/positions', ADM, pos('PE-C', { professionalRequirements: req(P3, S1) }));
ok(r.s === 400 && /no está asociada/.test(r.msg), 'especialidad no asociada a la profesión exigida: 400');
r = await call('POST', '/positions', ADM, pos('PE-D', { professionalRequirements: req(ST) }));
ok(r.s === 201, 'especialidad transversal sin profesión: 201');
r = await call('POST', '/positions', ADM, pos('PE-E', { professionalRequirements: req(P3, ST) }));
ok(r.s === 201, 'especialidad transversal con cualquier profesión: 201');
r = await call('PATCH', `/positions/${PA}`, ADM, { professionalRequirements: req(S1), reason: 'Quitar profesión' });
ok(r.s === 400 && /deja sin sustento/.test(r.msg), 'quitar la profesión que sustenta la especialidad: 400');
r = await call('PATCH', `/positions/${PA}`, ADM, { professionalRequirements: req(P1, S1), reason: 'Cambiar a profesión principal' });
ok(r.s === 200, 'cambiar a otra profesión asociada a la especialidad: 200');
// Requisito heredado incompatible (grabado antes de esta regla): se conserva y no bloquea otros cambios.
const PL = (await call('POST', '/positions', ADM, pos('PE-L'))).b?.id;
await client.query(`insert into "PositionProfessionalRequirement" (id, "positionId", "catalogItemId") values ($1, $2, $3)`, [`ppr_t_${SFX}`, PL, S2]);
r = await call('PATCH', `/positions/${PL}`, ADM, { title: 'Prueba PE-L editada', professionalRequirements: req(S2) });
ok(r.s === 200, 'un requisito ya guardado sin sustento no bloquea cambios ajenos: 200');
r = await call('PATCH', `/positions/${PL}`, ADM, { professionalRequirements: req(S2, SX) });
ok(r.s === 400, 'pero no se agrega una especialidad nueva incompatible: 400');
const snap = (await one(`select snapshot from "PositionVersion" where "positionId" = $1 order by version desc limit 1`, PA)).snapshot;
ok((snap.professionalRequirements ?? []).map((x) => x.catalogItemId).sort().join() === [P1, S1].sort().join(), 'el historial de la posición registra los requisitos vigentes');
// Vigencia: asociación cerrada antes del inicio de la posición no sustenta la especialidad.
await call('PATCH', `/profession-specialties/${L12}`, ADM, { effectiveTo: '2026-10-31' });
r = await call('POST', '/positions', ADM, pos('PE-F', { professionalRequirements: req(P2, S1) }));
ok(r.s === 400, 'asociación sin vigencia en el período de la posición no sustenta la especialidad: 400');

console.log('\n8. Conservación');
const reqAfter = await one(`select count(*)::int n from "PositionProfessionalRequirement" where "positionId" not in (select id from "Position" where code like $1)`, `%-${SFX}`);
ok(reqAfter.n === reqBefore.n, `los requisitos profesionales existentes de otras posiciones se conservan (${reqAfter.n})`);
const untouched = await one(`select count(*)::int n from "ProfessionSpecialty" where "createdBy" = 'PROF-ESP-01 (migración)' and "updatedBy" <> 'PROF-ESP-01 (migración)'`);
ok(untouched.n === 0, 'las asociaciones iniciales no fueron alteradas por la prueba');

await client.end(); proc.kill();
console.log(`\nResultado: ${pass} OK, ${fail} fallas`);
if (fail) { console.log('Fallas:\n - ' + failures.join('\n - ')); process.exit(1); }
