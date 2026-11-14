// AUT-01 — Revisión final de la AUTONOMÍA ADMINISTRATIVA de GPR (MNT-01 / b85b660), sobre una COPIA AISLADA.
// Recorre, solo por la API que usa la interfaz (sin tocar permisos en la base), el ciclo completo:
//   1. Administrador inicial → roles nuevos → permisos MASTERDATA → segundo administrador → usuarios con roles,
//      con segregación de funciones (sin autoasignación) y bitácora de seguridad.
//   2. Los 57 mantenedores con tres perfiles: administrador autorizado, operador limitado y consulta (+ sin permisos).
//   3. Importación en cada mantenedor habilitado: plantilla, referencias, validación con errores, confirmación e informe.
//   4. Referencias de las plantillas (Cargos, Profesiones, Especialidades, Establecimientos) y selectores inmediatos.
//   5. Exportación de resultados, denegaciones por interfaz/API y auditoría (usuario, fecha, acción, objeto, cambios).
// Uso (desde apps/api):  node test/autonomia.functional.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3251 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const { workbook } = await import(pathToFileURL(path.join(api, 'dist/common/utils/xlsx.js')).href);
const { readSheet } = await import(pathToFileURL(path.join(api, 'dist/common/utils/xlsx-reader.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;

const SFX = crypto.randomBytes(2).toString('hex').toUpperCase();
// Roles creados por ejecuciones anteriores de ESTA prueba en la misma copia (MD_<perfil>_<sufijo>) no cuentan.
const TESTROLE = `r.code !~ '^MD_(ADMIN|OPERADOR|CONSULTA)_[0-9A-F]{4}$'`;
const mdAssignedAtStart = (await one(`select count(*)::int n from "AccessRolePermission" rp join "AccessPermission" p on p.id = rp."permissionId" join "AccessRole" r on r.id = rp."roleId" where p.module = 'MASTERDATA' and ${TESTROLE}`)).n;

const proc = spawn(process.execPath, ['dist/main.js'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999' } });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
const stop = () => { try { proc.kill(); } catch { /* */ } };
process.on('exit', stop);
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }

const tok = (x) => jwt.sign({ sub: x.id, email: x.email, role: x.role ?? 'EMPLOYEE', amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '2h' });
const statuses = [];
async function req(method, p, body, token, { raw = false, headers = {} } = {}) {
  // Reintento único: tras una pausa larga (recuperación local síncrona) el servidor cierra la conexión keep-alive.
  const doFetch = () => fetch((raw ? `http://localhost:${PORT}` : BASE) + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: body ? JSON.stringify(body) : undefined });
  const r = await doFetch().catch(() => doFetch());
  let b = null; const t = await r.text(); try { b = JSON.parse(t); } catch { b = t; }
  statuses.push({ method, p, s: r.status, m: b?.message });
  return { s: r.status, b };
}
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const msg = (r) => (Array.isArray(r.b?.message) ? r.b.message.join('; ') : r.b?.message ?? '');

// RUN chileno válido (módulo 11) para identidades de prueba.
const rut = (n) => { let s = 0, m = 2; for (const d of String(n).split('').reverse()) { s += Number(d) * m; m = m === 7 ? 2 : m + 1; } const v = 11 - (s % 11); return `${n}-${v === 11 ? '0' : v === 10 ? 'K' : v}`; };
const PWD = `Qz7#${SFX}vRt!m2Lp`;
const le1 = await one(`select id, code from "LegalEntity" where code = 'LE-001'`);
const leD = await one(`select id, code from "LegalEntity" where code = 'DEMO-GPR'`);
const admin = await one(`select id, email, role, "personRut" from "User" where email = 'admin@gpr.local'`);
const TA = tok(admin);

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
console.log('\n1. Administrador inicial y habilitación de administradores adicionales (sin autoasignación)');
let r = await req('GET', '/security/permissions', null, TA);
const mdPerms = (r.b ?? []).filter((p) => p.module === 'MASTERDATA').map((p) => p.code);
ok(r.s === 200 && mdPerms.length === 57, `Seguridad lista los ${mdPerms.length} permisos MASTERDATA (esperados 57)`);
const modules = [...new Set((r.b ?? []).map((p) => p.module))];
ok(modules.length >= 13, `Seguridad entrega permisos de ${modules.length} módulos (la pantalla debe mostrarlos todos)`);
ok(mdAssignedAtStart === 0, `al inicio no hay permisos MASTERDATA asignados a ningún rol (${mdAssignedAtStart})`);

// IDN-01: quien administra Seguridad debe tener identidad (RUN). El administrador inicial la regulariza una sola vez.
const base = 30000000 + Math.floor(Math.random() * 900000);
r = await req('POST', '/security/roles', { code: `MD_PRE_${SFX}`, name: 'Antes de regularizar' }, TA);
ok(admin.personRut || (r.s === 403 && /Identidad requerida/.test(msg(r))), `sin RUN registrado no administra Seguridad → ${r.s}`);
// IDN-01 (cierre): el administrador inicial se verifica UNA vez con el procedimiento local excepcional (en la copia).
const verifyInitial = (dbUrl, rutValue) => spawnSync(process.execPath, ['dist/security/recovery-cli.js', '--email', 'admin@gpr.local', '--motivo', 'Prueba: verificación inicial excepcional', '--verificar-inicial', rutValue, '--documento', 'CEDULA_IDENTIDAD', '--evidencia', 'Cédula revisada en persona (prueba en copia aislada)'], { cwd: api, env: { ...process.env, DATABASE_URL: dbUrl, JWT_SECRET: SECRET }, encoding: 'utf8' });
if (!admin.personRut) {
  const v = verifyInitial(u.toString(), rut(base));
  ok(v.status === 0, `el administrador inicial verifica su identidad (procedimiento local excepcional) → exit ${v.status} ${v.status ? v.stderr : ''}`);
}
const roleCodes = { adm: `MD_ADMIN_${SFX}`, ope: `MD_OPERADOR_${SFX}`, con: `MD_CONSULTA_${SFX}` };
const roles = {};
for (const [k, code] of Object.entries(roleCodes)) {
  r = await req('POST', '/security/roles', { code: code.toLowerCase(), name: `Mantenedores ${k} ${SFX}`, description: 'Rol de prueba AUT-01' }, TA);
  roles[k] = r.b;
  ok(r.s === 201 && r.b?.code === code && r.b.permissions?.length === 0, `crear rol ${code} desde Seguridad → ${r.s} (nace sin permisos)`);
}
r = await req('POST', '/security/roles', { code: roleCodes.adm, name: 'Duplicado' }, TA);
ok(r.s === 409, `rol con código repetido → ${r.s}: ${msg(r)}`);
r = await req('POST', '/security/roles', { code: '1-mal código', name: 'Inválido' }, TA);
ok(r.s === 400, `código de rol inválido → ${r.s}`);
r = await req('PATCH', `/security/roles/${roles.con.id}`, { name: `Consulta de mantenedores ${SFX}`, description: 'Solo consulta' }, TA);
ok(r.s === 200 && r.b?.name === `Consulta de mantenedores ${SFX}`, `modificar denominación del rol → ${r.s}`);

const P = (areas, ops) => areas.flatMap((a) => ops.map((o) => `masterdata.${a}.${o}`));
const AREAS = ['org', 'positions', 'people', 'social', 'payments', 'geo', 'aps', 'legal'];
const permsAdm = [...P(AREAS, ['view', 'create', 'update', 'delete', 'status', 'import', 'export']), 'masterdata.sensitive'];
const permsOpe = [...P(['positions'], ['view', 'create', 'update', 'import', 'export']), ...P(['org'], ['view'])];
const permsCon = P(AREAS, ['view']);
for (const [k, perms] of [['adm', permsAdm], ['ope', permsOpe], ['con', permsCon]]) {
  r = await req('PUT', `/security/roles/${roles[k].id}/permissions`, { permissions: perms }, TA);
  ok(r.s === 200 && r.b?.permissions?.length === perms.length, `asignar ${perms.length} permisos a ${roleCodes[k]} (el administrador no posee el rol) → ${r.s}`);
}
ok(permsAdm.length === 57 && permsAdm.every((p) => mdPerms.includes(p)), 'el rol administrador cubre exactamente los 57 permisos MASTERDATA');

r = await req('PUT', `/security/users/${admin.id}/roles`, { roles: [roleCodes.adm] }, TA);
ok(r.s === 403, `el administrador se asigna a sí mismo el rol de mantenedores → ${r.s}: ${msg(r)}`);

const mkUser = async (token, key, roleList, rutN) => {
  const res = await req('POST', '/security/users', { fullName: `Prueba ${key} ${SFX}`, email: `aut-${key}-${SFX.toLowerCase()}@prueba.local`, password: PWD, userType: 'OPERADOR', personRut: rut(rutN), legalEntityIds: [le1.id], roles: roleList }, token);
  return res;
};
r = await mkUser(TA, 'admin2', [], base + 1);
const admin2 = { id: r.b?.id, email: r.b?.email, role: 'EMPLOYEE' };
const v2 = await req('POST', `/security/users/${admin2.id}/identity/verify`, { rut: rut(base + 1), documento: 'CEDULA_IDENTIDAD', evidencia: 'Cédula revisada en persona por el administrador inicial' }, TA);
r = await req('PUT', `/security/users/${admin2.id}/roles`, { roles: ['SYSTEM_ADMIN'] }, TA);
ok(v2.s === 201 && r.s === 200, `el administrador inicial habilita un SEGUNDO administrador (otra persona, verificada contra documento) → ${v2.s}/${r.s} ${msg(v2)} ${msg(r)}`);
const abort = (why) => { console.log(`
PREPARACIÓN FALLIDA: ${why}`); console.log(`Resultado AUT-01: ${pass} OK, ${fail + 1} FALLA`); stop(); process.exit(1); };
if (!admin2.id) abort('no se pudo crear el segundo administrador');
const TA2 = tok(admin2);
r = await req('PUT', `/security/users/${admin2.id}/roles`, { roles: ['SYSTEM_ADMIN', roleCodes.adm] }, TA2);
ok(r.s === 403, `el segundo administrador no puede ampliarse sus propios roles → ${r.s}`);
r = await req('PUT', `/security/roles/${(await one(`select id from "AccessRole" where code = 'SYSTEM_ADMIN'`)).id}/permissions`, { permissions: [...(await all(`select p.code from "AccessRolePermission" rp join "AccessPermission" p on p.id = rp."permissionId" join "AccessRole" r on r.id = rp."roleId" where r.code = 'SYSTEM_ADMIN'`)).map((x) => x.code), 'masterdata.org.view'] }, TA2);
ok(r.s === 403, `ni ampliar los permisos de un rol que él mismo posee (SYSTEM_ADMIN) → ${r.s}: ${msg(r)}`);
r = await req('PUT', `/security/users/${admin2.id}/roles`, { roles: [] }, TA2);
ok(r.s === 403 || r.s === 400, `ni quitarse su propia administración (dejaría el sistema sin control) → ${r.s}: ${msg(r)}`);

const users = {};
for (const [k, roleList, n] of [['mdadm', [roleCodes.adm], 2], ['oper', [roleCodes.ope], 3], ['cons', [roleCodes.con], 4], ['nada', [], 5]]) {
  r = await mkUser(TA2, k, roleList, base + n);
  users[k] = { id: r.b?.id, email: r.b?.email, role: 'EMPLOYEE' };
  ok(r.s === 201, `el segundo administrador crea la cuenta «${k}» con roles [${roleList.join(', ')}] → ${r.s} ${msg(r)}`);
}
r = await req('PUT', `/security/users/${admin.id}/roles`, { roles: [roleCodes.adm] }, TA2);
ok(r.s === 403, `quien fue verificado por el administrador inicial no puede elevarlo (cadena de verificación IDN-01) → ${r.s}`);
if (Object.values(users).some((x) => !x.id)) abort('no se pudieron crear las cuentas de prueba');
const T = Object.fromEntries(Object.entries(users).map(([k, v]) => [k, tok(v)]));

r = await req('POST', '/security/roles', { code: `MD_X_${SFX}`, name: 'No autorizado' }, T.oper);
ok(r.s === 403, `un operador sin security.manage no crea roles → ${r.s}`);
r = await req('PUT', `/security/roles/${roles.ope.id}/permissions`, { permissions: permsAdm }, T.oper);
ok(r.s === 403, `ni se amplía permisos por la API → ${r.s}`);
r = await req('PUT', `/security/users/${users.oper.id}/roles`, { roles: [roleCodes.adm] }, T.mdadm);
ok(r.s === 403, `el administrador de mantenedores no administra Seguridad → ${r.s}`);

// Modificar y revocar: efecto inmediato (los permisos se leen en cada solicitud).
r = await req('POST', '/master-data/pos.GRADE/export', { format: 'csv' }, T.oper);
ok(r.s === 201, `operador exporta su área → ${r.s}`);
r = await req('PUT', `/security/roles/${roles.ope.id}/permissions`, { permissions: permsOpe.filter((p) => p !== 'masterdata.positions.export') }, TA2);
ok(r.s === 200, `revocar masterdata.positions.export del rol operador → ${r.s}`);
r = await req('POST', '/master-data/pos.GRADE/export', { format: 'csv' }, T.oper);
ok(r.s === 403, `la revocación rige de inmediato (sin reiniciar) → ${r.s}`);
r = await req('PUT', `/security/roles/${roles.ope.id}/permissions`, { permissions: permsOpe }, TA2);
r = await req('POST', '/master-data/pos.GRADE/export', { format: 'csv' }, T.oper);
ok(r.s === 201, `reasignado → ${r.s}`);
r = await req('GET', `/security/roles/${roles.ope.id}/audit`, null, TA2);
const roleAudit = Array.isArray(r.b) ? r.b : [];
ok(r.s === 200 && roleAudit.some((a) => a.action === 'ROL_CREADO') && roleAudit.filter((a) => a.action === 'PERMISOS_DE_ROL_MODIFICADOS').length >= 3
  && roleAudit.every((a) => a.performedBy && a.createdAt), `bitácora del rol: alta y ${roleAudit.filter((a) => a.action === 'PERMISOS_DE_ROL_MODIFICADOS').length} cambios de permisos con usuario y fecha`);
const revoke = roleAudit.find((a) => a.action === 'PERMISOS_DE_ROL_MODIFICADOS' && a.detail?.antes?.includes('masterdata.positions.export') && !a.detail?.despues?.includes('masterdata.positions.export'));
ok(!!revoke && revoke.performedBy === admin2.email, `la revocación queda con antes/después y autor (${revoke?.performedBy})`);
const segAud = await all(`select action, "performedBy", "targetEmail" from "SecurityAuditLog" where "createdAt" > now() - interval '1 hour' and ("targetEmail" like $1 or detail->>'rol' like $2)`, `aut-%-${SFX.toLowerCase()}@prueba.local`, `%_${SFX}`);
ok(['USUARIO_CREADO', 'ROLES_ASIGNADOS', 'ROL_CREADO', 'ROL_MODIFICADO', 'PERMISOS_DE_ROL_MODIFICADOS'].every((a) => segAud.some((x) => x.action === a)), `SecurityAuditLog registra alta de usuarios, roles asignados, alta/modificación de roles y permisos (${segAud.length} eventos)`);
const recovery = fs.readFileSync(path.join(api, 'src/security/recovery-cli.ts'), 'utf8');
ok(!/userAccessRole|accessRolePermission|AccessRolePermission|UserAccessRole/.test(recovery), 'la recuperación local NO puede otorgar roles ni permisos (solo clave, desbloqueo, MFA y empresas)');

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
console.log('\n2. Los 57 mantenedores según el perfil (registro de capacidades y acceso a listados)');
const reg = {};
for (const k of ['mdadm', 'oper', 'cons', 'nada']) { r = await req('GET', '/master-data/registry', null, T[k]); reg[k] = r.b?.maintainers ?? []; }
const capsOK = (m, exp) => Object.entries(exp).every(([op, v]) => m.can[op] === v);
ok(reg.mdadm.length === 57 && reg.mdadm.every((m) => capsOK(m, { view: true, create: true, update: true, status: true, delete: true, export: true, import: m.importable })), `administrador autorizado: ${reg.mdadm.length}/57 mantenedores con todas sus operaciones`);
ok(reg.cons.length === 57 && reg.cons.every((m) => capsOK(m, { view: true, create: false, update: false, status: false, delete: false, import: false, export: false })), `consulta: ${reg.cons.length}/57 mantenedores, solo consultar`);
const operCats = new Set(reg.oper.map((m) => m.category));
ok(reg.oper.length === 23 && [...operCats].every((c) => c === 'positions' || c === 'org'), `operador limitado: ${reg.oper.length} mantenedores (Cargos/posiciones/profesiones + Estructura en consulta)`);
ok(reg.oper.filter((m) => m.category === 'positions').every((m) => capsOK(m, { view: true, create: true, update: true, import: m.importable, export: true, delete: false, status: false }))
  && reg.oper.filter((m) => m.category === 'org').every((m) => capsOK(m, { view: true, create: false, update: false, import: false, export: false })), 'operador: crea/modifica/importa/exporta en su área, sin eliminar ni desactivar; Estructura solo consulta');
ok(reg.nada.length === 0, `sin permisos: ${reg.nada.length} mantenedores visibles`);
const MAINT = reg.mdadm;
const listFails = [];
const lists = {};
for (const m of MAINT) {
  const res = await req('GET', m.resource, null, T.cons);
  lists[m.key] = Array.isArray(res.b) ? res.b : Array.isArray(res.b?.items) ? res.b.items : null;
  if (res.s !== 200 || !lists[m.key]) listFails.push(`${m.key}:${res.s}`);
}
ok(!listFails.length, `consulta abre el listado de los 57 mantenedores (${listFails.join(', ') || 'todos 200'})`);
const noneReads = [];
for (const m of MAINT) { const res = await req('GET', m.resource, null, T.nada); if (res.s === 200) noneReads.push(m.key); }
console.log(`  INFO  listados legibles sin permisos (catálogos de selección, solo lectura): ${noneReads.length} (${noneReads.join(', ')})`);

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
console.log('\n3. Seguridad: sin autorización no se crea, edita, elimina, importa ni exporta (API)');
const denied = [];
const writeOps = (m) => [['POST', m.resource, { code: 'ZZ-NO', name: 'No autorizado' }], ['PATCH', `${m.resource}/zz-no-existe`, { name: 'X' }], ['DELETE', `${m.resource}/zz-no-existe`, null],
  ['POST', `/master-data/${m.key}/export`, { format: 'csv' }], ['GET', `/master-data/${m.key}/template`, null], ['POST', `/master-data/${m.key}/import/preview`, { fileBase64: 'AA==', mode: 'CREATE' }],
  ['DELETE', `/master-data/${m.key}/records/zz-no-existe`, null]];
for (const who of ['cons', 'nada']) {
  for (const m of MAINT) for (const [method, p, body] of writeOps(m)) {
    const res = await req(method, p, body, T[who]);
    // DELETE /master-data/:key/records solo aplica a la eliminación genérica; en los demás responde 400 «se elimina con su propio procedimiento» (no ejecuta nada).
    const notApplicable = res.s === 400 && p.includes('/records/') && m.deleteMode !== 'generic';
    if (res.s !== 403 && !notApplicable) denied.push(`${who} ${method} ${p} → ${res.s}`);
  }
}
ok(!denied.length, `consulta y sin permisos: ${MAINT.length * 7 * 2} intentos de escritura/importación/exportación denegados con 403${denied.length ? ' — fallan: ' + denied.slice(0, 8).join(' | ') : ''}`);
const operDenied = [];
for (const m of MAINT.filter((x) => x.category !== 'positions')) for (const [method, p, body] of writeOps(m)) { const res = await req(method, p, body, T.oper); if (res.s !== 403 && !(res.s === 400 && p.includes('/records/') && m.deleteMode !== 'generic')) operDenied.push(`${method} ${p} → ${res.s}`); }
for (const m of MAINT.filter((x) => x.category === 'positions')) {
  for (const [method, p] of [['DELETE', `${m.resource}/zz-no-existe`], ['DELETE', `/master-data/${m.key}/records/zz-no-existe`], ['PATCH', `${m.resource}/zz-no-existe`]]) {
    const res = await req(method, p, method === 'PATCH' ? { status: 'INACTIVE' } : null, T.oper); if (res.s !== 403 && !(res.s === 400 && p.includes('/records/') && m.deleteMode !== 'generic')) operDenied.push(`${method} ${p} → ${res.s}`);
  }
}
ok(!operDenied.length, `operador limitado: denegado fuera de su área y al eliminar/desactivar en ella${operDenied.length ? ' — fallan: ' + operDenied.slice(0, 8).join(' | ') : ''}`);
r = await req('POST', '/api/BANKS', { code: 'ZZ-NO', name: 'x' }, T.oper, { raw: true });
ok(r.s === 403, `ruta alternativa con mayúsculas tampoco concede → ${r.s}`);

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
console.log('\n4. Importación en cada mantenedor habilitado: plantilla → validación con errores → confirmación → informe');
const parse = (b64) => { const buf = Buffer.from(b64, 'base64'); const sheets = []; for (let i = 1; i < 30; i++) { try { sheets.push(readSheet(buf, i)); } catch { break; } } return sheets; };
const importable = MAINT.filter((m) => m.importable);
const tplInfo = {}; const importFails = []; const created = {};
let n = 0;
for (const m of importable) {
  n++;
  const t = await req('GET', `/master-data/${m.key}/template`, null, T.mdadm);
  if (t.s !== 200 || !t.b?.base64) { importFails.push(`${m.key}: plantilla ${t.s}`); continue; }
  const sheets = parse(t.b.base64);
  const header = sheets[0]?.rows?.[0] ?? [];
  const help = sheets.find((s) => s.sheetName === 'Instrucciones')?.rows ?? [];
  const refSheets = Object.fromEntries(sheets.filter((s) => s.sheetName.startsWith('Ref ')).map((s) => [s.sheetName, s.rows.slice(1)]));
  tplInfo[m.key] = { header, help, refSheets };
  const colOf = (h) => /\[([^\]]+)\]/.exec(String(h))?.[1];
  const helpOf = (h) => help.find((row) => row[0] === h) ?? [];
  const valid = header.map((h) => {
    const c = colOf(h); const [, reqd, fmt = ''] = helpOf(h);
    const ref = /hoja «(Ref [^»]+)»/.exec(String(fmt));
    if (c === 'code') return `ZA${SFX}${String(n).padStart(2, '0')}`;
    if (c === 'name') return `Importado AUT ${m.label}`.slice(0, 80);
    if (c === 'legalEntityId') return le1.code;
    if (reqd !== 'Sí' && !(c === 'effectiveFrom' || c === 'validFrom')) return null;
    if (ref) { const sheetName = Object.keys(refSheets).find((k) => k === ref[1].slice(0, 31).replace(/[\\/?*[\]:]/g, ' ')) ?? Object.keys(refSheets).find((k) => k.startsWith(ref[1].slice(0, 25))); const act = (refSheets[sheetName] ?? []).find((x) => x[2] === 'SI'); return act?.[0] ?? null; }
    if (/ACTIVO o INACTIVO/.test(fmt)) return 'ACTIVO';
    if (/SI o NO/.test(fmt)) return 'SI';
    if (/Fecha/.test(fmt)) return '2026-01-01';
    if (/Número/.test(fmt)) return 1;
    if (/^[A-Z_]+(, [A-Z_]+)+$/.test(fmt)) return fmt.split(', ')[0];
    return `ZZ${SFX}`;
  });
  const bad = header.map((h, i) => { const c = colOf(h); const fmt = String(helpOf(h)[2] ?? ''); if (c === 'code') return `ZB${SFX}${String(n).padStart(2, '0')}`; if (c === 'name') return null; if (/hoja «Ref/.test(fmt)) return 'NO-EXISTE-ZZ'; if (/Fecha/.test(fmt)) return '31-31-2026'; return valid[i]; });
  const file = workbook([{ name: 'Datos', rows: [header, valid, bad] }]).toString('base64');
  const pv = await req('POST', `/master-data/${m.key}/import/preview`, { fileBase64: file, mode: 'CREATE' }, T.mdadm);
  const [f1, f2] = pv.b?.filas ?? [];
  if (pv.s !== 201 || !f1 || !f2) { importFails.push(`${m.key}: vista previa ${pv.s} ${msg(pv)}`); continue; }
  if (f1.accion !== 'CREAR' || f1.errores?.length) { importFails.push(`${m.key}: fila válida rechazada: ${f1.errores?.join(' | ')}`); continue; }
  if (f2.accion !== 'ERROR' || !f2.errores?.length) { importFails.push(`${m.key}: fila errónea no detectada`); continue; }
  const post = await req('POST', pv.b.recurso, f1.payload, T.mdadm);
  if (post.s !== 201) { importFails.push(`${m.key}: confirmación → ${post.s} ${msg(post)}`); await req('POST', `/master-data/${m.key}/import/report`, { token: pv.b.token, results: [{ fila: 1, ok: false, accion: 'CREAR', error: msg(post) }] }, T.mdadm); continue; }
  created[m.key] = post.b?.id;
  const rep = await req('POST', `/master-data/${m.key}/import/report`, { token: pv.b.token, results: [{ fila: 1, ok: true, accion: 'CREAR', id: post.b?.id }, { fila: 2, ok: false, accion: 'ERROR', error: f2.errores.join('; ') }] }, T.mdadm);
  if (rep.s !== 201) importFails.push(`${m.key}: informe ${rep.s} ${msg(rep)}`);
}
ok(importable.length >= 40, `${importable.length} mantenedores habilitados para importación`);
ok(!importFails.length, `importación completa (plantilla, validación con errores por fila, confirmación e informe) en ${importable.length - importFails.length}/${importable.length}${importFails.length ? ' — fallan: ' + importFails.join(' || ') : ''}`);
r = await req('GET', '/master-data/pos.GRADE/operations', null, T.mdadm);
ok(r.s === 200 && Array.isArray(r.b) && r.b.some((o) => o.performedBy === users.mdadm.email), `«Bitácora de cargas» registra la importación con su autor → ${r.s}`);
r = await req('POST', '/master-data/pos.GRADE/import/preview', { fileBase64: workbook([{ name: 'D', rows: [['Columna rara [zz]'], ['x']] }]).toString('base64'), mode: 'CREATE' }, T.mdadm);
ok(r.s === 400 && /Código/.test(msg(r)), `archivo sin la columna de código: se rechaza con indicación → ${r.s}: ${msg(r)}`);
r = await req('POST', '/master-data/pos.GRADE/import/preview', { fileBase64: workbook([{ name: 'D', rows: [['Código [code]', 'Columna rara [zz]'], ['ZQ1', 'x']] }]).toString('base64'), mode: 'CREATE' }, T.mdadm);
ok(r.s === 201 && r.b?.columnasNoReconocidas?.length === 1 && r.b?.columnasObligatoriasFaltantes?.length >= 1 && r.b.filas[0].errores.length, `columnas desconocidas y obligatorias faltantes se informan antes de confirmar (${r.b?.columnasNoReconocidas?.join(',')} / faltan ${r.b?.columnasObligatoriasFaltantes?.join(', ')})`);
r = await req('POST', '/master-data/pos.PROFESSIONAL_SPECIALTY/import/preview', { fileBase64: workbook([{ name: 'D', rows: [['Código [code]', 'Denominación [name]', 'Vigencia desde [effectiveFrom]'], ['ZQ2', 'Especialidad sin profesión', '2026-01-01']] }]).toString('base64'), mode: 'CREATE' }, T.mdadm);
ok(r.s === 201 && r.b.filas[0].accion === 'ERROR' && r.b.filas[0].errores.some((e) => /Profesión/.test(e)), `especialidad sin profesión: error en la validación previa, no al confirmar (${r.b?.filas?.[0]?.errores?.join(' | ')})`);
r = await req('POST', '/master-data/pos.GRADE/import/preview', { fileBase64: Buffer.from('no es excel').toString('base64'), mode: 'CREATE' }, T.mdadm);
ok(r.s === 400, `archivo que no es Excel → ${r.s}: ${msg(r)}`);
r = await req('GET', '/master-data/pos.GRADE/template', null, T.oper);
ok(r.s === 200, `operador limitado descarga la plantilla de su área → ${r.s}`);
r = await req('GET', '/master-data/banks/template', null, T.oper);
ok(r.s === 403, `… pero no la de otra área → ${r.s}`);

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
console.log('\n5. Referencias de las plantillas (códigos válidos de los catálogos relacionados)');
// Plantillas vigentes (después de las cargas anteriores), como las descargaría el usuario ahora.
for (const key of Object.keys(tplInfo)) { const t = await req('GET', `/master-data/${key}/template`, null, T.mdadm); const sh = parse(t.b.base64); tplInfo[key] = { header: sh[0].rows[0], help: sh.find((x) => x.sheetName === 'Instrucciones').rows, refSheets: Object.fromEntries(sh.filter((x) => x.sheetName.startsWith('Ref ')).map((x) => [x.sheetName, x.rows.slice(1)])) }; }
const noCode = [];
for (const [key, t] of Object.entries(tplInfo)) for (const row of t.help) if (row[2] === 'Identificador interno') noCode.push(`${key}.${row[0]}`);
ok(!noCode.length, `ninguna columna de referencia exige identificadores internos (todas por código)${noCode.length ? ': ' + noCode.join(', ') : ''}`);
const refCheck = async (key, sheetPrefix, sql, ...p) => {
  const t = tplInfo[key]; const name = Object.keys(t?.refSheets ?? {}).find((s) => s.startsWith(sheetPrefix));
  const codes = (t?.refSheets[name] ?? []).map((x) => String(x[0]));
  const expected = (await all(sql, ...p)).map((x) => String(x.code));
  const same = codes.length === expected.length && expected.every((c) => codes.includes(c));
  ok(!!name && same, `${key}: hoja «${name ?? sheetPrefix + '…'}» con ${codes.length} códigos = catálogo vigente (${expected.length})`);
};
const inScope = `("legalEntityId" is null or "legalEntityId" = $1)`;
await refCheck('cargos', 'Ref Familia', `select code from "PositionCatalogItem" where "catalogType" = 'OCCUPATIONAL_FAMILY' and ${inScope}`, le1.id);
await refCheck('cargos', 'Ref Competencias', `select code from "PositionCatalogItem" where "catalogType" = 'COMPETENCY' and ${inScope}`, le1.id);
await refCheck('cargos', 'Ref Requisitos de formación', `select code from "PositionCatalogItem" where "catalogType" = 'EDUCATION_REQUIREMENT' and ${inScope}`, le1.id);
await refCheck('pos.PROFESSIONAL_SPECIALTY', 'Ref Profesión', `select code from "PositionCatalogItem" where "catalogType" = 'PROFESSION' and ${inScope}`, le1.id);
await refCheck('pos.PROFESSION', 'Ref Empresa', `select code from "LegalEntity" where id = $1`, le1.id);
await refCheck('pos.WORKPLACE', 'Ref Empresa', `select code from "LegalEntity" where id = $1`, le1.id);
await refCheck('aps-health-facilities', 'Ref Comuna', `select code from "Commune"`);
await refCheck('aps-health-facilities', 'Ref Tipo de establecimiento', `select code from "ApsFacilityType"`);
await refCheck('cost-centers', 'Ref Unidad responsable', `select code from "Department" where ${inScope}`, le1.id);
for (const k of ['pos.PROFESSION', 'pos.WORKPLACE', 'aps-health-facilities', 'cargos', 'cost-centers', 'salary-bands']) {
  const t = tplInfo[k];
  console.log(`  INFO  ${k}: columnas ${t?.header?.length} · hojas de referencia: ${Object.entries(t?.refSheets ?? {}).map(([s, rows]) => `${s} (${rows.length})`).join(', ') || 'ninguna (sin referencias)'}`);
}
// Alcance por empresa también en las hojas de referencia: no se ofrecen códigos de empresas ajenas.
const leak = [];
for (const [key, t] of Object.entries(tplInfo)) for (const [s, rows] of Object.entries(t.refSheets)) {
  const codes = rows.map((x) => String(x[0]));
  if (/Empresa/i.test(s) && codes.includes(leD.code)) leak.push(`${key}.${s}`);
}
const ccDemo = await all(`select code from "CostCenter" where "legalEntityId" = $1`, leD.id);
for (const [key, t] of Object.entries(tplInfo)) for (const [s, rows] of Object.entries(t.refSheets)) if (/[Cc]entro de costo/.test(s) && ccDemo.some((c) => rows.some((x) => String(x[0]) === c.code))) leak.push(`${key}.${s}`);
ok(!leak.length, `las hojas de referencia respetan el alcance por empresa del usuario (sin códigos de ${leD.code})${leak.length ? ' — expuestas: ' + leak.join(', ') : ''}`);

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
console.log('\n6. Selectores: un registro nuevo está disponible de inmediato (sin reiniciar)');
r = await req('POST', '/position-catalogs/PROFESSION', { code: `ZP${SFX}`, name: 'Profesión nueva AUT', effectiveFrom: '2026-01-01' }, T.oper);
ok(r.s === 201, `operador crea una profesión → ${r.s}`);
const prof = r.b;
r = await req('GET', '/position-catalogs/PROFESSION', null, T.oper);
ok((r.b ?? []).some((x) => x.id === prof?.id), 'aparece en el selector de Profesión (listado de opciones) de inmediato');
r = await req('GET', '/master-data/pos.PROFESSIONAL_SPECIALTY/template', null, T.oper);
ok(Object.values(Object.fromEntries(parse(r.b.base64).filter((s) => s.sheetName.startsWith('Ref ')).map((s) => [s.sheetName, s.rows]))).some((rows) => rows.some((x) => x[0] === `ZP${SFX}`)), 'y en la hoja de referencia de la plantilla de Especialidades');
r = await req('POST', '/position-catalogs/PROFESSIONAL_SPECIALTY', { code: `ZE${SFX}`, name: 'Especialidad de la nueva profesión', parentId: prof?.id, effectiveFrom: '2026-01-01' }, T.oper);
ok(r.s === 201, `se usa en una especialidad sin reiniciar → ${r.s} ${msg(r)}`);
r = await req('POST', '/position-catalogs/COMPETENCY', { code: `ZC${SFX}`, name: 'Competencia nueva AUT', effectiveFrom: '2026-01-01' }, T.oper);
const comp = r.b;
r = await req('POST', '/cargos', { code: `ZG${SFX}`, name: 'Cargo con competencia nueva', legalEntityId: le1.id, effectiveFrom: '2026-01-01', competencyIds: [comp?.id] }, T.mdadm);
ok(r.s === 201 && r.b?.competencyIds?.includes(comp?.id), `un cargo usa de inmediato la competencia recién creada → ${r.s} ${msg(r)}`);
const cargoNew = r.b;

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
console.log('\n7. Listados y exportación de resultados');
const expFails = [];
for (const m of MAINT) {
  for (const format of ['xlsx', 'csv']) {
    const e = await req('POST', `/master-data/${m.key}/export`, { format }, T.mdadm);
    if (e.s !== 201 || !e.b?.base64) { expFails.push(`${m.key}.${format}:${e.s} ${msg(e)}`); continue; }
    if (format === 'xlsx') { const rows = parse(e.b.base64)[0]?.rows ?? []; if (rows.length - 1 !== e.b.registros) expFails.push(`${m.key}: filas ${rows.length - 1} ≠ ${e.b.registros}`); }
  }
}
ok(!expFails.length, `exportación Excel y CSV de los 57 mantenedores${expFails.length ? ' — fallan: ' + expFails.join(' | ') : ''}`);
const someIds = (lists.communes ?? []).map((x) => x.id).slice(0, 3);
r = await req('POST', '/master-data/communes/export', { format: 'xlsx', ids: someIds }, T.mdadm);
ok(r.s === 201 && someIds.length === 3 && r.b.registros === 3, `exportar solo los resultados filtrados (ids de la búsqueda) → ${r.b?.registros} de ${someIds.length} (total ${lists.communes?.length})`);
r = await req('POST', '/master-data/cost-centers/export', { format: 'csv' }, T.mdadm);
const csv = Buffer.from(r.b?.base64 ?? '', 'base64').toString('utf8');
const ccDemoCodes = (await all(`select code from "CostCenter" where "legalEntityId" = $1`, leD.id)).map((x) => x.code);
ok(r.s === 201 && !ccDemoCodes.some((c) => csv.includes(`${c};`) || csv.includes(`"${c}"`)), 'la exportación respeta el alcance por empresa');

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
console.log('\n8. Auditoría: usuario, fecha, acción, objeto y cambios en cada mantenedor');
const audit = async (id) => [
  ...(await all(`select action, "performedBy" who, "performedAt" at, entity obj, changes ch from "MasterDataHistory" where "entityId" = $1`, id)),
  ...(await all(`select action, "performedBy" who, "performedAt" at, entity obj, jsonb_build_object('before', before, 'after', after, 'reason', reason) ch from mantenedor_auditoria where "entityId" = $1`, id)),
];
const noAudit = [];
for (const [key, id] of Object.entries(created)) {
  const rows = await audit(id);
  if (!rows.some((x) => x.action === 'CREACION' && x.who === users.mdadm.email && x.at && x.obj && x.ch)) noAudit.push(`${key}:alta`);
}
ok(Object.keys(created).length > 0 && !noAudit.length, `alta registrada con usuario, fecha, objeto y datos en ${Object.keys(created).length - noAudit.length}/${Object.keys(created).length} mantenedores${noAudit.length ? ' — sin registro: ' + noAudit.join(', ') : ''}`);
const updFails = [];
for (const [key, id] of Object.entries(created)) {
  const m = MAINT.find((x) => x.key === key);
  if (key === 'cost-centers' || key === 'cargos' || key === 'salary-bands' || key.startsWith('pos.') || ['business-units', 'divisions'].includes(key) || true) {
    const res = await req('PATCH', `${m.resource}/${id}`, { name: `Modificado AUT ${SFX}` }, T.mdadm, { headers: { 'X-Change-Reason': encodeURIComponent('Prueba de auditoría AUT-01') } });
    if (res.s !== 200) { updFails.push(`${key}: PATCH ${res.s} ${msg(res)}`); continue; }
    const rows = await audit(id);
    const upd = rows.find((x) => x.action !== 'CREACION' && x.who === users.mdadm.email && JSON.stringify(x.ch).includes(`Modificado AUT ${SFX}`));
    if (!upd) updFails.push(`${key}: sin registro de la modificación`);
  }
}
ok(!updFails.length, `modificación registrada con valores anteriores y nuevos en ${Object.keys(created).length - updFails.length}/${Object.keys(created).length}${updFails.length ? ' — fallan: ' + updFails.join(' | ') : ''}`);
r = await req('POST', '/api/BANKS', { code: `ZK${SFX}`, name: 'Banco por ruta en mayúsculas' }, T.mdadm, { raw: true });
const bankUpper = r.b?.id;
const bankUpperAudit = bankUpper ? await audit(bankUpper) : [];
ok(r.s !== 201 || bankUpperAudit.some((x) => x.action === 'CREACION'), `alta por una ruta alternativa (/api/BANKS → ${r.s}) también queda auditada (${bankUpperAudit.length} registros)`);
const gradeId = created['pos.GRADE'];
r = await req('DELETE', `/master-data/pos.GRADE/records/${gradeId}`, null, T.mdadm, { headers: { 'X-Change-Reason': encodeURIComponent('Eliminación de prueba AUT-01') } });
const delAudit = await audit(gradeId);
ok(r.s === 200 && delAudit.some((x) => x.action === 'ELIMINACION' && x.who === users.mdadm.email), `eliminación definitiva (sin dependencias) registrada → ${r.s}`);
const bankId = created.banks;
r = await req('DELETE', `/banks/${bankId}`, null, T.mdadm);
ok(r.s === 200 && (await audit(bankId)).some((x) => x.action === 'ELIMINACION'), `eliminación por el endpoint oficial registrada → ${r.s}`);
r = await req('GET', `/master-data-history/Cargo/${cargoNew?.id}`, null, T.cons);
ok(r.s === 200 && Array.isArray(r.b) && r.b.length >= 1, `el perfil de consulta ve el historial de un cargo → ${r.s} (${r.b?.length} eventos)`);

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
const fivexx = statuses.filter((x) => x.s >= 500);
ok(!fivexx.length, `ninguna respuesta 5xx (${statuses.length} solicitudes)${fivexx.length ? ': ' + fivexx.slice(0, 6).map((x) => `${x.method} ${x.p} ${x.s} ${x.m}`).join(' | ') : ''}`);
const mdNow = (await one(`select count(*)::int n from "AccessRolePermission" rp join "AccessPermission" p on p.id = rp."permissionId" join "AccessRole" r on r.id = rp."roleId" where p.module = 'MASTERDATA' and ${TESTROLE}`)).n;
ok(mdNow === 0, `ningún rol preexistente recibió permisos MASTERDATA (${mdNow})`);
console.log(`\nResultado AUT-01: ${pass} OK, ${fail} FALLA`);
if (fail) console.log('Fallas:\n - ' + failures.join('\n - '));
if (fivexx.length) console.log(log.split('\n').filter((l) => /ERROR|Error/.test(l)).slice(-15).join('\n'));
await client.end(); stop();
process.exit(fail ? 1 : 0);
