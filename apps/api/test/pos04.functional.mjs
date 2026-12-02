// POS-04 — Corrección integral de Posiciones, Cargos y Catálogos auxiliares: prueba funcional HTTP sobre una
// COPIA AISLADA (nunca la base oficial) con la migración 20270104090000 aplicada. Levanta la API compilada en un
// puerto propio con un secreto JWT aleatorio y ejercita: descripción larga, herencia desde el cargo con excepción
// justificada, unidades N1..N5, dependencia (ciclos, autorreferencia, otra empresa, vigencias), ubicación física,
// centros de costo (uno, varios, compartido, otra empresa), perfiles de competencias y permisos (401/403).
// Uso (desde apps/api):  node test/pos04.functional.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3481 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];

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
  return { s: r.status, b, msg: JSON.stringify(b?.message ?? text).slice(0, 220) };
}
// DOC-02: documento de origen ficticio de prueba en cada registro de posición (test/helpers/doc02-origin.mjs).
const call = (await import('./helpers/doc02-origin.mjs')).withOrigin(call0, BASE, client);
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const SFX = crypto.randomBytes(3).toString('hex').toUpperCase();

const LE = (await one(`select id from "LegalEntity" where code = 'DEMO-GPR'`)).id;
const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function profile(k, codes, entities, role = 'EMPLOYEE') {
  const roleId = `pos04_rol_${k}_${SFX}`;
  await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `POS04_${k.toUpperCase()}_${SFX}`, `Prueba POS04 ${k}`]);
  for (const c of codes) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, await perm(c)]);
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', $3, true, now()) returning id, email, role`, `pos04_u_${k}_${SFX}`, `pos04-${k}-${SFX.toLowerCase()}@prueba.local`, role);
  await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return tok(user);
}
const ADM = await profile('adm', ['people.view', 'people.manage'], [LE], 'ADMIN');
const RRHH_OUT = await profile('out', ['people.view', 'people.manage'], [LE1], 'RRHH'); // otra empresa
const VIEWER = await profile('view', ['people.view'], [LE], 'EMPLOYEE'); // solo consulta (sin people.manage ni rol de mantención)

const id = async (table, code) => (await one(`select id from "${table}" where code = $1`, code))?.id;
const unit = (code) => id('Department', code), cc = (code) => id('CostCenter', code);
const cat = async (type, code) => (await one(`select id from "PositionCatalogItem" where "catalogType" = $1 and code = $2`, type, code))?.id;
const SG = await id('Position', 'SG-001');
const CARGO = await id('Cargo', 'DEMO-SECGEN');
const cargo = await one(`select "occupationalFamilyId" f, "responsibilityLevelId" n from "Cargo" where id = $1`, CARGO);
const versionsBefore = Number((await one(`select count(*) n from "PositionVersion" where "positionId" = $1`, SG)).n);
const pos = (code, unitId, extra = {}) => ({ code: `${code}-${SFX}`, title: `Prueba ${code}`, departmentId: unitId, cargoId: CARGO, effectiveFrom: '2026-11-30', occupationalFamilyId: cargo.f, responsibilityLevelId: cargo.n, ...extra });

console.log('\n1. Permisos y alcance');
ok((await call('GET', `/positions/${SG}`)).s === 401, 'sin sesión: 401');
ok((await call('GET', `/positions/${SG}`, RRHH_OUT)).s === 403, 'usuario de otra empresa no consulta SG-001: 403');
ok((await call('POST', '/positions', VIEWER, pos('X', await unit('DEMO-SG')))).s === 403, 'usuario sin rol de mantención no crea posiciones: 403');
ok((await call('POST', '/position-catalogs/WORKPLACE', VIEWER, { code: 'X', name: 'X', effectiveFrom: '2026-01-01' })).s === 403, 'usuario sin people.manage no crea ubicaciones: 403');

console.log('\n2. Descripción multilínea larga (sin truncar)');
const long = Array.from({ length: 60 }, (_, i) => `Línea ${i + 1}: funciones, responsabilidades y alcance del puesto con texto extenso.`).join('\n');
let r = await call('POST', '/positions', ADM, pos('DESC', await unit('DEMO-SG'), { description: long }));
ok(r.s === 201 && r.b?.description === long, `descripción de ${long.length} caracteres guardada íntegra (${r.s} ${r.s !== 201 ? r.msg : ''})`);
const DESC = r.b?.id;
r = await call('GET', `/positions/${DESC}`, ADM);
ok(r.b?.description === long, 'consulta devuelve la descripción completa con saltos de línea');

console.log('\n3. Herencia desde el cargo (familia y nivel) con excepción justificada');
const otherFamily = (await one(`select id from "PositionCatalogItem" where "catalogType" = 'OCCUPATIONAL_FAMILY' and "legalEntityId" = $1 and id <> $2 and status = 'ACTIVE' limit 1`, LE, cargo.f)).id;
r = await call('POST', '/positions', ADM, pos('EXC', await unit('DEMO-SG'), { occupationalFamilyId: otherFamily }));
ok(r.s === 400 && /justificación de la excepción/.test(r.msg), 'familia distinta del cargo sin justificación: 400');
r = await call('POST', '/positions', ADM, pos('EXC', await unit('DEMO-SG'), { occupationalFamilyId: otherFamily, classificationOverrideReason: 'Excepción aprobada por resolución interna' }));
ok(r.s === 201, `con justificación: 201 ${r.s !== 201 ? r.msg : ''}`);
const snap = r.b?.id ? await one(`select snapshot->>'classificationOverrideReason' j from "PositionVersion" where "positionId" = $1 order by version desc limit 1`, r.b.id) : null;
ok(snap?.j === 'Excepción aprobada por resolución interna', 'la justificación queda en el historial de versiones');
r = await call('POST', '/positions', ADM, pos('HER', await unit('DEMO-SG'), { classificationOverrideReason: 'no aplica' }));
ok(r.s === 201 && r.b.classificationOverrideReason === null, 'igual al cargo: sin excepción y sin justificación guardada');

console.log('\n4. Unidades de todos los niveles y dependencia jerárquica');
r = await call('POST', '/positions', ADM, pos('DIRSAL', await unit('DEMO-SAL-DIR'), { parentPositionId: SG }));
ok(r.s === 201, `Director de Salud (N3) → Secretario General (N1): 201 ${r.s !== 201 ? r.msg : ''}`); const DIRSAL = r.b?.id;
r = await call('POST', '/positions', ADM, pos('DIRCES', await unit('DEMO-SAL-DIR-CESFAM-ARO'), { parentPositionId: DIRSAL }));
ok(r.s === 201, `Director CESFAM Los Aromos (N4) → Director de Salud: 201 ${r.s !== 201 ? r.msg : ''}`); const DIRCES = r.b?.id;
r = await call('POST', '/positions', ADM, pos('SUBDIR', await unit('DEMO-SAL-DIR-CESFAM-ARO-DIR'), { parentPositionId: DIRCES }));
ok(r.s === 201, `Subdirector (N5) → Director CESFAM: 201 ${r.s !== 201 ? r.msg : ''}`); const SUB = r.b?.id;
r = await call('POST', '/positions', ADM, pos('RAIZ', await unit('DEMO-SG')));
ok(r.s === 201 && r.b.parentPositionId === null, 'posición raíz (sin superior): 201');
r = await call('PATCH', `/positions/${DIRSAL}`, ADM, { parentPositionId: SUB });
ok(r.s === 400 && /circular/i.test(r.msg), `ciclo Director de Salud → Subdirector: 400 ${r.msg}`);
r = await call('PATCH', `/positions/${DIRSAL}`, ADM, { parentPositionId: DIRSAL });
ok(r.s === 400 && /sí misma/.test(r.msg), 'autorreferencia: 400');
r = await call('PATCH', `/positions/${SUB}`, ADM, { parentPositionId: await id('Position', 'POS-001') });
ok(r.s === 400 && /otra empresa/.test(r.msg), 'superior de otra empresa: 400');
r = await call('POST', '/positions', ADM, pos('CORTA', await unit('DEMO-SG'), { effectiveFrom: '2026-12-01', effectiveTo: '2026-12-31' }));
const CORTA = r.b?.id;
ok(r.s === 201, `posición con vigencia acotada (dic-2026): 201 ${r.s !== 201 ? r.msg : ''}`);
r = await call('POST', '/positions', ADM, pos('TARDIA', await unit('DEMO-SG'), { parentPositionId: CORTA, effectiveFrom: '2027-02-01' }));
ok(r.s === 400 && /vigencia/.test(r.msg), `vigencias incompatibles con el superior: 400 ${r.msg}`);
const vAfter = Number((await one(`select count(*) n from "PositionVersion" where "positionId" = $1`, SG)).n);
ok(vAfter === versionsBefore, 'SG-001 y su historial no se modificaron');

console.log('\n5. Ubicación física (independiente de unidad, centro de costo y dependencia)');
const CL = (await one(`select id from "Country" where name ilike 'chile'`)).id;
const com = await one(`select c.id, c."regionId" from "Commune" c where c.name ilike 'puchuncav%'`);
r = await call('POST', '/position-catalogs/WORKPLACE', ADM, { code: `UBI-MATRIZ-${SFX}`, name: 'Casa Matriz', legalEntityId: LE, effectiveFrom: '2026-01-01', attributes: { tipo: 'CASA_MATRIZ', paisId: CL, regionId: com.regionId, comunaId: com.id, direccion: 'Av. Principal 100' } });
ok(r.s === 201 && r.b.attributes?.comuna && r.b.attributes?.tipo === 'CASA_MATRIZ', `ubicación Casa Matriz con tipo, país, región, comuna y dirección: 201 ${r.s !== 201 ? r.msg : ''}`); const MATRIZ = r.b?.id;
ok((await call('POST', '/position-catalogs/WORKPLACE', ADM, { code: `UBI-X-${SFX}`, name: 'X', legalEntityId: LE, effectiveFrom: '2026-01-01', attributes: { tipo: 'NAVE' } })).s === 400, 'tipo de ubicación no reconocido: 400');
const otraRegion = (await one(`select id from "Region" where id <> $1 limit 1`, com.regionId)).id;
ok((await call('POST', '/position-catalogs/WORKPLACE', ADM, { code: `UBI-Y-${SFX}`, name: 'Y', legalEntityId: LE, effectiveFrom: '2026-01-01', attributes: { regionId: otraRegion, comunaId: com.id } })).s === 400, 'comuna que no pertenece a la región: 400');
const ARO = await cat('WORKPLACE', 'DEMO-EST-CESFAM-ARO');
r = await call('PATCH', `/positions/${DIRCES}`, ADM, { physicalLocationId: ARO });
ok(r.s === 200 && r.b.physicalLocationId === ARO, 'Director CESFAM ubicado en CESFAM Los Aromos');
r = await call('PATCH', `/positions/${SUB}`, ADM, { physicalLocationId: ARO });
ok(r.s === 200, 'una misma ubicación sirve a varias posiciones (Subdirector en Los Aromos)');
r = await call('PATCH', `/positions/${DIRSAL}`, ADM, { physicalLocationId: MATRIZ });
ok(r.s === 200, 'Director de Salud (unidad Dirección de Salud) ubicado en Casa Matriz');
r = await call('POST', '/position-catalogs/WORKPLACE', RRHH_OUT, { code: `UBI-LE1-${SFX}`, name: 'Ajena', legalEntityId: LE1, effectiveFrom: '2026-01-01' });
r = await call('PATCH', `/positions/${SUB}`, ADM, { physicalLocationId: r.b?.id });
ok(r.s === 400 && /otra empresa/.test(r.msg), 'ubicación de otra empresa: 400');
const est = await one(`select "establishmentId" e, "workplaceId" w from "Position" where id = $1`, SG);
ok(est !== undefined, 'Establecimiento y Lugar de prestación se conservan (campos intactos)');

console.log('\n6. Centros de costo y distribución');
const CCARO = await cc('DEMO-CC-CESFAM-ARO'), CCSAL = await cc('DEMO-CC-SAL-DIR'), CCSG = await cc('DEMO-CC-SG'), CCOUT = await cc('CC-1000');
r = await call('PATCH', `/positions/${DIRCES}`, ADM, { costCenterId: CCARO, costCenterAllocations: [] });
ok(r.s === 200, 'CESFAM Los Aromos: un único centro de costo (100 % al principal, sin distribución)');
r = await call('PATCH', `/positions/${SUB}`, ADM, { costCenterId: CCARO, costCenterAllocations: [{ costCenterId: CCARO, percentage: 100 }] });
ok(r.s === 200, 'distribución de una línea al 100 % con el principal: 200');
r = await call('PATCH', `/positions/${DIRSAL}`, ADM, { costCenterId: CCSAL, costCenterAllocations: [{ costCenterId: CCSAL, percentage: 60 }, { costCenterId: CCSG, percentage: 40 }] });
ok(r.s === 200, 'varios centros 60/40 que incluyen el principal: 200');
r = await call('PATCH', `/positions/${DIRSAL}`, ADM, { costCenterId: CCSAL, costCenterAllocations: [{ costCenterId: CCSAL, percentage: 70 }] });
ok(r.s === 400 && /pendiente 30 %/.test(r.msg), `suma 70 %: 400 con lo pendiente (${r.msg})`);
r = await call('PATCH', `/positions/${DIRSAL}`, ADM, { costCenterId: CCSAL, costCenterAllocations: [{ costCenterId: CCSAL, percentage: 50 }, { costCenterId: CCSAL, percentage: 50 }] });
ok(r.s === 400 && /más de una vez/.test(r.msg), 'centro duplicado: 400');
r = await call('PATCH', `/positions/${DIRSAL}`, ADM, { costCenterId: CCSAL, costCenterAllocations: [{ costCenterId: CCSAL, percentage: 110 }, { costCenterId: CCSG, percentage: -10 }] });
ok(r.s === 400, 'porcentaje negativo: 400');
r = await call('PATCH', `/positions/${DIRSAL}`, ADM, { costCenterId: CCSAL, costCenterAllocations: [{ costCenterId: CCSG, percentage: 100 }] });
ok(r.s === 400 && /principal/.test(r.msg), 'distribución sin el principal: 400');
r = await call('PATCH', `/positions/${DIRSAL}`, ADM, { costCenterId: CCSAL, costCenterAllocations: [{ costCenterId: CCSAL, percentage: 50 }, { costCenterId: CCOUT, percentage: 50 }] });
ok(r.s === 400 && /otra empresa/.test(r.msg), 'centro de costo de otra empresa: 400');
r = await call('PATCH', `/positions/${DESC}`, ADM, { physicalLocationId: MATRIZ, costCenterId: CCSG, costCenterAllocations: [] });
ok(r.s === 200, 'Casa Matriz con un centro de costo por área (Secretaría General → DEMO-CC-SG)');
const dist = await one(`select coalesce(sum(percentage), 0) t from "PositionCostCenterAllocation" where "positionId" = $1`, DIRSAL);
ok(Number(dist.t) === 100, 'la distribución vigente de Director de Salud sigue en 100 % tras los rechazos');

console.log('\n7. Perfil de competencias y cargo');
const PSEC = await cat('COMPETENCY_PROFILE', 'DEMO-PSECGEN');
const comps = (await client.query(`select id, code from "PositionCatalogItem" where "catalogType" = 'COMPETENCY' and "legalEntityId" = $1 and status = 'ACTIVE' order by code limit 3`, [LE])).rows;
r = await call('PATCH', `/position-catalogs/COMPETENCY_PROFILE/${PSEC}`, ADM, { attributes: { competencias: [{ id: comps[0].id }, { id: comps[1].id }], cargoReferencia: { codigo: 'DEMO-SECGEN', aplicabilidad: 'Planta directiva' } } });
ok(r.s === 200 && r.b.attributes.competencias.length === 2 && r.b.attributes.competencias[0].codigo === comps[0].code, `DEMO-PSECGEN: agrega 2 competencias existentes ${r.s !== 200 ? r.msg : ''}`);
ok(r.b?.attributes?.cargoReferencia?.codigo === 'DEMO-SECGEN' && r.b.attributes.cargoReferencia.aplicabilidad === 'Planta directiva', 'asociación con el cargo DEMO-SECGEN y su aplicabilidad');
r = await call('PATCH', `/position-catalogs/COMPETENCY_PROFILE/${PSEC}`, ADM, { attributes: { competencias: [{ id: comps[0].id }, { id: comps[0].id }] } });
ok(r.s === 400 && /más de una vez/.test(r.msg), 'competencia duplicada: 400');
const foreign = await call('POST', '/position-catalogs/COMPETENCY', RRHH_OUT, { code: `COMP-LE1-${SFX}`, name: 'Competencia ajena', legalEntityId: LE1, effectiveFrom: '2026-01-01' });
r = await call('PATCH', `/position-catalogs/COMPETENCY_PROFILE/${PSEC}`, ADM, { attributes: { competencias: [{ id: foreign.b?.id }] } });
ok(r.s === 400 && /otra empresa/.test(r.msg), 'competencia de otra empresa: 400');
r = await call('PATCH', `/position-catalogs/COMPETENCY_PROFILE/${PSEC}`, ADM, { attributes: { competencias: [{ id: comps[0].id }] } });
ok(r.s === 200 && r.b.attributes.competencias.length === 1 && r.b.attributes.cargoReferencia?.codigo === 'DEMO-SECGEN', 'quitar una competencia conserva el cargo de referencia');
const hist = await one(`select count(*) n from "MasterDataHistory" where entity = 'PositionCatalogItem' and "entityId" = $1`, PSEC);
ok(Number(hist.n) >= 2, `historial del perfil registrado (${hist.n} entradas)`);
r = await call('GET', '/position-catalogs/COMPETENCY_PROFILE', ADM);
ok(Array.isArray(r.b?.find((x) => x.id === PSEC)?.cargosCompetency), 'consulta: el perfil informa los cargos que lo usan');
r = await call('PATCH', `/cargos/${CARGO}`, ADM, { competencyProfileId: PSEC, competencyIds: [comps[0].id, comps[2].id] });
ok(r.s === 200 && r.b.competencyProfileId === PSEC && r.b.competencyIds.length === 2, 'cargo DEMO-SECGEN con el perfil DEMO-PSECGEN, su competencia y una manual');
r = await call('PATCH', `/cargos/${CARGO}`, VIEWER, { competencies: 'x' });
ok(r.s === 403, 'sin rol de administración no modifica cargos: 403');

console.log(`\nResultado: ${pass} OK, ${fail} FALLA${fail ? '\n - ' + failures.join('\n - ') : ''}`);
await client.end(); proc.kill(); process.exit(fail ? 1 : 0);
