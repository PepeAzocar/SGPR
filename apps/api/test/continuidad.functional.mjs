// IDN-02 — Continuidad operativa de la administración de Seguridad después de IDN-01, sobre una COPIA AISLADA
// de gpr (estado real de usuarios y permisos) con las migraciones al día. Nunca la base oficial.
// 1) Ciclo completo: verificación inicial (procedimiento de prueba), segundo administrador independiente, roles y
//    permisos MASTERDATA para operadores. 2) Bloqueo de la cadena de verificación. 3) Autorización excepcional doble.
// Uso (desde apps/api):  node test/continuidad.functional.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3341 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;
const sqlErr = async (sql, ...p) => { try { await client.query(sql, p); return null; } catch (e) { return e.message; } };

// Estado real de partida (copia de gpr): sin administradores verificados ni permisos MASTERDATA asignados.
const start = {
  verified: (await one(`select count(*)::int n from "User" where "identityLevel" = 'VERIFICADO'`)).n,
  md: (await one(`select count(*)::int n from "AccessRolePermission" rp join "AccessPermission" p on p.id = rp."permissionId" where p.module = 'MASTERDATA'`)).n,
  users: (await one(`select count(*)::int n from "User"`)).n,
};
const SFX = crypto.randomBytes(2).toString('hex');
const rut = (n) => { let s = 0, m = 2; for (const d of String(n).split('').reverse()) { s += Number(d) * m; m = m === 7 ? 2 : m + 1; } const v = 11 - (s % 11); return `${n}-${v === 11 ? '0' : v === 10 ? 'K' : v}`; };
const base = 33000000 + Math.floor(Math.random() * 900000);
const R = { root: rut(base), a2: rut(base + 1), a3: rut(base + 2), a4: rut(base + 3), op1: rut(base + 4), p1: rut(base + 5), p2: rut(base + 6) };

// Procedimiento de PRUEBA del administrador inicial (en la copia, con un RUN ficticio; no es la verificación real).
const cli = (...args) => spawnSync(process.execPath, ['dist/security/recovery-cli.js', ...args], { cwd: api, env: { ...process.env, DATABASE_URL: u.toString() }, encoding: 'utf8' });
const boot = cli('--email', 'admin@gpr.local', '--motivo', 'Prueba de continuidad en copia aislada', '--verificar-inicial', R.root, '--documento', 'CEDULA_IDENTIDAD', '--evidencia', 'Documento ficticio de prueba en copia aislada');

const proc = spawn(process.execPath, ['dist/main.js'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999' } });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
const stop = () => { try { proc.kill(); } catch { /* */ } };
process.on('exit', stop);
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }

const tok = (x) => jwt.sign({ sub: x.id, email: x.email, role: x.role ?? 'EMPLOYEE', amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '2h' });
const statuses = [];
async function req(method, p, body, token) {
  const doFetch = () => fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const r = await doFetch().catch(() => doFetch());
  let b = null; const t = await r.text(); try { b = JSON.parse(t); } catch { b = t; }
  statuses.push({ method, p, s: r.status, m: b?.message });
  return { s: r.status, b };
}
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const msg = (r) => (Array.isArray(r.b?.message) ? r.b.message.join('; ') : r.b?.message ?? '');
const PWD = `Qz7#${SFX}vRt!m2Lp`;
const EVID = 'Cédula de identidad revisada en persona (prueba en copia aislada)';
const le1 = await one(`select id from "LegalEntity" where code = 'LE-001'`);
const root = await one(`select id, email, role from "User" where email = 'admin@gpr.local'`);
const TR = tok(root);
const roleOf = async (code) => one(`select id, code from "AccessRole" where code = $1`, code);
const rolesOf = async (id) => (await all(`select r.code from "UserAccessRole" ur join "AccessRole" r on r.id = ur."roleId" where ur."userId" = $1 order by 1`, id)).map((x) => x.code);
const P = (areas, ops) => areas.flatMap((a) => ops.map((o) => `masterdata.${a}.${o}`));
const AREAS = ['org', 'positions', 'people', 'social', 'payments', 'geo', 'aps', 'legal'];
// Crea, verifica (por el verificador indicado) y opcionalmente habilita una cuenta de administrador.
async function admin(key, rutValue, verifier, roles = ['SYSTEM_ADMIN']) {
  const c = await req('POST', '/security/users', { fullName: `Prueba ${key} ${SFX}`, email: `${key}-${SFX}@prueba.local`, password: PWD, userType: 'OPERADOR', personRut: rutValue, legalEntityIds: [le1.id], roles: [] }, verifier);
  const user = { id: c.b?.id, email: c.b?.email, role: 'EMPLOYEE' };
  const v = await req('POST', `/security/users/${user.id}/identity/verify`, { rut: rutValue, documento: 'CEDULA_IDENTIDAD', evidencia: EVID }, verifier);
  const g = roles.length ? await req('PUT', `/security/users/${user.id}/roles`, { roles }, verifier) : { s: 200 };
  return { ...user, T: tok(user), ok: c.s === 201 && v.s === 201 && g.s === 200, detail: `${c.s}/${v.s}/${g.s} ${msg(c)} ${msg(v)} ${msg(g)}` };
}

console.log('\n1. Estado real de partida y verificación del administrador inicial (procedimiento de prueba)');
ok(start.verified === 0 && start.md === 0, `copia de gpr: ${start.users} usuarios, 0 administradores verificados, ${start.md} permisos MASTERDATA asignados`);
ok(boot.status === 0, `verificación inicial excepcional de prueba (RUN ficticio ${R.root}) → exit ${boot.status} ${boot.status ? boot.stderr : ''}`);

console.log('\n2. Segundo administrador independiente');
const a2 = await admin('admin2', R.a2, TR);
ok(a2.ok, `el inicial crea, verifica contra documento y habilita al segundo administrador → ${a2.detail}`);

console.log('\n3. Roles y permisos MASTERDATA para operadores autorizados');
const mdRoles = {};
for (const [k, perms] of [['ADMIN', [...P(AREAS, ['view', 'create', 'update', 'delete', 'status', 'import', 'export']), 'masterdata.sensitive']], ['OPERADOR', P(['positions'], ['view', 'create', 'update', 'import', 'export'])], ['CONSULTA', P(AREAS, ['view'])]]) {
  const c = await req('POST', '/security/roles', { code: `MAESTROS_${k}_${SFX.toUpperCase()}`, name: `Mantenedores ${k}` }, TR);
  const p = await req('PUT', `/security/roles/${c.b?.id}/permissions`, { permissions: perms }, TR);
  mdRoles[k] = c.b;
  ok(c.s === 201 && p.s === 200 && p.b.permissions.length === perms.length, `rol ${c.b?.code} creado con ${perms.length} permisos → ${c.s}/${p.s}`);
}
const op = await req('POST', '/security/users', { fullName: `Operador ${SFX}`, email: `op1-${SFX}@prueba.local`, password: PWD, userType: 'OPERADOR', personRut: R.op1, legalEntityIds: [le1.id], roles: [mdRoles.OPERADOR.code] }, a2.T);
const op1 = { id: op.b?.id, email: op.b?.email };
ok(op.s === 201, `el segundo administrador crea un operador con el rol de mantenedores (RUN validado basta para roles sin Seguridad) → ${op.s} ${msg(op)}`);
let r = await req('POST', '/master-data/pos.GRADE/export', { format: 'csv' }, tok(op1));
ok(r.s === 201, `el operador exporta su área → ${r.s}`);
r = await req('PUT', `/security/roles/${mdRoles.OPERADOR.id}/permissions`, { permissions: [...P(['positions'], ['view', 'create', 'update', 'import', 'export']), 'masterdata.geo.view'] }, a2.T);
ok(r.s === 200, `el segundo administrador amplía el rol del operador → ${r.s}`);

console.log('\n4. ¿Bloqueo irreversible? (cadena de verificación)');
r = await req('PUT', `/security/users/${root.id}/roles`, { roles: [mdRoles.ADMIN.code] }, a2.T);
ok(r.s === 403, `el segundo administrador (verificado por el inicial) no puede asignarle MASTERDATA → ${r.s}`);
r = await req('PUT', `/security/users/${root.id}/roles`, { roles: [mdRoles.ADMIN.code] }, TR);
ok(r.s === 403, `ni el inicial a sí mismo → ${r.s}`);
const a3 = await admin('admin3', R.a3, a2.T);
r = await req('PUT', `/security/users/${root.id}/roles`, { roles: [mdRoles.ADMIN.code] }, a3.T);
ok(a3.ok && r.s === 403, `ni un tercer administrador verificado por el segundo (toda la organización desciende del inicial) → ${r.s}`);
r = await req('GET', '/master-data/registry', null, TR);
const rootCanExport = (r.b?.maintainers ?? []).some((m) => m.can.export);
ok(!rootCanExport, 'resultado: el administrador inicial no puede obtener nunca importar/exportar por la vía normal (bloqueo demostrado)');

console.log('\n5. Autorización excepcional doble (solicitud + aprobación independiente)');
const a4 = await admin('admin4', R.a4, TR);
ok(a4.ok, 'cuarto administrador, verificado por el inicial (independiente del segundo)');
r = await req('POST', `/security/users/${op1.id}/exceptional-roles`, { roles: [mdRoles.ADMIN.code], motivo: 'No corresponde: el operador no está bloqueado' }, a2.T);
ok(r.s === 400, `solo procede cuando la vía normal está bloqueada por la cadena → ${r.s}: ${msg(r)}`);
r = await req('POST', `/security/users/${root.id}/exceptional-roles`, { roles: ['SYSTEM_ADMIN'], motivo: 'Intento de elevar privilegios de Seguridad' }, a2.T);
ok(r.s === 400, `excluye roles que administran Seguridad o el alcance global → ${r.s}: ${msg(r)}`);
r = await req('POST', `/security/users/${root.id}/exceptional-roles`, { roles: [mdRoles.ADMIN.code], motivo: 'Autoelevación' }, TR);
ok(r.s === 403, `el beneficiario no solicita para sí → ${r.s}`);
r = await req('POST', `/security/users/${root.id}/exceptional-roles`, { roles: [mdRoles.ADMIN.code], motivo: 'corto' }, a2.T);
ok(r.s === 400, `exige motivo → ${r.s}`);
r = await req('POST', `/security/users/${root.id}/exceptional-roles`, { roles: [mdRoles.ADMIN.code], motivo: 'El administrador inicial requiere importar y exportar mantenedores' }, a2.T);
const sol = r.b;
ok(r.s === 201 && sol?.estado === 'PENDIENTE', `solicitud registrada → ${r.s} ${msg(r)}`);
ok((await rolesOf(root.id)).length === 0, '… sin efecto hasta su aprobación');
r = await req('POST', `/security/exceptional-requests/${sol?.id}/approve`, { comentario: 'Autoaprobación' }, a2.T);
ok(r.s === 403, `quien solicita no aprueba → ${r.s}`);
r = await req('POST', `/security/exceptional-requests/${sol?.id}/approve`, { comentario: 'Me apruebo' }, TR);
ok(r.s === 403, `el beneficiario no aprueba → ${r.s}`);
r = await req('POST', `/security/exceptional-requests/${sol?.id}/approve`, { comentario: 'Aprobación dependiente' }, a3.T);
ok(r.s === 403, `no aprueba quien fue verificado por el solicitante (no independiente) → ${r.s}: ${msg(r)}`);
r = await req('POST', `/security/exceptional-requests/${sol?.id}/approve`, { comentario: 'Verificado el requerimiento funcional con el área' }, a4.T);
ok(r.s === 201 && (await rolesOf(root.id)).includes(mdRoles.ADMIN.code), `aprobada por un administrador independiente: rol asignado → ${r.s} ${msg(r)}`);
r = await req('GET', '/master-data/registry', null, TR);
ok((r.b?.maintainers ?? []).filter((m) => m.can.export).length === 57, 'el administrador inicial ya puede importar/exportar los 57 mantenedores');
const aud = await all(`select action, "performedBy", detail from "SecurityAuditLog" where action like 'AUTORIZACION_EXCEPCIONAL%' and detail->>'solicitud' = $1 order by "createdAt"`, sol?.id ?? '');
ok(aud.length === 2 && aud[0].performedBy === a2.email && aud[1].performedBy === a4.email, `bitácora: solicitud (${aud[0]?.performedBy}) y aprobación (${aud[1]?.performedBy})`);
ok(!!(await one(`select 1 from "SecurityAuditLog" where action = 'ROLES_ASIGNADOS' and "targetUserId" = $1 and "performedBy" = $2`, root.id, a4.email)), 'y la asignación queda en el historial del usuario');
ok(/inalterable|resuelta/.test(await sqlErr(`update seg_autorizacion_excepcional set estado = 'RECHAZADA', "resueltoPor" = 'x', "resueltoEn" = now() where id = $1`, sol?.id) ?? '') && /no se eliminan/.test(await sqlErr(`delete from seg_autorizacion_excepcional where id = $1`, sol?.id) ?? ''), 'la autorización resuelta es inalterable y no se elimina');
r = await req('POST', `/security/exceptional-requests/${sol?.id}/approve`, { comentario: 'Segunda vez' }, a4.T);
ok(r.s === 409, `no se reutiliza → ${r.s}`);

console.log('\n6. Cuentas alternativas no eluden el control');
const p1 = await admin('p1', R.p1, TR);
const p2 = await admin('p2', R.p2, p1.T);
r = await req('POST', `/security/users/${root.id}/exceptional-roles`, { roles: [mdRoles.CONSULTA.code], motivo: 'Solicitud de una cuenta verificada por el beneficiario' }, p1.T);
const s2 = r.b;
r = await req('POST', `/security/exceptional-requests/${s2?.id}/approve`, { comentario: 'Aprobación por cuenta verificada por el solicitante' }, p2.T);
ok(p1.ok && p2.ok && r.s === 403, `cadena solicitante → aprobador (verificado por el solicitante) rechazada → ${r.s}`);
r = await req('POST', `/security/exceptional-requests/${s2?.id}/reject`, { motivo: 'Solicitud sin justificación funcional suficiente' }, a2.T);
ok(r.s === 201 && r.b.estado === 'RECHAZADA', `otro administrador la rechaza → ${r.s}`);

console.log('\n7. Permisos de un rol que posee el administrador inicial');
r = await req('PUT', `/security/roles/${mdRoles.ADMIN.id}/permissions`, { permissions: [...P(AREAS, ['view', 'create', 'update', 'delete', 'status', 'import', 'export']), 'masterdata.sensitive', 'documents.view'] }, a2.T);
ok(r.s === 403, `la vía normal no amplía un rol que posee el inicial → ${r.s}`);
r = await req('POST', `/security/roles/${mdRoles.ADMIN.id}/exceptional-permissions`, { permisos: ['security.manage'], motivo: 'Intento de agregar permisos de Seguridad' }, a2.T);
ok(r.s === 400, `excluye permisos de Seguridad y alcance global → ${r.s}`);
r = await req('POST', `/security/roles/${mdRoles.ADMIN.id}/exceptional-permissions`, { permisos: ['documents.view'], motivo: 'Los administradores de mantenedores consultan documentos' }, a2.T);
const s3 = r.b;
ok(r.s === 201, `solicitud de ampliación excepcional del rol → ${r.s} ${msg(r)}`);
r = await req('POST', `/security/exceptional-requests/${s3?.id}/approve`, { comentario: 'Holder' }, TR);
ok(r.s === 403, `quien posee el rol no aprueba → ${r.s}`);
r = await req('POST', `/security/exceptional-requests/${s3?.id}/approve`, { comentario: 'Conforme con el área' }, a4.T);
const permsNow = (await all(`select p.code from "AccessRolePermission" rp join "AccessPermission" p on p.id = rp."permissionId" where rp."roleId" = $1`, mdRoles.ADMIN.id)).map((x) => x.code);
ok(r.s === 201 && permsNow.includes('documents.view') && permsNow.length === 58, `aprobada por otro administrador → ${r.s} (${permsNow.length} permisos)`);
ok(!!(await one(`select 1 from "SecurityAuditLog" where action = 'PERMISOS_DE_ROL_MODIFICADOS' and detail->>'rol' = $1 and "performedBy" = $2`, mdRoles.ADMIN.code, a4.email)), 'queda en la bitácora del rol');

console.log('\n8. Revocación y bloqueos que se mantienen');
r = await req('PUT', `/security/users/${root.id}/roles`, { roles: [] }, a2.T);
ok(r.s === 200 && (await rolesOf(root.id)).length === 0, `revocar (reducir privilegios) sigue por la vía normal → ${r.s}`);
r = await req('PUT', `/security/users/${a2.id}/roles`, { roles: ['SYSTEM_ADMIN', mdRoles.ADMIN.code] }, a2.T);
ok(r.s === 403, `nadie se autoasigna roles → ${r.s}`);
r = await req('PUT', `/security/users/${root.id}/roles`, { roles: [mdRoles.CONSULTA.code] }, a4.T);
ok(r.s === 403, `la vía normal hacia el verificador sigue cerrada (solo la excepcional, con dos personas) → ${r.s}`);

const fivexx = statuses.filter((x) => x.s >= 500);
ok(!fivexx.length, `ninguna respuesta 5xx (${statuses.length} solicitudes)${fivexx.length ? ': ' + fivexx.map((x) => `${x.method} ${x.p} ${x.m}`).join(' | ') : ''}`);
console.log(`\nResultado IDN-02: ${pass} OK, ${fail} FALLA`);
if (fail) console.log('Fallas:\n - ' + failures.join('\n - '));
await client.end(); stop();
process.exit(fail ? 1 : 0);
