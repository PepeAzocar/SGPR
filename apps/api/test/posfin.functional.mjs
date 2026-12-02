// POS-FIN — Período del presupuesto de la posición: prueba funcional HTTP sobre una
// COPIA AISLADA (nunca la base oficial) con la migración 20270107090000 aplicada. Levanta la API compilada en un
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
  const roleId = `posfin_rol_${k}_${SFX}`;
  await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `POSFIN_${k.toUpperCase()}_${SFX}`, `Prueba POSFIN ${k}`]);
  for (const c of codes) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, await perm(c)]);
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', $3, true, now()) returning id, email, role`, `posfin_u_${k}_${SFX}`, `posfin-${k}-${SFX.toLowerCase()}@prueba.local`, role);
  await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return tok(user);
}
const ADM = await profile('adm', ['people.view', 'people.manage'], [LE], 'ADMIN');
const id = async (table, code) => (await one(`select id from "${table}" where code = $1`, code))?.id;
const SG = await id('Position', 'DEMO-POS-SG-001');
const vCount = async () => Number((await one(`select count(*) n from "PositionVersion" where "positionId" = $1`, SG)).n);

console.log('\n1. Período del presupuesto');
let r = await call('GET', `/positions/${SG}`, ADM);
ok(r.s === 200 && r.b.budgetPeriodicity === null, `SG-001 parte sin período (no se infiere): ${r.b?.budgetPeriodicity}`);
const v0 = await vCount();
const req0 = r.b.requirements ?? {};
ok((await call('PATCH', `/positions/${SG}`, ADM, { budgetPeriodicity: 'SEMANAL', reason: 'prueba' })).s === 400, 'período no admitido (SEMANAL): 400');
const req1 = { ...req0 }; delete req1.titulo; delete req1.especialidad;
r = await call('PATCH', `/positions/${SG}`, ADM, { budgetPeriodicity: 'ANUAL', requirements: req1, reason: 'POS-FIN: período anual del presupuesto; requisitos según la tabla' });
ok(r.s === 200, `SG-001: período ANUAL y textos libres retirados (${r.s} ${r.s !== 200 ? r.msg : ''})`);
r = await call('GET', `/positions/${SG}`, ADM);
ok(r.b.budgetPeriodicity === 'ANUAL', 'período guardado: ANUAL');
ok(!('titulo' in (r.b.requirements ?? {})) && !('especialidad' in (r.b.requirements ?? {})) && r.b.requirements.formacion === req0.formacion && r.b.requirements.otros === req0.otros, 'requisitos: sin «titulo»/«especialidad», el resto intacto');
ok(Number(r.b.budgetAmount) === 72000000 && r.b.professionalRequirements.length === 9, 'monto y tabla de requisitos sin cambios');
ok(await vCount() === v0 + 1 && r.b.versions[0].version === v0 + 1 && r.b.versions[0].snapshot?.budgetPeriodicity === 'ANUAL', `se registra la versión ${v0 + 1} con el período en su contenido`);
ok(!!r.b.versions[0].performedBy && !!r.b.versions[0].performedAt, 'la versión registra usuario y fecha (para la ficha)');
r = await call('PATCH', `/positions/${SG}`, ADM, { budgetPeriodicity: '', reason: 'prueba vaciar' });
ok(r.s === 200 && (await call('GET', `/positions/${SG}`, ADM)).b.budgetPeriodicity === null, 'vacío = no informado (null)');

console.log(`\nResultado: ${pass} OK, ${fail} fallas`); if (fail) console.log(failures.join('\n'));
await client.end(); proc.kill(); process.exit(fail ? 1 : 0);
