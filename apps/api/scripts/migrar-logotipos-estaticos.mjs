// LOGO-01 — Migración de los logotipos almacenados como archivos estáticos (apps/web/public/branding/legal-entities) a
// la tabla LegalEntityLogo, sin perder información y sin modificar ni eliminar los archivos.
// - Empresa: código del nombre del archivo hasta el primer punto (LE-001.png → LE-001; DEMO-GPR.PNG.jpg → DEMO-GPR),
//   sin distinguir mayúsculas.
// - Cada archivo se valida por su contenido real con las MISMAS reglas de la API (dist/legal-entities/logo-image.js) y
//   se guarda intacto (mismos bytes; SHA-256 registrado). Cada alta queda en la bitácora (LOGO_MIGRACION).
// - Idempotente: si la empresa ya tiene ese mismo logotipo se omite; si tiene otro distinto se informa y NO se
//   reemplaza (salvo --reemplazar).
// Uso (desde apps/api):  node scripts/migrar-logotipos-estaticos.mjs [--base <nombre>] [--dir <carpeta>]            (simula)
//                        node scripts/migrar-logotipos-estaticos.mjs --base <nombre> --confirmar-base <nombre> --aplicar
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const has = (k) => process.argv.includes(k);
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const url = new URL(env.DATABASE_URL); if (arg('--base')) url.pathname = '/' + arg('--base');
const dbName = url.pathname.slice(1);
const apply = has('--aplicar');
if (apply && arg('--confirmar-base') !== dbName) { console.error(`Para aplicar, confirme la base con --confirmar-base ${dbName}`); process.exit(2); }
const dir = path.resolve(arg('--dir') ?? path.join(api, '..', 'web', 'public', 'branding', 'legal-entities'));
const { inspectLogo } = await import(pathToFileURL(path.join(api, process.env.DIST || 'dist', 'legal-entities', 'logo-image.js')).href);
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const db = new pg.Client({ connectionString: url.toString().replace(/\?.*$/, '') }); await db.connect();
const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

const report = { base: dbName, carpeta: dir, modo: apply ? 'APLICAR' : 'SIMULACION', migrados: [], omitidos: [], rechazados: [] };
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile()) : [];
try {
  if (apply) await db.query('begin');
  for (const f of files) {
    const code = f.split('.')[0];
    const buffer = fs.readFileSync(path.join(dir, f));
    const ext = f.split('.').pop().toLowerCase();
    const r = inspectLogo({ buffer, originalname: f, mimetype: MIME_BY_EXT[ext] ?? '' });
    if (!r.ok) { report.rechazados.push({ archivo: f, motivo: r.error }); continue; }
    const le = (await db.query('select id, code from "LegalEntity" where upper(code) = upper($1)', [code])).rows[0];
    if (!le) { report.rechazados.push({ archivo: f, motivo: `No existe la empresa ${code}` }); continue; }
    const sha = crypto.createHash('sha256').update(buffer).digest('hex');
    const cur = (await db.query('select sha256 from "LegalEntityLogo" where "legalEntityId" = $1', [le.id])).rows[0];
    if (cur && cur.sha256 === sha) { report.omitidos.push({ archivo: f, empresa: le.code, motivo: 'Ya migrado (mismo contenido)' }); continue; }
    if (cur && !has('--reemplazar')) { report.omitidos.push({ archivo: f, empresa: le.code, motivo: 'La empresa ya tiene otro logotipo (use --reemplazar)' }); continue; }
    const meta = { mimeType: r.info.mimeType, sizeBytes: buffer.length, width: r.info.width, height: r.info.height, sha256: sha, originalName: f };
    report.migrados.push({ archivo: f, empresa: le.code, ...meta });
    if (!apply) continue;
    const by = 'LOGO-01 (migración de archivos estáticos)';
    await db.query(`insert into "LegalEntityLogo" ("legalEntityId", "mimeType", data, "sizeBytes", width, height, sha256, "originalName", "uploadedBy", "updatedAt")
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
      on conflict ("legalEntityId") do update set "mimeType" = excluded."mimeType", data = excluded.data, "sizeBytes" = excluded."sizeBytes", width = excluded.width, height = excluded.height,
        sha256 = excluded.sha256, "originalName" = excluded."originalName", "uploadedBy" = excluded."uploadedBy", "uploadedAt" = now(), "updatedAt" = now()`,
      [le.id, meta.mimeType, buffer, meta.sizeBytes, meta.width, meta.height, sha, f, by]);
    await db.query(`insert into mantenedor_auditoria (id, entity, "entityId", action, before, after, reason, "performedBy") values ($1, 'LegalEntityLogo', $2, 'LOGO_MIGRACION', $3, $4, $5, $6)`,
      [crypto.randomUUID(), le.id, cur ? JSON.stringify({ sha256: cur.sha256 }) : null, JSON.stringify({ ...meta, empresa: le.code, origen: `branding/legal-entities/${f}` }), 'Migración del logotipo desde el archivo estático (el archivo se conserva)', by]);
  }
  if (apply) await db.query('commit');
} catch (e) { if (apply) await db.query('rollback'); throw e; } finally { await db.end(); }
console.log(JSON.stringify(report, null, 2));
