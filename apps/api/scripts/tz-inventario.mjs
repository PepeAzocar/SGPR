// TZ-01 — Inventario y clasificación de las columnas de fecha/hora (SOLO LECTURA; usar sobre una copia gpr_tmp_*).
// Para cada columna `timestamp without time zone` determina: finalidad funcional (por nombre y valores), mecanismo de
// escritura (valor por defecto de la base, disparadores/funciones SQL, Prisma) y evidencia empírica de la zona con la
// que se guardó: el id cuid de Prisma contiene el instante real (UTC) de creación; si la columna coincide con ese
// instante se guardó en UTC; si coincide con la hora civil de America/Santiago en ese instante (regla DST real de la
// base, sin desfases fijos), se guardó en hora local.
// Uso (desde apps/api): node scripts/tz-inventario.mjs gpr_tmp_<copia> <salida.csv>
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [db, out] = process.argv.slice(2);
if (!/^gpr_tmp_[a-z0-9_]+$/.test(db || '') || !out) { console.error('Uso: node scripts/tz-inventario.mjs gpr_tmp_<copia> <salida.csv>'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const u = new URL(env.DATABASE_URL); u.pathname = '/' + db;
const pg = (await import(pathToFileURL(path.join(api, 'node_modules/pg/lib/index.js')).href)).default;
const c = new pg.Client({ connectionString: u.toString().replace(/\?.*$/, '') }); await c.connect();
const q = async (s, p = []) => (await c.query(s, p)).rows;
await c.query(`create or replace function pg_temp.cuid_ts(t text) returns timestamp language plpgsql immutable as $$
declare s text := substr(t, 2, 8); n numeric := 0; ch text; i int;
begin for i in 1..8 loop ch := substr(s, i, 1); n := n * 36 + (case when ch ~ '[0-9]' then ascii(ch) - 48 else ascii(ch) - 87 end); end loop;
return (to_timestamp(n / 1000.0) at time zone 'UTC'); end $$`);

const cols = await q(`select c.table_name t, c.column_name col, coalesce(c.column_default, '') def, c.is_nullable nul
  from information_schema.columns c join information_schema.tables x using (table_schema, table_name)
  where c.table_schema = 'public' and x.table_type = 'BASE TABLE' and c.data_type = 'timestamp without time zone' order by 1, 2`);
// Funciones SQL (disparadores y procedimientos) que escriben fechas con el reloj de la base.
const fns = await q(`select p.proname, pg_get_functiondef(p.oid) src from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`);
const trig = await q(`select c.relname t, p.proname f from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_proc p on p.oid = g.tgfoid where not g.tgisinternal`);
const clockFns = fns.filter((f) => /now\(\)|current_timestamp|localtimestamp|current_date|clock_timestamp/i.test(f.src));
const insertsInto = new Map(); // tabla -> funciones que insertan en ella
for (const f of fns) for (const m of f.src.matchAll(/insert\s+into\s+(?:public\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?/gi)) { const k = m[1]; if (!insertsInto.has(k)) insertsInto.set(k, new Set()); insertsInto.get(k).add(f.proname); }
const setsClock = new Map(); // tabla.columna asignada con el reloj en un disparador (NEW."x" := now())
for (const tr of trig) {
  const f = fns.find((x) => x.proname === tr.f); if (!f) continue;
  for (const m of f.src.matchAll(/NEW\."?([A-Za-z_]+)"?\s*:=\s*(now\(\)|current_timestamp|clock_timestamp\(\)|localtimestamp)/gi)) setsClock.set(`${tr.t}.${m[1]}`, f.proname);
}

const civilName = /(date|day|birth|from|to|start|end|valid|effective|expir|deadline|hasta|desde|fecha|period|due)/i;
const instantName = /(At|_at|Timestamp|LoggedAt|Time)$/;
const scheduleName = /(clock|shift|entry|exit|checkIn|checkOut|marca|horario|jornada)/i;
const rows = [];
for (const k of cols) {
  const T = `"${k.t}"`, C = `"${k.col}"`;
  const s = (await q(`select count(*)::int n, count(${C})::int nn, count(*) filter (where ${C}::time = '00:00:00')::int mid,
    min(${C})::text mn, max(${C})::text mx from ${T}`))[0];
  const hasId = (await q(`select 1 from information_schema.columns where table_schema='public' and table_name=$1 and column_name='id'`, [k.t])).length > 0;
  let ev = { cu: 0, utc: 0, loc: 0 };
  if (hasId && s.nn) {
    ev = (await q(`with r as (select ${C} v, pg_temp.cuid_ts(id::text) ts from ${T} where ${C} is not null and id::text ~ '^c[0-9a-z]{24}$')
      , r2 as (select v, ts from r where ts between '2025-01-01' and '2027-12-31')
      select count(*)::int cu,
        count(*) filter (where abs(extract(epoch from (v - ts))) <= 900)::int utc,
        count(*) filter (where abs(extract(epoch from (v - ((ts at time zone 'UTC') at time zone 'America/Santiago')))) <= 900)::int loc
      from r2`))[0];
  }
  const midShare = s.nn ? s.mid / s.nn : 0;
  let category;
  if (scheduleName.test(k.col) && !/At$/.test(k.col)) category = 'HORARIO_JORNADA';
  else if (s.nn && midShare === 1 && civilName.test(k.col)) category = 'FECHA_CIVIL_EN_TIMESTAMP';
  else if (/^(createdAt|updatedAt|created_at|updated_at|deletedAt)$/.test(k.col)) category = 'CREACION_MODIFICACION';
  else if (/(performed|logged|occurred|received|audit)/i.test(k.col) || /(audit|history|historial|bitacora|evento|event|log)/i.test(k.t)) category = 'AUDITORIA';
  else if (/(approv|signed|sign|reject|review|certif|ratif|authoriz|validated)/i.test(k.col)) category = 'APROBACION_FIRMA';
  else if (/period|month|year/i.test(k.col)) category = 'PERIODO';
  else if (civilName.test(k.col) && !instantName.test(k.col)) category = midShare >= 0.99 || !s.nn ? 'FECHA_CIVIL_EN_TIMESTAMP' : 'REVISAR';
  else if (instantName.test(k.col)) category = 'INSTANTE_EVENTO';
  else category = 'REVISAR';
  const dbDefault = /current_timestamp|now\(\)/i.test(k.def);
  const writers = [
    dbDefault ? 'DEFAULT_BASE' : '',
    insertsInto.has(k.t) && dbDefault ? `INSERT_SQL(${[...insertsInto.get(k.t)].join('|')})` : '',
    setsClock.has(`${k.t}.${k.col}`) ? `DISPARADOR(${setsClock.get(`${k.t}.${k.col}`)})` : '',
  ].filter(Boolean).join(' ');
  let storage = 'SIN_EVIDENCIA';
  const near = ev.utc + ev.loc;
  if (near >= 5) storage = ev.loc === 0 ? 'UTC' : ev.utc === 0 ? 'LOCAL' : 'MIXTO';
  else if (s.nn === 0) storage = 'SIN_DATOS';
  rows.push({ tabla: k.t, columna: k.col, categoria: category, por_defecto: dbDefault ? 'CURRENT_TIMESTAMP' : '', escritura_base: writers,
    filas: s.n, no_nulas: s.nn, medianoche_pct: s.nn ? Math.round(midShare * 1000) / 10 : '', min: s.mn ?? '', max: s.mx ?? '',
    cuid_filas: ev.cu, evid_utc: ev.utc, evid_local: ev.loc, almacenamiento: storage });
}
const head = Object.keys(rows[0]);
fs.writeFileSync(out, '\ufeff' + [head.join(';'), ...rows.map((r) => head.map((h) => String(r[h]).replace(/;/g, ',')).join(';'))].join('\n'));
const tally = (k) => Object.entries(rows.reduce((a, r) => ((a[r[k]] = (a[r[k]] ?? 0) + 1), a), {})).sort((a, b) => b[1] - a[1]);
console.log('Columnas:', rows.length); console.log('Categoría:', tally('categoria')); console.log('Almacenamiento:', tally('almacenamiento'));
console.log('Funciones con reloj de la base:', clockFns.length, clockFns.map((f) => f.proname).join(', '));
console.log('Columnas LOCAL o MIXTO:'); for (const r of rows.filter((x) => ['LOCAL', 'MIXTO'].includes(x.almacenamiento))) console.log(`  ${r.tabla}.${r.columna} [${r.categoria}] utc=${r.evid_utc} local=${r.evid_local} ${r.escritura_base}`);
await c.end();
