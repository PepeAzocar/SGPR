// DOC-01 + TZ-01 — Prueba funcional HTTP integral sobre una COPIA AISLADA (nunca la base oficial) con las migraciones
// 20270108090000 (zona horaria) y 20270109090000 (objetos documentales, verificación y aprobación) aplicadas.
// Usa datos de prueba aislados (usuarios, roles y un proveedor MOCK de la copia). Levanta la API compilada en un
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
// DOC-02: la aprobación exige firma TOTP; la clave de cifrado del segundo factor es la del ambiente (o una aleatoria de prueba).
const MFA_KEY = env.PORTAL_MFA_KEY || crypto.randomBytes(32).toString('hex'); process.env.PORTAL_MFA_KEY = MFA_KEY;
const pc = await import(pathToFileURL(path.join(api, process.env.DIST || 'dist', 'portal/security/portal-crypto.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];

const proc = spawn(process.execPath, [path.join(process.env.DIST || 'dist', 'main.js')], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, PORTAL_MFA_KEY: MFA_KEY, CORS_ORIGIN: 'http://localhost:5999', INTEGRATION_PROCESSOR: 'off', HONORARIOS_PAGOS_HABILITADOS: 'false',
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
async function profile(k, codes, entities, role = 'EMPLOYEE', extra = {}) {
  const roleId = `doc01_rol_${k}_${SFX}`;
  await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `DOC01_${k.toUpperCase()}_${SFX}`, `Prueba DOC01 ${k}`]);
  for (const c of codes) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, await perm(c)]);
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt", "personRut", "employeeId") values ($1, $2, 'x', $3, true, now(), $4, $5) returning id, email, role`, `doc01_u_${k}_${SFX}`, `doc01-${k}-${SFX.toLowerCase()}@prueba.local`, role, extra.rut ?? null, extra.employeeId ?? null);
  await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  for (const rc of extra.roleCodes ?? []) await client.query(`insert into "UserAccessRole" ("userId", "roleId") select $1, id from "AccessRole" where code = $2`, [user.id, rc]);
  return { t: tok(user), id: user.id, email: user.email };
}

const crypto2 = crypto;
const sha = (b) => crypto2.createHash('sha256').update(b).digest('hex');
const id = async (table, code) => (await one(`select id from "${table}" where code = $1`, code))?.id;
const SG = await id('Position', 'DEMO-POS-SG-001');
const legacyBefore = Number((await one(`select count(*) n from "PositionVersion" where "approvalStatus" = 'NO_SOMETIDA'`)).n);
// Persona de prueba (RUN ficticio de prueba) con dos cuentas: operador y una segunda cuenta revisora.
const RUT = `99${SFX.slice(0, 6).replace(/[^0-9]/g, '1')}`.slice(0, 8) + '-K';
const OP = await profile('op', ['people.view', 'people.manage', 'documents.manage', 'documents.view', 'documents.simulate', 'signature.request', 'signature.view', 'signature.simulate', 'documents.verification'], [LE], 'ADMIN', { rut: RUT });
const SAME = await profile('same', ['people.view'], [LE], 'EMPLOYEE', { rut: RUT, roleCodes: ['POSITION_REVIEWER'] });
const REV = await profile('rev', ['people.view'], [LE], 'EMPLOYEE', { roleCodes: ['POSITION_REVIEWER'] });
const APR = await profile('apr', ['people.view', 'signature.approve', 'signature.view'], [LE], 'EMPLOYEE', { roleCodes: ['POSITION_APPROVER'] });
const BOTH = await profile('both', ['people.view'], [LE], 'EMPLOYEE', { roleCodes: ['POSITION_REVIEWER', 'POSITION_APPROVER'] });
const OUT = await profile('out', ['people.view', 'documents.verification'], [LE1], 'RRHH');

console.log('\n1. Zona horaria: instantes de mecanismos distintos (Prisma y disparador SQL) en orden cronológico');
const tz = await one(`show timezone`);
let r = await call('PATCH', `/positions/${SG}`, OP.t, { description: `Máxima autoridad ejecutiva (prueba DOC-01 ${SFX}).`, reason: 'Prueba DOC-01' });
ok(r.s === 200, `modificación registrada por la API (${r.s} ${r.s !== 200 ? r.msg : ''})`);
// Prisma guarda timestamp sin zona en UTC: se interpreta explícitamente como UTC (el cliente pg lo leería como hora local).
const pv = await one(`select v.version, v."approvalStatus" st, v."performedByIdentity" idn, abs(extract(epoch from (v."performedAt" - (p."updatedAt" at time zone 'UTC')))) * 1000 dms,
  (select abs(extract(epoch from (max(h."performedAt") - (p."updatedAt" at time zone 'UTC')))) * 1000 from "MasterDataHistory" h where h."entityId" = p.id) hms
  from "PositionVersion" v join "Position" p on p.id = v."positionId" where v."positionId" = $1 order by v.version desc limit 1`, SG);
const dms = Number(pv.dms);
ok(dms < 5000, `versión (disparador, TIMESTAMPTZ) y posición (Prisma) a ${dms} ms: mismo instante, sin desfase horario`);
ok(Number(pv.hms) < 5000, `historial de mantenedores (reloj de la base) coherente con Prisma: ${Math.round(Number(pv.hms))} ms`);
ok(String(tz.TimeZone ?? tz.timezone) !== '', `zona de la sesión de prueba: ${tz.TimeZone ?? tz.timezone}`);
const fx = await one(`select gpr_hoy() d, (now() at time zone 'America/Santiago')::date s`);
ok(String(fx.d) === String(fx.s), 'gpr_hoy() = fecha civil de America/Santiago');
const tzr = await one(`select count(*)::int n, count(*) filter (where certeza = 'MEDIA')::int m from tz_rectificacion`);
ok(tzr.n > 0, `rectificación horaria trazable: ${tzr.n} filas registradas (${tzr.m} de certeza media)`);
let blocked = false; try { await client.query(`update tz_rectificacion set certeza = 'ALTA' where id = (select min(id) from tz_rectificacion)`); } catch { blocked = true; }
ok(blocked, 'el registro de rectificación es inmutable');

console.log('\n2. Identidad histórica y aprobación con segregación por persona');
const V = pv.version;
ok(pv.st === 'BORRADOR', `la nueva versión ${V} nace en BORRADOR`);
ok(pv.idn && pv.idn.kind === 'CUENTA_TECNICA' && pv.idn.account === OP.email, 'identidad del registrante conservada (cuenta técnica sin persona vinculada; no se inventa nombre)');
ok(Number((await one(`select count(*) n from "PositionVersion" where "approvalStatus" = 'NO_SOMETIDA'`)).n) === legacyBefore, `versiones históricas siguen «No sometida a aprobación» (${legacyBefore})`);
// DOC-02: enviar y revisar exigen la declaración de responsabilidad; aprobar exige certificación y firma TOTP.
const tr = (u, action, note) => call('POST', `/positions/${SG}/versions/${V}/transition`, u.t, { action, note, ...(action === 'ENVIAR_REVISION' || action === 'REVISAR' ? { declaration: true } : {}) });
const APR_SECRET = pc.newTotpSecret();
await client.query(`insert into portal_credencial ("userId", "mfaSecretEnc", "mfaEnabledAt", "updatedAt") values ($1, $2, now(), now())`, [APR.id, pc.encryptSecret(APR_SECRET)]);
let SIGNED = null;
const approveSign = async (u) => {
  const it = await call('POST', `/positions/${SG}/versions/${V}/signature-intent`, u.t);
  if (it.s !== 201) return it;
  SIGNED = Buffer.from(`%PDF-1.4\n% Ficha oficial de prueba DOC-01\nBT (Codigo de verificacion ${it.b.prospective.verification.code} firma ${it.b.intentId}) Tj ET\n%%EOF\n`, 'latin1');
  const fd = new FormData(); fd.append('file', new Blob([SIGNED], { type: 'application/pdf' }), 'ficha.pdf'); fd.append('intentId', it.b.intentId); fd.append('declaration', 'true'); fd.append('totp', pc.totpAt(APR_SECRET, pc.totpStep()));
  const x = await fetch(`${BASE}/positions/${SG}/versions/${V}/approve-sign`, { method: 'POST', headers: { Authorization: `Bearer ${u.t}` }, body: fd });
  return { s: x.status, b: await x.json().catch(() => null) };
};
ok((await tr(REV, 'REVISAR')).s === 409, 'no se revisa una versión no enviada');
ok((await tr(OP, 'ENVIAR_REVISION')).s === 201, 'el operador envía la versión a revisión');
ok((await tr(OP, 'REVISAR')).s === 403, 'el operador no revisa (sin positions.review explícito, aunque sea ADMIN)');
r = await tr(SAME, 'REVISAR'); ok(r.s === 403 && /misma persona/.test(r.msg), `otra cuenta de la MISMA persona no revisa: ${r.s}`);
ok((await tr(BOTH, 'REVISAR')).s === 409, 'roles incompatibles (revisor + aprobador en una persona): bloqueado');
ok((await tr(REV, 'REVISAR')).s === 201, 'el revisor (otra persona) revisa');
ok((await approveSign(REV)).s === 403, 'el revisor no aprueba (sin positions.approve)');
ok((await tr(APR, 'RECHAZAR', '')).s === 400, 'el rechazo exige observación');
r = await approveSign(APR); ok(r.s === 201 && r.b.versions[0].approvalStatus === 'APROBADA', 'el aprobador (tercera persona) aprueba y firma (DOC-02)');
ok(r.b.officialVersion === V && r.b.versions[0].events.length === 3, 'aprobación vinculada a la versión, con 3 eventos trazables');
blocked = false; try { await client.query(`update "PositionVersion" set snapshot = '{}'::jsonb where "positionId" = $1 and version = $2`, [SG, V]); } catch { blocked = true; }
ok(blocked, 'el contenido aprobado es inmutable (la base rechaza modificar el snapshot)');
blocked = false; try { await client.query(`update "PositionVersion" set "approvalStatus" = 'BORRADOR' where "positionId" = $1 and version = $2`, [SG, V]); } catch { blocked = true; }
ok(blocked, 'una versión aprobada no retrocede de estado');
ok((await call('GET', `/positions/${SG}/approval`, OUT.t)).s === 403, 'usuario de otra empresa no ve la aprobación: 403');

console.log('\n3. Verificación documental y ficha oficial en Gestión Documental');
r = await call('GET', `/positions/${SG}/document?version=${V}`, OP.t);
const CODE = r.b?.verification?.code;
ok(r.s === 200 && /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/.test(CODE ?? ''), `código de verificación asignado: ${CODE}`);
ok((await call('GET', `/positions/${SG}/document?version=${V}`, OP.t)).b.verification.code === CODE, 'el código es estable al volver a emitir la misma versión');
ok(r.b.versionStatus === 'VIGENTE' && r.b.approval.approved && r.b.approval.approvedBy.identity.account === APR.email, 'ficha: vigente, aprobada y con la identidad del aprobador');
ok(Number((await one(`select count(*) n from "PositionVersion" where "positionId" = $1`, SG)).n) === V, 'emitir la ficha no crea versiones');
// DOC-02: la ficha oficial se conserva al firmar; registrarla de nuevo devuelve la existente sin reemplazarla.
const pdf = SIGNED;
const upload = async (buf) => { const fd = new FormData(); fd.append('file', new Blob([buf], { type: 'application/pdf' }), 'ficha.pdf'); const x = await fetch(`${BASE}/positions/${SG}/versions/${V}/official-document`, { method: 'POST', headers: { Authorization: `Bearer ${OP.t}` }, body: fd }); return { s: x.status, b: await x.json().catch(() => null) }; };
r = await upload(Buffer.from('%PDF-1.4 sin codigo', 'latin1')); ok(r.s === 201 && r.b.existing === true, 'otro PDF no reemplaza la ficha oficial conservada al firmar');
r = await upload(pdf); ok(r.s === 201 && r.b.document?.id, `ficha oficial registrada en Gestión Documental al firmar: ${r.b?.document?.number}`);
const GD = r.b?.document?.id;
const gdrow = await one(`select d."employeeId", d."fileId", o."subjectType", o."positionId", o."legalEntityId" = d."legalEntityId" same from gd_documento d join gd_objeto o on o.id = d."subjectId" where d.id = $1`, GD);
ok(gdrow && gdrow.employeeId === null && gdrow.fileId === null && gdrow.subjectType === 'POSICION' && gdrow.positionId === SG && gdrow.same, 'documento institucional: objeto POSICION de la misma empresa, sin expediente de colaborador');
r = await upload(pdf); ok(r.s === 201 && r.b.existing === true, 'volver a registrar no reemplaza el documento oficial');
blocked = false; try { await client.query(`insert into gd_objeto (id, "subjectType", "legalEntityId", "positionId") values ('gdo_test_${SFX}', 'POSICION', $1, $2)`, [LE1, SG]); } catch { blocked = true; }
ok(blocked, 'la base rechaza un objeto documental de una posición con otra empresa');
const colab = await one(`select count(*)::int n, count(*) filter (where o."subjectType" = 'COLABORADOR' and o."employeeId" = d."employeeId")::int ok from gd_documento d join gd_objeto o on o.id = d."subjectId" where d."employeeId" is not null`);
ok(colab.n === colab.ok, `expedientes de colaboradores intactos: ${colab.ok}/${colab.n} documentos con su objeto COLABORADOR`);
r = await call('GET', `/document-verification/${CODE}?file=${sha(pdf)}`, REV.t);
if (r.s !== 200) console.log('   ', r.s, r.msg, log.slice(-1500));
ok(r.s === 200 && r.b.contentIntegrity.intact && r.b.file.matched === true, 'verificación interna: contenido íntegro y archivo emitido reconocido');
ok((await call('GET', `/document-verification/${CODE}?file=${'0'.repeat(64)}`, REV.t)).b?.file?.matched === false, 'un archivo distinto no coincide con ninguna emisión');
ok((await call('GET', `/document-verification/${CODE}`, OUT.t)).s === 404, 'usuario de otra empresa: el código responde como inexistente');
r = await call('GET', `/public/verification/${CODE.toLowerCase()}`);
const pubTxt = JSON.stringify(r.b);
ok(r.s === 200 && r.b.subject.code === 'DEMO-POS-SG-001' && r.b.version === V && r.b.approval.status === 'APROBADA', 'consulta pública: empresa, tipo, posición, versión y aprobación');
ok(!/contentSha256|issuances|budget|72000000|salary|performedBy|registeredByIdentity|internal/i.test(pubTxt), 'consulta pública sin antecedentes confidenciales (presupuesto, remuneraciones, identidades, huellas internas)');

console.log('\n4. Firma electrónica sobre un documento institucional (proveedor MOCK de la copia)');
await client.query(`insert into fe_proveedor (id, "legalEntityId", "providerCode", "signatureMode", environment, status, enabled, "createdBy", "createdAt", "updatedAt") select 'fep_doc01_${SFX}', $1, 'MOCK', 'FES', 'SIMULACION', 'VALIDADO', true, 'prueba DOC-01', now(), now() where not exists (select 1 from fe_proveedor where "legalEntityId" = $1 and environment = 'SIMULACION')`, [LE]);
r = await call('POST', `/document-management/documents/${GD}/simulation-copy`, OP.t);
const COPY = r.b?.id; ok(r.s === 201 && !!COPY, `copia de simulación del documento institucional (${r.s} ${r.s !== 201 ? r.msg : ''})`);
r = await call('POST', '/electronic-signature/requests', OP.t, { documentId: COPY, participants: [{ role: 'REPRESENTANTE_LEGAL', fullName: 'Firmante de prueba DOC-01 (dato de prueba)' }] });
const REQ = r.b?.id; ok(r.s === 201 && r.b.employeeId === null && !!r.b.subjectId, `solicitud de firma sin colaborador, con objeto documental (${r.s} ${r.s !== 201 ? r.msg : ''})`);
ok(r.b?.requestedByIdentity?.account === OP.email, 'identidad histórica del solicitante conservada');
ok((await call('POST', `/electronic-signature/requests/${REQ}/approve`, OP.t, {})).s === 403, 'quien solicita no aprueba la firma');
ok((await call('POST', `/electronic-signature/requests/${REQ}/approve`, APR.t, {})).s === 201, 'aprobación de la solicitud por otra persona');
ok((await call('POST', `/electronic-signature/requests/${REQ}/send`, OP.t, {})).s === 201, 'envío al proveedor MOCK');
const part = (await call('GET', `/electronic-signature/requests/${REQ}`, OP.t)).b.participants[0];
r = await call('POST', `/electronic-signature/requests/${REQ}/simulate`, OP.t, { action: 'FIRMAR', participantId: part.id });
ok(r.s === 201 && r.b.status === 'COMPLETADA', `firma simulada completada (${r.s} ${r.s !== 201 ? r.msg : ''})`);
ok(r.b.simulationNotice === 'Firma simulada para efectos de prueba, sin validez jurídica como firma electrónica', 'la operación declara la leyenda de firma simulada');
r = await call('GET', `/positions/${SG}/document?version=${V}`, OP.t);
ok(r.b.signature.status === 'FIRMA_SIMULADA' && r.b.signature.legend === 'Firma simulada para efectos de prueba, sin validez jurídica como firma electrónica' && r.b.signature.signers.length === 1, 'la ficha informa la firma simulada con su leyenda y firmante');
r = await call('GET', `/public/verification/${CODE}`); ok(r.b.signature.simulated === true && /sin validez jurídica/.test(r.b.signature.legend), 'la verificación pública informa que la firma es simulada');
ok((await one(`select count(*)::int n from gd_version where "documentId" = $1`, GD)).n === 1, 'el documento oficial no cambió (la simulación solo deja comprobante)');

console.log('\n5. Convivencia entre la versión aprobada y una versión nueva en trámite');
r = await call('PATCH', `/positions/${SG}`, OP.t, { description: `Máxima autoridad ejecutiva (versión en trámite ${SFX}).`, reason: 'Prueba DOC-01 en trámite' });
r = await call('GET', `/positions/${SG}/document?version=${V}`, OP.t);
ok(r.b.versionStatus === 'VIGENTE' && /en trámite/.test(r.b.versionStatusLabel) && r.b.officialVersion === V, `la versión ${V} aprobada sigue vigente; la nueva no la sustituye`);
r = await call('GET', `/positions/${SG}/document`, OP.t);
ok(r.b.version.number === V + 1 && r.b.versionStatus === 'EN_TRAMITE' && !r.b.approval.approved, `la versión ${V + 1} se emite como no aprobada`);
ok((await call('POST', `/positions/${SG}/versions/${V}/transition`, OP.t, { action: 'ENVIAR_REVISION' })).s === 409, 'una versión aprobada no se reenvía');
r = await call('GET', `/public/verification/${CODE}`); ok(r.b.versionStatus === 'VIGENTE', 'la versión aprobada continúa verificable');

console.log('\n6. Protección contra enumeración');
let last = 0; for (let i = 0; i < 10; i++) last = (await call('GET', `/public/verification/ABCD-EFGH-JKMN-${String(1000 + i)}`)).s;
ok(last === 429, `tras intentos fallidos repetidos el cliente queda bloqueado: ${last}`);

console.log(`\nResultado: ${pass} OK, ${fail} fallas`); if (fail) console.log(failures.join('\n'));
await client.end(); proc.kill(); process.exit(fail ? 1 : 0);
