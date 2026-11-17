// CAT-DEMO — Verificaciones de la carga de 7 catálogos DEMO y huella de los datos ajenos a la operación.
// Uso (desde apps/api):
//   node scripts/catalogos-demo/verifica-catalogos-demo.mjs huella --db=<base> --le-code=DEMO-GPR --out=huella.json
//   node scripts/catalogos-demo/verifica-catalogos-demo.mjs verificar --db=<base> --le-code=DEMO-GPR --antes=huella.json [--out=verif.json]
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { validate, SHEETS } from './carga-catalogos-demo.mjs';

const require = createRequire(path.join(process.cwd(), 'package.json'));
require('dotenv').config({ quiet: true });
const { Client } = require('pg');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const [cmd, ...rest] = process.argv.slice(2);
const args = Object.fromEntries(rest.map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true]; }));
const ACTOR = 'CAT-DEMO carga masiva local (operación autorizada por el responsable GPR)';

async function connect(db) { const u = new URL(process.env.DATABASE_URL); u.searchParams.delete('schema'); if (db) u.pathname = `/${db}`; const c = new Client({ connectionString: u.toString() }); await c.connect(); return c; }

/** Huella (conteo + md5 ordenado) de todo lo que la carga NO debe tocar. */
async function huella(c, LE, cargoCodes) {
  const tables = (await c.query(`select tablename from pg_tables where schemaname = 'public' order by 1`)).rows.map((r) => r.tablename);
  const out = {};
  // [consulta, parámetros]: se excluye SOLO lo que pertenece a la operación (registros DEMO del catálogo, bitácora
  // del actor de la carga y los 37 cargos del archivo con sus asociaciones); los demás cargos deben quedar idénticos.
  const special = {
    PositionCatalogItem: [`select t::text r from "PositionCatalogItem" t where t."legalEntityId" is distinct from $1`, [LE]],
    MasterDataHistory: [`select t::text r from "MasterDataHistory" t where t."performedBy" is distinct from $1`, [ACTOR]],
    Cargo: [`select t::text r from "Cargo" t where not (t.code = any($1))`, [cargoCodes]],
    CargoCatalogItem: [`select t::text r from "CargoCatalogItem" t join "Cargo" g on g.id = t."cargoId" where not (g.code = any($1))`, [cargoCodes]],
    // Igual que DOC-19070 y CT-DEMO: el proceso programado del API reprograma cada minuto los eventos retenidos (solo
    // updatedAt y nextAttemptAt); se excluyen esas dos columnas, filas y demás campos se comparan igual.
    IntegrationEvent: [`select (to_jsonb(t) - 'updatedAt' - 'nextAttemptAt')::text r from "IntegrationEvent" t`, []],
  };
  for (const t of tables) {
    const [sql, params] = special[t] ?? [`select t::text r from "${t}" t`, []];
    const r = (await c.query(`select count(*)::int n, md5(coalesce(string_agg(r, E'\\n' order by r), '')) h from (${sql}) x`, params)).rows[0];
    out[t] = { n: r.n, h: r.h };
  }
  return out;
}

async function main() {
  const c = await connect(args.db);
  try {
    const LE = (await c.query(`select id from "LegalEntity" where code = $1`, [args['le-code']])).rows[0]?.id;
    if (!LE) throw new Error('Empresa no encontrada');
    const data = JSON.parse(readFileSync(args.input ?? path.join(HERE, 'GPR_DEMO_catalogos_7_parametros.json'), 'utf8'));
    const v = validate(data);
    const cargoCodes = v.cargoLinks.map((l) => l.code);
    if (cmd === 'huella') { const h = await huella(c, LE, cargoCodes); writeFileSync(args.out, JSON.stringify(h, null, 1)); console.log(`Huella de ${Object.keys(h).length} tablas → ${args.out}`); return; }
    const res = [], ok = (name, pass, detail) => res.push({ prueba: name, resultado: pass ? 'OK' : 'FALLA', detalle: detail });
    const types = SHEETS.map((s) => s[1]);
    const rows = (await c.query(`select id, "catalogType" t, code, name, description, "legalEntityId" le, status, "effectiveFrom"::text f, "effectiveTo"::text tt, attributes, "parentId" from "PositionCatalogItem" where code like 'DEMO-%' and "catalogType" = any($1)`, [types])).rows;
    const fileCodes = new Set(v.catalogs.flatMap((k) => k.items.map((i) => `${k.type}|${i.code}`)));
    const loaded = rows.filter((r) => fileCodes.has(`${r.t}|${r.code}`));
    ok('1. 310 registros de catálogo presentes', loaded.length === 310, `${loaded.length} de 310`);
    for (const k of v.catalogs) { const n = loaded.filter((r) => r.t === k.type).length; ok(`1.${k.type} conteo`, n === k.expected, `${k.label}: ${n}/${k.expected}`); }
    ok('2. Estado ACTIVE en todos', loaded.every((r) => r.status === 'ACTIVE'), `${loaded.filter((r) => r.status !== 'ACTIVE').length} distintos`);
    ok('3. Vigencia 2026-01-01 → 9999-12-31 exacta', loaded.every((r) => r.f === '2026-01-01' && r.tt === '9999-12-31'), [...new Set(loaded.map((r) => `${r.f}→${r.tt}`))].join(', '));
    ok('4. Asociados a la empresa DEMO (id interno)', loaded.every((r) => r.le === LE), `legalEntityId = ${LE}`);
    const codes = loaded.map((r) => r.code);
    ok('5. Sin códigos duplicados (global en los 7 catálogos)', new Set(codes).size === codes.length, `${codes.length} códigos, ${new Set(codes).size} distintos`);
    const dupDb = (await c.query(`select "catalogType", code, count(*) from "PositionCatalogItem" group by 1,2 having count(*) > 1`)).rows;
    ok('5b. Unicidad (catalogType, code) en toda la tabla', dupDb.length === 0, `${dupDb.length} duplicados`);
    const byKey = new Map(loaded.map((r) => [`${r.t}|${r.code}`, r]));
    const textDiff = v.catalogs.flatMap((k) => k.items.filter((i) => { const r = byKey.get(`${k.type}|${i.code}`); return !r || r.name !== i.name || r.description !== i.description; }).map((i) => i.code));
    ok('6. Denominación y descripción idénticas al Excel (Unicode/tildes)', textDiff.length === 0, textDiff.length ? textDiff.slice(0, 10).join(', ') : '310/310 idénticas carácter a carácter');
    ok('6b. Códigos conformes ^DEMO-[A-Z]{1,6}$', loaded.every((r) => /^DEMO-[A-Z]{1,6}$/.test(r.code)), '');
    // Relaciones perfil–competencia.
    const profiles = loaded.filter((r) => r.t === 'COMPETENCY_PROFILE');
    const compById = new Map(loaded.filter((r) => r.t === 'COMPETENCY').map((r) => [r.id, r]));
    let rel = 0, relOk = 0; const tipos = {}; const pairSet = new Set();
    for (const p of profiles) for (const e of p.attributes?.competencias ?? []) { rel++; const k = compById.get(e.id); if (k && k.code === e.codigo && k.le === p.le) relOk++; tipos[e.tipo] = (tipos[e.tipo] ?? 0) + 1; pairSet.add(`${p.code}|${e.codigo}`); }
    const expectedPairs = new Set([...v.profileComps].flatMap(([p, l]) => l.map((x) => `${p}|${x.codigo}`)));
    ok('7. 338 relaciones perfil–competencia válidas y únicas', rel === 338 && relOk === 338 && pairSet.size === 338 && [...expectedPairs].every((x) => pairSet.has(x)), `${rel} registradas, ${relOk} con competencia DEMO válida, ${pairSet.size} únicas; tipos ${JSON.stringify(tipos)}`);
    ok('7b. Perfiles con cargo de referencia y categoría APS referencial (no como código)', profiles.every((p) => p.attributes?.cargoReferencia?.codigo && !/^DEMO-/.test(p.attributes.cargoReferencia.categoriaAPSReferencial)), '37 perfiles');
    // Cargos.
    const ids = new Map(rows.map((r) => [`${r.t}|${r.code}`, r.id]));
    const expectLinks = (l) => new Set([ids.get(`EDUCATION_REQUIREMENT|${l.edu}`), ...(v.profileComps.get(l.prof) ?? []).map((x) => ids.get(`COMPETENCY|${x.codigo}`))]);
    const detail = (await c.query(`select g.code, g.name, g.description, g."educationRequirements" er, g.status, g."effectiveFrom"::text f, g."occupationalFamilyId", g."classificationId", g."responsibilityLevelId", g."professionalCategoryId", g."competencyProfileId",
        coalesce((select json_agg(json_build_object('id', x."catalogItemId", 'kind', x.kind)) from "CargoCatalogItem" x where x."cargoId" = g.id), '[]') links from "Cargo" g where code = any($1)`, [cargoCodes])).rows;
    const bad = [];
    let totalLinks = 0;
    for (const l of v.cargoLinks) {
      const g = detail.find((x) => x.code === l.code);
      if (!g) { bad.push(`${l.code}: no existe`); continue; }
      const keys = { occupationalFamilyId: `OCCUPATIONAL_FAMILY|${l.fam}`, classificationId: `CARGO_CLASSIFICATION|${l.cls}`, responsibilityLevelId: `RESPONSIBILITY_LEVEL|${l.resp}`, professionalCategoryId: `PROFESSIONAL_CATEGORY|${l.cat}`, competencyProfileId: `COMPETENCY_PROFILE|${l.prof}` };
      for (const [k, key] of Object.entries(keys)) if (g[k] !== ids.get(key)) bad.push(`${l.code}: ${k} distinto de ${key}`);
      const exp = expectLinks(l), got = new Set(g.links.map((x) => x.id));
      totalLinks += got.size;
      if (exp.size !== got.size || [...exp].some((x) => !got.has(x))) bad.push(`${l.code}: asociaciones ${got.size}/${exp.size}`);
      if (g.status !== 'ACTIVE' || !g.f.startsWith('2026-01-01')) bad.push(`${l.code}: estado o vigencia`);
    }
    ok('8. 37 cargos DEMO con sus 5 parámetros y asociaciones (formación + competencias del perfil)', bad.length === 0, bad.length ? bad.slice(0, 8).join('; ') : `37/37 cargos, 185 llaves, ${totalLinks} asociaciones CargoCatalogItem`);
    const crossLinks = Number((await c.query(`select count(*) from "CargoCatalogItem" x join "Cargo" g on g.id = x."cargoId" join "PositionCatalogItem" k on k.id = x."catalogItemId" where g.code = any($1) and k."legalEntityId" is distinct from $2`, [cargoCodes, LE])).rows[0].count);
    ok('8b. Los cargos solo apuntan a elementos de catálogo de DEMO', crossLinks === 0, `${crossLinks} asociaciones hacia otra empresa`);
    const apsAsCode = detail.filter((g) => g.professionalCategoryId && rows.find((r) => r.id === g.professionalCategoryId && /^[A-F] ·/.test(r.name))).length;
    ok('8c. La categoría APS A–F no se usó como código de Categoría profesional', apsAsCode === 0, 'Solo referencial en la descripción del cargo y en el perfil');
    const fileNames = new Map(v.cargoLinks.map((l) => [l.code, l]));
    ok('8d. Denominación y habilitación específica del cargo idénticas al Excel', detail.every((g) => g.name === fileNames.get(g.code).name && (g.er ?? '') === fileNames.get(g.code).habil), '');
    // Visualización: misma consulta que GET /position-catalogs/:type?legalEntityId=DEMO&status=ACTIVE&on=hoy (PositionCatalogsService.list).
    const today = new Date().toISOString().slice(0, 10), vis = {};
    // Se cuentan solo los códigos de ESTE archivo: DEMO contiene además los catálogos de las matrices Docente y Código del Trabajo.
    for (const t of types) vis[t] = Number((await c.query(`select count(*) from "PositionCatalogItem" where "catalogType" = $1 and status = 'ACTIVE' and ("legalEntityId" is null or "legalEntityId" = $2) and "effectiveFrom" <= $3::date and ("effectiveTo" is null or "effectiveTo" >= $3::date) and code = any($4)`, [t, LE, today, v.catalogs.find((k) => k.type === t).items.map((it) => it.code)])).rows[0].count);
    ok('9. Visibles para DEMO como activos y vigentes hoy (filtro del mantenedor)', SHEETS.every(([, t, , n]) => vis[t] === n), JSON.stringify(vis));
    const otherLE = Number((await c.query(`select count(*) from "PositionCatalogItem" where code like 'DEMO-%' and "catalogType" = any($1) and "legalEntityId" is distinct from $2`, [types, LE])).rows[0].count);
    ok('9b. No visibles para otras empresas', otherLE === 0, `${otherLE} registros DEMO-* en otra empresa`);
    // Bitácora.
    const hist = (await c.query(`select action, count(*)::int n from "MasterDataHistory" where entity = 'PositionCatalogItem' and "entityId" = any($1) group by 1`, [loaded.map((r) => r.id)])).rows;
    ok('10. Bitácora (trigger) registra la creación de cada registro', (hist.find((h) => h.action === 'CREACION')?.n ?? 0) === 310, JSON.stringify(hist));
    // Otras empresas y datos ajenos.
    if (args.antes) {
      const before = JSON.parse(readFileSync(args.antes, 'utf8')), after = await huella(c, LE, cargoCodes);
      const changed = Object.keys({ ...before, ...after }).filter((t) => JSON.stringify(before[t]) !== JSON.stringify(after[t]));
      ok('11. Sin cambios fuera del alcance DEMO (huella de todas las tablas)', changed.length === 0, changed.length ? `Cambiaron: ${changed.join(', ')}` : `${Object.keys(after).length} tablas idénticas (incluye nómina, contratos, cargos, roles, permisos, usuarios y catálogos de otras empresas)`);
    }
    const fail = res.filter((r) => r.resultado !== 'OK');
    if (args.out) writeFileSync(args.out, JSON.stringify(res, null, 1));
    for (const r of res) console.log(`${r.resultado.padEnd(5)} ${r.prueba} — ${r.detalle}`);
    console.log(fail.length ? `\n${fail.length} pruebas FALLARON` : `\nTodas las pruebas OK (${res.length})`);
    if (fail.length) process.exitCode = 1;
  } finally { await c.end(); }
}
main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
