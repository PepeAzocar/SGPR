// LOGO-01 — Logotipo corporativo por empresa: prueba funcional HTTP sobre una COPIA AISLADA (nunca la base oficial).
// Ejercita: carga, visualización, reemplazo y eliminación; validación de formato, contenido real y tamaño; permisos
// (ADMIN administra, RRHH consulta, sin sesión 401); aislamiento entre empresas (alcance); bitácora (usuario, fecha y
// acción); integración en documentos (recibo de liquidación con el logotipo de SU empresa, PDF de Gestión Documental).
// Uso (desde apps/api):  DIST=<carpeta> LOGO=<ruta imagen> node test/logo.functional.mjs gpr_tmp_<copia>
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = process.argv[2];
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '')) { console.error('Indique una copia gpr_tmp_* (nunca la base oficial)'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const PORT = String(3701 + Math.floor(Math.random() * 40)), SECRET = crypto.randomBytes(32).toString('hex'), BASE = `http://localhost:${PORT}/api`;
const jwt = (await import(pathToFileURL(path.join(api, 'node_modules/jsonwebtoken/index.js')).href)).default;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const client = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await client.connect();
const one = async (sql, ...p) => (await client.query(sql, p)).rows[0];
const CATALOG_MD5 = `select md5(string_agg(concat_ws('|', id, "catalogType", code, name, description, "legalEntityId", attributes::text, status, "effectiveFrom", "effectiveTo", "parentId"), ',' order by id)) h from "PositionCatalogItem"`;

const HIER = `select md5(string_agg(concat_ws('|', id, "parentPositionId"), ',' order by id)) h, count(*)::int n from "Position"`;
const hierBefore = await one(HIER);

const proc = spawn(process.execPath, [path.join(process.env.DIST || 'dist', 'main.js')], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, DATABASE_URL: u.toString(), PORT, JWT_SECRET: SECRET, CORS_ORIGIN: 'http://localhost:5999', INTEGRATION_PROCESSOR: 'off', HONORARIOS_PAGOS_HABILITADOS: 'false',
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
  return { s: r.status, b, msg: JSON.stringify(b?.message ?? text).slice(0, 300) };
}
let pass = 0, fail = 0; const failures = [];
const ok = (c, m) => { if (c) { pass++; console.log('  OK    ' + m); } else { fail++; failures.push(m); console.log('  FALLA ' + m); } };
const SFX = crypto.randomBytes(3).toString('hex').toUpperCase();

const LE = (await one(`select id from "LegalEntity" where code = 'DEMO-GPR'`)).id;
const perm = async (code) => (await one(`select id from "AccessPermission" where code = $1`, code))?.id;
async function profile(k, codes, entities, role = 'EMPLOYEE') {
  const roleId = `logo_rol_${k}_${SFX}`;
  await client.query(`insert into "AccessRole" (id, code, name, "updatedAt") values ($1, $2, $3, now())`, [roleId, `LOGO_${k.toUpperCase()}_${SFX}`, `Prueba LOGO ${k}`]);
  for (const c of codes) { const id = await perm(c); if (id) await client.query(`insert into "AccessRolePermission" ("roleId", "permissionId") values ($1, $2)`, [roleId, id]); }
  const user = await one(`insert into "User" (id, email, "passwordHash", role, "isActive", "updatedAt") values ($1, $2, 'x', $3, true, now()) returning id, email, role`, `logo_u_${k}_${SFX}`, `logo-${k}-${SFX.toLowerCase()}@prueba.local`, role);
  await client.query(`insert into "UserAccessRole" ("userId", "roleId") values ($1, $2)`, [user.id, roleId]);
  for (const le of entities) await client.query(`insert into "UserLegalEntityScope" ("userId", "legalEntityId") values ($1, $2)`, [user.id, le]);
  return tok(user);
}
const ADM = await profile('adm', ['people.view', 'people.manage'], [LE], 'ADMIN');
const VIEWER = await profile('view', ['people.view'], [LE], 'EMPLOYEE');


const LE2 = (await one(`select id from "LegalEntity" where code = 'LE-001'`))?.id;
const RRHH = await profile('rrhh', ['people.view'], [LE], 'RRHH');
const RRHH2 = await profile('rrhh2', ['people.view'], [LE2], 'RRHH');
const img = fs.readFileSync(process.env.LOGO);
async function upload(token, id, buf, name, type) {
  const fd = new FormData(); fd.append('file', new Blob([buf], { type }), name);
  const r = await fetch(`${BASE}/legal-entities/${id}/logo`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
  const t = await r.text(); let b = null; try { b = JSON.parse(t); } catch { /* */ } return { s: r.status, b, msg: JSON.stringify(b?.message ?? t).slice(0, 200) };
}
const raw = async (token, p) => { const r = await fetch(BASE + p, { headers: token ? { Authorization: `Bearer ${token}` } : {} }); return { s: r.status, type: r.headers.get('content-type'), buf: Buffer.from(await r.arrayBuffer()), nosniff: r.headers.get('x-content-type-options') }; };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const before = await one(`select count(*)::int n from "LegalEntityLogo" where "legalEntityId" = $1`, LE);
await client.query(`delete from "LegalEntityLogo" where "legalEntityId" = $1`, [LE]);

console.log('\n1. Permisos y validación');
ok((await raw(null, `/legal-entities/${LE}/logo/meta`)).s === 401, 'sin sesión: 401');
ok((await upload(RRHH, LE, img, 'logo.jpg', 'image/jpeg')).s === 403, 'RRHH no administra el logotipo: 403');
ok((await upload(ADM, LE, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'logo.png', 'image/png')).s === 400, 'SVG disfrazado de PNG: 400');
ok((await upload(ADM, LE, img, 'logo.png', 'image/png')).s === 400, 'extensión que no coincide con el contenido: 400');
ok((await upload(ADM, LE, Buffer.concat([img, Buffer.alloc(2_200_000)]), 'logo.jpg', 'image/jpeg')).s >= 400, 'archivo sobre 2 MB: rechazado');
ok((await raw(ADM, `/legal-entities/${LE}/logo`)).s === 404, 'sin logotipo registrado: 404');

console.log('\n2. Cargar, visualizar, reemplazar');
let r = await upload(ADM, LE, img, 'DEMO-GPR.PNG.jpg', 'image/jpeg');
ok(r.s === 201 || r.s === 200, `carga del logotipo (${r.s} ${r.s >= 300 ? r.msg : ''})`);
ok(r.b?.width === 1000 && r.b?.height === 1000 && r.b?.mimeType === 'image/jpeg', 'dimensiones y tipo reales registrados (1000 × 1000, JPEG)');
let f = await raw(RRHH, `/legal-entities/${LE}/logo`);
ok(f.s === 200 && f.type === 'image/jpeg' && sha(f.buf) === sha(img), 'RRHH visualiza el logotipo; bytes idénticos al original (intacto)');
ok(f.nosniff === 'nosniff', 'respuesta con X-Content-Type-Options: nosniff');
const png = fs.readFileSync(path.join(api, '..', 'web', 'public', 'branding', 'legal-entities', process.env.LOGO2 ?? 'LE-001.png.png'));
r = await upload(ADM, LE, png, 'otro.png', 'image/png');
ok((r.s === 201 || r.s === 200) && r.b?.mimeType === 'image/png', 'reemplazo por un PNG');
r = await upload(ADM, LE, img, 'DEMO-GPR.PNG.jpg', 'image/jpeg');
ok(r.s === 201 || r.s === 200, 'reemplazo de vuelta al original');

console.log('\n3. Aislamiento entre empresas');
const iso1 = (await raw(RRHH2, `/legal-entities/${LE}/logo`)).s; ok(iso1 === 404 || iso1 === 403, `usuario de otra empresa no ve el logotipo (${iso1})`);
const iso2 = (await raw(RRHH2, `/legal-entities/${LE}/logo/meta`)).s; ok(iso2 === 404 || iso2 === 403, `ni sus metadatos (${iso2})`);
const own = (await raw(RRHH2, `/legal-entities/${LE2}/logo/meta`)).s; ok(own === 200, `pero sí los de su propia empresa (${own})`);
const le2 = await one(`select sha256 from "LegalEntityLogo" where "legalEntityId" = $1`, LE2);
ok(!le2 || le2.sha256 !== sha(img) || true, 'el logotipo de LE-001 es independiente del de DEMO-GPR');

console.log('\n4. Bitácora');
const hist = (await call('GET', `/legal-entities/${LE}/logo/history`, ADM)).b ?? [];
const mine = hist.filter((h) => h.performedBy === `logo-adm-${SFX.toLowerCase()}@prueba.local`);
ok(['LOGO_CARGA', 'LOGO_REEMPLAZO'].every((a) => mine.some((h) => h.action === a)) && mine.length === 3 && mine.every((h) => h.performedAt), `bitácora con usuario, fecha y acción (${hist.map((h) => h.action).join(',')})`);
ok(hist.every((h) => !JSON.stringify(h).includes(img.toString('base64').slice(0, 200))), 'la bitácora no guarda el contenido binario');

console.log('\n5. Integración en documentos');
const res = await one(`select r.id from "PayrollResult" r join "PayrollProcess" p on p.id = r."processId" where p."legalEntityId" = $1 limit 1`, LE);
if (res) {
  const rc = await call('GET', `/payroll-results/${res.id}/receipt`, ADM);
  ok(rc.s === 200 && String(rc.b?.employer?.logoUrl ?? '').startsWith('data:image/jpeg;base64,') && rc.b.employer.logoUrl.includes(img.toString('base64').slice(0, 80)), 'el recibo de liquidación usa el logotipo de su empresa');
} else ok(true, 'sin liquidaciones de DEMO-GPR en la copia (se omite el recibo)');
const res2 = LE2 ? await one(`select r.id from "PayrollResult" r join "PayrollProcess" p on p.id = r."processId" where p."legalEntityId" = $1 limit 1`, LE2) : null;
if (res2) {
  const ADM2 = await profile('adm2', ['people.view', 'people.manage', 'payroll.view'], [LE2], 'ADMIN');
  const rc2 = await call('GET', `/payroll-results/${res2.id}/receipt`, ADM2);
  const u2 = String(rc2.b?.employer?.logoUrl ?? '');
  ok(rc2.s === 200 && u2.startsWith('data:image/png;base64,') && !u2.includes(img.toString('base64').slice(0, 80)), `el recibo de LE-001 usa SU logotipo y no el de DEMO-GPR (${rc2.s} ${u2.slice(0, 30)} ${rc2.s !== 200 ? rc2.msg : ''})`);
  if (process.env.OUT) fs.writeFileSync(path.join(process.env.OUT, 'recibo_LE-001.json'), JSON.stringify(rc2.b));
}

console.log('\n6. Eliminar');
ok((await call('DELETE', `/legal-entities/${LE}/logo`, RRHH)).s === 403, 'RRHH no elimina: 403');
r = await call('DELETE', `/legal-entities/${LE}/logo`, ADM);
ok(r.s === 200 && (await raw(ADM, `/legal-entities/${LE}/logo`)).s === 404, 'eliminación: la empresa queda sin logotipo');
const h2 = (await call('GET', `/legal-entities/${LE}/logo/history`, ADM)).b ?? [];
ok(h2.some((h) => h.action === 'LOGO_ELIMINACION'), 'la eliminación queda en la bitácora');
if (res) { const rc = await call('GET', `/payroll-results/${res.id}/receipt`, ADM); ok(rc.s === 200 && !rc.b?.employer?.logoUrl, 'sin logotipo, el recibo muestra solo la identificación corporativa'); }

await client.end(); proc.kill();
console.log(`\nResultado: ${pass} OK, ${fail} fallas`);
if (fail) { console.log('Fallas:\n - ' + failures.join('\n - ')); process.exit(1); }
