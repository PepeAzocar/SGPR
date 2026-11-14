// IDN-01 — Identidad y habilitación administrativa, sobre una COPIA AISLADA (nunca la base oficial).
// 1. Toda cuenta con privilegios administrativos asociada a una identidad individual (RUN).
// 2. Ninguna cuenta alternativa de la misma persona autoriza sus propias elevaciones.
// 3. El segundo administrador exige identidad distinta y autorización independiente.
// 4. Recuperación administrativa local sin tocar la base a mano (--registrar-run).
// 5. Regularizar la cuenta inicial no bloquea el acceso ni permite autoelevación.
// Uso (desde apps/api):  node test/identidad.functional.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3301 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];

const proc = spawn(process.execPath, ['dist/main.js'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999' } });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
const stop = () => { try { proc.kill(); } catch { /* */ } };
process.on('exit', stop);
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }

const tok = (x) => jwt.sign({ sub: x.id, email: x.email, role: x.role ?? 'EMPLOYEE', amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '2h' });
const statuses = [];
async function req(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  let b = null; const t = await r.text(); try { b = JSON.parse(t); } catch { b = t; }
  statuses.push({ method, p, s: r.status, m: b?.message });
  return { s: r.status, b };
}
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const msg = (r) => (Array.isArray(r.b?.message) ? r.b.message.join('; ') : r.b?.message ?? '');
const rut = (n) => { let s = 0, m = 2; for (const d of String(n).split('').reverse()) { s += Number(d) * m; m = m === 7 ? 2 : m + 1; } const v = 11 - (s % 11); return `${n}-${v === 11 ? '0' : v === 10 ? 'K' : v}`; };
const badDv = (r) => r.replace(/-(.)$/, (_, d) => `-${d === '0' ? '1' : '0'}`);
const SFX = crypto.randomBytes(2).toString('hex');
const base = 31000000 + Math.floor(Math.random() * 900000);
const RUN_ADMIN = rut(base + 1), RUN_ADMIN2 = rut(base + 2), RUN_VERO = rut(base + 3), RUN_LEG2 = rut(base + 4);
const PWD = `Qz7#${SFX}vRt!m2Lp`;
const le1 = await one(`select id from "LegalEntity" where code = 'LE-001'`);
const admin = await one(`select id, email, role, "personRut" from "User" where email = 'admin@gpr.local'`);
const op01 = await one(`select id, email, role, "personRut" from "User" where email = 'operador_01@gmail.com'`);
const vero = await one(`select id, email, role, "personRut", "employeeId" from "User" where email = 'veromalverde@gmail.com'`);
const TA = tok(admin);
const sysAdmin = await one(`select id from "AccessRole" where code = 'SYSTEM_ADMIN'`);
const anyRole = await one(`select id, code from "AccessRole" where code = 'DOCUMENT_QUERY'`);
const roleCount = async (id) => (await one(`select count(*)::int n from "UserAccessRole" where "userId" = $1`, id)).n;
if (admin.personRut) { console.log('La copia ya tiene el RUN del administrador inicial registrado; use una copia nueva de gpr.'); process.exit(2); }

console.log('\n1. Cuenta inicial sin identidad: conserva el acceso, pero no administra Seguridad');
let r = await req('GET', '/security/me/identity', null, TA);
ok(r.s === 200 && r.b?.registrada === false, `«Mi identidad»: sin RUN registrado → ${r.s}`);
r = await req('GET', '/security/users', null, TA);
ok(r.s === 200, `sigue consultando Seguridad → ${r.s}`);
r = await req('GET', '/cost-centers', null, TA);
ok(r.s === 200, `sigue operando el resto del sistema (mantenedores) → ${r.s}`);
const blocked = [
  ['POST', '/security/users', { fullName: 'Alterna', email: `alt-${SFX}@prueba.local`, password: PWD, userType: 'OPERADOR', personRut: RUN_ADMIN2, legalEntityIds: [le1.id], roles: ['SYSTEM_ADMIN'] }],
  ['PUT', `/security/users/${op01.id}/roles`, { roles: [] }],
  ['PATCH', `/security/users/${op01.id}`, { fullName: 'Cambio' }],
  ['PUT', `/security/users/${op01.id}/status`, { isActive: false, reason: 'Prueba de identidad requerida' }],
  ['PUT', `/security/roles/${anyRole.id}/permissions`, { permissions: [] }],
  ['POST', '/security/roles', { code: `IDN_${SFX.toUpperCase()}`, name: 'Rol' }],
  ['POST', `/security/users/${op01.id}/unlock`, { reason: 'Prueba de identidad' }],
  ['POST', `/security/users/${op01.id}/mfa-reset`, { reason: 'Prueba de identidad requerida' }],
  ['POST', '/security/role-incompatibilities', { roleA: 'SYSTEM_ADMIN', roleB: 'DOCUMENT_QUERY', reason: 'Prueba de identidad requerida' }],
];
const notBlocked = [];
for (const [m, p, b] of blocked) { const x = await req(m, p, b, TA); if (x.s !== 403 || !/Identidad requerida/.test(msg(x))) notBlocked.push(`${m} ${p} → ${x.s} ${msg(x)}`); }
ok(!notBlocked.length, `${blocked.length} operaciones de administración de Seguridad exigen identidad (403 «Identidad requerida»)${notBlocked.length ? ': ' + notBlocked.join(' | ') : ''}`);
ok(await roleCount(op01.id) === 1 && (await one(`select "isActive" from "User" where id = $1`, op01.id)).isActive, 'nada cambió en las cuentas afectadas');

console.log('\n2. Regularización única de la identidad de la cuenta inicial');
r = await req('POST', '/security/me/identity', { personRut: RUN_ADMIN }, TA);
ok(r.s === 400, `sin declaración de que el RUN es propio → ${r.s}`);
r = await req('POST', '/security/me/identity', { personRut: badDv(RUN_ADMIN), declaracion: true }, TA);
ok(r.s === 400 && /verificador/.test(msg(r)), `RUN con dígito verificador incorrecto → ${r.s}`);
r = await req('POST', '/security/me/identity', { personRut: op01.personRut, declaracion: true }, TA);
ok(r.s === 409 && /privilegios/.test(msg(r)), `RUN de una cuenta CON privilegios (operador_01) → ${r.s}: ${msg(r)}`);
// Caso real: el titular tiene además su cuenta personal de colaborador (sin privilegios) con el mismo RUN.
const personal = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "userType", "personRut", "updatedAt") values ($1, $2, 'x', 'EMPLOYEE', true, 'COLABORADOR', $3, now()) returning id, email`, `per_${SFX}`, `personal-${SFX}@prueba.local`, RUN_ADMIN);
r = await req('POST', '/security/me/identity', { personRut: RUN_ADMIN, declaracion: true }, TA);
ok(r.s === 201 && r.b?.rut === RUN_ADMIN && r.b.cuentasVinculadas?.includes(personal.email), `registra su RUN y vincula su cuenta personal sin privilegios → ${r.s} (${r.b?.cuentasVinculadas?.join(', ')})`);
const aud = await one(`select action, "performedBy", detail from "SecurityAuditLog" where action = 'IDENTIDAD_REGULARIZADA' and "targetUserId" = $1 order by "createdAt" desc limit 1`, admin.id);
ok(aud?.performedBy === admin.email && aud.detail?.personRut?.despues === RUN_ADMIN, 'queda en la bitácora de seguridad (IDENTIDAD_REGULARIZADA, antes/después, autor)');
r = await req('POST', '/security/me/identity', { personRut: RUN_ADMIN2, declaracion: true }, TA);
ok(r.s === 409, `el RUN registrado no se cambia (segundo intento) → ${r.s}`);
ok(await roleCount(admin.id) === 0, 'la regularización no otorga roles ni permisos');
r = await req('PUT', `/security/users/${admin.id}/roles`, { roles: ['SYSTEM_ADMIN'] }, TA);
ok(r.s === 403, `ni permite autoelevarse después → ${r.s}`);

console.log('\n3. Segundo administrador: identidad distinta y autorización independiente');
r = await req('POST', '/security/users', { fullName: 'Segunda cuenta propia', email: `self-${SFX}@prueba.local`, password: PWD, userType: 'OPERADOR', personRut: RUN_ADMIN, legalEntityIds: [le1.id], roles: ['SYSTEM_ADMIN'] }, TA);
ok(r.s === 403, `crear un "segundo administrador" con su propio RUN → ${r.s}: ${msg(r)}`);
r = await req('POST', '/security/users', { fullName: 'Cuenta alterna sin RUN', email: `alt-${SFX}@prueba.local`, password: PWD, userType: 'COLABORADOR', legalEntityIds: [le1.id], roles: ['SYSTEM_ADMIN'] }, TA);
ok(r.s === 400 && /identidad/.test(msg(r)), `cuenta privilegiada sin identidad (colaborador sin RUN con roles) → ${r.s}`);
r = await req('POST', '/security/users', { fullName: 'Cuenta alterna sin RUN', email: `alt-${SFX}@prueba.local`, password: PWD, userType: 'COLABORADOR', legalEntityIds: [le1.id], roles: [] }, TA);
const alt = { id: r.b?.id, email: r.b?.email };
ok(r.s === 201, `cuenta sin roles y sin RUN: permitida (no tiene privilegios) → ${r.s}`);
r = await req('POST', '/security/users', { fullName: 'Segundo administrador', email: `admin2-${SFX}@prueba.local`, password: PWD, userType: 'OPERADOR', personRut: RUN_ADMIN2, legalEntityIds: [le1.id], roles: ['SYSTEM_ADMIN'] }, TA);
const admin2 = { id: r.b?.id, email: r.b?.email };
ok(r.s === 201, `segundo administrador con RUN distinto → ${r.s} ${msg(r)}`);
if (!admin2.id) { console.log('No se pudo crear el segundo administrador'); process.exit(1); }
const TA2 = tok(admin2);
r = await req('PUT', `/security/users/${alt.id}/roles`, { roles: ['SYSTEM_ADMIN'] }, TA2);
ok(r.s === 400, `el segundo administrador no puede dar roles a la cuenta alterna sin identidad → ${r.s}`);
r = await req('PATCH', `/security/users/${alt.id}`, { personRut: RUN_ADMIN }, TA2);
ok(r.s === 200, `otro administrador, tras verificar, vincula la cuenta alterna a su titular (RUN del inicial) → ${r.s} ${msg(r)}`);
r = await req('PUT', `/security/users/${alt.id}/roles`, { roles: ['DOCUMENT_QUERY'] }, TA);
ok(r.s === 403, `el inicial ya no puede dar roles a su cuenta alterna (misma persona) → ${r.s}`);
r = await req('PUT', `/security/users/${personal.id}/roles`, { roles: ['DOCUMENT_QUERY'] }, TA);
ok(r.s === 403, `ni a su cuenta personal vinculada → ${r.s}`);
r = await req('PUT', `/security/users/${admin.id}/roles`, { roles: ['SYSTEM_ADMIN'] }, TA2);
ok(r.s === 200, `autorización independiente: el segundo administrador habilita al inicial → ${r.s} ${msg(r)}`);
r = await req('PUT', `/security/users/${admin2.id}/roles`, { roles: ['SYSTEM_ADMIN', 'DOCUMENT_QUERY'] }, TA2);
ok(r.s === 403, `el segundo administrador no se autoeleva → ${r.s}`);
const sysPerms = (await client.query(`select p.code from "AccessRolePermission" rp join "AccessPermission" p on p.id = rp."permissionId" where rp."roleId" = $1`, [sysAdmin.id])).rows.map((x) => x.code);
r = await req('PUT', `/security/roles/${sysAdmin.id}/permissions`, { permissions: [...sysPerms, 'masterdata.org.view'] }, TA);
ok(r.s === 403, `el inicial ya no amplía SYSTEM_ADMIN (ahora lo posee) → ${r.s}`);
r = await req('PUT', `/security/users/${admin.id}/roles`, { roles: [] }, TA2);
ok(r.s === 200, `y lo revoca → ${r.s}`);

console.log('\n4. Cuentas privilegiadas existentes sin identidad (regularización por otro administrador)');
ok(!vero.personRut && (await roleCount(vero.id)) >= 1, `${vero.email}: con roles y sin RUN (dato existente; no se modifica automáticamente)`);
r = await req('GET', '/security/users', null, TA2);
const veroRow = (r.b ?? []).find((x) => x.id === vero.id);
ok(veroRow && !veroRow.personRut && veroRow.roles.length, 'Seguridad expone la brecha (cuenta con roles y sin RUN) para regularizarla');
r = await req('PUT', `/security/users/${vero.id}/roles`, { roles: [...veroRow.roles, anyRole.code] }, TA2);
ok(r.s === 400, `no se le agregan más roles sin identidad → ${r.s}`);
r = await req('PATCH', `/security/users/${vero.id}`, { personRut: RUN_VERO }, TA2);
ok(r.s === 200, `otro administrador registra su RUN → ${r.s} ${msg(r)}`);
r = await req('PUT', `/security/users/${vero.id}/roles`, { roles: [...veroRow.roles, anyRole.code] }, TA2);
ok(r.s === 200, `ya identificada, puede recibir roles → ${r.s}`);

console.log('\n5. Recuperación administrativa local (sin modificar la base a mano)');
const legacy2 = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', 'ADMIN', true, now()) returning id, email`, `leg2_${SFX}`, `legacy2-${SFX}@prueba.local`);
const cli = (...args) => spawnSync(process.execPath, ['dist/security/recovery-cli.js', ...args], { cwd: api, env: { ...process.env, DATABASE_URL: u.toString(), JWT_SECRET: SECRET }, encoding: 'utf8' });
let c = cli('--email', legacy2.email);
ok(c.status === 0 && /SIN RUN REGISTRADO/.test(c.stdout), 'el diagnóstico local informa «identidad=SIN RUN REGISTRADO»');
c = cli('--email', legacy2.email, '--motivo', 'Prueba IDN-01; identidad verificada en persona', '--registrar-run', RUN_ADMIN);
ok(c.status !== 0 && /otra cuenta/.test(c.stderr + c.stdout), `no acepta un RUN ya registrado en otra cuenta (exit ${c.status})`);
c = cli('--email', legacy2.email, '--motivo', 'Prueba IDN-01; identidad verificada en persona', '--registrar-run', RUN_LEG2);
const leg2Now = await one(`select "personRut" from "User" where id = $1`, legacy2.id);
ok(c.status === 0 && leg2Now.personRut === RUN_LEG2, `registra el RUN de una cuenta sin identidad (exit ${c.status})`);
const cliAud = await one(`select "performedBy", detail from "SecurityAuditLog" where action = 'RECUPERACION_LOCAL' and "targetUserId" = $1 order by "createdAt" desc limit 1`, legacy2.id);
ok(/^local:/.test(cliAud?.performedBy ?? '') && cliAud.detail?.registroIdentidad?.despues === RUN_LEG2, `auditado como RECUPERACION_LOCAL (${cliAud?.performedBy})`);
c = cli('--email', legacy2.email, '--motivo', 'Prueba IDN-01; segundo intento de cambio', '--registrar-run', RUN_ADMIN2);
ok(c.status !== 0 && /no se modifica/.test(c.stderr + c.stdout), `el RUN no se cambia por la vía local (exit ${c.status})`);
ok(await roleCount(legacy2.id) === 0, 'la vía local no otorga roles ni permisos');

const fivexx = statuses.filter((x) => x.s >= 500);
ok(!fivexx.length, `ninguna respuesta 5xx (${statuses.length} solicitudes)`);
console.log(`\nResultado IDN-01: ${pass} OK, ${fail} FALLA`);
if (fail) console.log('Fallas:\n - ' + failures.join('\n - '));
await client.end(); stop();
process.exit(fail ? 1 : 0);
