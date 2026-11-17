// DOC-19070 — Verificaciones de la carga de cargos del Estatuto Docente (DEMO) y huella de los datos ajenos a la operación.
//   node scripts/catalogos-demo/verifica-cargos-docentes-19070.mjs huella    --db=<base> --le-code=DEMO-GPR --out=huella.json
//   node scripts/catalogos-demo/verifica-cargos-docentes-19070.mjs verificar --db=<base> --le-code=DEMO-GPR --antes=huella.json [--out=verif.json]
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { validate, cargoDescription, cargoCompetencies, INPUT, ACTOR, BATCH, EXPECTED, CODE_RE, CARGO_RE, SHEETS } from './carga-cargos-docentes-19070.mjs';

const require = createRequire(path.join(process.cwd(), 'package.json'));
require('dotenv').config({ quiet: true });
const { Client } = require('pg');
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true]; }));

async function connect(db) { const u = new URL(process.env.DATABASE_URL); u.searchParams.delete('schema'); if (db) u.pathname = `/${db}`; const c = new Client({ connectionString: u.toString() }); await c.connect(); return c; }

/** Huella (conteo + md5) de todas las tablas públicas, excluyendo SOLO lo que crea esta operación. Los 10 valores
 *  reutilizados de Salud y todos los cargos/catálogos previos quedan DENTRO de la huella: deben resultar idénticos. */
export async function huella(c, cargoCodes) {
  const tables = (await c.query(`select tablename from pg_tables where schemaname = 'public' order by 1`)).rows.map((r) => r.tablename);
  const special = {
    PositionCatalogItem: [`select t::text r from "PositionCatalogItem" t where t."createdBy" is distinct from $1`, [ACTOR]],
    MasterDataHistory: [`select t::text r from "MasterDataHistory" t where t."performedBy" is distinct from $1`, [ACTOR]],
    Cargo: [`select t::text r from "Cargo" t where not (t.code = any($1))`, [cargoCodes]],
    CargoCatalogItem: [`select t::text r from "CargoCatalogItem" t join "Cargo" g on g.id = t."cargoId" where not (g.code = any($1))`, [cargoCodes]],
    // El proceso programado del API reprograma cada minuto los eventos retenidos (HELD): solo cambian updatedAt y
    // nextAttemptAt. Se excluyen esas dos columnas; filas y demás campos se comparan igual.
    IntegrationEvent: [`select (to_jsonb(t) - 'updatedAt' - 'nextAttemptAt')::text r from "IntegrationEvent" t`, []],
  };
  const out = {};
  for (const t of tables) {
    const [sql, params] = special[t] ?? [`select t::text r from "${t}" t`, []];
    const r = (await c.query(`select count(*)::int n, md5(coalesce(string_agg(r, E'\\n' order by r), '')) h from (${sql}) x`, params)).rows[0];
    out[t] = { n: r.n, h: r.h };
  }
  return out;
}

const day = (d) => (d == null ? null : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);

async function main() {
  const [cmd] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const data = JSON.parse(readFileSync(INPUT, 'utf8'));
  const v = validate(data);
  const cargoCodes = v.cargos.map((g) => g.code);
  const c = await connect(args.db);
  try {
    const LE = (await c.query(`select id from "LegalEntity" where code = $1`, [args['le-code']])).rows[0]?.id;
    if (!LE) throw new Error('Empresa no encontrada');
    if (cmd === 'huella') { const h = await huella(c, cargoCodes); writeFileSync(args.out, JSON.stringify(h, null, 1)); console.log(`Huella de ${Object.keys(h).length} tablas → ${args.out}`); return; }
    if (cmd !== 'verificar') throw new Error('Comando: huella | verificar');
    const results = [];
    const ok = (name, pass, detail) => results.push({ prueba: name, resultado: pass ? 'OK' : 'FALLA', detalle: detail });

    // Catálogos.
    const fileCodes = v.catalogs.flatMap((k) => k.items.map((it) => [k.type, it.code]));
    const rows = (await c.query(`select id, "catalogType", code, name, description, "legalEntityId", status, "effectiveFrom", "effectiveTo", "createdBy", attributes from "PositionCatalogItem" where (("catalogType", code)) in (select * from unnest($1::text[], $2::text[]))`,
      [fileCodes.map((x) => x[0]), fileCodes.map((x) => x[1])])).rows;
    const byKey = new Map(rows.map((r) => [`${r.catalogType}|${r.code}`, r]));
    for (const k of v.catalogs) {
      const found = k.items.filter((it) => byKey.has(`${k.type}|${it.code}`));
      const nuevos = found.filter((it) => byKey.get(`${k.type}|${it.code}`).createdBy === ACTOR).length;
      ok(`1. ${k.label}: ${k.expected} registros presentes`, found.length === k.expected, `${found.length}/${k.expected} (nuevos de este lote ${nuevos}, reutilizados ${found.length - nuevos})`);
    }
    const reused = rows.filter((r) => r.createdBy !== ACTOR);
    ok('1b. Reutilizados: 10 (6 niveles de responsabilidad + 4 competencias de la matriz Salud), sin duplicar', reused.length === 10 && reused.filter((r) => r.catalogType === 'RESPONSIBILITY_LEVEL').length === 6 && reused.filter((r) => r.catalogType === 'COMPETENCY').length === 4,
      reused.map((r) => r.code).join(', '));
    ok('2. 205 registros de catálogo en la empresa DEMO (ID interno)', rows.length === 205 && rows.every((r) => r.legalEntityId === LE), `${rows.filter((r) => r.legalEntityId === LE).length}/205`);
    ok('3. Estado Activo', rows.every((r) => r.status === 'ACTIVE'), `${rows.filter((r) => r.status === 'ACTIVE').length}/205`);
    ok('4. Vigencia 01/01/2026 – 31/12/9999 (columna date, sin desplazamiento de zona horaria)', rows.every((r) => day(r.effectiveFrom) === '2026-01-01' && day(r.effectiveTo) === '9999-12-31'),
      (await c.query(`select count(*)::int n from "PositionCatalogItem" where id = any($1) and "effectiveFrom" = date '2026-01-01' and "effectiveTo" = date '9999-12-31'`, [rows.map((r) => r.id)])).rows[0].n + '/205 (comparación en SQL)');
    const dups = (await c.query(`select "catalogType", code, count(*) from "PositionCatalogItem" where code = any($1) group by 1,2 having count(*) > 1`, [rows.map((r) => r.code)])).rows;
    ok('5. Códigos únicos por catálogo y conformes (DEMO- + 1 a 6 letras)', !dups.length && rows.every((r) => CODE_RE.test(r.code)), `duplicados ${dups.length}; longitud máx ${Math.max(...rows.map((r) => r.code.length))}`);
    const textBad = v.catalogs.flatMap((k) => k.items.filter((it) => { const r = byKey.get(`${k.type}|${it.code}`); return r && r.createdBy === ACTOR && (r.name !== it.name || r.description !== it.description); }).map((it) => it.code));
    ok('6. Denominación y descripción íntegras (tildes y ñ) en los 195 insertados', !textBad.length, textBad.length ? textBad.join(', ') : `${rows.filter((r) => /[áéíóúñÁÉÍÓÚÑü]/.test(r.name + r.description)).length} registros con caracteres acentuados verificados byte a byte`);
    const reusedNameBad = reused.filter((r) => v.byType[r.catalogType].get(r.code).name !== r.name);
    ok('6b. Reutilizados: misma denominación; descripción original preservada (no sobrescrita)', !reusedNameBad.length && reused.filter((r) => r.catalogType === 'RESPONSIBILITY_LEVEL').every((r) => r.description !== v.byType.RESPONSIBILITY_LEVEL.get(r.code).description && r.createdBy !== ACTOR),
      'las 6 definiciones de Salud conservan su texto; la huella (prueba 13) confirma que no cambiaron');

    // Perfil ↔ competencia.
    const profiles = rows.filter((r) => r.catalogType === 'COMPETENCY_PROFILE');
    let pcOk = 0, pcBad = [];
    for (const p of profiles) {
      const want = (v.profileComps.get(p.code) ?? []).map((x) => `${x.codigo}|${x.tipo}`).sort();
      const got = (p.attributes?.competencias ?? []).map((x) => `${x.codigo}|${x.tipo}`).sort();
      const idsOk = (p.attributes?.competencias ?? []).every((x) => byKey.get(`COMPETENCY|${x.codigo}`)?.id === x.id);
      if (JSON.stringify(want) === JSON.stringify(got) && idsOk) pcOk += got.length; else pcBad.push(p.code);
    }
    ok('7. 431 relaciones perfil–competencia, exactas y referencialmente válidas', pcOk === EXPECTED.perfilCompetencia && !pcBad.length, pcBad.length ? `perfiles con diferencias: ${pcBad.join(', ')}` : `${pcOk} en ${profiles.length} perfiles`);
    const refBad = profiles.filter((p) => { const g = v.cargos.find((x) => x.prof === p.code); const r = p.attributes?.cargoReferencia; return !r || r.codigo !== g.code || r.aplicabilidad !== g.aplic || r.funcionEstatutaria !== g.funcion || (r.formacion ?? []).length !== (v.cargoEdu.get(g.code) ?? []).length; });
    ok('7b. Perfil: referencia al cargo con función, aplicabilidad y papel de cada requisito', !refBad.length, refBad.length ? refBad.map((p) => p.code).join(', ') : '44/44');

    // Cargos.
    const cg = (await c.query(`select g.*, (select json_agg(json_build_object('kind', x.kind, 'code', k.code, 'le', k."legalEntityId")) from "CargoCatalogItem" x join "PositionCatalogItem" k on k.id = x."catalogItemId" where x."cargoId" = g.id) links,
        f.code fam, cl.code cls, rs.code resp, ca.code cat, pr.code prof, f."legalEntityId" fle, cl."legalEntityId" clle, rs."legalEntityId" rsle, ca."legalEntityId" cale, pr."legalEntityId" prle
      from "Cargo" g left join "PositionCatalogItem" f on f.id = g."occupationalFamilyId" left join "PositionCatalogItem" cl on cl.id = g."classificationId" left join "PositionCatalogItem" rs on rs.id = g."responsibilityLevelId"
        left join "PositionCatalogItem" ca on ca.id = g."professionalCategoryId" left join "PositionCatalogItem" pr on pr.id = g."competencyProfileId" where g.code = any($1)`, [cargoCodes])).rows;
    const cgBy = new Map(cg.map((r) => [r.code, r]));
    ok('8. 44 cargos creados, Activo, código DEMO- + 5 letras', cg.length === 44 && cg.every((r) => r.status === 'ACTIVE' && CARGO_RE.test(r.code)), `${cg.length}/44`);
    const vig = (await c.query(`select count(*)::int n from "Cargo" where code = any($1) and "effectiveFrom" = timestamp '2026-01-01 00:00:00' and "effectiveTo" = timestamp '9999-12-31 00:00:00'`, [cargoCodes])).rows[0].n;
    ok('8b. Vigencia de los cargos 01/01/2026 – 31/12/9999', vig === 44, `${vig}/44`);
    const txtBad = v.cargos.filter((g) => { const r = cgBy.get(g.code); return !r || r.name !== g.name || r.description !== cargoDescription(g) || !r.description.startsWith(g.desc) || r.educationRequirements !== g.habil || r.competencies !== cargoCompetencies(g); }).map((g) => g.code);
    ok('8c. Denominación, descripción íntegra, habilitación específica y competencias textuales', !txtBad.length, txtBad.length ? txtBad.join(', ') : '44/44 idénticos al Excel');
    const keyBad = v.cargos.filter((g) => { const r = cgBy.get(g.code); return !r || r.fam !== g.fam || r.cls !== g.cls || r.resp !== g.resp || r.cat !== g.cat || r.prof !== g.prof || [r.fle, r.clle, r.rsle, r.cale, r.prle].some((x) => x !== LE); }).map((g) => g.code);
    ok('9. 44 vínculos de cargos: 5 llaves exactas, todas de la empresa DEMO', !keyBad.length, keyBad.length ? keyBad.join(', ') : '220 llaves (44 × 5)');
    let nComp = 0, nEdu = 0; const linkBad = [];
    for (const g of v.cargos) {
      const L = cgBy.get(g.code)?.links ?? [];
      const comp = L.filter((x) => x.kind === 'COMPETENCY').map((x) => x.code).sort(), edu = L.filter((x) => x.kind === 'EDUCATION_REQUIREMENT').map((x) => x.code).sort();
      const wc = (v.profileComps.get(g.prof) ?? []).map((x) => x.codigo).sort(), we = (v.cargoEdu.get(g.code) ?? []).map((x) => x.codigo).sort();
      if (JSON.stringify(comp) !== JSON.stringify(wc) || JSON.stringify(edu) !== JSON.stringify(we) || L.some((x) => x.le !== LE)) linkBad.push(g.code);
      nComp += comp.length; nEdu += edu.length;
    }
    ok('10. Cargo–competencia 431 y cargo–formación 92, exactas, sin duplicados ni vínculos a otras empresas', !linkBad.length && nComp === 431 && nEdu === 92, linkBad.length ? linkBad.join(', ') : `${nComp} competencias + ${nEdu} requisitos = ${nComp + nEdu}`);
    const cond = cg.filter((r) => r.description.includes('Aplicabilidad: Condicionada')), dir = cg.filter((r) => r.description.includes('Aplicabilidad: Directa'));
    const wantCond = new Set(v.cargos.filter((g) => g.aplic === 'Condicionada').map((g) => g.code));
    ok('11. Separación de los 14 cargos Condicionada (marca en el cargo y en el perfil)', cond.length === 14 && dir.length === 30 && cond.every((r) => wantCond.has(r.code)), `Condicionada: ${cond.map((r) => r.code).join(', ')}`);
    const excl = body(data['Fuera de alcance']).map((r) => String(r[0]).toLowerCase());
    const exclLoaded = (await c.query(`select code, name from "Cargo" where "createdBy" = $1 and lower(name) = any($2)`, [ACTOR, excl])).rows;
    ok('11b. Cargos «Fuera de alcance» no dados de alta como 19.070', !exclLoaded.length, `${excl.length} exclusiones revisadas; Inspector/a general docente ≠ Inspector/a de patio`);

    // Visibilidad en la UI (mismas consultas que los endpoints de lista y búsqueda).
    const vis = [];
    for (const [, type] of SHEETS) vis.push((await c.query(`select count(*)::int n from "PositionCatalogItem" where "catalogType" = $1 and status = 'ACTIVE' and code = any($2)`, [type, v.catalogs.find((k) => k.type === type).items.map((i) => i.code)])).rows[0].n);
    ok('12. Listas desplegables (GET /position-catalogs/:type?status=ACTIVE) muestran los 7 catálogos', vis.join(',') === '14,4,6,8,12,117,44', vis.join(','));
    const s1 = (await c.query(`select count(*)::int n from "Cargo" where code ilike 'DEMO-DIRES' or name ilike '%inspector/a general docente%'`)).rows[0].n;
    ok('12b. Cargo localizable por código y por denominación', s1 === 2, `${s1} coincidencias (DEMO-DIRES / «Inspector/a general docente»)`);

    // Bitácora.
    const hist = (await c.query(`select entity, action, count(*)::int n from "MasterDataHistory" where "performedBy" = $1 group by 1,2 order by 1,2`, [ACTOR])).rows;
    const n = (e, a) => hist.find((h) => h.entity === e && h.action === a)?.n ?? 0;
    ok('12c. Bitácora: 195 altas de catálogo, 44 altas de cargo, 44 modificaciones de asociaciones e importación por mantenedor', n('PositionCatalogItem', 'CREACION') === 195 && n('Cargo', 'CREACION') === 44 && n('Cargo', 'MODIFICACION') === 44 && n('ImportacionMaestros', 'IMPORTACION') % 7 === 0,
      hist.map((h) => `${h.entity}/${h.action} ${h.n}`).join(' · '));

    // Huella.
    const before = JSON.parse(readFileSync(args.antes, 'utf8')), after = await huella(c, cargoCodes);
    const changed = Object.keys({ ...before, ...after }).filter((t) => JSON.stringify(before[t]) !== JSON.stringify(after[t]));
    ok('13. Sin cambios fuera del alcance (huella de todas las tablas; incluye Salud, Imaginadem, contratos, nómina, roles y usuarios)', !changed.length, changed.length ? `Cambiaron: ${changed.join(', ')}` : `${Object.keys(after).length} tablas idénticas`);

    const fallas = results.filter((r) => r.resultado !== 'OK').length;
    const report = { lote: BATCH, base: args.db, fecha: new Date().toISOString(), pruebas: results.length, fallas, results };
    if (args.out) writeFileSync(args.out, JSON.stringify(report, null, 1), 'utf8');
    for (const r of results) console.log(`${r.resultado.padEnd(5)} ${r.prueba} — ${r.detalle}`);
    console.log(`\n${results.length - fallas}/${results.length} OK`);
    if (fallas) process.exitCode = 1;
  } finally { await c.end(); }
}
const body = (rows) => (rows ?? []).slice(1).filter((r) => r.some((x) => x != null && String(x).trim() !== ''));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
