// CIERRE-DEMO — Verificación integral (solo lectura) de las tres cargas DEMO: Salud (CAT-DEMO), Estatuto Docente
// (DOC-19070) y Código del Trabajo (CT-DEMO). No escribe en ninguna base.
//
//   node scripts/catalogos-demo/integridad-regimenes-demo.mjs --db=gpr --le-code=DEMO-GPR \
//        --orig=<copia del respaldo previo a toda carga DEMO> --post-salud=<copia tras Salud> --post-doc=<copia tras Docentes> \
//        --out=integridad.json --ref-out=huella_post_conjunta.json
//
// 1) Por régimen: cargos, vigencias, llaves, asociaciones, marca de régimen y catálogos del lote.
// 2) Filas de cada lote comparadas con el estado inmediatamente posterior a su carga (detecta alteraciones de Salud por
//    las cargas Docente/CT y de Docentes por la carga CT).
// 3) Huella global de todas las tablas, excluyendo SOLO las filas creadas por los tres lotes, comparada con el estado
//    original previo a las cargas DEMO (detecta cualquier alteración no prevista en el resto de la base).
// 4) Guarda una huella de referencia posterior a la carga conjunta (todas las filas) para comparaciones futuras.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(path.join(process.cwd(), 'package.json'));
require('dotenv').config({ quiet: true });
const { Client } = require('pg');
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true]; }));
const connect = async (db) => { const u = new URL(process.env.DATABASE_URL); u.searchParams.delete('schema'); u.pathname = `/${db}`; const c = new Client({ connectionString: u.toString() }); await c.connect(); return c; };

export const LOTES = [
  { regimen: 'Salud (Ley 19.378 referencial)', lote: 'CAT-DEMO', actor: 'CAT-DEMO carga masiva local (operación autorizada por el responsable GPR)', marca: 'Categoría APS referencial', cargos: 37, catalogos: 310, comp: 338, edu: 37, vigenciaHasta: '9999-12-31', ref: 'post-salud', correccionVigencia: true },
  { regimen: 'Estatuto Docente (Ley 19.070)', lote: 'DOC-19070', actor: 'DOC-19070 carga masiva local (operación autorizada por el responsable GPR)', marca: 'Ley 19.070 (DFL 1/1996)', cargos: 44, catalogos: 195, comp: 431, edu: 92, vigenciaHasta: '9999-12-31', ref: 'post-doc' },
  { regimen: 'Código del Trabajo', lote: 'CT-DEMO', actor: 'CT-DEMO carga masiva local (operación autorizada por el responsable GPR)', marca: 'Código del Trabajo (propuesto)', cargos: 98, catalogos: 298, comp: 882, edu: 101, vigenciaHasta: '9999-12-31', ref: null },
];
export const DESCARTADOS = ['DEMO-ANALR', 'DEMO-GUARS', 'DEMO-ADMIS', 'DEMO-AASEO', 'DEMO-CONDA', 'DEMO-PANALR', 'DEMO-PGUARS', 'DEMO-PADMIS', 'DEMO-PAASEO', 'DEMO-PCONDA'];
export const CORRECCION_ACTOR = 'CIERRE-DEMO corrección de vigencia (operación autorizada por el responsable GPR)';
const ACTORS = [...LOTES.map((l) => l.actor), CORRECCION_ACTOR];
const hashOf = async (c, sql, params = []) => (await c.query(`select count(*)::int n, md5(coalesce(string_agg(r, E'\\n' order by r), '')) h from (${sql}) x`, params)).rows[0];

/** Filas que pertenecen a un lote (catálogos, cargos, asociaciones y bitácora). */
// Con corrección de vigencia (Salud), el cargo se compara sin las 3 columnas que la corrección cambia; su efecto se verifica aparte.
const loteSets = (actor, sinVigencia = false) => ({
  PositionCatalogItem: [`select t::text r from "PositionCatalogItem" t where t."createdBy" = $1`, [actor]],
  Cargo: [sinVigencia ? `select (to_jsonb(t) - 'effectiveTo' - 'updatedBy' - 'updatedAt')::text r from "Cargo" t where t."createdBy" = $1` : `select t::text r from "Cargo" t where t."createdBy" = $1`, [actor]],
  CargoCatalogItem: [`select t::text r from "CargoCatalogItem" t join "Cargo" g on g.id = t."cargoId" where g."createdBy" = $1`, [actor]],
  MasterDataHistory: [`select t::text r from "MasterDataHistory" t where t."performedBy" = $1`, [actor]],
});

/** Huella global excluyendo SOLO filas creadas por los tres lotes (y las 2 columnas volátiles de IntegrationEvent). */
async function huellaSinLotes(c) {
  const tables = (await c.query(`select tablename from pg_tables where schemaname = 'public' order by 1`)).rows.map((r) => r.tablename);
  const special = {
    PositionCatalogItem: [`select t::text r from "PositionCatalogItem" t where not (coalesce(t."createdBy", '') = any($1))`, [ACTORS]],
    MasterDataHistory: [`select t::text r from "MasterDataHistory" t where not (coalesce(t."performedBy", '') = any($1))`, [ACTORS]],
    Cargo: [`select t::text r from "Cargo" t where not (coalesce(t."createdBy", '') = any($1))`, [ACTORS]],
    CargoCatalogItem: [`select t::text r from "CargoCatalogItem" t join "Cargo" g on g.id = t."cargoId" where not (coalesce(g."createdBy", '') = any($1))`, [ACTORS]],
    IntegrationEvent: [`select (to_jsonb(t) - 'updatedAt' - 'nextAttemptAt')::text r from "IntegrationEvent" t`, []],
  };
  const out = {};
  // dp_acceso es la bitácora de accesos (Ley 21.719) que el API agrega en cada consulta: se verifica aparte.
  for (const t of tables.filter((x) => x !== 'dp_acceso')) { const [sql, p] = special[t] ?? [`select t::text r from "${t}" t`, []]; out[t] = await hashOf(c, sql, p); }
  return out;
}
async function huellaCompleta(c) {
  const tables = (await c.query(`select tablename from pg_tables where schemaname = 'public' order by 1`)).rows.map((r) => r.tablename);
  const out = {};
  for (const t of tables) out[t] = await hashOf(c, t === 'IntegrationEvent' ? `select (to_jsonb(t) - 'updatedAt' - 'nextAttemptAt')::text r from "IntegrationEvent" t` : `select t::text r from "${t}" t`);
  return out;
}

async function main() {
  const c = await connect(args.db ?? 'gpr');
  const refs = {};
  for (const k of ['orig', 'post-salud', 'post-doc']) if (args[k]) refs[k] = await connect(args[k]);
  const results = [], ok = (regimen, prueba, pass, detalle) => results.push({ regimen, prueba, resultado: pass ? 'OK' : 'FALLA', detalle });
  try {
    const LE = (await c.query(`select id from "LegalEntity" where code = $1`, [args['le-code'] ?? 'DEMO-GPR'])).rows[0]?.id;
    if (!LE) throw new Error('Empresa DEMO no encontrada');
    const resumen = [];
    for (const l of LOTES) {
      const cg = (await c.query(`select g.code, g.status, g."effectiveFrom", g."effectiveTo", g.description,
          (select count(*) from "PositionCatalogItem" k where k.id in (g."occupationalFamilyId", g."classificationId", g."responsibilityLevelId", g."professionalCategoryId", g."competencyProfileId") and k."legalEntityId" = $2 and k.status = 'ACTIVE')::int llaves,
          (select count(*) from "CargoCatalogItem" x join "PositionCatalogItem" k on k.id = x."catalogItemId" where x."cargoId" = g.id and x.kind = 'COMPETENCY' and k."legalEntityId" = $2)::int comp,
          (select count(*) from "CargoCatalogItem" x join "PositionCatalogItem" k on k.id = x."catalogItemId" where x."cargoId" = g.id and x.kind = 'EDUCATION_REQUIREMENT' and k."legalEntityId" = $2)::int edu,
          (select count(*) from "CargoCatalogItem" x join "PositionCatalogItem" k on k.id = x."catalogItemId" where x."cargoId" = g.id and k."legalEntityId" is distinct from $2)::int ajenos
        from "Cargo" g where g."createdBy" = $1`, [l.actor, LE])).rows;
      const from = cg.filter((r) => r.effectiveFrom.toISOString().slice(0, 10) === '2026-01-01').length;
      const to = cg.filter((r) => (l.vigenciaHasta === null ? r.effectiveTo === null : r.effectiveTo && `${r.effectiveTo.getFullYear()}-${String(r.effectiveTo.getMonth() + 1).padStart(2, '0')}-${String(r.effectiveTo.getDate()).padStart(2, '0')}` === l.vigenciaHasta)).length;
      const cat = (await c.query(`select "catalogType" t, count(*)::int n, sum((status = 'ACTIVE' and "legalEntityId" = $2 and "effectiveFrom" = date '2026-01-01' and "effectiveTo" = date '9999-12-31')::int)::int ok from "PositionCatalogItem" where "createdBy" = $1 group by 1 order by 1`, [l.actor, LE])).rows;
      const nCat = cat.reduce((n, r) => n + r.n, 0), nCatOk = cat.reduce((n, r) => n + r.ok, 0);
      const comp = cg.reduce((n, r) => n + r.comp, 0), edu = cg.reduce((n, r) => n + r.edu, 0);
      ok(l.regimen, 'Cargos presentes y activos', cg.length === l.cargos && cg.every((r) => r.status === 'ACTIVE'), `${cg.length}/${l.cargos} activos`);
      ok(l.regimen, `Vigencia 01/01/2026 – ${l.vigenciaHasta ? '31/12/9999' : 'sin término (convención DEMO de Salud)'}`, from === l.cargos && to === l.cargos, `desde ${from}/${l.cargos}; hasta ${to}/${l.cargos}`);
      ok(l.regimen, 'Cinco llaves por cargo, todas de DEMO y activas', cg.every((r) => r.llaves === 5), `${cg.reduce((n, r) => n + r.llaves, 0)} llaves (${l.cargos} × 5)`);
      ok(l.regimen, 'Asociaciones competencia/formación esperadas, sin vínculos a otras empresas', comp === l.comp && edu === l.edu && cg.every((r) => r.ajenos === 0), `${comp} competencias + ${edu} requisitos`);
      ok(l.regimen, 'Marca de régimen en la descripción', cg.every((r) => r.description.includes(l.marca)), `«${l.marca}» en ${cg.filter((r) => r.description.includes(l.marca)).length}/${cg.length}`);
      ok(l.regimen, 'Catálogos del lote en DEMO, activos y con vigencia 01/01/2026 – 31/12/9999', nCat === l.catalogos && nCatOk === nCat, `${nCatOk}/${l.catalogos} (${cat.map((r) => `${r.t} ${r.n}`).join(', ')})`);
      resumen.push({ regimen: l.regimen, lote: l.lote, cargos: cg.length, condicionales: cg.filter((r) => /Condicionada|CONDICIONAL/.test(r.description)).length, catalogosNuevos: nCat, competencias: comp, formacion: edu });
      // Filas del lote frente al estado posterior a su propia carga.
      if (l.ref && refs[l.ref]) {
        const diff = [];
        for (const [t, [sql, p]] of Object.entries(loteSets(l.actor, !!l.correccionVigencia))) { const a = await hashOf(refs[l.ref], sql, p), b = await hashOf(c, sql, p); if (a.n !== b.n || a.h !== b.h) diff.push(`${t} (${a.n}→${b.n})`); }
        ok(l.regimen, `Filas del lote idénticas al estado posterior a su carga (respaldo ${l.ref})${l.correccionVigencia ? ', salvo la vigencia corregida' : ''}`, !diff.length, diff.length ? `Cambiaron: ${diff.join(', ')}` : 'catálogos, cargos, asociaciones y bitácora del lote sin alteraciones');
        if (l.correccionVigencia) {
          const h = (await c.query(`select h.changes, g."createdBy" from "MasterDataHistory" h join "Cargo" g on g.id = h."entityId" where h."performedBy" = $1`, [CORRECCION_ACTOR])).rows;
          const keys = [...new Set(h.flatMap((x) => Object.keys(x.changes ?? {})))].sort();
          ok(l.regimen, 'Corrección de vigencia: 37 modificaciones en bitácora, solo «Vigente hasta» (y su auditoría)', h.length === 37 && h.every((x) => x.createdBy === l.actor) && keys.every((k) => ['effectiveTo', 'updatedAt', 'updatedBy'].includes(k)) && keys.includes('effectiveTo'), `${h.length} registros; campos: ${keys.join(', ')}`);
        }
      }
    }
    // Totales y descartados.
    const total = (await c.query(`select count(*)::int n from "Cargo" where "createdBy" = any($1)`, [ACTORS])).rows[0].n;
    ok('Conjunto', 'Total de cargos de los tres regímenes', total === 179, `${total}/179`);
    const desc = (await c.query(`select code from "Cargo" where code = any($1) union all select code from "PositionCatalogItem" where code = any($1)`, [DESCARTADOS])).rows;
    ok('Conjunto', 'Los 5 cargos descartados (y sus perfiles) no existen', !desc.length, desc.length ? desc.map((r) => r.code).join(', ') : DESCARTADOS.join(', '));
    const dupCode = (await c.query(`select code from "Cargo" where "createdBy" = any($1) group by code having count(*) > 1`, [ACTORS])).rows;
    const dupName = (await c.query(`select lower(btrim(name)) n, string_agg(code, ', ') codes from "Cargo" group by 1 having count(*) > 1 and bool_or("createdBy" = $1)`, [LOTES[2].actor])).rows;
    ok('Conjunto', 'Sin códigos repetidos; el Código del Trabajo no duplicó denominaciones existentes', !dupCode.length && !dupName.length, dupName.length ? JSON.stringify(dupName) : 'sin duplicados');
    if (refs.orig) {
      const a = await huellaSinLotes(refs.orig), b = await huellaSinLotes(c);
      const changed = Object.keys({ ...a, ...b }).filter((t) => JSON.stringify(a[t]) !== JSON.stringify(b[t]));
      // Bitácora de accesos: las filas originales deben seguir idénticas; las nuevas solo pueden ser consultas registradas por el API.
      const orig = new Map((await refs.orig.query('select id::text id, t::text r from dp_acceso t')).rows.map((r) => [r.id, r.r]));
      const now = (await c.query(`select id::text id, t::text r, kind, "userEmail", route, "createdAt" from dp_acceso t`)).rows;
      const altered = [...orig.keys()].filter((id) => now.find((r) => r.id === id)?.r !== orig.get(id));
      const nuevos = now.filter((r) => !orig.has(r.id));
      ok('Conjunto', 'Bitácora de accesos (dp_acceso): filas originales intactas; las nuevas son solo consultas del API', !altered.length && nuevos.every((r) => r.kind === 'CONSULTA'),
        `${orig.size} originales intactas${altered.length ? `, ALTERADAS ${altered.length}` : ''}; ${nuevos.length} nuevas: ${[...new Set(nuevos.map((r) => `${r.kind} ${r.route} por ${r.userEmail}`))].join('; ')} (${nuevos.map((r) => r.createdAt.toISOString().slice(0, 16)).join(', ')} UTC)`);
      ok('Conjunto', 'Base completa frente al estado original previo a las cargas DEMO (sin las filas de los tres lotes)', !changed.length, changed.length ? `Cambiaron: ${changed.map((t) => `${t} (${a[t]?.n}→${b[t]?.n})`).join(', ')}` : `${Object.keys(b).length} tablas idénticas`);
    }
    if (args['ref-out']) writeFileSync(args['ref-out'], JSON.stringify({ fecha: new Date().toISOString(), base: args.db ?? 'gpr', nota: 'Huella completa posterior a la carga conjunta (Salud + Docentes + Código del Trabajo); IntegrationEvent sin updatedAt/nextAttemptAt.', tablas: await huellaCompleta(c) }, null, 1));
    const fallas = results.filter((r) => r.resultado !== 'OK').length;
    const report = { fecha: new Date().toISOString(), base: args.db ?? 'gpr', referencias: Object.fromEntries(Object.keys(refs).map((k) => [k, args[k]])), resumen, pruebas: results.length, fallas, results };
    if (args.out) writeFileSync(args.out, JSON.stringify(report, null, 1), 'utf8');
    for (const r of results) console.log(`${r.resultado.padEnd(5)} [${r.regimen}] ${r.prueba} — ${r.detalle}`);
    console.log(`\nResumen: ${resumen.map((r) => `${r.lote} ${r.cargos} cargos (${r.condicionales} condicionados)`).join(' · ')}`);
    console.log(`${results.length - fallas}/${results.length} OK`);
    if (fallas) process.exitCode = 1;
  } finally { await c.end(); for (const r of Object.values(refs)) await r.end(); }
}
main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
