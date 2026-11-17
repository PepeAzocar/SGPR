// CAT-DEMO — Carga masiva idempotente de 7 catálogos de parámetros de cargos para la EMPRESA DEMO.
//
// Destino: tabla oficial "PositionCatalogItem" (catálogo tipado de POS-01/MNT-01), con legalEntityId = DEMO.
//   Familia ocupacional → OCCUPATIONAL_FAMILY      Clasificación cargo   → CARGO_CLASSIFICATION
//   Nivel responsabilidad → RESPONSIBILITY_LEVEL   Categoría profesional → PROFESSIONAL_CATEGORY
//   Requisitos formación → EDUCATION_REQUIREMENT   Competencias catálogo → COMPETENCY
//   Perfil competencias → COMPETENCY_PROFILE
// Relaciones:
//   - Perfil ↔ competencia: el modelo no tiene tabla perfil–competencia; se registran en attributes.competencias
//     del perfil (código, id y tipo Técnica/Conductual), con verificación referencial en este script.
//   - Cargo ↔ parámetros: para cargos existentes; con --crear-cargos se crean los que falten (código, denominación,
//     descripción con observaciones y categoría APS referencial, requisitos = habilitación específica). Se completan las llaves vacías y se
//     agregan las asociaciones CargoCatalogItem (COMPETENCY / EDUCATION_REQUIREMENT). Nunca se sobrescribe una llave
//     ya asignada con otro valor, ni nombre, descripción, textos libres, remuneraciones o contratos.
//
// Seguridad: una sola transacción; triggers y CHECK activos (bitácora MasterDataHistory por trigger, con el actor
// en gpr.org_user); no modifica roles, permisos, usuarios ni otras empresas; aborta si la empresa no coincide con el
// ID esperado o si un código ya existe en otra empresa. --dry-run valida y hace ROLLBACK.
//
// Uso (desde apps/api):
//   node scripts/catalogos-demo/carga-catalogos-demo.mjs --db=gpr_tmp_catdemo --le-code=DEMO-GPR --le-id=<id> [--crear-cargos] [--dry-run] [--out=traza.json]
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(path.join(process.cwd(), 'package.json'));
require('dotenv').config({ quiet: true });
const { Client } = require('pg');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true]; }));
const INPUT = args.input ?? path.join(HERE, 'GPR_DEMO_catalogos_7_parametros.json');
const ACTOR = 'CAT-DEMO carga masiva local (operación autorizada por el responsable GPR)';
const BATCH = 'CAT-DEMO-7-PARAMETROS';

export const SHEETS = [
  ['Familia ocupacional', 'OCCUPATIONAL_FAMILY', 'Familias ocupacionales', 18],
  ['Clasificación cargo', 'CARGO_CLASSIFICATION', 'Clasificaciones de cargo', 7],
  ['Nivel responsabilidad', 'RESPONSIBILITY_LEVEL', 'Niveles de responsabilidad', 6],
  ['Categoría profesional', 'PROFESSIONAL_CATEGORY', 'Categorías profesionales', 6],
  ['Requisitos formación', 'EDUCATION_REQUIREMENT', 'Requisitos de formación', 6],
  ['Competencias catálogo', 'COMPETENCY', 'Competencias', 230],
  ['Perfil competencias', 'COMPETENCY_PROFILE', 'Perfiles de competencias', 37],
];
const HEADER = ['Código', 'Denominación', 'Descripción', 'Empresa', 'Estado', 'Vigente desde', 'Vigente hasta'];
const CODE_RE = /^DEMO-[A-Z]{1,6}$/;
const ddmmyyyy = (s) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s ?? '').trim()); if (!m) return null; const iso = `${m[3]}-${m[2]}-${m[1]}`; const d = new Date(`${iso}T00:00:00Z`); return d.toISOString().slice(0, 10) === iso ? iso : null; };
const cuid = () => 'c' + Date.now().toString(36) + randomBytes(8).toString('hex').slice(0, 13);
const iso = (d) => (d == null ? null : (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)));

/** Valida el archivo completo; devuelve los registros normalizados y las relaciones, o lanza con la lista de errores. */
export function validate(data) {
  const errors = [], seen = new Map(), catalogs = [];
  for (const [sheet, type, label, expected] of SHEETS) {
    const rows = data[sheet];
    if (!rows) { errors.push(`Falta la hoja «${sheet}»`); continue; }
    if (JSON.stringify(rows[0]) !== JSON.stringify(HEADER)) errors.push(`«${sheet}»: encabezado inesperado`);
    const body = rows.slice(1).filter((r) => r.some((c) => c != null && String(c).trim() !== ''));
    if (body.length !== expected) errors.push(`«${sheet}»: ${body.length} filas, se esperaban ${expected}`);
    const items = body.map((r, i) => {
      const [code, name, description, empresa, estado, desde, hasta] = r.map((c) => (c == null ? '' : String(c)));
      const fila = i + 2, where = `«${sheet}» fila ${fila}`;
      if (!CODE_RE.test(code)) errors.push(`${where}: código no conforme (${code})`);
      if (seen.has(code)) errors.push(`${where}: código ${code} repetido (ya en «${seen.get(code)}»)`); else seen.set(code, sheet);
      if (!name.trim()) errors.push(`${where}: denominación vacía`);
      if (!description.trim()) errors.push(`${where}: descripción vacía`);
      if (name.trim().length > 150) errors.push(`${where}: denominación supera 150 caracteres`);
      if (description.trim().length > 500) errors.push(`${where}: descripción supera 500 caracteres`);
      if (empresa !== 'DEMO') errors.push(`${where}: empresa distinta de DEMO (${empresa})`);
      if (estado !== 'Activo') errors.push(`${where}: estado distinto de Activo (${estado})`);
      const from = ddmmyyyy(desde), to = ddmmyyyy(hasta);
      if (from !== '2026-01-01') errors.push(`${where}: vigente desde inválida (${desde})`);
      if (to !== '9999-12-31') errors.push(`${where}: vigente hasta inválida (${hasta})`);
      return { sheet, type, label, fila, code, name: name.trim(), description: description.trim(), from, to };
    });
    catalogs.push({ sheet, type, label, expected, items });
  }
  const byType = Object.fromEntries(catalogs.map((c) => [c.type, new Map(c.items.map((x) => [x.code, x]))]));

  // Perfil ↔ competencia.
  const pc = (data['Perfil competencia'] ?? []).slice(1).filter((r) => r.some((c) => c));
  const pairs = new Set(), profileComps = new Map(), profileCargo = new Map();
  for (const [i, r] of pc.entries()) {
    const [perfil, cargo, comp, compName, tipo] = r.map((c) => (c == null ? '' : String(c)));
    const where = `«Perfil competencia» fila ${i + 2}`;
    if (!byType.COMPETENCY_PROFILE?.has(perfil)) errors.push(`${where}: perfil inexistente en el archivo (${perfil})`);
    const ci = byType.COMPETENCY?.get(comp);
    if (!ci) errors.push(`${where}: competencia inexistente en el archivo (${comp})`); else if (ci.name !== compName.trim()) errors.push(`${where}: denominación de ${comp} no coincide con el catálogo`);
    if (!['Técnica', 'Conductual'].includes(tipo)) errors.push(`${where}: tipo de fuente no reconocido (${tipo})`);
    if (pairs.has(`${perfil}|${comp}`)) errors.push(`${where}: relación repetida ${perfil}–${comp}`); pairs.add(`${perfil}|${comp}`);
    if (profileCargo.has(perfil) && profileCargo.get(perfil) !== cargo) errors.push(`${where}: el perfil ${perfil} aparece con dos cargos`); profileCargo.set(perfil, cargo);
    if (!profileComps.has(perfil)) profileComps.set(perfil, []);
    profileComps.get(perfil).push({ codigo: comp, tipo });
  }
  if (pc.length !== 338) errors.push(`«Perfil competencia»: ${pc.length} relaciones, se esperaban 338`);

  // Vínculos de cargos.
  const vc = (data['Vinculos cargos'] ?? []).slice(1).filter((r) => r.some((c) => c));
  const cargoLinks = vc.map((r, i) => {
    const [code, name, fam, cls, resp, cat, edu, prof, aps, habil, obs] = r.map((c) => (c == null ? '' : String(c)));
    const where = `«Vinculos cargos» fila ${i + 2}`;
    if (!CODE_RE.test(code)) errors.push(`${where}: código de cargo no conforme (${code})`);
    for (const [t, c] of [['OCCUPATIONAL_FAMILY', fam], ['CARGO_CLASSIFICATION', cls], ['RESPONSIBILITY_LEVEL', resp], ['PROFESSIONAL_CATEGORY', cat], ['EDUCATION_REQUIREMENT', edu], ['COMPETENCY_PROFILE', prof]])
      if (!byType[t]?.has(c)) errors.push(`${where}: ${t} ${c} no existe en el archivo`);
    if (profileCargo.has(prof) && profileCargo.get(prof) !== code) errors.push(`${where}: el perfil ${prof} está asociado a otro cargo en «Perfil competencia»`);
    if (name.trim().length === 0 || name.length > 150) errors.push(`${where}: denominación de cargo vacía o > 150`);
    if (habil.length > 500) errors.push(`${where}: habilitación específica supera 500 caracteres`);
    const row = { code, name: name.trim(), fam, cls, resp, cat, edu, prof, aps, habil: habil.trim(), obs: obs.trim() };
    if (cargoDescription(row).length > 500) errors.push(`${where}: la descripción del cargo superaría 500 caracteres`);
    return row;
  });
  if (cargoLinks.length !== 37) errors.push(`«Vinculos cargos»: ${cargoLinks.length} filas, se esperaban 37`);
  if (errors.length) { const e = new Error(`Archivo rechazado:\n- ${errors.join('\n- ')}`); e.errors = errors; throw e; }
  return { catalogs, byType, profileComps, cargoLinks };
}

// jsonb reordena las claves: se compara en forma canónica (claves ordenadas) para que la reejecución no actualice.
const canon = (x) => (Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])])) : x);
/** Descripción del cargo nuevo: convención DEMO + advertencias funcionales + categoría APS solo referencial. */
export const cargoDescription = (l) => `Cargo creado para EMPRESA DEMOSTRACIÓN GPR (ficticia). Observaciones: ${l.obs} Categoría APS referencial: ${l.aps} (validar conforme a la Ley 19.378 según función, título y habilitación).`;

const sameJson = (a, b) => JSON.stringify(canon(a ?? null)) === JSON.stringify(canon(b ?? null));

export async function run({ db, leCode, leId, dryRun, out, createCargos = false }) {
  const data = JSON.parse(readFileSync(INPUT, 'utf8'));
  const v = validate(data);
  const url = new URL(process.env.DATABASE_URL); url.searchParams.delete('schema'); if (db) url.pathname = `/${db}`;
  const c = new Client({ connectionString: url.toString() });
  await c.connect();
  const trace = { lote: BATCH, base: url.pathname.slice(1), fuente: data.__fuente__ ?? null, dryRun: !!dryRun, inicio: new Date().toISOString(), catalogos: [], perfilCompetencia: {}, cargos: [] };
  try {
    await c.query('BEGIN');
    await c.query(`select set_config('gpr.org_user', $1, true)`, [ACTOR]);
    const le = (await c.query(`select id, code, name, status from "LegalEntity" where code = $1`, [leCode])).rows;
    if (le.length !== 1) throw new Error(`Empresa ${leCode} no encontrada de forma única`);
    if (leId && le[0].id !== leId) throw new Error(`La empresa ${leCode} tiene id ${le[0].id}, distinto del esperado ${leId}: se aborta`);
    const LE = le[0].id; trace.empresa = le[0];
    const ids = {};
    // 1) Catálogos, en orden de dependencias.
    for (const cat of v.catalogs) {
      const res = { hoja: cat.sheet, catalogType: cat.type, mantenedor: cat.label, esperados: cat.expected, insertados: 0, actualizados: 0, omitidos: 0, rechazados: 0, detalle: [] };
      ids[cat.type] = new Map();
      for (const it of cat.items) {
        let attributes = null;
        if (cat.type === 'COMPETENCY_PROFILE') {
          const link = v.cargoLinks.find((l) => l.prof === it.code);
          attributes = {
            competencias: (v.profileComps.get(it.code) ?? []).map((x) => ({ codigo: x.codigo, id: ids.COMPETENCY.get(x.codigo), tipo: x.tipo })),
            cargoReferencia: link ? { codigo: link.code, denominacion: link.name, categoriaAPSReferencial: link.aps, habilitacionEspecifica: link.habil, observaciones: link.obs,
              nota: 'Categoría APS A–F referencial (Ley 19.378): validar según función, título y habilitación. No es un código del catálogo Categoría profesional.' } : null,
            lote: BATCH,
          };
        }
        const cur = (await c.query(`select id, "legalEntityId", name, description, status, "effectiveFrom", "effectiveTo", "parentId", attributes from "PositionCatalogItem" where "catalogType" = $1 and code = $2 for update`, [cat.type, it.code])).rows[0];
        if (cur && cur.legalEntityId !== LE) { res.rechazados++; res.detalle.push({ code: it.code, accion: 'RECHAZADO', motivo: `El código ya existe en otra empresa o es global (${cur.legalEntityId ?? 'global'})` }); continue; }
        if (!cur) {
          const id = cuid();
          await c.query(`insert into "PositionCatalogItem" (id, "catalogType", code, name, description, "legalEntityId", attributes, status, "effectiveFrom", "effectiveTo", "createdBy", "updatedBy", "createdAt", "updatedAt")
                         values ($1,$2,$3,$4,$5,$6,$7::jsonb,'ACTIVE',$8::date,$9::date,$10,$10,now(),now())`, [id, cat.type, it.code, it.name, it.description, LE, attributes ? JSON.stringify(attributes) : null, it.from, it.to, ACTOR]);
          ids[cat.type].set(it.code, id); res.insertados++; res.detalle.push({ code: it.code, id, accion: 'INSERTADO' });
          continue;
        }
        ids[cat.type].set(it.code, cur.id);
        const diff = {};
        if (cur.name !== it.name) diff.name = it.name;
        if ((cur.description ?? '') !== it.description) diff.description = it.description;
        if (cur.status !== 'ACTIVE') diff.status = 'ACTIVE';
        if (iso(cur.effectiveFrom) !== it.from) diff.effectiveFrom = it.from;
        if (iso(cur.effectiveTo) !== it.to) diff.effectiveTo = it.to;
        if (cat.type === 'COMPETENCY_PROFILE' && !sameJson(cur.attributes, attributes)) diff.attributes = attributes;
        if (!Object.keys(diff).length) { res.omitidos++; res.detalle.push({ code: it.code, id: cur.id, accion: 'OMITIDO (sin cambios)' }); continue; }
        await c.query(`update "PositionCatalogItem" set name = $2, description = $3, status = 'ACTIVE', "effectiveFrom" = $4::date, "effectiveTo" = $5::date, attributes = coalesce($6::jsonb, attributes), "updatedBy" = $7, "updatedAt" = now() where id = $1`,
          [cur.id, it.name, it.description, it.from, it.to, attributes ? JSON.stringify(attributes) : null, ACTOR]);
        res.actualizados++; res.detalle.push({ code: it.code, id: cur.id, accion: 'ACTUALIZADO', campos: Object.keys(diff) });
      }
      trace.catalogos.push(res);
      // Rastro en la bitácora de operaciones del mantenedor (misma forma que la importación oficial).
      await c.query(`insert into "MasterDataHistory" (id, entity, "entityId", action, changes, "performedBy") values ($1, 'ImportacionMaestros', $2, 'IMPORTACION', $3::jsonb, $4)`,
        ['mdh_' + randomBytes(16).toString('hex'), `${BATCH}:${cat.type}`, JSON.stringify({ mantenedor: cat.label, lote: BATCH, empresa: leCode, archivo: data.__fuente__?.archivo, sha256: data.__fuente__?.sha256, filas: cat.items.length, creados: res.insertados, actualizados: res.actualizados, omitidos: res.omitidos, rechazados: res.rechazados, dryRun: !!dryRun }), ACTOR]);
    }
    if (trace.catalogos.some((r) => r.rechazados)) throw new Error('Hay registros rechazados por conflicto de código: se revierte la carga completa');

    // 2) Perfil ↔ competencia (verificación referencial de lo registrado).
    const chk = (await c.query(`select p.code, jsonb_array_length(p.attributes->'competencias') n,
        (select count(*) from jsonb_array_elements(p.attributes->'competencias') e join "PositionCatalogItem" k on k.id = e->>'id' and k.code = e->>'codigo' and k."catalogType" = 'COMPETENCY' and k."legalEntityId" = p."legalEntityId") ok
      from "PositionCatalogItem" p where p."catalogType" = 'COMPETENCY_PROFILE' and p."legalEntityId" = $1 and p.code like 'DEMO-%'`, [LE])).rows;
    const total = chk.reduce((s, r) => s + Number(r.n), 0), ok = chk.reduce((s, r) => s + Number(r.ok), 0);
    trace.perfilCompetencia = { esperadas: 338, registradas: total, verificadas: ok, perfiles: chk.length, soporte: 'attributes.competencias del perfil (sin tabla relacional perfil–competencia en el modelo)' };
    if (total !== 338 || ok !== 338) throw new Error(`Relaciones perfil–competencia inconsistentes (${total} registradas, ${ok} verificadas)`);

    // 3) Cargos ↔ parámetros. Con --crear-cargos se crean los cargos que falten (como CargosService.create);
    //    sin él, los cargos inexistentes quedan PENDIENTES. Un cargo existente nunca cambia nombre, descripción ni textos.
    const allIds = Object.values(ids).flatMap((m) => [...m.values()]);
    const active = new Set((await c.query(`select id from "PositionCatalogItem" where id = any($1) and status = 'ACTIVE'`, [allIds])).rows.map((r) => r.id));
    for (const l of v.cargoLinks) {
      const want = { occupationalFamilyId: ids.OCCUPATIONAL_FAMILY.get(l.fam), classificationId: ids.CARGO_CLASSIFICATION.get(l.cls), responsibilityLevelId: ids.RESPONSIBILITY_LEVEL.get(l.resp), professionalCategoryId: ids.PROFESSIONAL_CATEGORY.get(l.cat), competencyProfileId: ids.COMPETENCY_PROFILE.get(l.prof) };
      const items = [['EDUCATION_REQUIREMENT', ids.EDUCATION_REQUIREMENT.get(l.edu)], ...(v.profileComps.get(l.prof) ?? []).map((x) => ['COMPETENCY', ids.COMPETENCY.get(x.codigo)])];
      let cg = (await c.query(`select id, code, "occupationalFamilyId", "classificationId", "responsibilityLevelId", "professionalCategoryId", "competencyProfileId" from "Cargo" where code = $1 for update`, [l.code])).rows[0];
      let created = false;
      if (!cg) {
        if (!createCargos) { trace.cargos.push({ cargo: l.code, denominacion: l.name, accion: 'PENDIENTE', motivo: 'El cargo no existe en GPR (no se crea sin --crear-cargos)' }); continue; }
        // Misma validación que CargosService.validateRefs: una asignación nueva exige elementos activos.
        const inactive = [...Object.values(want), ...items.map((x) => x[1])].filter((id) => !active.has(id));
        if (inactive.length) throw new Error(`Cargo ${l.code}: ${inactive.length} referencias inactivas o inexistentes`);
        const id = cuid();
        await c.query(`insert into "Cargo" (id, code, name, description, "effectiveFrom", "effectiveTo", status, "createdBy", "updatedBy", "createdAt", "updatedAt", "educationRequirements",
                         "occupationalFamilyId", "classificationId", "responsibilityLevelId", "professionalCategoryId", "competencyProfileId")
                       values ($1,$2,$3,$4,'2026-01-01 00:00:00',null,'ACTIVE',$5,$5,now(),now(),$6,$7,$8,$9,$10,$11)`,
          [id, l.code, l.name, cargoDescription(l), ACTOR, l.habil || null, want.occupationalFamilyId, want.classificationId, want.responsibilityLevelId, want.professionalCategoryId, want.competencyProfileId]);
        cg = { id, ...want }; created = true;
      }
      const set = {}, conflicts = [];
      for (const [k, val] of Object.entries(want)) { if (cg[k] == null) set[k] = val; else if (cg[k] !== val) conflicts.push(k); }
      if (Object.keys(set).length) {
        const cols = Object.keys(set);
        await c.query(`update "Cargo" set ${cols.map((k, i) => `"${k}" = $${i + 2}`).join(', ')}, "updatedBy" = $${cols.length + 2}, "updatedAt" = now() where id = $1`, [cg.id, ...cols.map((k) => set[k]), ACTOR]);
      }
      // Asociaciones estructuradas (como CargosService.syncLinks: id cci_…, y el cambio queda en el historial del cargo).
      const added = { competencias: [], requisitosFormacion: [] };
      for (const [kind, itemId] of items) {
        const r = await c.query(`insert into "CargoCatalogItem" (id, "cargoId", "catalogItemId", kind, "createdBy") values ($1,$2,$3,$4,$5) on conflict ("cargoId", "catalogItemId") do nothing`, [`cci_${randomUUID().replace(/-/g, '')}`, cg.id, itemId, kind, ACTOR]);
        if (r.rowCount) added[kind === 'COMPETENCY' ? 'competencias' : 'requisitosFormacion'].push(itemId);
      }
      const links = added.competencias.length + added.requisitosFormacion.length;
      if (links) {
        const changes = {};
        for (const [label, kind] of [['competencias', 'COMPETENCY'], ['requisitosFormacion', 'EDUCATION_REQUIREMENT']]) {
          if (!added[label].length) continue;
          const after = (await c.query(`select k.code from "CargoCatalogItem" x join "PositionCatalogItem" k on k.id = x."catalogItemId" where x."cargoId" = $1 and x.kind = $2 order by 1`, [cg.id, kind])).rows.map((r) => r.code);
          const addedCodes = new Set((await c.query(`select code from "PositionCatalogItem" where id = any($1)`, [added[label]])).rows.map((r) => r.code));
          changes[label] = { de: after.filter((x) => !addedCodes.has(x)), a: after };
        }
        await c.query(`insert into "MasterDataHistory" (id, entity, "entityId", action, changes, "performedBy") values ($1, 'Cargo', $2, 'MODIFICACION', $3::jsonb, $4)`, [`mdh_${randomUUID().replace(/-/g, '')}`, cg.id, JSON.stringify(changes), ACTOR]);
      }
      const accion = created ? 'CREADO Y VINCULADO' : conflicts.length ? 'PARCIAL' : (Object.keys(set).length || links ? 'VINCULADO' : 'OMITIDO (ya vinculado)');
      trace.cargos.push({ cargo: l.code, id: cg.id, accion, llavesAsignadas: created ? Object.keys(want) : Object.keys(set), conflictos: conflicts, asociacionesNuevas: links });
    }
    trace.fin = new Date().toISOString();
    await c.query(dryRun ? 'ROLLBACK' : 'COMMIT');
    trace.resultado = dryRun ? 'VALIDADO (ROLLBACK, sin escritura)' : 'CONFIRMADO (COMMIT)';
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    trace.resultado = 'REVERTIDO'; trace.error = e.message;
    throw Object.assign(e, { trace });
  } finally {
    await c.end();
    if (out) writeFileSync(out, JSON.stringify(trace, null, 1), 'utf8');
  }
  return trace;
}

const summary = (t) => [
  `Base: ${t.base} · Empresa: ${t.empresa?.code} (${t.empresa?.id}) · ${t.resultado}`,
  ...t.catalogos.map((r) => `${r.mantenedor.padEnd(28)} esperados ${String(r.esperados).padStart(3)} | insertados ${String(r.insertados).padStart(3)} | actualizados ${String(r.actualizados).padStart(3)} | omitidos ${String(r.omitidos).padStart(3)} | rechazados ${r.rechazados}`),
  `Perfil–competencia: ${t.perfilCompetencia.registradas}/${t.perfilCompetencia.esperadas} registradas, ${t.perfilCompetencia.verificadas} verificadas`,
  `Cargos: ${Object.entries(t.cargos.reduce((a, x) => ((a[x.accion] = (a[x.accion] ?? 0) + 1), a), {})).map(([k, n]) => `${k} ${n}`).join(' | ')}`,
].join('\n');

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!args['le-code']) { console.error('Falta --le-code'); process.exit(2); }
  run({ db: args.db, leCode: args['le-code'], leId: args['le-id'], dryRun: !!args['dry-run'], out: args.out, createCargos: !!args['crear-cargos'] })
    .then((t) => { console.log(summary(t)); })
    .catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
}
