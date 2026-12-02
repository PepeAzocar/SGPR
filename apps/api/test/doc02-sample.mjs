// DOC-02 — Prepara en una COPIA gpr_tmp_* el ejemplo de ficha oficial firmada (cuentas técnicas de prueba, datos ficticios)
// y ejecuta el test de muestra de la web, que firma con TOTP y guarda los PDF en docs/fichas/doc02.
// Uso (desde apps/api):  DIST=dist_doc02 node test/doc02-sample.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_*'); process.exit(2); }
const DIST = path.join(api, process.env.DIST || 'dist'), OUT = path.resolve(api, '../../docs/fichas/doc02');
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3571 + Math.floor(Math.random() * 20)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const MFA_KEY = env.PORTAL_MFA_KEY || crypto.randomBytes(32).toString('hex'); process.env.PORTAL_MFA_KEY = MFA_KEY;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const pc = await import(pathToFileURL(path.join(DIST, 'portal/security/portal-crypto.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const proc = spawn(process.execPath, [path.join(DIST, 'main.js')], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, PORTAL_MFA_KEY: MFA_KEY, INTEGRATION_PROCESSOR: 'off' } });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
process.on('exit', () => { try { proc.kill(); } catch { /* */ } });
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const SFX = crypto.randomBytes(2).toString('hex').toUpperCase();
const LE = (await one(`select id from "LegalEntity" where code = 'DEMO-GPR'`)).id;
async function user(k, role, roleCodes, perms, totp) {
  const id = `doc02s_${k}_${SFX}`, email = `prueba-${k}-doc02@prueba.local`;
  await client.query(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt", "personRut") values ($1, $2, 'x', $3, true, now(), $4)`, [id, email, role, `9${Math.floor(1e6 + Math.random() * 8e6)}-${k.length}`]);
  await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [id, LE]);
  if (perms.length) {
    await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [`r_${id}`, `DOC02S_${k}_${SFX}`.toUpperCase(), `Muestra DOC-02 ${k}`]);
    for (const c of perms) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") select $1, id from "AccessPermission" where code = $2`, [`r_${id}`, c]);
    await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [id, `r_${id}`]);
  }
  for (const rc of roleCodes) await client.query(`insert into "UserAccessRole" ("userId", "roleId") select $1, id from "AccessRole" where code = $2`, [id, rc]);
  let secret = null;
  if (totp) { secret = pc.newTotpSecret(); await client.query(`insert into portal_credencial ("userId", "mfaSecretEnc", "mfaEnabledAt", "updatedAt") values ($1, $2, now(), now())`, [id, pc.encryptSecret(secret)]); }
  return { t: jwt.sign({ sub: id, email, role, amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '1h' }), secret };
}
const OP = await user('operador', 'ADMIN', [], ['people.view', 'people.manage', 'documents.manage', 'documents.view'], false);
const REV = await user('revisor', 'EMPLOYEE', ['POSITION_REVIEWER'], [], false);
const APR = await user('aprobador', 'EMPLOYEE', ['POSITION_APPROVER'], [], true);
const call = async (m, p, t, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json().catch(() => null); if (r.status >= 300) throw new Error(`${m} ${p}: ${r.status} ${JSON.stringify(j)}`); return j; };
const today = new Date().toISOString().slice(0, 10);
const fd = new FormData();
for (const [k, v] of Object.entries({ movimiento: 'CREACION', legalEntityId: LE, tipoDocumento: 'FDSPO', numeroDocumento: `SOL-2026-0042-${SFX}`, fechaEmision: today, fechaAutorizacion: today, fechaEfectiva: today,
  autoridadNombre: 'Juan Ejemplo Ficticio', autoridadCargo: 'Gerente General', modalidadFirmaOrigen: 'MANUSCRITA_DIGITALIZADA', contenidoSuficiente: 'true', observaciones: 'EJEMPLO FICTICIO de ambiente de pruebas' })) fd.append(k, v);
fd.append('principal', new Blob([fs.readFileSync(path.join(OUT, 'FDSPO-creacion-nueva-imprimible-EJEMPLO.pdf'))], { type: 'application/pdf' }), 'FDSPO-ejemplo.pdf');
const origin = await (await fetch(`${BASE}/position-documents/origin-documents`, { method: 'POST', headers: { Authorization: `Bearer ${OP.t}` }, body: fd })).json();
if (!origin.id) { console.log(origin); process.exit(1); }
const ref = await one(`select p."departmentId", p."cargoId", c."occupationalFamilyId" f, c."responsibilityLevelId" l from "Position" p join "Cargo" c on c.id = p."cargoId" join "Department" d on d.id = p."departmentId" where p."legalEntityId" = $1 and p.status = 'ACTIVE' and c.status = 'ACTIVE' and d.status = 'ACTIVE' order by p.code limit 1`, LE);
const pos = await call('POST', '/positions', OP.t, { code: `DEMO-POS-AN-010-${SFX}`, title: 'Analista de Gestión de Personas (ejemplo ficticio)', departmentId: ref.departmentId, cargoId: ref.cargoId, ...(ref.f ? { occupationalFamilyId: ref.f } : {}), ...(ref.l ? { responsibilityLevelId: ref.l } : {}),
  description: 'Propósito: apoyar la gestión de personas de la empresa.\nFunciones: mantener los registros de dotación, preparar informes mensuales y apoyar los procesos de selección.\nResponsabilidades: exactitud de la información y confidencialidad de los datos personales.',
  effectiveFrom: today, status: 'ACTIVE', authorizedSlots: 1, authorizedWeeklyHours: 44, referenceWeeklyHours: 44, budgetAmount: 21600000, budgetPeriodicity: 'ANUAL', reason: 'Aumento de dotación (ejemplo ficticio)', originDocumentId: origin.id });
await call('POST', `/positions/${pos.id}/versions/1/transition`, OP.t, { action: 'ENVIAR_REVISION', declaration: true });
await call('POST', `/positions/${pos.id}/versions/1/transition`, REV.t, { action: 'REVISAR', declaration: true });
const ctx = path.join(OUT, '.ctx.json');
fs.writeFileSync(ctx, JSON.stringify({ base: BASE, positionId: pos.id, version: 1, opToken: OP.t, aprToken: APR.t, secret: APR.secret, dist: DIST, out: OUT }));
const r = spawnSync(process.execPath, [path.join(api, 'node_modules/vitest/vitest.mjs'), 'run', '--root', path.resolve(api, '../web'), 'src/lib/doc02.sample.test.ts'], { env: { ...process.env, DOC02_CTX: ctx }, encoding: 'utf8' });
console.log(r.stdout.slice(-1500), r.stderr.slice(-800));
fs.rmSync(ctx, { force: true });
const st = await one(`select "approvalStatus" from "PositionVersion" where "positionId" = $1 and version = 1`, pos.id);
console.log('Estado final de la versión 1:', st.approvalStatus);
await client.end(); proc.kill(); process.exit(r.status ?? 1);
