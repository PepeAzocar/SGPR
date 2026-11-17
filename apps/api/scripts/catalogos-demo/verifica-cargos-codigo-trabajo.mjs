// CT-DEMO — Verificaciones de la carga de cargos del Código del Trabajo (DEMO) y huella de los datos ajenos a la operación.
//   node scripts/catalogos-demo/verifica-cargos-codigo-trabajo.mjs huella    --db=<base> --le-code=DEMO-GPR --out=huella.json
//   node scripts/catalogos-demo/verifica-cargos-codigo-trabajo.mjs verificar --db=<base> --le-code=DEMO-GPR --antes=huella.json [--out=verif.json]
// Los pendientes esperados se calculan con la misma regla del importador: cargos del archivo cuya denominación ya existe
// en otro cargo (no creado por este lote), y sus perfiles.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { validate, cargoDescription, cargoCompetencies, INPUT, ACTOR, BATCH, CODE_RE, CARGO_RE, SHEETS, APLICABILIDAD } from './carga-cargos-codigo-trabajo.mjs';

const require = createRequire(path.join(process.cwd(), 'package.json'));
require('dotenv').config({ quiet: true });
const { Client } = require('pg');
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true]; }));
async function connect(db) { const u = new URL(process.env.DATABASE_URL); u.searchParams.delete('schema'); if (db) u.pathname = `/${db}`; const c = new Client({ connectionString: u.toString() }); await c.connect(); return c; }
const body = (rows) => (rows ?? []).slice(1).filter((r) => r.some((x) => x != null && String(x).trim() !== ''));
const day = (d) => (d == null ? null : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);

/** Huella de todas las tablas públicas; excluye SOLO lo creado por este lote (los reutilizados quedan dentro). */
export async function huella(c, cargoCodes) {
  const tables = (await c.query(`select tablename from pg_tables where schemaname = 'public' order by 1`)).rows.map((r) => r.tablename);
  const special = {
    PositionCatalogItem: [`select t::text r from "PositionCatalogItem" t where t."createdBy" is distinct from $1`, [ACTOR]],
    MasterDataHistory: [`select t::text r from "MasterDataHistory" t where t."performedBy" is distinct from $1`, [ACTOR]],
    Cargo: [`select t::text r from "Cargo" t where t."createdBy" is distinct from $1`, [ACTOR]],
    CargoCatalogItem: [`select t::text r from "CargoCatalogItem" t join "Cargo" g on g.id = t."cargoId" where g."createdBy" is distinct from $1`, [ACTOR]],
    // El proceso programado del API reprograma cada minuto los eventos retenidos (solo updatedAt y nextAttemptAt).
    IntegrationEvent: [`select (to_jsonb(t) - 'updatedAt' - 'nextAttemptAt')::text r from "IntegrationEvent" t`, []],
  };
  void cargoCodes;
  const out = {};
  for (const t of tables) {
    const [sql, params] = special[t] ?? [`select t::text r from "${t}" t`, []];
    const r = (await c.query(`select count(*)::int n, md5(coalesce(string_agg(r, E'\\n' order by r), '')) h from (${sql}) x`, params)).rows[0];
    out[t] = { n: r.n, h: r.h };
  }
  return out;
}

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

    // Pendientes esperados (misma regla que el importador).
    const pendCargo = new Set();
    for (const g of v.cargos) if ((await c.query(`select 1 from "Cargo" where lower(btrim(name)) = lower($1) and code <> $2 and "createdBy" is distinct from $3`, [g.name, g.code, ACTOR])).rowCount) pendCargo.add(g.code);
    const pendProf = new Set(v.cargos.filter((g) => pendCargo.has(g.code)).map((g) => g.prof));
    const okCargos = v.cargos.filter((g) => !pendCargo.has(g.code));
    const wantPC = okCargos.reduce((n, g) => n + (v.profileComps.get(g.prof)?.length ?? 0), 0), wantCF = okCargos.reduce((n, g) => n + (v.cargoEdu.get(g.code)?.length ?? 0), 0);

    // Catálogos.
    const fileCodes = v.catalogs.flatMap((k) => k.items.map((it) => [k.type, it.code]));
    const rows = (await c.query(`select id, "catalogType", code, name, description, "legalEntityId", status, "effectiveFrom", "effectiveTo", "createdBy", attributes from "PositionCatalogItem" where (("catalogType", code)) in (select * from unnest($1::text[], $2::text[]))`,
      [fileCodes.map((x) => x[0]), fileCodes.map((x) => x[1])])).rows;
    const byKey = new Map(rows.map((r) => [`${r.catalogType}|${r.code}`, r]));
    for (const k of v.catalogs) {
      const exp = k.items.filter((it) => !(k.type === 'COMPETENCY_PROFILE' && pendProf.has(it.code)));
      const found = exp.filter((it) => byKey.has(`${k.type}|${it.code}`));
      const nuevos = found.filter((it) => byKey.get(`${k.type}|${it.code}`).createdBy === ACTOR).length;
      const extra = k.items.filter((it) => k.type === 'COMPETENCY_PROFILE' && pendProf.has(it.code) && byKey.has(`${k.type}|${it.code}`)).length;
      ok(`1. ${k.label}: ${k.expected} filas procesadas`, found.length === exp.length && !extra, `${found.length} presentes (nuevos ${nuevos}, reutilizados ${found.length - nuevos})${k.items.length - exp.length ? `, pendientes ${k.items.length - exp.length} sin crear` : ''}`);
    }
    const reused = rows.filter((r) => r.createdBy !== ACTOR);
    const sugeridos = v.catalogs.flatMap((k) => k.items.filter((it) => it.accionSugerida === 'REUTILIZAR_SIN_SOBRESCRIBIR').map((it) => `${k.type}|${it.code}`));
    ok('1b. Los 34 REUTILIZAR_SIN_SOBRESCRIBIR existen y se reutilizaron, sin duplicar ni sobrescribir', reused.length === 34 && sugeridos.every((k) => byKey.get(k)?.createdBy !== ACTOR),
      `${reused.length} reutilizados: ${reused.filter((r) => r.catalogType === 'RESPONSIBILITY_LEVEL').length} niveles, ${reused.filter((r) => r.catalogType === 'COMPETENCY').length} competencias, ${reused.filter((r) => r.catalogType === 'OCCUPATIONAL_FAMILY').length} familia`);
    ok('2. Catálogos en la empresa DEMO (ID interno)', rows.every((r) => r.legalEntityId === LE), `${rows.filter((r) => r.legalEntityId === LE).length}/${rows.length}`);
    ok('3. Estado Activo', rows.every((r) => r.status === 'ACTIVE'), `${rows.filter((r) => r.status === 'ACTIVE').length}/${rows.length}`);
    const vig = (await c.query(`select count(*)::int n from "PositionCatalogItem" where id = any($1) and "effectiveFrom" = date '2026-01-01' and "effectiveTo" = date '9999-12-31'`, [rows.map((r) => r.id)])).rows[0].n;
    ok('4. Vigencia 01/01/2026 – 31/12/9999 (tipo date admite 9999; sin desplazamiento horario)', vig === rows.length && rows.every((r) => day(r.effectiveFrom) === '2026-01-01' && day(r.effectiveTo) === '9999-12-31'), `${vig}/${rows.length} (comparación en SQL)`);
    const dups = (await c.query(`select "catalogType", code from "PositionCatalogItem" where code = any($1) group by 1,2 having count(*) > 1`, [rows.map((r) => r.code)])).rows;
    const equiv = (await c.query(`select "catalogType", lower(btrim(name)) n, count(*) from "PositionCatalogItem" where "legalEntityId" = $1 and "createdBy" = $2 group by 1,2 having count(*) > 1`, [LE, ACTOR])).rows;
    ok('5. Códigos únicos por catálogo y conformes; sin denominaciones duplicadas creadas por el lote', !dups.length && !equiv.length && rows.every((r) => CODE_RE.test(r.code)), `duplicados ${dups.length}; equivalentes ${equiv.length}`);
    const textBad = v.catalogs.flatMap((k) => k.items.filter((it) => { const r = byKey.get(`${k.type}|${it.code}`); return r && r.createdBy === ACTOR && (r.name !== it.name || r.description !== it.description); }).map((it) => it.code));
    ok('6. Denominación y descripción íntegras (tildes y ñ) en los insertados', !textBad.length, textBad.length ? textBad.join(', ') : `${rows.filter((r) => r.createdBy === ACTOR).length} insertados idénticos al Excel`);

    // Perfil ↔ competencia.
    const profiles = rows.filter((r) => r.catalogType === 'COMPETENCY_PROFILE');
    let pcOk = 0; const pcBad = [];
    for (const p of profiles) {
      const want = (v.profileComps.get(p.code) ?? []).map((x) => `${x.codigo}|${x.tipo}`).sort();
      const got = (p.attributes?.competencias ?? []).map((x) => `${x.codigo}|${x.tipo}`).sort();
      const idsOk = (p.attributes?.competencias ?? []).every((x) => byKey.get(`COMPETENCY|${x.codigo}`)?.id === x.id);
      if (JSON.stringify(want) === JSON.stringify(got) && idsOk) pcOk += got.length; else pcBad.push(p.code);
    }
    ok(`7. Perfil–competencia: ${wantPC} de 927 (las demás pertenecen a perfiles pendientes)`, pcOk === wantPC && !pcBad.length, pcBad.length ? pcBad.join(', ') : `${pcOk} en ${profiles.length} perfiles`);
    const refBad = profiles.filter((p) => { const g = v.cargos.find((x) => x.prof === p.code); const r = p.attributes?.cargoReferencia; return !r || r.codigo !== g.code || r.area !== g.area || r.aplicabilidad !== g.aplic || r.controlLegalPrevio !== g.regimen.controlLegalPrevio || r.estadoValidacion !== g.regimen.estadoValidacion || (r.formacion ?? []).length !== (v.cargoEdu.get(g.code) ?? []).length; });
    ok('7b. «Verificación régimen» registrada en el perfil (condición, control legal previo, estado)', !refBad.length, refBad.length ? refBad.map((p) => p.code).join(', ') : `${profiles.length}/${profiles.length}`);

    // Cargos.
    const cg = (await c.query(`select g.*, (select json_agg(json_build_object('kind', x.kind, 'code', k.code, 'le', k."legalEntityId")) from "CargoCatalogItem" x join "PositionCatalogItem" k on k.id = x."catalogItemId" where x."cargoId" = g.id) links,
        f.code fam, cl.code cls, rs.code resp, ca.code cat, pr.code prof, f."legalEntityId" fle, cl."legalEntityId" clle, rs."legalEntityId" rsle, ca."legalEntityId" cale, pr."legalEntityId" prle
      from "Cargo" g left join "PositionCatalogItem" f on f.id = g."occupationalFamilyId" left join "PositionCatalogItem" cl on cl.id = g."classificationId" left join "PositionCatalogItem" rs on rs.id = g."responsibilityLevelId"
        left join "PositionCatalogItem" ca on ca.id = g."professionalCategoryId" left join "PositionCatalogItem" pr on pr.id = g."competencyProfileId" where g.code = any($1)`, [cargoCodes])).rows;
    const cgBy = new Map(cg.map((r) => [r.code, r]));
    ok(`8. Cargos creados ${okCargos.length} y pendientes ${pendCargo.size} (denominación coincidente), Activo, DEMO- + 5 letras`, cg.length === okCargos.length && okCargos.every((g) => cgBy.has(g.code)) && [...pendCargo].every((k) => !cgBy.has(k)) && cg.every((r) => r.status === 'ACTIVE' && CARGO_RE.test(r.code) && r.createdBy === ACTOR),
      `${cg.length} creados; pendientes: ${[...pendCargo].join(', ') || 'ninguno'}`);
    const vigC = (await c.query(`select count(*)::int n from "Cargo" where code = any($1) and "effectiveFrom" = timestamp '2026-01-01 00:00:00' and "effectiveTo" = timestamp '9999-12-31 00:00:00'`, [cargoCodes])).rows[0].n;
    ok('8b. Vigencia de los cargos 01/01/2026 – 31/12/9999', vigC === cg.length, `${vigC}/${cg.length}`);
    const txtBad = okCargos.filter((g) => { const r = cgBy.get(g.code); return !r || r.name !== g.name || r.description !== cargoDescription(g) || !r.description.startsWith(g.desc) || r.educationRequirements !== g.habil || r.competencies !== cargoCompetencies(g); }).map((g) => g.code);
    ok('8c. Denominación, descripción íntegra, habilitación, competencias y observaciones de régimen', !txtBad.length, txtBad.length ? txtBad.join(', ') : `${okCargos.length}/${okCargos.length} idénticos al Excel`);
    const keyBad = okCargos.filter((g) => { const r = cgBy.get(g.code); return !r || r.fam !== g.fam || r.cls !== g.cls || r.resp !== g.resp || r.cat !== g.cat || r.prof !== g.prof || [r.fle, r.clle, r.rsle, r.cale, r.prle].some((x) => x !== LE); }).map((g) => g.code);
    ok('9. Vínculos de cargos: 5 llaves exactas, todas de DEMO', !keyBad.length, keyBad.length ? keyBad.join(', ') : `${okCargos.length} cargos × 5 = ${okCargos.length * 5} llaves`);
    let nComp = 0, nEdu = 0; const linkBad = [];
    for (const g of okCargos) {
      const L = cgBy.get(g.code)?.links ?? [];
      const comp = L.filter((x) => x.kind === 'COMPETENCY').map((x) => x.code).sort(), edu = L.filter((x) => x.kind === 'EDUCATION_REQUIREMENT').map((x) => x.code).sort();
      if (JSON.stringify(comp) !== JSON.stringify((v.profileComps.get(g.prof) ?? []).map((x) => x.codigo).sort()) || JSON.stringify(edu) !== JSON.stringify((v.cargoEdu.get(g.code) ?? []).map((x) => x.codigo).sort()) || L.some((x) => x.le !== LE)) linkBad.push(g.code);
      nComp += comp.length; nEdu += edu.length;
    }
    ok(`10. Cargo–competencia ${wantPC} y cargo–formación ${wantCF} (de 927 / 106), exactas y sin duplicados`, !linkBad.length && nComp === wantPC && nEdu === wantCF, linkBad.length ? linkBad.join(', ') : `${nComp} + ${nEdu} = ${nComp + nEdu}`);
    const condBad = okCargos.filter((g) => { const r = cgBy.get(g.code); return g.area !== 'Administración' ? !r.description.includes(`Aplicabilidad: ${APLICABILIDAD[g.area]}`) || !r.description.includes('CONDICIONAL') : r.description.includes('CONDICIONAL'); });
    const nCond = cg.filter((r) => r.description.includes('Aplicabilidad: CONDICIONAL')).length, wantCond = okCargos.filter((g) => g.area !== 'Administración').length;
    ok(`11. Educación/Salud marcados CONDICIONAL (${wantCond} creados de 18) y Administración «CT sujeto a validación»`, !condBad.length && nCond === wantCond, `CONDICIONAL: ${cg.filter((r) => r.description.includes('Aplicabilidad: CONDICIONAL')).map((r) => r.code).join(', ')}`);
    const excl = body(data['Fuera de alcance']).map((r) => String(r[0]).toLowerCase());
    const nCreated = (await c.query(`select count(*)::int n from "Cargo" where "createdBy" = $1`, [ACTOR])).rows[0].n;
    const exclLoaded = (await c.query(`select code from "Cargo" where "createdBy" = $1 and lower(name) = any($2)`, [ACTOR, excl])).rows;
    ok('11b. «Fuera de alcance» no origina cargos y no hay cargos fuera del archivo', !exclLoaded.length && nCreated === cg.length, `${excl.length} exclusiones revisadas; ${nCreated} cargos del lote = ${cg.length} del archivo`);

    // Visibilidad (mismas consultas que los endpoints de lista y búsqueda).
    const vis = [];
    for (const [, type] of SHEETS) vis.push((await c.query(`select count(*)::int n from "PositionCatalogItem" where "catalogType" = $1 and status = 'ACTIVE' and "legalEntityId" = $2 and code = any($3)`, [type, LE, v.catalogs.find((k) => k.type === type).items.map((i) => i.code)])).rows[0].n);
    const wantVis = v.catalogs.map((k) => k.items.length - (k.type === 'COMPETENCY_PROFILE' ? pendProf.size : 0)).join(',');
    ok('12. Desplegables: GET /position-catalogs/:type?status=ACTIVE&legalEntityId=DEMO muestran los 7 catálogos', vis.join(',') === wantVis, vis.join(','));
    const s1 = (await c.query(`select count(*)::int n from "Cargo" where code ilike 'DEMO-GEREG' or name ilike '%director/a de personas%'`)).rows[0].n;
    ok('12b. Cargo localizable por código y por denominación', s1 === 2, `${s1} coincidencias (DEMO-GEREG / «Director/a de Personas»)`);

    // Bitácora.
    const hist = (await c.query(`select entity, action, count(*)::int n from "MasterDataHistory" where "performedBy" = $1 group by 1,2 order by 1,2`, [ACTOR])).rows;
    const n = (e, a) => hist.find((h) => h.entity === e && h.action === a)?.n ?? 0;
    const nIns = rows.filter((r) => r.createdBy === ACTOR).length;
    ok('12c. Bitácora: altas de catálogo, altas de cargo, modificaciones de asociaciones e importación por mantenedor', n('PositionCatalogItem', 'CREACION') === nIns && n('Cargo', 'CREACION') === cg.length && n('Cargo', 'MODIFICACION') === cg.length && n('ImportacionMaestros', 'IMPORTACION') % 7 === 0 && !hist.some((h) => h.action === 'MODIFICACION' && h.entity === 'PositionCatalogItem'),
      hist.map((h) => `${h.entity}/${h.action} ${h.n}`).join(' · '));

    // Huella.
    const before = JSON.parse(readFileSync(args.antes, 'utf8')), after = await huella(c, cargoCodes);
    const changed = Object.keys({ ...before, ...after }).filter((t) => JSON.stringify(before[t]) !== JSON.stringify(after[t]));
    ok('13. Sin cambios fuera del alcance (Salud, Docentes, Imaginadem, contratos, nómina, roles y usuarios)', !changed.length, changed.length ? `Cambiaron: ${changed.join(', ')}` : `${Object.keys(after).length} tablas idénticas`);

    const fallas = results.filter((r) => r.resultado !== 'OK').length;
    const report = { lote: BATCH, base: args.db, fecha: new Date().toISOString(), pendientesEsperados: { cargos: [...pendCargo], perfiles: [...pendProf] }, pruebas: results.length, fallas, results };
    if (args.out) writeFileSync(args.out, JSON.stringify(report, null, 1), 'utf8');
    for (const r of results) console.log(`${r.resultado.padEnd(5)} ${r.prueba} — ${r.detalle}`);
    console.log(`\n${results.length - fallas}/${results.length} OK`);
    if (fallas) process.exitCode = 1;
  } finally { await c.end(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
