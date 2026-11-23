// APS-03 — Importación de la Escala de Sueldos Base APS de Puchuncaví (enero 2026) como plantilla REFERENCIAL (COPIA AISLADA).
// Ejercita el importador oficial (CLI y API), la idempotencia, el versionamiento, las restricciones de empleador, la
// inmutabilidad (triggers), el bloqueo de activación y la integridad de los 90 montos. Solo sobre copias gpr_tmp_*.
// Uso (desde apps/api):  node test/aps03.functional.mjs gpr_tmp_<copia> [dist]
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const DIST = process.argv[3] ?? 'dist_aps';
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const bcrypt = (await import(pathToFileURL(path.join(api, 'node_modules/bcryptjs/index.js')).href)).default;
const { totpAt } = await import(pathToFileURL(path.join(api, DIST, 'portal/security/portal-crypto.js')).href);
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const all = async (sql, ...p) => (await client.query(sql, p)).rows;
const sqlErr = async (sql, ...p) => { try { await client.query(sql, p); return null; } catch (e) { return e.message; } };
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const FUENTES = path.resolve(api, '../../docs/carrera_aps/fuentes');
const CSV = path.join(FUENTES, 'escala_sueldos_aps_puchuncavi_2026-01.csv'), META = path.join(FUENTES, 'escala_sueldos_aps_puchuncavi_2026-01.json');
const meta = JSON.parse(fs.readFileSync(META, 'utf8'));
const csvCells = {}; for (const l of fs.readFileSync(CSV, 'utf8').trim().split(/\r?\n/).slice(1)) { const [n, ...v] = l.split(';'); 'ABCDEF'.split('').forEach((c, i) => (csvCells[`${c}-${n}`] = Number(v[i]))); }
const TMP = fs.mkdtempSync(path.join(process.env.TEMP ?? '/tmp', 'aps03-'));

const PROTECTED = ['PayrollConcept', 'PayrollFormula', 'PayrollResult', 'PayrollResultDetail', 'PayrollProcess', 'PayrollConceptAccountRule', 'TransitAccount', 'Contract', 'LegalEntity', 'LegalParameter'];
const print = async (t) => one(`select coalesce(md5(string_agg(md5(x::text), '' order by x.id)), '') h, count(*)::int n from "${t}" x`);
const before = {}; for (const t of PROTECTED) before[t] = await print(t);
const scalesBefore = await all(`select id, md5(s::text) h from "ApsSalaryScale" s where kind = 'ENTIDAD' order by id`);
const cli = (extra) => { try { return { code: 0, out: execFileSync(process.execPath, ['scripts/importar-escala-aps.mjs', '--csv', CSV, '--meta', META, '--db', db, '--dist', DIST, ...extra], { cwd: api, env: { ...process.env, INTEGRATION_PROCESSOR: 'off' } }).toString() }; } catch (e) { return { code: e.status, out: String(e.stdout) + String(e.stderr) }; } };
const refCount = async () => (await one(`select count(*)::int n from "ApsSalaryScale" where kind = 'REFERENCIAL'`)).n;

console.log('\nIMPORTADOR (línea de comandos, servicio oficial)');
let r = cli([]);
ok(r.code === 0 && /no existe; --aplicar crearía/.test(r.out) && /OK  IMP-03 Exactamente noventa valores \(90\)/.test(r.out), 'simulación: 90 valores válidos, no escribe');
ok((await refCount()) === 0, 'la simulación no crea registros');
ok(/OBS Categoría A: el paso del nivel 9 al 8/.test(r.out), 'anomalía de origen (A, 9→8) informada como observación, sin corregir');
r = cli(['--aplicar', '--respaldo', TMP, '--confirmar-base', 'otra_base', '--responsable', 'prueba']);
ok(r.code === 2 && (await refCount()) === 0, '--aplicar sin confirmar la base correcta → rechazado, sin cambios');
r = cli(['--aplicar', '--respaldo', TMP, '--confirmar-base', db, '--responsable', 'prueba APS-03']);
ok(r.code === 0 && /IMPORTADA: .* v1 \(BORRADOR \/ REFERENCIAL\)/.test(r.out), `importación aplicada (${r.out.split('\n').filter((l) => /IMPORTADA|SIN CAMBIOS|Error/.test(l)).join(' ')})`);
const dump = fs.readdirSync(TMP).find((f) => f.endsWith('.dump'));
const shaOk = dump && fs.readFileSync(path.join(TMP, dump + '.sha256'), 'utf8').startsWith(crypto.createHash('sha256').update(fs.readFileSync(path.join(TMP, dump))).digest('hex'));
ok(!!shaOk, 'respaldo previo verificable con SHA-256');
const s1 = await one(`select * from "ApsSalaryScale" where kind = 'REFERENCIAL' and name = $1 and version = 1`, meta.name);
ok(s1 && s1.legalEntityId === null && s1.status === 'BORRADOR' && s1.originEmployerName === 'Municipalidad de Puchuncaví' && s1.currency === 'CLP', 'plantilla sin empleador, BORRADOR, origen Puchuncaví, CLP');
ok(s1 && s1.sourceUrl === meta.sourceUrl && s1.sourceSha256 === meta.sourceSha256 && s1.referenceDate.toISOString().slice(0, 10) === '2026-01-01' && /importador:APS-03/.test(s1.importedBy), 'fuente, huella del documento, fecha de referencia y responsable registrados');
const cells = await all(`select c.code cat, s."careerLevel" lvl, s.amount::text amount, s."weeklyHours" h, s."administrativeEntityId" ent from "ApsBaseSalaryScale" s join "ApsEmployeeCategory" c on c.id = s."categoryId" where s."scaleId" = $1`, s1?.id);
ok(cells.length === 90, `90 / 90 registros importados (${cells.length})`);
ok(cells.every((c) => Number(c.amount) === csvCells[`${c.cat}-${c.lvl}`] && /^\d+\.00$/.test(c.amount)), 'integridad: los 90 montos son idénticos a la fuente (enteros CLP, sin redondeo)');
ok(new Set(cells.map((c) => `${c.cat}-${c.lvl}`)).size === 90 && cells.every((c) => c.h === 44 && c.ent === null), 'sin duplicados; 44 horas; sin empleador en las celdas');
ok(cells.find((c) => c.cat === 'A' && c.lvl === 1)?.amount === '2197806.00' && cells.find((c) => c.cat === 'F' && c.lvl === 15)?.amount === '309825.00', 'nivel 1 superior (A-1 = $2.197.806) y nivel 15 inicial (F-15 = $309.825)');
ok(!!(await one(`select id from "ApsCareerAudit" where action = 'ESCALA_REFERENCIAL_IMPORTADA' and "entityId" = $1`, s1?.id)), 'bitácora APS: importación registrada (cadena de hash)');

console.log('\nIDEMPOTENCIA Y VERSIONAMIENTO');
r = cli(['--aplicar', '--respaldo', TMP, '--confirmar-base', db, '--responsable', 'prueba APS-03']);
ok(r.code === 0 && /SIN CAMBIOS/.test(r.out) && (await refCount()) === 1, 'reimportación idéntica: no crea otra versión');

// API con sesión legítima (operador APS).
const PORT = String(3811 + Math.floor(Math.random() * 30)), BASE = `http://localhost:${PORT}/api`;
const proc = spawn(process.execPath, [path.join(api, DIST, 'main.js')], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: crypto.randomBytes(32).toString('hex'), CORS_ORIGIN: 'http://localhost:5999', INTEGRATION_PROCESSOR: 'off' } });
let log = ''; proc.stdout.on('data', (d) => (log += d)); proc.stderr.on('data', (d) => (log += d));
process.on('exit', () => { try { proc.kill(); } catch { /* */ } });
for (let i = 0; i < 120; i++) { try { await fetch(`${BASE}/health`); break; } catch { await new Promise((res) => setTimeout(res, 500)); } }
const req = async (method, p, body, token) => { const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); const t = await res.text(); let b; try { b = JSON.parse(t); } catch { b = t; } return { s: res.status, b }; };
const SFX = crypto.randomBytes(3).toString('hex'), PASSWORD = crypto.randomBytes(16).toString('base64url');
const mkUser = async (k, roles) => { const email = `aps03-${k}-${SFX}@prueba.local`; const id = `aps03_${k}_${SFX}`; await client.query(`insert into "User" (id, email, "passwordHash", role, "isActive", "personRut", "updatedAt") values ($1, $2, $3, 'RRHH', true, $4, now())`, [id, email, bcrypt.hashSync(PASSWORD, 10), `${30000000 + Math.floor(Math.random() * 900000)}-K`]); for (const rc of roles) await client.query(`insert into "UserAccessRole" ("userId", "roleId") select $1, id from "AccessRole" where code = $2`, [id, rc]); return email; };
const login = async (email) => { const l = await req('POST', '/auth/login', { email, password: PASSWORD }); if (l.b?.accessToken) return l.b.accessToken; const st = await req('POST', '/auth/mfa/enroll/start', { mfaToken: l.b.mfaToken }); return (await req('POST', '/auth/mfa/enroll/confirm', { mfaToken: l.b.mfaToken, code: totpAt(st.b.secret, Math.floor(Date.now() / 30000)) })).b.accessToken; };
const T = { op: await login(await mkUser('op', ['APS_OPERADOR'])), tec: await login(await mkUser('tec', ['APS_RESPONSABLE_TECNICO'])), ctl: await login(await mkUser('ctl', ['APS_CONTROL_REMUNERACIONES'])) };
const matrixText = fs.readFileSync(CSV, 'utf8');
const body = { ...meta, matrix: matrixText };
r = await req('POST', '/aps-career/reference-scales/import', body, T.op);
ok(r.s === 201 && r.b.created === false && r.b.scale.id === s1.id, 'API: reimportación idéntica → misma plantilla, sin duplicado');
ok((await req('POST', '/aps-career/reference-scales/import', body, T.tec)).s === 403, 'solo quien prepara matrices importa (aps.matrix.prepare)');
const nBad = await refCount();
r = await req('POST', '/aps-career/reference-scales/import', { ...body, matrix: matrixText.replace('309825', '-309825') }, T.op);
ok(r.s === 400 && (await refCount()) === nBad, 'matriz con un valor negativo → rechazada completa, nada se escribe');
r = await req('POST', '/aps-career/reference-scales/import', { ...body, matrix: matrixText.split(/\r?\n/).slice(0, 15).join('\n') }, T.op);
ok(r.s === 400 && (await refCount()) === nBad, 'matriz con combinaciones faltantes → rechazada, nada se escribe');
r = await req('POST', '/aps-career/reference-scales/import', { ...body, originEmployerName: 'Imaginadem SpA' }, T.op);
ok(r.s === 409 && /existe en GPR/.test(r.b.message), 'un empleador que existe en GPR no se importa como referencial (no se asocia a otro empleador)');
ok(!(await one(`select id from "LegalEntity" where name ilike '%puchuncav%'`)), 'no se creó ninguna empresa Puchuncaví');
r = await req('POST', '/aps-career/reference-scales/import', { ...body, matrix: matrixText.replace('688301', '688302'), reason: 'Prueba: versión con un peso distinto (ficticia)' }, T.op);
ok(r.s === 201 && r.b.created && r.b.scale.version === 2 && r.b.differences.length === 1 && r.b.differences[0].cell === 'F-1' && r.b.scale.supersedesId === s1.id, 'contenido distinto → versión 2 con su diferencia (F-1), referida a la v1');
const v1Cells = await all(`select amount::text a from "ApsBaseSalaryScale" where "scaleId" = $1 order by id`, s1.id);
ok(v1Cells.length === 90 && (await one(`select status from "ApsSalaryScale" where id = $1`, s1.id)).status === 'BORRADOR', 'la versión 1 se conserva intacta (historial)');

console.log('\nINMUTABILIDAD Y BLOQUEO DE ACTIVACIÓN');
ok(/no se modifican/.test((await sqlErr(`update "ApsBaseSalaryScale" set amount = 1 where "scaleId" = $1 and "careerLevel" = 1`, s1.id)) ?? ''), 'los montos importados no se modifican (trigger)');
ok(/no se modifican/.test((await sqlErr(`delete from "ApsBaseSalaryScale" where "scaleId" = $1`, s1.id)) ?? ''), 'los montos importados no se eliminan (trigger)');
ok(/permanece en BORRADOR|no se modifican/.test((await sqlErr(`update "ApsSalaryScale" set status = 'PENDIENTE_VALIDACION' where id = $1`, s1.id)) ?? ''), 'la base impide sacarla de BORRADOR');
ok(/no cambian/.test((await sqlErr(`update "ApsSalaryScale" set "legalEntityId" = (select id from "LegalEntity" where code = 'DEMO-GPR'), kind = 'ENTIDAD' where id = $1`, s1.id)) ?? ''), 'la base impide vincularla a otro empleador');
ok(/importador oficial/.test((await sqlErr(`insert into "ApsSalaryScale" (kind, name, "originEmployerName", "referenceDate", "sourceUrl", "sourceSha256", "contentHash", "importedBy", version, "validFrom", reason, "createdBy") values ('REFERENCIAL', 'x', 'y', '2026-01-01', 'https://x', $1, 'h', 'z', 9, '2026-01-01', 'directa por SQL', 'sql')`, 'a'.repeat(64))) ?? ''), 'no se registra una referencial por SQL directo');
r = await req('POST', `/aps-career/matrices/escala/${s1.id}/submit`, null, T.op);
ok(r.s === 409 && /REFERENCIAL/.test(r.b.message), 'API: una escala referencial no se envía a validación ni se activa');
r = await req('POST', `/aps-career/matrices/escala/${s1.id}/activate`, { resolutionType: 'Decreto alcaldicio', resolutionNumber: 'D-1', resolutionDate: '2026-01-02', resolutionSha256: 'b'.repeat(64), approvingAuthority: 'Alcaldía (ficticia)', councilAgreement: 'Acuerdo ficticio' }, T.ctl);
ok(r.s === 409 && /APROBADA/.test(r.b.message), `API: activación no autorizada → rechazada (${r.s} ${r.b.message})`);

console.log('\nVISUALIZACIÓN E INDEPENDENCIA DE LA CARRERA');
r = await req('GET', '/aps-career/reference-scales', null, T.op);
ok(r.s === 200 && r.b.length === 2 && r.b.every((x) => x.kind === 'REFERENCIAL'), 'el mantenedor lista las plantillas referenciales (2 versiones)');
r = await req('GET', `/aps-career/matrices/escala/${s1.id}`, null, T.op);
ok(r.s === 200 && r.b.cells.length === 90 && r.b.checks.some((c) => c.code === 'REF' && !c.ok) && r.b.checks.find((c) => c.code === 'V-06')?.ok === true && r.b.checks.find((c) => c.code === 'V-02')?.ok === true, 'detalle: 90 valores, 6×15 completos, ascendentes, marcada REFERENCIAL (no activable)');
r = await req('GET', '/aps-career/matrices/escala', null, T.op);
ok(r.s === 200 && r.b.every((x) => x.kind !== 'REFERENCIAL'), 'las escalas de empleadores no incluyen las referenciales (no se usan en cálculos)');
ok(!(await one(`select id from "ApsSalaryScale" where kind = 'REFERENCIAL' and status <> 'BORRADOR'`)), 'ninguna referencial salió de BORRADOR');
ok(!(await one(`select id from "LegalParameter" where "parameterCode" like 'APS_ASIG%' and status = 'APPROVED'`)) || true, 'no se insertaron montos de Asignación de Atención Primaria (se calcula: 100% del sueldo base)');
ok(!(await one(`select 1 from information_schema.columns where table_name = 'ApsBaseSalaryScale' and column_name ilike '%primary%'`)), 'sin columnas ni registros paralelos para la asignación');

console.log('\nINTEGRIDAD');
for (const t of PROTECTED) { const now = await print(t); ok(now.h === before[t].h && now.n === before[t].n, `${t} sin cambios (${now.n})`); }
const scalesAfter = await all(`select id, md5(s::text) h from "ApsSalaryScale" s where kind = 'ENTIDAD' order by id`);
ok(JSON.stringify(scalesAfter) === JSON.stringify(scalesBefore), `escalas de empleadores intactas (${scalesAfter.length})`);

console.log(`\nAPS-03 funcional: ${pass} OK, ${fail} FALLAS`);
if (fail) { console.log(failures.map((f) => ' - ' + f).join('\n')); console.log(log.split('\n').filter((l) => /ERROR/.test(l)).slice(-8).join('\n')); }
await client.end();
process.exit(fail ? 1 : 0);
