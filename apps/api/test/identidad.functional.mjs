// IDN-01 (cierre) — Verificación y regularización segura de identidades administrativas, sobre una COPIA AISLADA
// (nunca la base oficial) con la migración 20261222090000 aplicada.
// Escenarios: niveles DECLARADO/VALIDADO/VERIFICADO, suplantación (RUN ajeno), RUN duplicados, vinculación
// incorrecta, verificación inicial excepcional, segundo administrador, cadena de cuentas alternativas, corrección de
// RUN con autorización independiente, inalterabilidad de la evidencia y recuperación administrativa local.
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
const sqlErr = async (sql, ...p) => { try { await client.query(sql, p); return null; } catch (e) { return e.message; } };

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
const base = 32000000 + Math.floor(Math.random() * 900000);
const R = { admin: rut(base + 1), admin2: rut(base + 2), alt: rut(base + 3), alt2: rut(base + 4), vero: rut(base + 5), vero2: rut(base + 6), leg4: rut(base + 7) };
const PWD = `Qz7#${SFX}vRt!m2Lp`;
const le1 = await one(`select id from "LegalEntity" where code = 'LE-001'`);
const admin = await one(`select id, email, role, "personRut" from "User" where email = 'admin@gpr.local'`);
const op01 = await one(`select id, email, role, "personRut" from "User" where email = 'operador_01@gmail.com'`);
const vero = await one(`select id, email, role, "personRut" from "User" where email = 'veromalverde@gmail.com'`);
if (admin.personRut) { console.log('La copia ya tiene el RUN del administrador inicial; use una copia nueva de gpr.'); process.exit(2); }
const TA = tok(admin);
const lvl = (id) => one(`select "personRut", "identityLevel", "identityVerifiedBy", "identityVerifiedVia", "identityVerifiedById" from "User" where id = $1`, id);
const roleCount = async (id) => (await one(`select count(*)::int n from "UserAccessRole" where "userId" = $1`, id)).n;
const cli = (...args) => spawnSync(process.execPath, ['dist/security/recovery-cli.js', ...args], { cwd: api, env: { ...process.env, DATABASE_URL: u.toString(), JWT_SECRET: SECRET }, encoding: 'utf8' });
const out = (c) => (c.stdout ?? '') + (c.stderr ?? '');
const EVID = 'Cédula de identidad vigente revisada en persona, serie 123.456.789, fecha 2026-11-14';
const mk = async (token, key, rutValue, roles = [], extra = {}) => req('POST', '/security/users', { fullName: `Prueba ${key} ${SFX}`, email: `${key}-${SFX}@prueba.local`, password: PWD, userType: 'OPERADOR', personRut: rutValue, legalEntityIds: [le1.id], roles, ...extra }, token);

console.log('\n1. Niveles: el dígito verificador no acredita identidad; el RUN ajeno no se vincula');
ok((await one(`select count(*)::int n from "User" where "personRut" is not null and "identityLevel" = 'VALIDADO'`)).n >= 4 && (await one(`select count(*)::int n from "User" where "identityLevel" = 'VERIFICADO'`)).n === 0, 'la migración clasifica los RUN existentes como VALIDADOS (ninguno VERIFICADO)');
let r = await req('GET', '/security/me/identity', null, TA);
ok(r.s === 200 && r.b.nivel === null && !r.b.verificada, 'cuenta inicial: sin RUN');
r = await req('POST', '/security/roles', { code: `IDN_${SFX.toUpperCase()}`, name: 'Rol' }, TA);
ok(r.s === 403 && /Identidad requerida/.test(msg(r)), `sin identidad verificada no administra Seguridad → ${r.s}`);
r = await req('POST', '/security/me/identity', { personRut: badDv(R.admin), declaracion: true }, TA);
ok(r.s === 400, `RUN con dígito verificador incorrecto → ${r.s}`);
r = await req('POST', '/security/me/identity', { personRut: op01.personRut, declaracion: true }, TA);
ok(r.s === 201 && r.b.nivel === 'DECLARADO', `suplantación: declara el RUN de operador_01 → queda DECLARADO (solicitud) → ${r.s}`);
ok(!(await lvl(admin.id)).personRut, '… sin efecto: la cuenta no adquiere ese RUN');
const idsAfter = await req('GET', '/security/me/identity', null, TA);
ok(idsAfter.b.nivel === 'DECLARADO' && idsAfter.b.solicitudPendiente?.rutPropuesto === op01.personRut, '«Mi identidad» informa la declaración pendiente');
r = await req('POST', '/security/me/identity', { personRut: R.admin, declaracion: true }, TA);
ok(r.s === 409, `no acumula declaraciones → ${r.s}`);
r = await req('PUT', `/security/users/${op01.id}/roles`, { roles: [] }, TA);
ok(r.s === 403, `un RUN DECLARADO no habilita a administrar → ${r.s}`);

console.log('\n2. Administrador inicial: verificación excepcional local (única, sin privilegios)');
const personal = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "userType", "personRut", "updatedAt") values ($1, $2, 'x', 'EMPLOYEE', true, 'COLABORADOR', $3, now()) returning id, email`, `per_${SFX}`, `personal-${SFX}@prueba.local`, R.admin);
let c = cli('--email', op01.email, '--motivo', 'Prueba IDN-01 excepcional', '--verificar-inicial', R.admin, '--documento', 'CEDULA_IDENTIDAD', '--evidencia', EVID);
ok(c.status !== 0 && /administrador inicial/.test(out(c)), 'no aplica a cuentas que no son el administrador inicial');
c = cli('--email', admin.email, '--motivo', 'Prueba IDN-01 excepcional', '--verificar-inicial', op01.personRut, '--documento', 'CEDULA_IDENTIDAD', '--evidencia', EVID);
ok(c.status !== 0 && /privilegiadas/.test(out(c)), 'rechaza un RUN de una cuenta privilegiada (suplantación)');
c = cli('--email', admin.email, '--motivo', 'Prueba IDN-01 excepcional', '--verificar-inicial', R.admin, '--documento', 'CEDULA_IDENTIDAD', '--evidencia', 'corta');
ok(c.status !== 0 && /evidencia/.test(out(c)), 'exige evidencia');
c = cli('--email', admin.email, '--motivo', 'Prueba IDN-01 excepcional', '--verificar-inicial', R.admin, '--documento', 'CEDULA_IDENTIDAD', '--evidencia', EVID);
ok(c.status !== 0 && /no se vincula autom/i.test(out(c)), 'coincidencia con su cuenta personal: no se vincula sin confirmación explícita');
c = cli('--email', admin.email, '--motivo', 'Prueba IDN-01 excepcional', '--verificar-inicial', R.admin, '--documento', 'CEDULA_IDENTIDAD', '--evidencia', EVID, '--confirmar-coincidencias', personal.email);
let L = await lvl(admin.id);
ok(c.status === 0 && L.personRut === R.admin && L.identityLevel === 'VERIFICADO' && L.identityVerifiedVia === 'INICIAL_EXCEPCIONAL' && /^local:/.test(L.identityVerifiedBy ?? ''), `verificación inicial excepcional aplicada (${L.identityVerifiedVia}, ${L.identityVerifiedBy}) ${c.status ? out(c) : ''}`);
ok((await one(`select estado from seg_identidad_solicitud where "userId" = $1 order by "solicitadoEn" desc limit 1`, admin.id))?.estado === 'RECHAZADA', 'la declaración suplantadora pendiente queda RECHAZADA');
ok(await roleCount(admin.id) === 0, 'no otorga roles ni permisos');
const trig = await one(`select "performedBy", detail from "SecurityAuditLog" where action = 'IDENTIDAD_CAMBIO_REGISTRADO' and "targetUserId" = $1 order by "createdAt" desc limit 1`, admin.id);
ok(trig?.detail?.origen === 'APLICACION' && trig.detail.nivel.despues === 'VERIFICADO', 'bitácora automática del cambio de identidad (trigger)');
c = cli('--email', admin.email, '--motivo', 'Prueba IDN-01 excepcional', '--verificar-inicial', R.admin, '--documento', 'CEDULA_IDENTIDAD', '--evidencia', EVID, '--confirmar-coincidencias', personal.email);
ok(c.status !== 0 && /ya está verificada/.test(out(c)), 'no se repite');
const leg2 = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', 'ADMIN', true, now()) returning id, email`, `leg2_${SFX}`, `legacy2-${SFX}@prueba.local`);
c = cli('--email', leg2.email, '--motivo', 'Prueba IDN-01 excepcional', '--verificar-inicial', rut(base + 99), '--documento', 'CEDULA_IDENTIDAD', '--evidencia', EVID);
ok(c.status !== 0 && /Ya existe un administrador con identidad verificada/.test(out(c)), 'cerrado: no sirve para otro ADMIN legado una vez existe un administrador verificado');

console.log('\n3. Segundo administrador: verificación por un administrador distinto');
r = await mk(TA, 'admin2', R.admin2, ['SYSTEM_ADMIN']);
ok(r.s === 400 && /VERIFICADA/.test(msg(r)), `no recibe un rol de Seguridad con RUN solo VALIDADO → ${r.s}`);
r = await mk(TA, 'admin2', R.admin2);
const admin2 = { id: r.b?.id, email: r.b?.email };
ok(r.s === 201 && (await lvl(admin2.id))?.identityLevel === 'VALIDADO', `cuenta creada con RUN VALIDADO (no verificado) → ${r.s} ${msg(r)}`);
if (!admin2.id) { console.log('Preparación fallida'); process.exit(1); }
const TA2 = tok(admin2);
r = await req('POST', `/security/users/${admin2.id}/identity/verify`, { rut: R.admin2, documento: 'CEDULA_IDENTIDAD', evidencia: 'corta' }, TA);
ok(r.s === 400, `sin evidencia suficiente → ${r.s}`);
r = await req('POST', `/security/users/${admin2.id}/identity/verify`, { rut: R.alt, documento: 'CEDULA_IDENTIDAD', evidencia: EVID }, TA);
ok(r.s === 409, `RUN del documento distinto del registrado → ${r.s}`);
r = await req('POST', `/security/users/${admin.id}/identity/verify`, { rut: R.admin, documento: 'CEDULA_IDENTIDAD', evidencia: EVID }, TA);
ok(r.s === 409 || r.s === 403, `nadie verifica su propia identidad → ${r.s}`);
r = await req('POST', `/security/users/${personal.id}/identity/verify`, { rut: R.admin, documento: 'CEDULA_IDENTIDAD', evidencia: EVID }, TA);
ok(r.s === 403, `ni la de su cuenta alternativa (mismo RUN) → ${r.s}`);
r = await req('POST', `/security/users/${admin2.id}/identity/verify`, { rut: R.admin2, documento: 'CEDULA_IDENTIDAD', evidencia: EVID }, TA);
L = await lvl(admin2.id);
ok(r.s === 201 && L.identityLevel === 'VERIFICADO' && L.identityVerifiedById === admin.id && L.identityVerifiedVia === 'ADMINISTRATIVA', `verificación administrativa por otra persona → ${r.s} ${msg(r)}`);
r = await req('PUT', `/security/users/${admin2.id}/roles`, { roles: ['SYSTEM_ADMIN'] }, TA);
ok(r.s === 200, `ya verificado recibe SYSTEM_ADMIN → ${r.s} ${msg(r)}`);
r = await req('PUT', `/security/users/${admin.id}/roles`, { roles: ['DOCUMENT_QUERY'] }, TA2);
ok(r.s === 403 && /verificó su identidad/.test(msg(r)), `quien fue verificado no eleva a su verificador (anti cuenta alternativa) → ${r.s}`);
r = await req('POST', `/security/users/${admin.id}/unlock`, { reason: 'Prueba de cadena de verificación' }, TA2);
ok(r.s === 403, `ni lo administra (desbloqueo) → ${r.s}`);

console.log('\n4. Cadena de cuentas alternativas (suplantación con documentos falsos)');
r = await mk(TA, 'alt', R.alt); const alt = { id: r.b?.id, email: r.b?.email };
await req('POST', `/security/users/${alt.id}/identity/verify`, { rut: R.alt, documento: 'CEDULA_IDENTIDAD', evidencia: EVID }, TA);
r = await req('PUT', `/security/users/${alt.id}/roles`, { roles: ['SYSTEM_ADMIN'] }, TA);
ok(r.s === 200, 'el inicial habilita una cuenta alternativa «verificada» con documentos falsos (no detectable por sí solo)');
const TALT = tok(alt);
r = await mk(TALT, 'alt2', R.alt2); const alt2 = { id: r.b?.id, email: r.b?.email };
await req('POST', `/security/users/${alt2.id}/identity/verify`, { rut: R.alt2, documento: 'CEDULA_IDENTIDAD', evidencia: EVID }, TALT);
r = await req('PUT', `/security/users/${alt2.id}/roles`, { roles: ['SYSTEM_ADMIN'] }, TALT);
const TALT2 = tok(alt2);
ok(r.s === 200, `la alternativa crea y verifica otra (cadena de dos niveles) → ${r.s} ${msg(r)}`);
r = await req('PUT', `/security/users/${admin.id}/roles`, { roles: ['DOCUMENT_QUERY'] }, TALT2);
ok(r.s === 403, `ninguna cuenta de su cadena eleva al inicial (2 niveles) → ${r.s}`);
r = await req('PUT', `/security/users/${personal.id}/roles`, { roles: ['DOCUMENT_QUERY'] }, TALT2);
ok(r.s === 403, `ni a su cuenta personal (misma persona) → ${r.s}`);
const roleR = await req('POST', '/security/roles', { code: `IDN_R_${SFX.toUpperCase()}`, name: 'Rol de la cadena' }, TA);
await req('PUT', `/security/users/${alt.id}/roles`, { roles: ['SYSTEM_ADMIN', roleR.b.code] }, TA);
r = await req('PUT', `/security/roles/${roleR.b.id}/permissions`, { permissions: ['documents.view'] }, TALT2);
ok(r.s === 403, `ni amplía permisos de un rol que posee su verificador → ${r.s}`);
r = await req('PUT', `/security/users/${alt2.id}/roles`, { roles: ['SYSTEM_ADMIN', 'DOCUMENT_QUERY'] }, TA);
ok(r.s === 200, `la habilitación fluye hacia abajo de la cadena → ${r.s} ${msg(r)}`);

console.log('\n5. RUN duplicados y vinculación incorrecta');
r = await mk(TA, 'dup', op01.personRut);
ok(r.s === 409, `alta con el RUN de otra cuenta sin verificación → ${r.s}`);
r = await mk(TA, 'dup', op01.personRut, [], { verificacion: { rut: op01.personRut, documento: 'CEDULA_IDENTIDAD', evidencia: EVID } });
ok(r.s === 409 && /vincular/.test(msg(r)), `con verificación pero sin confirmar la vinculación → ${r.s}`);
r = await mk(TA, 'dup', op01.personRut, [], { verificacion: { rut: op01.personRut, documento: 'CEDULA_IDENTIDAD', evidencia: EVID, vincular: true } });
const dup = { id: r.b?.id };
ok(r.s === 201 && (await lvl(dup.id))?.identityLevel === 'VERIFICADO', `vinculación explícita por otro administrador, verificada → ${r.s} ${msg(r)}`);
ok(!!(await one(`select 1 from "SecurityAuditLog" where action = 'IDENTIDAD_VERIFICADA' and "targetUserId" = $1 and detail->'vinculadas' ? $2`, dup.id, op01.email)), 'la vinculación queda auditada con las cuentas vinculadas');
r = await req('PATCH', `/security/users/${vero.id}`, { personRut: op01.personRut }, TA2);
ok(r.s === 409, `asignar a otra cuenta un RUN ya registrado → ${r.s}`);
r = await req('PATCH', `/security/users/${vero.id}`, { personRut: R.vero }, TA2);
ok(r.s === 200 && (await lvl(vero.id)).identityLevel === 'VALIDADO', `RUN único registrado por un administrador queda VALIDADO → ${r.s} ${msg(r)}`);
r = await req('PUT', `/security/users/${vero.id}/roles`, { roles: ['SIGNATURE_APPROVER', 'SYSTEM_ADMIN'] }, TA2);
ok(r.s === 400, `no recibe un rol de Seguridad sin verificación → ${r.s}`);
const leg3 = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', 'ADMIN', true, now()) returning id, email, role`, `leg3_${SFX}`, `legacy3-${SFX}@prueba.local`);
r = await req('POST', '/security/me/identity', { personRut: R.admin2, declaracion: true }, tok(leg3));
const decl = await one(`select id, estado from seg_identidad_solicitud where "userId" = $1`, leg3.id);
ok(r.s === 201 && r.b.nivel === 'DECLARADO' && decl?.estado === 'PENDIENTE', 'otra cuenta declara el RUN del segundo administrador → solicitud pendiente');
r = await req('POST', `/security/identity-requests/${decl.id}/approve`, { rut: R.admin2, documento: 'CEDULA_IDENTIDAD', evidencia: EVID, vincular: true }, TA2);
ok(r.s === 403, `el titular de ese RUN no puede aprobar la vinculación a sí mismo → ${r.s}`);
r = await req('POST', `/security/identity-requests/${decl.id}/reject`, { motivo: 'El documento presentado no corresponde a la persona solicitante' }, TA);
ok(r.s === 201 && r.b.estado === 'RECHAZADA', `otro administrador la rechaza → ${r.s} ${msg(r)}`);
ok(!(await lvl(leg3.id)).personRut, 'la cuenta suplantadora no adquiere el RUN');
ok(/inalterable|resuelta/.test(await sqlErr(`update seg_identidad_solicitud set estado = 'APROBADA', "resueltoPor" = 'x', "resueltoEn" = now() where id = $1`, decl.id) ?? ''), 'la solicitud resuelta es inalterable (SQL directo rechazado)');
ok(/no se eliminan/.test(await sqlErr(`delete from seg_identidad_solicitud where id = $1`, decl.id) ?? ''), 'y no se puede eliminar');

console.log('\n6. Corrección de RUN erróneo (autorización independiente, evidencia)');
r = await req('POST', `/security/users/${vero.id}/identity/correction`, { rutNuevo: R.vero2, motivo: 'corto', evidencia: EVID }, TA2);
ok(r.s === 400, `motivo insuficiente → ${r.s}`);
r = await req('POST', `/security/users/${vero.id}/identity/correction`, { rutNuevo: R.vero2, motivo: 'RUN digitado con error al crear la cuenta', evidencia: 'Cédula de identidad revisada; difiere el sexto dígito' }, TA2);
const corr = r.b;
ok(r.s === 201 && corr?.estado === 'PENDIENTE' && corr.rutAnterior === R.vero, `solicitud de corrección registrada → ${r.s} ${msg(r)}`);
ok((await lvl(vero.id)).personRut === R.vero, '… sin efecto hasta su aprobación');
r = await req('POST', `/security/identity-requests/${corr?.id}/approve`, { rut: R.vero2, documento: 'CEDULA_IDENTIDAD', evidencia: EVID }, TA2);
ok(r.s === 403, `quien la solicitó no la aprueba → ${r.s}`);
r = await req('POST', `/security/identity-requests/${corr?.id}/approve`, { rut: R.vero, documento: 'CEDULA_IDENTIDAD', evidencia: EVID }, TA);
ok(r.s === 400, `el RUN digitado del documento debe coincidir con el propuesto → ${r.s}`);
r = await req('POST', `/security/identity-requests/${corr?.id}/approve`, { rut: R.vero2, documento: 'CEDULA_IDENTIDAD', evidencia: EVID }, TA);
L = await lvl(vero.id);
ok(r.s === 201 && L.personRut === R.vero2 && L.identityLevel === 'VERIFICADO' && L.identityVerifiedVia === 'CORRECCION', `aprobada por otro administrador: RUN corregido y VERIFICADO → ${r.s} ${msg(r)}`);
ok(!!(await one(`select 1 from "SecurityAuditLog" where action = 'IDENTIDAD_CORREGIDA' and "targetUserId" = $1 and detail->>'rutAnterior' = $2 and detail->>'rutNuevo' = $3`, vero.id, R.vero, R.vero2)), 'auditoría de la corrección (antes, después, solicitante, aprobador, evidencia)');
ok(/no se modifica/.test(await sqlErr(`update "User" set "personRut" = $1 where id = $2`, R.vero, vero.id) ?? ''), 'cambiar el RUN por SQL directo sin corrección aprobada es rechazado');
ok(/INMUTABLE|append-only|no admite/i.test(await sqlErr(`delete from "SecurityAuditLog" where "targetUserId" = $1`, vero.id) ?? ''), 'la bitácora de seguridad no se puede borrar');
await client.query(`update "User" set "identityLevel" = 'VALIDADO', "identityVerifiedAt" = null, "identityVerifiedBy" = null, "identityVerifiedVia" = null, "identityVerifiedById" = null where id = $1`, [alt2.id]);
const manual = await one(`select "performedBy", detail from "SecurityAuditLog" where action = 'IDENTIDAD_CAMBIO_REGISTRADO' and "targetUserId" = $1 order by "createdAt" desc limit 1`, alt2.id);
ok(manual?.detail?.origen === 'FUERA_DE_LA_APLICACION' && /^sql-directo:/.test(manual.performedBy), `un cambio de nivel por SQL directo queda registrado como FUERA_DE_LA_APLICACION (${manual?.performedBy})`);
r = await req('POST', `/security/users/${admin.id}/identity/correction`, { rutNuevo: R.alt2, motivo: 'Intento de cambio por la cadena', evidencia: EVID }, TALT);
ok(r.s === 403, `una cuenta verificada por el inicial no corrige su identidad → ${r.s}`);

console.log('\n7. Recuperación administrativa local');
const leg4 = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', 'ADMIN', true, now()) returning id, email, role`, `leg4_${SFX}`, `legacy4-${SFX}@prueba.local`);
c = cli('--email', leg4.email, '--motivo', 'Prueba IDN-01 recuperación', '--registrar-run', R.admin);
ok(c.status !== 0 && /no se vincula autom/.test(out(c)), 'la vía local no vincula un RUN existente');
c = cli('--email', leg4.email, '--motivo', 'Prueba IDN-01 recuperación', '--registrar-run', R.leg4);
L = await lvl(leg4.id);
ok(c.status === 0 && L.personRut === R.leg4 && L.identityLevel === 'VALIDADO', `declara un RUN único: VALIDADO, no verificado ${c.status ? out(c) : ''}`);
r = await req('POST', '/security/roles', { code: `IDN_L_${SFX.toUpperCase()}`, name: 'Rol legado' }, tok(leg4));
ok(r.s === 403, `con RUN solo VALIDADO sigue sin administrar Seguridad → ${r.s}`);
c = cli('--email', leg4.email, '--motivo', 'Prueba IDN-01 recuperación', '--desbloquear');
ok(c.status === 0 && await roleCount(leg4.id) === 0, 'la recuperación (desbloqueo) sigue disponible y no otorga privilegios');

const fivexx = statuses.filter((x) => x.s >= 500);
ok(!fivexx.length, `ninguna respuesta 5xx (${statuses.length} solicitudes)${fivexx.length ? ': ' + fivexx.map((x) => `${x.method} ${x.p} ${x.m}`).join(' | ') : ''}`);
console.log(`\nResultado IDN-01: ${pass} OK, ${fail} FALLA`);
if (fail) console.log('Fallas:\n - ' + failures.join('\n - '));
if (fivexx.length) console.log(log.split('\n').filter((l) => /ERROR|Error/.test(l)).slice(-10).join('\n'));
await client.end(); stop();
process.exit(fail ? 1 : 0);
