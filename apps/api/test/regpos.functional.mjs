// REG-POS — Regímenes laborales permitidos de la posición: prueba funcional HTTP sobre una COPIA AISLADA (nunca la
// base oficial). Levanta la API compilada (carpeta indicada en DIST, por defecto dist) en un puerto propio con un
// secreto JWT aleatorio y ejercita: crear con varios regímenes, marcar y desmarcar en la edición, dejar sin
// restricción, recuperar al reabrir, régimen inactivo, régimen ya asignado que se desactivó, contratos vigentes
// (régimen inmutable), interacción con el perfil sectorial, historización (PositionVersion) y permisos (401/403).
// Uso (desde apps/api):  DIST=dist_regpos node test/regpos.functional.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3521 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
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
  return { s: r.status, b, msg: JSON.stringify(b?.message ?? text).slice(0, 260) };
}
// DOC-02: documento de origen ficticio de prueba en cada registro de posición (test/helpers/doc02-origin.mjs).
const call = (await import('./helpers/doc02-origin.mjs')).withOrigin(call0, BASE, client);
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const SFX = crypto.randomBytes(3).toString('hex').toUpperCase();

const LE = (await one(`select id from "LegalEntity" where code = 'DEMO-GPR'`)).id;
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function profile(k, codes, entities, role = 'EMPLOYEE') {
  const roleId = `regpos_rol_${k}_${SFX}`;
  await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `REGPOS_${k.toUpperCase()}_${SFX}`, `Prueba REG-POS ${k}`]);
  for (const c of codes) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, await perm(c)]);
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', $3, true, now()) returning id, email, role`, `regpos_u_${k}_${SFX}`, `regpos-${k}-${SFX.toLowerCase()}@prueba.local`, role);
  await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return tok(user);
}
const ADM = await profile('adm', ['people.view', 'people.manage'], [LE], 'ADMIN');
const VIEWER = await profile('view', ['people.view'], [LE], 'EMPLOYEE');

const reg = async (code) => (await one(`select id from "LaborRegime" where code = $1`, code)).id;
const CT = await reg('CODIGO_TRABAJO'), EA = await reg('ESTATUTO_ADMINISTRATIVO'), DOC = await reg('LEY_19070'), APS = await reg('LEY_19378');
const unitId = (await one(`select id from "Department" where code = 'DEMO-SG'`)).id;
const CARGO = (await one(`select id, "occupationalFamilyId" f, "responsibilityLevelId" n from "Cargo" where code = 'DEMO-SECGEN'`));
const pos = (code, extra = {}) => ({ code: `${code}-${SFX}`, title: `Prueba ${code}`, departmentId: unitId, cargoId: CARGO.id, effectiveFrom: '2026-11-30', occupationalFamilyId: CARGO.f, responsibilityLevelId: CARGO.n, ...extra });
const regimesOf = async (id) => ((await call('GET', `/positions/${id}`, ADM)).b?.laborRegimes ?? []).map((r) => r.laborRegimeId).sort();
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const versions = async (id) => Number((await one(`select count(*) n from "PositionVersion" where "positionId" = $1`, id)).n);
const lastSnap = async (id) => (await one(`select snapshot from "PositionVersion" where "positionId" = $1 order by version desc limit 1`, id)).snapshot;

console.log('\n1. Permisos');
ok((await call('GET', '/labor-regimes')).s === 401, 'sin sesión: 401');

console.log('\n2. Crear con uno o varios regímenes y recuperarlos');
let r = await call('POST', '/positions', ADM, pos('RG1', { laborRegimeIds: [CT, EA] }));
ok(r.s === 201, `crea posición con dos regímenes (${r.s} ${r.s !== 201 ? r.msg : ''})`);
const P = r.b?.id;
ok(same(await regimesOf(P), [CT, EA]), 'al reabrir devuelve los dos regímenes');
r = await call('POST', '/positions', ADM, pos('RG0'));
const P0 = r.b?.id;
ok(r.s === 201 && (await regimesOf(P0)).length === 0, 'crea posición sin regímenes (sin restricción)');
ok((await call('PATCH', `/positions/${P}`, VIEWER, { laborRegimeIds: [CT] })).s === 403, 'usuario solo consulta no modifica regímenes: 403');

console.log('\n3. Marcar y desmarcar en la edición (sin bloqueo)');
const v0 = await versions(P);
r = await call('PATCH', `/positions/${P}`, ADM, { laborRegimeIds: [EA], reason: 'Quitar Código del Trabajo' });
ok(r.s === 200 && same(await regimesOf(P), [EA]), `desmarca un régimen (${r.s} ${r.s !== 200 ? r.msg : ''})`);
r = await call('PATCH', `/positions/${P}`, ADM, { laborRegimeIds: [EA, DOC, APS] });
ok(r.s === 200 && same(await regimesOf(P), [EA, DOC, APS]), 'marca dos regímenes más');
r = await call('PATCH', `/positions/${P}`, ADM, { laborRegimeIds: [] });
ok(r.s === 200 && (await regimesOf(P)).length === 0, 'desmarca todos: queda sin restricción');
r = await call('PATCH', `/positions/${P}`, ADM, { laborRegimeIds: [CT] });
ok(r.s === 200 && same(await regimesOf(P), [CT]), 'vuelve a restringir a un régimen');
r = await call('PATCH', `/positions/${P}`, ADM, { laborRegimeIds: [CT, CT] });
ok(r.s === 200 && same(await regimesOf(P), [CT]), 'duplicados se guardan una vez');
r = await call('PATCH', `/positions/${P}`, ADM, { title: `Prueba RG1 retitulada` });
ok(r.s === 200 && same(await regimesOf(P), [CT]), 'una edición sin regímenes en el cuerpo no los altera');

console.log('\n4. Historización');
ok((await versions(P)) > v0, `cada cambio genera versión en el historial (${v0} → ${await versions(P)})`);
ok(same((await lastSnap(P)).laborRegimeIds ?? [], [CT]), 'la última versión registra los regímenes vigentes');
const hist = (await client.query(`select snapshot->'laborRegimeIds' ids from "PositionVersion" where "positionId" = $1 order by version`, [P])).rows.map((x) => JSON.stringify([...(x.ids ?? [])].sort()));
ok(hist.includes(JSON.stringify([EA].sort())) && hist.includes(JSON.stringify([]))  , 'el historial conserva las selecciones anteriores (solo EA, sin restricción)');

console.log('\n5. Validaciones del backend');
ok((await call('PATCH', `/positions/${P}`, ADM, { laborRegimeIds: ['no-existe'] })).s === 400, 'régimen inexistente: 400');
ok((await call('PATCH', `/positions/${P}`, ADM, { laborRegimeIds: 'CT' })).s === 400, 'formato inválido (no es lista): 400');
const INACT = `regpos_inact_${SFX}`;
await client.query(`insert into "LaborRegime" (id, code, name, "isActive", "updatedAt") values ($1, $2, 'Régimen inactivo de prueba', false, now())`, [INACT, `RP_IN_${SFX}`]);
r = await call('PATCH', `/positions/${P}`, ADM, { laborRegimeIds: [CT, INACT] });
ok(r.s === 400 && /no está activo/.test(r.msg), `no agrega un régimen inactivo (${r.s} ${r.msg})`);
const LATER = `regpos_later_${SFX}`;
await client.query(`insert into "LaborRegime" (id, code, name, "isActive", "updatedAt") values ($1, $2, 'Régimen luego desactivado', true, now())`, [LATER, `RP_LT_${SFX}`]);
ok((await call('PATCH', `/positions/${P}`, ADM, { laborRegimeIds: [CT, LATER] })).s === 200, 'agrega un régimen activo');
await client.query(`update "LaborRegime" set "isActive" = false where id = $1`, [LATER]);
r = await call('PATCH', `/positions/${P}`, ADM, { laborRegimeIds: [CT, LATER], title: 'Prueba RG1 conserva' });
ok(r.s === 200 && same(await regimesOf(P), [CT, LATER]), 'el régimen ya asignado que se desactivó se conserva al editar');
ok((await call('PATCH', `/positions/${P}`, ADM, { laborRegimeIds: [CT] })).s === 200 && same(await regimesOf(P), [CT]), 'y puede desmarcarse');

console.log('\n6. Contratos vigentes: el régimen del contrato es inmutable');
const ctr = await one(`select c.id, c."positionId", c."laborRegimeId" from "Contract" c where c."positionId" is not null and (c."endDate" is null or c."endDate" >= current_date) order by c.id limit 1`);
if (!ctr) ok(false, 'no hay contratos vigentes en la copia para probar');
else {
  const PC = ctr.positionId, RC = ctr.laborRegimeId, OTHER = [CT, EA, DOC].find((x) => x !== RC);
  const before = await regimesOf(PC);
  const det = await call('GET', `/positions/${PC}`, ADM);
  ok((det.b?.laborRegimesInUse ?? []).includes(RC), 'el detalle informa el régimen en uso por contratos vigentes');
  r = await call('PATCH', `/positions/${PC}`, ADM, { laborRegimeIds: [OTHER] });
  ok(r.s === 400 && /contratos vigentes/.test(r.msg), `no permite excluir el régimen del contrato vigente (${r.s} ${r.msg})`);
  ok(same(await regimesOf(PC), before), 'el rechazo no altera los regímenes guardados');
  r = await call('PATCH', `/positions/${PC}`, ADM, { laborRegimeIds: [RC, OTHER] });
  ok(r.s === 200 && same(await regimesOf(PC), [RC, OTHER]), `permite agregar otro régimen manteniendo el del contrato (${r.s} ${r.s !== 200 ? r.msg : ''})`);
  r = await call('PATCH', `/positions/${PC}`, ADM, { laborRegimeIds: [RC] });
  ok(r.s === 200 && same(await regimesOf(PC), [RC]), 'permite desmarcar el régimen que no está en uso');
  r = await call('PATCH', `/positions/${PC}`, ADM, { laborRegimeIds: [] });
  ok(r.s === 200, 'permite dejar la posición sin restricción (admite el régimen del contrato)');
  ok((await one(`select "laborRegimeId" from "Contract" where id = $1`, ctr.id)).laborRegimeId === RC, 'el régimen del contrato no cambia');
  await call('PATCH', `/positions/${PC}`, ADM, { laborRegimeIds: before });
  ok(same(await regimesOf(PC), before), 'se restituyen los regímenes originales de la posición');
}

console.log('\n7. Interacción con el perfil sectorial y la contratación');
r = await call('POST', '/positions', ADM, pos('RGSP', { sectorProfileId: 'sp_general_v1', laborRegimeIds: [CT] }));
const PS = r.b?.id;
ok(r.s === 201 && same(await regimesOf(PS), [CT]), `crea con perfil sectorial y régimen (${r.s} ${r.s !== 201 ? r.msg : ''})`);
r = await call('PATCH', `/positions/${PS}`, ADM, { sectorProfileId: '', sectorAttributes: {}, laborRegimeIds: [CT, EA] });
ok(r.s === 200 && same(await regimesOf(PS), [CT, EA]), `quitar el perfil sectorial no bloquea ni pierde los regímenes (${r.s} ${r.s !== 200 ? r.msg : ''})`);
r = await call('PATCH', `/positions/${PS}`, ADM, { sectorProfileId: 'sp_general_v1', sectorAttributes: {} });
ok(r.s === 200 && same(await regimesOf(PS), [CT, EA]), 'volver a asignar el perfil conserva los regímenes');
r = await call('GET', `/positions/${PS}/hiring-context?laborRegimeId=${DOC}`, ADM);
ok(r.s === 200 && JSON.stringify(r.b).includes('no está permitido'), 'contratación: un régimen fuera de la lista se advierte');
r = await call('GET', `/positions/${PS}/hiring-context?laborRegimeId=${EA}`, ADM);
ok(r.s === 200 && !JSON.stringify(r.b).includes('no está permitido'), 'contratación: un régimen de la lista se admite');
r = await call('GET', `/positions/${P0}/hiring-context?laborRegimeId=${DOC}`, ADM);
ok(r.s === 200 && !JSON.stringify(r.b).includes('no está permitido'), 'contratación: posición sin restricción admite cualquier régimen');

console.log(`\nResultado: ${pass} OK, ${fail} fallas`);
if (fail) { console.log(failures.map((f) => ' - ' + f).join('\n')); console.log(log.slice(-1500)); }
await client.end(); proc.kill(); process.exit(fail ? 1 : 0);
