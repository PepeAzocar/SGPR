// CIERRE-DEMO — Corrección de vigencia de los 37 cargos DEMO de Salud (lote CAT-DEMO): «Vigente hasta» 31/12/9999.
//
// Alcance exclusivo: cargos con createdBy = actor CAT-DEMO y código del archivo de Salud (37). Se fija effectiveTo =
// 9999-12-31 y se exige effectiveFrom = 2026-01-01 y status = ACTIVE (si alguno difiere, se aborta sin escribir: no se
// corrigen otros atributos por esta vía). Solo cambian effectiveTo, updatedBy y updatedAt; el trigger Cargo_history deja la
// MODIFICACION en la bitácora con el actor de esta corrección. Una transacción; comprueba antes de confirmar que ninguna otra
// columna, asociación o cargo cambió. Idempotente: si ya están corregidos, no escribe.
//
// Uso (desde apps/api):
//   node scripts/catalogos-demo/corrige-vigencia-cargos-salud.mjs --db=<base> [--dry-run] [--out=traza.json]
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(path.join(process.cwd(), 'package.json'));
require('dotenv').config({ quiet: true });
const { Client } = require('pg');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true]; }));
export const ACTOR = 'CIERRE-DEMO corrección de vigencia (operación autorizada por el responsable GPR)';
export const SALUD_ACTOR = 'CAT-DEMO carga masiva local (operación autorizada por el responsable GPR)';

const data = JSON.parse(readFileSync(path.join(HERE, 'GPR_DEMO_catalogos_7_parametros.json'), 'utf8'));
const CODES = data['Vinculos cargos'].slice(1).filter((r) => r[0]).map((r) => String(r[0]));
if (CODES.length !== 37) throw new Error(`Se esperaban 37 cargos de Salud en el archivo y hay ${CODES.length}`);

const snapshot = async (c) => ({
  // Todas las columnas salvo las que la corrección cambia (effectiveTo, updatedBy, updatedAt).
  cargos: (await c.query(`select md5(string_agg((to_jsonb(g) - 'effectiveTo' - 'updatedBy' - 'updatedAt')::text, E'\\n' order by g.code)) h, count(*)::int n from "Cargo" g where g.code = any($1)`, [CODES])).rows[0],
  otros: (await c.query(`select md5(string_agg(g::text, E'\\n' order by g.id)) h, count(*)::int n from "Cargo" g where not (g.code = any($1))`, [CODES])).rows[0],
  links: (await c.query(`select md5(string_agg(x::text, E'\\n' order by x.id)) h, count(*)::int n from "CargoCatalogItem" x`)).rows[0],
  catalogos: (await c.query(`select md5(string_agg(k::text, E'\\n' order by k.id)) h, count(*)::int n from "PositionCatalogItem" k`)).rows[0],
});

async function main() {
  const u = new URL(process.env.DATABASE_URL); u.searchParams.delete('schema'); u.pathname = `/${args.db ?? 'gpr'}`;
  const c = new Client({ connectionString: u.toString() }); await c.connect();
  const trace = { operacion: 'Vigencia cargos Salud → 9999-12-31', base: args.db ?? 'gpr', dryRun: !!args['dry-run'], inicio: new Date().toISOString() };
  try {
    await c.query('BEGIN');
    await c.query(`select set_config('gpr.org_user', $1, true)`, [ACTOR]);
    const rows = (await c.query(`select code, "createdBy", status, "effectiveFrom"::text f, "effectiveTo"::text t from "Cargo" where code = any($1) for update`, [CODES])).rows;
    const bad = [];
    if (rows.length !== 37) bad.push(`${rows.length} de 37 cargos encontrados`);
    for (const r of rows) {
      if (r.createdBy !== SALUD_ACTOR) bad.push(`${r.code}: no fue creado por la carga de Salud (${r.createdBy})`);
      if (r.status !== 'ACTIVE') bad.push(`${r.code}: estado ${r.status} (no se modifica por esta vía)`);
      if (!r.f.startsWith('2026-01-01 00:00:00')) bad.push(`${r.code}: vigente desde ${r.f}`);
    }
    if (bad.length) throw new Error(`Precondiciones no cumplidas; no se escribe:\n- ${bad.join('\n- ')}`);
    trace.antes = Object.fromEntries([...new Set(rows.map((r) => r.t ?? 'sin término'))].map((k) => [k, rows.filter((r) => (r.t ?? 'sin término') === k).length]));
    const before = await snapshot(c);
    const upd = await c.query(`update "Cargo" set "effectiveTo" = timestamp '9999-12-31 00:00:00', "updatedBy" = $2, "updatedAt" = now()
                               where code = any($1) and "effectiveTo" is distinct from timestamp '9999-12-31 00:00:00'`, [CODES, ACTOR]);
    trace.actualizados = upd.rowCount; trace.sinCambios = 37 - upd.rowCount;
    const after = await snapshot(c);
    const diff = Object.keys(before).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    if (diff.length) throw new Error(`La corrección alteraría otros datos (${diff.join(', ')}): se revierte`);
    const now = (await c.query(`select count(*)::int n from "Cargo" where code = any($1) and status = 'ACTIVE' and "effectiveFrom" = timestamp '2026-01-01 00:00:00' and "effectiveTo" = timestamp '9999-12-31 00:00:00'`, [CODES])).rows[0].n;
    if (now !== 37) throw new Error(`Tras la corrección ${now}/37 cargos cumplen 01/01/2026 – 31/12/9999 y Activo: se revierte`);
    trace.bitacora = (await c.query(`select count(*)::int n from "MasterDataHistory" where entity = 'Cargo' and action = 'MODIFICACION' and "performedBy" = $1`, [ACTOR])).rows[0].n;
    trace.despues = { '9999-12-31 00:00:00': now };
    trace.controles = 'sin cambios en otras columnas de los 37 cargos, en otros cargos, en asociaciones ni en catálogos';
    await c.query(args['dry-run'] ? 'ROLLBACK' : 'COMMIT');
    trace.resultado = args['dry-run'] ? 'VALIDADO (ROLLBACK, sin escritura)' : 'CONFIRMADO (COMMIT)';
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {}); trace.resultado = 'REVERTIDO'; trace.error = e.message; process.exitCode = 1;
  } finally {
    await c.end(); trace.fin = new Date().toISOString();
    if (args.out) writeFileSync(args.out, JSON.stringify(trace, null, 1), 'utf8');
    console.log(JSON.stringify(trace, null, 1));
  }
}
main();
