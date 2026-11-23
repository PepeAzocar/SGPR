#!/usr/bin/env node
/**
 * APS-03 — Importador de una matriz de sueldos base APS como plantilla REFERENCIAL (empleador inexistente en GPR).
 *
 * Usa el SERVICIO OFICIAL compilado (ApsCareerService.importReferenceScale) con todas sus validaciones, la transacción y
 * los triggers; no escribe con SQL directo. La plantilla queda en BORRADOR, sin empleador, inmutable y no activable.
 *
 * - Simulación por defecto: analiza la matriz, informa validaciones, observaciones y si ya existe (idempotencia). No escribe.
 * - --aplicar: exige --respaldo <dir> (pg_dump con SHA-256 verificado y lectura del índice) y --confirmar-base <base> igual a
 *   la base destino, y --responsable <texto> (queda en la bitácora y en importedBy).
 * - Idempotente: misma plantilla (nombre, documento de origen y 90 montos) → no crea otra versión.
 *
 * Uso (desde apps/api, con la API compilada en dist):
 *   node scripts/importar-escala-aps.mjs --csv <matriz.csv> --meta <metadatos.json> [--db <base>] [--dist dist]
 *        [--aplicar --respaldo <dir> --confirmar-base <base> --responsable "<persona o proceso>"]
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const API = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PG_BIN = process.env.PG_BIN ?? 'C:/Program Files/PostgreSQL/18/bin';
const args = (() => { const o = {}; const a = process.argv.slice(2); for (let i = 0; i < a.length; i++) { const k = a[i].replace(/^--/, ''); if (k === 'aplicar') o.aplicar = true; else o[k] = a[++i]; } return o; })();
if (!args.csv || !args.meta) { console.error('Uso: --csv <matriz.csv> --meta <metadatos.json> [--db <base>] [--aplicar --respaldo <dir> --confirmar-base <base> --responsable <texto>]'); process.exit(2); }

const env = Object.fromEntries(readFileSync(join(API, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const url = new URL(env.DATABASE_URL);
const db = args.db ?? url.pathname.slice(1);
url.pathname = '/' + db;
const DIST = resolve(API, args.dist ?? 'dist');
const matrix = readFileSync(args.csv, 'utf8');
const meta = JSON.parse(readFileSync(args.meta, 'utf8'));

const { parseScaleMatrix, scaleContentHash } = await import(pathToFileURL(join(DIST, 'aps-career/aps-rules.js')).href);
const parsed = parseScaleMatrix(matrix);
const report = { base: db, fecha: new Date().toISOString(), plantilla: meta.name, origen: meta.originEmployerName, documentoSha256: meta.sourceSha256, validaciones: parsed.checks, errores: parsed.errors, observaciones: parsed.observations, celdas: parsed.cells.length, huellaContenido: parsed.errors.length ? null : scaleContentHash(parsed.cells) };
console.log(`Plantilla: ${meta.name} | base ${db} | celdas ${parsed.cells.length} | errores ${parsed.errors.length} | observaciones ${parsed.observations.length}`);
for (const c of parsed.checks) console.log(`  ${c.ok ? 'OK ' : c.blocking ? 'ERR' : 'OBS'} ${c.code} ${c.message}`);
for (const o of parsed.observations) console.log(`  OBS ${o}`);
if (parsed.errors.length) { console.error('Validación fallida: no se importa nada.'); process.exit(1); }

if (!args.aplicar) {
  const pg = (await import(pathToFileURL(join(API, 'node_modules/pg/lib/index.js')).href)).default;
  const c = new pg.Client({ connectionString: url.toString().replace(/\?.*$/, '') }); await c.connect();
  const ex = (await c.query(`select id, version, status from "ApsSalaryScale" where kind = 'REFERENCIAL' and name = $1 and "sourceSha256" = $2 and "contentHash" = $3`, [meta.name, meta.sourceSha256, report.huellaContenido]).catch(() => ({ rows: [] }))).rows[0];
  await c.end();
  console.log(ex ? `SIMULACIÓN: ya existe (v${ex.version}, ${ex.status}); --aplicar no crearía otra versión.` : 'SIMULACIÓN: no existe; --aplicar crearía la plantilla en BORRADOR / REFERENCIAL.');
  process.exit(0);
}

if (!args.respaldo || args['confirmar-base'] !== db || !args.responsable) { console.error('--aplicar exige --respaldo <dir>, --confirmar-base igual a la base destino y --responsable'); process.exit(2); }
// Respaldo verificable antes de escribir.
mkdirSync(args.respaldo, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '_');
const file = join(args.respaldo, `${db}_pre_aps03_importacion_${stamp}.dump`);
if (existsSync(file)) { console.error(`Ya existe ${file}: no se sobrescribe un respaldo`); process.exit(1); }
const pgEnv = { ...process.env, PGPASSWORD: decodeURIComponent(url.password) };
execFileSync(join(PG_BIN, 'pg_dump'), ['-Fc', '-h', url.hostname, '-p', url.port || '5432', '-U', decodeURIComponent(url.username), '-d', db, '-f', file], { env: pgEnv });
const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
writeFileSync(`${file}.sha256`, `${sha} *${file.split(/[\\/]/).pop()}\n`);
const index = execFileSync(join(PG_BIN, 'pg_restore'), ['-l', file]).toString();
if (!/TABLE DATA public ApsSalaryScale/.test(index)) { console.error('El índice del respaldo no es legible o está incompleto: no se importa.'); process.exit(1); }
console.log(`Respaldo: ${file} (SHA-256 ${sha})`);

process.env.DATABASE_URL = url.toString();
process.env.INTEGRATION_PROCESSOR = 'off';
const { NestFactory } = await import(pathToFileURL(join(API, 'node_modules/@nestjs/core/index.js')).href);
const { AppModule } = await import(pathToFileURL(join(DIST, 'app.module.js')).href);
const { ApsCareerService } = await import(pathToFileURL(join(DIST, 'aps-career/aps-career.service.js')).href);
const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
try {
  const actor = { userId: 'importador-aps03', email: `importador:APS-03 (${args.responsable})`.slice(0, 150), role: 'ADMIN', employeeId: null, accessRoles: [], permissions: ['aps.view', 'aps.matrix.prepare'] };
  const r = await app.get(ApsCareerService).importReferenceScale({ ...meta, referenceDate: new Date(`${meta.referenceDate}T00:00:00.000Z`), matrix }, actor);
  console.log(r.created ? `IMPORTADA: ${meta.name} v${r.scale.version} (${r.scale.status} / ${r.scale.kind}), id ${r.scale.id}` : `SIN CAMBIOS: ${r.reason} (v${r.scale.version}, id ${r.scale.id})`);
  if (r.differences?.length) console.log(`Diferencias con la versión anterior: ${r.differences.length}`);
  report.resultado = { creada: r.created, id: r.scale.id, version: r.scale.version, estado: r.scale.status, tipo: r.scale.kind, respaldo: file, respaldoSha256: sha };
  if (args.reporte) { mkdirSync(args.reporte, { recursive: true }); writeFileSync(join(args.reporte, `importacion_aps03_${db}_${stamp}.json`), JSON.stringify(report, null, 2)); }
} finally {
  await app.close();
}
if (existsSync(file)) process.exit(0);
