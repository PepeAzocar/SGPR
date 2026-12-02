// DOC-02 — Prueba funcional HTTP sobre una COPIA AISLADA (nunca la base oficial) con la migración 20270110090000 aplicada.
// Documento de origen obligatorio, políticas documentales, declaraciones, segregación por RUN, firma electrónica simple
// interna con TOTP, ficha oficial conservada, verificación, rechazos y correcciones, supresión y regularización.
// Uso (desde apps/api):  DIST=dist_doc02 node test/doc02.functional.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const DIST = process.env.DIST || 'dist';
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3521 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const MFA_KEY = env.PORTAL_MFA_KEY || crypto.randomBytes(32).toString('hex');
process.env.PORTAL_MFA_KEY = MFA_KEY;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const pc = await import(pathToFileURL(path.join(api, DIST, 'portal/security/portal-crypto.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const proc = spawn(process.execPath, [path.join(DIST, 'main.js')], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, PORTAL_MFA_KEY: MFA_KEY, CORS_ORIGIN: 'http://localhost:5999', INTEGRATION_PROCESSOR: 'off', HONORARIOS_PAGOS_HABILITADOS: 'false', DOC_VERIFICATION_PUBLIC: 'true',
} });
let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
process.on('exit', () => { try { proc.kill(); } catch { /* */ } });
let up = false;
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); up = true; break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
if (!up) { console.log(log.slice(-3000)); process.exit(1); }

const tok = (x) => jwt.sign({ sub: x.id, email: x.email, role: x.role, amr: ['pwd', 'otp'] }, SECRET, { expiresIn: '1h' });
async function call(method, p, token, body) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let b = null; try { b = JSON.parse(text); } catch { b = null; }
  return { s: r.status, b, msg: JSON.stringify(b?.message ?? text).slice(0, 260), raw: text };
}
async function form(p, token, fields, files = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) fd.append(k, String(v));
  for (const [k, list] of Object.entries(files)) for (const [buf, name] of list) fd.append(k, new Blob([buf], { type: 'application/pdf' }), name);
  const r = await fetch(BASE + p, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
  const text = await r.text(); let b = null; try { b = JSON.parse(text); } catch { b = null; }
  return { s: r.status, b, msg: JSON.stringify(b?.message ?? text).slice(0, 260) };
}
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const SFX = crypto.randomBytes(3).toString('hex').toUpperCase();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const pdf = (s) => Buffer.from(`%PDF-1.4\n% DOC-02 prueba ${SFX}\n${s}\n%%EOF\n`, 'latin1');
const today = new Date().toISOString().slice(0, 10);
const plus = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

const LE = (await one(`select id from "LegalEntity" where code = 'DEMO-GPR'`)).id;
const LE1 = (await one(`select id from "LegalEntity" where code = 'LE-001'`)).id;
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
let n = 0;
async function profile(k, codes, entities, role = 'EMPLOYEE', extra = {}) {
  const roleId = `doc02_rol_${k}_${SFX}`;
  await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `DOC02_${k.toUpperCase()}_${SFX}`, `Prueba DOC02 ${k}`]);
  for (const c of codes) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, await perm(c)]);
  const rut = extra.rut ?? `${String(70000000 + Number.parseInt(SFX, 16) % 9000000 + (++n) * 11).slice(0, 8)}-${n % 10}`;
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt", "personRut") values ($1, $2, 'x', $3, true, now(), $4) returning id, email, role`, `doc02_u_${k}_${SFX}`, `doc02-${k}-${SFX.toLowerCase()}@prueba.local`, role, rut);
  await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  for (const rc of extra.roleCodes ?? []) await client.query(`insert into "UserAccessRole" ("userId", "roleId") select $1, id from "AccessRole" where code = $2`, [user.id, rc]);
  let secret = null;
  if (extra.totp) {
    secret = Array.from(crypto.randomBytes(20), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[b % 32]).join('');
    await client.query(`insert into portal_credencial ("userId", "mfaSecretEnc", "mfaEnabledAt", "updatedAt") values ($1, $2, now(), now())`, [user.id, pc.encryptSecret(secret)]);
  }
  const lastStep = { v: null };
  const code = () => { let s = pc.totpStep(); if (lastStep.v !== null && s <= lastStep.v) s = lastStep.v + 1; lastStep.v = s; return pc.totpAt(secret, s); };
  return { t: tok(user), id: user.id, email: user.email, rut, code };
}
const OPR = await profile('op', ['people.view', 'people.manage', 'documents.manage', 'documents.view', 'documents.config', 'documents.verification'], [LE], 'ADMIN');
const SAME = await profile('same', ['people.view'], [LE], 'EMPLOYEE', { rut: OPR.rut, roleCodes: ['POSITION_REVIEWER'] });
const REV = await profile('rev', ['people.view'], [LE], 'EMPLOYEE', { roleCodes: ['POSITION_REVIEWER'] });
const APR = await profile('apr', ['people.view'], [LE], 'EMPLOYEE', { roleCodes: ['POSITION_APPROVER'], totp: true });
const APR2 = await profile('apr2', ['people.view'], [LE], 'EMPLOYEE', { roleCodes: ['POSITION_APPROVER'], totp: true });
const NOTOTP = await profile('apr3', ['people.view'], [LE], 'EMPLOYEE', { roleCodes: ['POSITION_APPROVER'] });
// Usuario de otra empresa (no ADMIN legado: el ADMIN legado no tiene restricción por empresa, excepción documentada MNT-01).
const OUT = await profile('out', ['people.view', 'people.manage'], [LE1], 'RRHH');
const ref = await one(`select p."departmentId", p."cargoId" from "Position" p join "Cargo" c on c.id = p."cargoId" join "Department" d on d.id = p."departmentId" where p."legalEntityId" = $1 and p.status = 'ACTIVE' and c.status = 'ACTIVE' and d.status = 'ACTIVE' and p."classificationOverrideReason" is null order by p.code limit 1`, LE);
const unit = ref.departmentId, cargo = ref.cargoId;
const cg = await one(`select "occupationalFamilyId" f, "responsibilityLevelId" l from "Cargo" where id = $1`, cargo);
const uploadOrigin = (u, f, extra = []) => form('/position-documents/origin-documents', u.t, {
  legalEntityId: LE, tipoDocumento: 'RESOLUCION', fechaEmision: today, fechaAutorizacion: today, fechaEfectiva: today, autoridadNombre: 'Autoridad de Prueba', autoridadCargo: 'Gerente General',
  modalidadFirmaOrigen: 'MANUSCRITA_DIGITALIZADA', contenidoSuficiente: 'true', ...f, numeroDocumento: f.numeroDocumento ?? `R-${SFX}-${++n}`,
}, { principal: [[f.__buf ?? pdf(`resolucion ${n} ${Math.random()}`), 'resolucion.pdf']], ...(extra.length ? { complementarios: extra.map((b, i) => [b, `comp${i}.pdf`]) } : {}) });

console.log('\n1. Formulario FDSPO: correspondencia exacta con los campos reales del mantenedor');
const dtoSrc = fs.readFileSync(path.join(api, 'src/positions/dto/create-position.dto.ts'), 'utf8').split('export class CreatePositionDto')[1];
const dtoKeys = [...dtoSrc.matchAll(/^\s*(?:@[^\n]*\s)*([a-zA-Z]+)\??!?:/gm)].map((m) => m[1]);
const formSrc = fs.readFileSync(path.join(api, '../web/src/lib/positionFormPdf.ts'), 'utf8');
const fKeys = [...formSrc.matchAll(/dtoKey: '([a-zA-Z.]+)'/g)].map((m) => m[1]);
const excluded = [...formSrc.split('FDSPO_EXCLUDED')[1].split('};')[0].matchAll(/^\s*'?([a-zA-Z.]+)'?:/gm)].map((m) => m[1]);
const REQ = ['formacion', 'titulo', 'especialidad', 'experienciaMinimaMeses', 'habilitaciones', 'competencias', 'certificaciones', 'otros'];
ok(fKeys.length >= 30 && fKeys.every((k) => (k.startsWith('requirements.') ? REQ.includes(k.split('.')[1]) : dtoKeys.includes(k))), `cada campo del FDSPO (${fKeys.length}) existe en el mantenedor de posiciones (no se inventan campos)`);
const uncovered = dtoKeys.filter((k) => k !== 'requirements' && !fKeys.includes(k) && !excluded.includes(k));
const reqUncovered = REQ.filter((k) => !fKeys.includes(`requirements.${k}`) && !excluded.includes(`requirements.${k}`));
ok(!uncovered.length && !reqUncovered.length, `todo campo del mantenedor está en el FDSPO o excluido con motivo (técnico/derivado)${uncovered.length || reqUncovered.length ? `: faltan ${[...uncovered, ...reqUncovered].join(', ')}` : ''}`);

console.log('\n2. Políticas documentales (mínimos no reducibles)');
let r = await call('GET', `/position-documents/policies?legalEntityId=${LE}`, OPR.t);
ok(r.s === 200 && r.b.length === 4 && r.b.every((p) => p.efectiva?.documentoObligatorio), 'política base por movimiento con documento de origen obligatorio');
r = await call('PUT', `/position-documents/policies/${LE}/CREACION`, OPR.t, { tiposAceptados: ['RESOLUCION', 'FDSPO'], rolesCompetentes: ['Gerente General', 'Directorio'], firmasRequeridas: 1 });
ok(r.s === 200, `la empresa configura tipos aceptados y autoridades competentes para la creación (${r.s} ${r.s !== 200 ? r.msg : ''})`);
ok((await call('PUT', `/position-documents/policies/${LE}/CREACION`, OPR.t, { tiposAceptados: [], firmasRequeridas: 1 })).s === 400, 'no admite una política sin documentos habilitantes');
ok((await call('PUT', `/position-documents/policies/${LE}/CREACION`, REV.t, { tiposAceptados: ['ACTA'] })).s === 403, 'configurar la política exige documents.config');
let blocked = false; try { await client.query(`update doc_politica set "documentoObligatorio" = false where id = 'dpol_base_pos_creacion'`); } catch { blocked = true; }
ok(blocked, 'la base rechaza reducir el requisito obligatorio del documento de origen');
blocked = false; try { await client.query(`delete from doc_politica where id = 'dpol_base_pos_creacion'`); } catch { blocked = true; }
ok(blocked, 'las políticas no se eliminan (historial trazable)');

console.log('\n3. Documento de origen: obligatoriedad, integridad y aislamiento');
const base = { code: `DOC02-${SFX}`, title: `Posición de prueba DOC-02 ${SFX}`, description: 'Prueba DOC-02', departmentId: unit, cargoId: cargo, effectiveFrom: today, status: 'ACTIVE', reason: 'Prueba DOC-02',
  ...(cg.f ? { occupationalFamilyId: cg.f } : {}), ...(cg.l ? { responsibilityLevelId: cg.l } : {}) };
r = await call('POST', '/positions', OPR.t, base);
ok(r.s === 400 && /origen/i.test(r.msg), 'crear una posición sin documento de origen: 400');
r = await uploadOrigin(OPR, { movimiento: 'CREACION', tipoDocumento: 'ACTA' });
ok(r.s === 400 && /no está aceptado/.test(r.msg), 'tipo de documento no aceptado por la política de la empresa: 400');
r = await uploadOrigin(OPR, { movimiento: 'CREACION', autoridadCargo: 'Jefe de bodega' });
ok(r.s === 400 && /autoridades competentes/.test(r.msg), 'autoridad que no es competente según la política: 400');
r = await uploadOrigin(OPR, { movimiento: 'CREACION', contenidoSuficiente: 'false' });
ok(r.s === 400 && /complementaria/.test(r.msg), 'documento insuficiente sin complementarios: 400');
r = await uploadOrigin(OPR, { movimiento: 'CREACION', modalidadFirmaOrigen: 'ELECTRONICA_AVANZADA' });
ok(r.s === 400 && /firma electrónica embebida/.test(r.msg), 'declarar firma avanzada sin firma embebida en el archivo: 400 (un escaneo no es firma electrónica)');
r = await uploadOrigin(OPR, { movimiento: 'CREACION', fechaAutorizacion: plus(3) });
ok(r.s === 400 && /futura/.test(r.msg), 'documento aún no autorizado (fecha futura): 400');
r = await uploadOrigin(OUT, { movimiento: 'CREACION' });
ok(r.s === 403, 'usuario de otra empresa no incorpora documentos de esta empresa: 403');
const NUM = `RES-${SFX}-001`;
r = await uploadOrigin(OPR, { movimiento: 'CREACION', numeroDocumento: NUM, contenidoSuficiente: 'false' }, [pdf('FDSPO complementario firmado')]);
ok(r.s === 201 && r.b.numero && r.b.complementarios.length === 1 && r.b.estadoVerificacionFirma === 'NO_APLICA_MANUSCRITA', `documento de origen registrado ${r.b?.numero} con su complementario y firma manuscrita digitalizada (no verificable electrónicamente)`);
const O1 = r.b;
const gd1 = await one(`select d."legalEntityId", d."sourceType", v.sha256, v."createdBy" from gd_documento d join gd_version v on v."documentId" = d.id where d.id = $1`, O1.gdDocumentId);
ok(gd1 && gd1.sha256 === O1.sha256 && gd1.legalEntityId === LE && gd1.sourceType === 'ORIGEN_POSICION' && gd1.createdBy === OPR.email, 'archivo en Gestión Documental con SHA-256, empresa y usuario responsable');
r = await uploadOrigin(OPR, { movimiento: 'CREACION', numeroDocumento: NUM });
ok(r.s === 409 && /no se sustituye/.test(r.msg), 'mismo número de documento con otro contenido: 409 (prevención de sustitución documental)');
ok((await call('GET', `/position-documents/origin-documents/${O1.id}`, OUT.t)).s === 403, 'documento de origen inaccesible desde otra empresa: 403');
blocked = false; try { await client.query(`update doc_origen set sha256 = repeat('0', 64) where id = $1`, [O1.id]); } catch { blocked = true; }
ok(blocked, 'el documento de origen es inmutable en la base');
r = await call('POST', '/positions', OPR.t, { ...base, effectiveFrom: plus(1), originDocumentId: O1.id });
ok(r.s === 400 && /no coincide/.test(r.msg), 'fecha efectiva distinta de la autorizada: 400');
r = await call('POST', '/positions', OPR.t, { ...base, originDocumentId: O1.id });
ok(r.s === 201 && r.b.originDocument?.linked, `creación con documento de origen: 201 y vinculada (${r.s} ${r.s !== 201 ? r.msg : ''})`);
const P = r.b.id;
let v = await one(`select v.id, v.version, v."approvalStatus" st, l."origenId" from "PositionVersion" v left join doc_origen_vinculo l on l."versionId" = v.id where v."positionId" = $1 order by version desc limit 1`, P);
ok(v.st === 'BORRADOR' && v.origenId === O1.id, 'la versión 1 nace en BORRADOR vinculada a su documento de origen');
ok((await one(`select "positionId" from doc_origen where id = $1`, O1.id)).positionId === P, 'el documento queda asociado a la posición creada');

console.log('\n4. Flujo: declaración del operador, revisión, aprobación y firma (TOTP)');
const tr = (pid, ver, u, action, extra = {}) => call('POST', `/positions/${pid}/versions/${ver}/transition`, u.t, { action, ...extra });
r = await tr(P, 1, OPR, 'ENVIAR_REVISION');
ok(r.s === 400 && /declaración/.test(r.msg), 'enviar a revisión sin la declaración de concordancia: 400');
blocked = false; try { await client.query(`update "PositionVersion" set "approvalStatus" = 'PENDIENTE_REVISION' where id = $1`, [v.id]); } catch (e) { blocked = /declaración/.test(e.message); }
ok(blocked, 'la base impide enviar a revisión sin declaración del operador (aunque se intente por fuera de la API)');
r = await tr(P, 1, OPR, 'ENVIAR_REVISION', { declaration: true }); if (r.s !== 201) console.log('    ', r.s, r.msg);
ok(r.s === 201 && r.b.versions[0].approvalStatus === 'PENDIENTE_REVISION', 'el operador declara la concordancia y envía expresamente a revisión');
ok((await call('PATCH', `/positions/${P}`, OPR.t, { description: 'cambio concurrente', originDocumentId: O1.id })).s === 409, 'no se registra otra versión mientras la actual está en revisión');
r = await tr(P, 1, SAME, 'REVISAR', { declaration: true });
ok(r.s === 403 && /misma persona/.test(r.msg), 'otra cuenta con el MISMO RUN que el operador no revisa: 403');
ok((await tr(P, 1, REV, 'REVISAR')).s === 400, 'revisar sin la declaración de verificación: 400');
ok((await tr(P, 1, REV, 'REVISAR', { declaration: true })).s === 201, 'el revisor verifica contra el documento y acepta');
r = await tr(P, 1, APR, 'APROBAR');
ok(r.s === 409 && /firma/.test(r.msg), 'aprobar sin firma (transición directa por API): 409');
blocked = false; try { await client.query(`update "PositionVersion" set "approvalStatus" = 'APROBADA' where id = $1`, [v.id]); } catch (e) { blocked = /firma/.test(e.message); }
ok(blocked, 'la base impide aprobar sin certificación, firma ni ficha oficial conservada');
ok((await call('POST', `/positions/${P}/versions/1/signature-intent`, REV.t)).s === 403, 'el revisor no inicia la firma de aprobación');
r = await call('POST', `/positions/${P}/versions/1/signature-intent`, NOTOTP.t);
ok(r.s === 403 && /TOTP/.test(r.msg), 'aprobador sin verificación en dos pasos: no puede firmar');
r = await call('POST', `/positions/${P}/versions/1/signature-intent`, APR.t);
ok(r.s === 201 && r.b.final && r.b.prospective?.approval.approved && /no constituye firma electrónica avanzada/i.test(r.b.modality), 'intención de firma con la ficha prospectiva; modalidad FES con TOTP, no avanzada');
const I1 = r.b; const CODE = I1.prospective.verification.code;
const sign = (pid, ver, u, intentId, body, file) => form(`/positions/${pid}/versions/${ver}/approve-sign`, u.t, { intentId, declaration: 'true', ...body }, { file: [[file, 'ficha.pdf']] });
const fichaPdf = (code, intent) => pdf(`Ficha oficial ${code} firma ${intent}`);
r = await sign(P, 1, APR, I1.intentId, { totp: '000000' }, fichaPdf(CODE, I1.intentId));
ok(r.s === 400 && /TOTP/.test(r.msg), 'código TOTP incorrecto: 400');
ok((await one(`select "approvalStatus" st from "PositionVersion" where id = $1`, v.id)).st === 'PENDIENTE_APROBACION', 'si la firma falla, la versión permanece pendiente de aprobación');
r = await sign(P, 1, APR, I1.intentId, { totp: '111111' }, pdf(`otra ficha ${CODE}`));
ok(r.s === 400 && /no corresponde/.test(r.msg), 'PDF que no corresponde a la firma (sin el identificador de la intención): 400');
r = await form(`/positions/${P}/versions/1/approve-sign`, APR.t, { intentId: I1.intentId, totp: '111111' }, { file: [[fichaPdf(CODE, I1.intentId), 'f.pdf']] });
ok(r.s === 400 && /certificación/.test(r.msg), 'sin la certificación expresa del aprobador: 400');
const FICHA1 = fichaPdf(CODE, I1.intentId);
r = await sign(P, 1, APR, I1.intentId, { totp: APR.code() }, FICHA1);
ok(r.s === 201 && r.b.final && r.b.versions[0].approvalStatus === 'APROBADA', `aprobada y firmada (${r.s} ${r.s !== 201 ? r.msg : ''})`);
const fs1 = await one(`select f.*, (select count(*)::int from doc_declaracion d where d."versionId" = f."versionId") decl from doc_firma_interna f where f."versionId" = $1`, v.id);
ok(fs1 && fs1.modalidad === 'FES_TOTP' && fs1.documentoSha256 === sha(FICHA1) && fs1.origenId === O1.id && fs1.decl === 3 && fs1.firmanteRun === APR.rut, 'evidencia de firma: modalidad, huella del PDF, documento de origen, RUN del firmante y 3 declaraciones');
r = await sign(P, 1, APR, I1.intentId, { totp: '111111' }, FICHA1);
ok(r.s === 409, 'la intención de firma no se reutiliza');
blocked = false; try { await client.query(`insert into doc_firma_interna select 'dfs_dup_${SFX}', "objetoTipo", "versionId", "legalEntityId", rol, modalidad, firmante, "firmanteUserId", "firmanteRun", "firmanteIdentity", "intencionId" || 'x', "totpPaso", "declaracionId", "contenidoSha256", "documentoSha256", "origenId", "origenSha256", "gdDocumentId", "gdVersionId", "evidenciaSha256", "firmadoEn" from doc_firma_interna where "versionId" = $1`, [v.id]); } catch (e) { blocked = /totp_unico|foreign key|intencion/i.test(e.message); }
ok(blocked, 'un mismo paso TOTP no autoriza dos firmas (restricción única en la base)');

console.log('\n5. Ficha oficial conservada, verificación y vigencia');
const dl = await fetch(`${BASE}/positions/${P}/versions/1/official-pdf`, { headers: { Authorization: `Bearer ${OPR.t}` } });
const dlBuf = Buffer.from(await dl.arrayBuffer());
ok(dl.status === 200 && sha(dlBuf) === sha(FICHA1), 'la descarga entrega el PDF firmado conservado, idéntico byte a byte (no se regenera)');
const dl2 = Buffer.from(await (await fetch(`${BASE}/positions/${P}/versions/1/official-pdf`, { headers: { Authorization: `Bearer ${OPR.t}` } })).arrayBuffer());
ok(sha(dl2) === sha(dlBuf), 'descargas posteriores recuperan el mismo original');
ok((await fetch(`${BASE}/positions/${P}/versions/1/official-pdf`, { headers: { Authorization: `Bearer ${OUT.t}` } })).status === 403, 'ficha oficial inaccesible desde otra empresa');
r = await call('GET', `/positions/${P}/document?version=1`, OPR.t);
ok(r.s === 200 && r.b.verification.code === CODE && r.b.origin?.numero === O1.numero && r.b.signature.status === 'FIRMADO_FES' && r.b.officialDocument, 'la ficha conserva el código de verificación, el documento de origen y la firma FES');
r = await call('GET', `/public/verification/${CODE}`);
if (r.s === 200) {
  ok(/FES|electrónica simple/i.test(JSON.stringify(r.b)) && !/autoridad|Autoridad de Prueba|internal|origen/.test(r.raw), 'verificación pública: estado y firma sin exponer documentos de origen ni datos internos');
  r = await call('GET', `/public/verification/${CODE}?file=${sha(FICHA1)}`);
  ok(r.s === 200 && /true/.test(JSON.stringify(r.b)), 'verificación pública de la huella del PDF oficial');
} else ok(r.s === 404, `verificación pública deshabilitada en este ambiente (${r.s})`);
blocked = false; try { await client.query(`update "PositionVersion" set "approvalStatus" = 'RECHAZADA' where id = $1`, [v.id]); } catch { blocked = true; }
ok(blocked, 'una versión aprobada y firmada es inmutable');

console.log('\n6. Rechazos y correcciones mediante nuevas versiones');
r = await call('PATCH', `/positions/${P}`, OPR.t, { description: 'Modificación sin nuevo documento', originDocumentId: O1.id });
ok(r.s === 400 && /creación/.test(r.msg), 'un documento de creación no respalda una modificación: 400');
r = await uploadOrigin(OPR, { movimiento: 'MODIFICACION', positionId: P, legalEntityId: undefined });
const O2 = r.b; ok(r.s === 201 && O2.positionId === P, 'documento de origen de modificación para la posición');
r = await call('PATCH', `/positions/${P}`, OPR.t, { description: 'Descripción con error de registro', originDocumentId: O2.id });
ok(r.s === 200 && r.b.originDocument.linked, 'modificación registrada (versión 2) con su documento');
await tr(P, 2, OPR, 'ENVIAR_REVISION', { declaration: true });
r = await tr(P, 2, REV, 'RECHAZAR', { note: 'La descripción no coincide con la resolución' });
ok(r.s === 400 && /error de registro/.test(r.msg), 'el rechazo exige indicar el tipo de error');
r = await tr(P, 2, REV, 'RECHAZAR', { note: 'La descripción no coincide con la resolución', rejectionKind: 'ERROR_REGISTRO' });
ok(r.s === 201 && r.b.versions[0].approvalStatus === 'RECHAZADA', 'el revisor rechaza por error de registro');
ok((await tr(P, 2, OPR, 'ENVIAR_REVISION', { declaration: true })).s === 409, 'una versión rechazada no se reactiva');
r = await call('PATCH', `/positions/${P}`, OPR.t, { description: 'Descripción corregida según la resolución', originDocumentId: O2.id });
ok(r.s === 200, 'error de registro: nueva versión 3 con el MISMO documento de origen');
ok((await one(`select l.tipo from doc_origen_vinculo l join "PositionVersion" v on v.id = l."versionId" where v."positionId" = $1 and v.version = 3`, P)).tipo === 'CORRECCION', 'vínculo identificado como corrección del registro');
await tr(P, 3, OPR, 'ENVIAR_REVISION', { declaration: true }); await tr(P, 3, REV, 'REVISAR', { declaration: true });
r = await tr(P, 3, APR, 'RECHAZAR', { note: 'La autoridad definió mal la dependencia', rejectionKind: 'ERROR_DEFINICION' });
ok(r.s === 201, 'el aprobador rechaza por error de definición organizacional');
ok((await one(`select estado from doc_origen where id = $1`, O2.id)).estado === 'OBSERVADO_DEFINICION', 'el documento queda observado: no respalda nuevas versiones');
r = await call('PATCH', `/positions/${P}`, OPR.t, { description: 'Otro intento', originDocumentId: O2.id });
ok(r.s === 409 && /nuevo documento/.test(r.msg), 'error de definición: exige un nuevo documento autorizado');

console.log('\n7. Política con dos firmas de aprobación y segregación entre firmantes');
await call('PUT', `/position-documents/policies/${LE}/MODIFICACION`, OPR.t, { tiposAceptados: ['RESOLUCION', 'FDSPO', 'ACTA'], firmasRequeridas: 2 });
const O3 = (await uploadOrigin(OPR, { movimiento: 'MODIFICACION', positionId: P, legalEntityId: undefined })).b;
r = await call('PATCH', `/positions/${P}`, OPR.t, { description: 'Descripción definitiva autorizada', originDocumentId: O3.id });
ok(r.s === 200, 'versión 4 registrada con un nuevo documento autorizado');
await tr(P, 4, OPR, 'ENVIAR_REVISION', { declaration: true }); await tr(P, 4, REV, 'REVISAR', { declaration: true });
const code4 = (await call('GET', `/positions/${P}/document?version=4`, OPR.t)).b.verification.code;
let it = (await call('POST', `/positions/${P}/versions/4/signature-intent`, APR.t)).b;
ok(it && it.final === false && it.requiredSignatures === 2, 'primera firma de dos: no es la final');
r = await sign(P, 4, APR, it.intentId, { totp: APR.code() }, pdf(`ficha ${code4} ${it.intentId}`));
ok(r.s === 201 && r.b.final === false && r.b.versions[0].approvalStatus === 'PENDIENTE_APROBACION', 'firma parcial: la versión sigue pendiente');
r = await call('POST', `/positions/${P}/versions/4/signature-intent`, APR.t);
ok(r.s === 403 && /ya firmó/.test(r.msg), 'la misma persona no firma dos veces');
it = (await call('POST', `/positions/${P}/versions/4/signature-intent`, APR2.t)).b;
r = await sign(P, 4, APR2, it.intentId, { totp: APR2.code() }, pdf(`ficha ${code4} ${it.intentId}`));
ok(r.s === 201 && r.b.final && r.b.versions[0].approvalStatus === 'APROBADA', 'segunda firma (otra persona): aprobada');
ok(Number((await one(`select count(*) n from doc_firma_interna f join "PositionVersion" v on v.id = f."versionId" where v."positionId" = $1 and v.version = 4`, P)).n) === 2, 'dos firmas de aprobación registradas');
await call('PUT', `/position-documents/policies/${LE}/MODIFICACION`, OPR.t, { tiposAceptados: ['RESOLUCION', 'FDSPO', 'ACTA'], firmasRequeridas: 1 });

console.log('\n8. Supresión con validación de dependencias');
const Oc = (await uploadOrigin(OPR, { movimiento: 'CREACION' })).b;
r = await call('POST', '/positions', OPR.t, { ...base, code: `DOC02C-${SFX}`, title: 'Subordinada DOC-02', parentPositionId: P, originDocumentId: Oc.id });
ok(r.s === 201, 'posición subordinada creada con su documento');
r = await call('GET', `/positions/${P}/suppression-check?on=${today}`, OPR.t);
ok(r.s === 200 && !r.b.canSuppress && r.b.blockers.some((b) => /subordinada/.test(b)), 'la verificación de supresión identifica la posición subordinada');
const Os = (await uploadOrigin(OPR, { movimiento: 'SUPRESION', positionId: P, legalEntityId: undefined })).b;
r = await call('PATCH', `/positions/${P}`, OPR.t, { status: 'INACTIVE', effectiveTo: today, originDocumentId: Os.id }); if (r.s !== 409) console.log('    ', r.s, r.msg);
ok(r.s === 409 && /subordinada/.test(r.msg), 'la supresión no procede con dependencias vigentes');
ok(Number((await one(`select count(*) n from "PositionVersion" where "positionId" = $1`, P)).n) === 4, 'no se eliminan ni alteran versiones históricas');

console.log('\n9. Regularización documental de posiciones existentes');
const SG = (await one(`select id from "Position" where code = 'DEMO-POS-SG-001'`))?.id;
if (SG) {
  const sv = await one(`select version, "approvalStatus" st from "PositionVersion" where "positionId" = $1 order by version desc limit 1`, SG);
  r = await call('GET', `/position-documents/regularization?legalEntityId=${LE}`, OPR.t);
  ok(r.s === 200 && r.b.some((x) => x.id === SG), `SG-001 v${sv.version} («${sv.st}») figura pendiente de regularización`);
  ok((await tr(SG, sv.version, OPR, 'ENVIAR_REVISION', { declaration: true })).s === 409, 'sin regularizar no puede enviarse a revisión');
  const Or = (await uploadOrigin(OPR, { movimiento: 'REGULARIZACION', positionId: SG, legalEntityId: undefined, fechaEfectiva: '2026-01-01' })).b;
  r = await call('POST', `/positions/${SG}/versions/${sv.version}/origin`, OPR.t, { originDocumentId: Or.id });
  ok(r.s === 201 && r.b.tipo === 'REGULARIZACION', 'regularización controlada: documento vinculado a la versión existente');
  const after = await one(`select snapshot, "approvalStatus" st, "effectiveDate" from "PositionVersion" where "positionId" = $1 and version = $2`, SG, sv.version);
  ok(after.st === sv.st, 'la regularización no modifica retroactivamente los antecedentes de la versión');
  ok(!(await call('GET', `/position-documents/regularization?legalEntityId=${LE}`, OPR.t)).b.some((x) => x.id === SG), 'deja de figurar como pendiente');
  ok((await call('POST', `/positions/${SG}/versions/${sv.version}/origin`, OPR.t, { originDocumentId: Or.id })).s === 409, 'el respaldo vinculado no se sustituye');
  ok((await tr(SG, sv.version, OPR, 'ENVIAR_REVISION', { declaration: true })).s === 201, 'la versión regularizada sigue el flujo normal (revisión, aprobación y firma)');
} else ok(true, 'copia sin DEMO-POS-SG-001: regularización no aplicable');

console.log(`\nResultado DOC-02: ${pass} OK, ${fail} fallas`);
if (fail) console.log('Fallas:\n - ' + failures.join('\n - '));
await client.end(); proc.kill(); process.exit(fail ? 1 : 0);
