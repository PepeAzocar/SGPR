// DOC-19070 — Carga masiva idempotente de cargos del Estatuto Docente (DFL 1/1996, Ley 19.070) para la EMPRESA DEMO.
//
// Fuente: GPR_DEMO_Estatuto_Docente_19070_Cargos_y_Catalogos.xlsx (instantánea JSON con sha256).
// Destino:
//   - 7 catálogos → "PositionCatalogItem" (legalEntityId = DEMO), columnas A:G de cada hoja (H es metadato, no se persiste).
//   - 44 cargos → "Cargo" (maestro global de GPR: no tiene columna de empresa; se identifican por código DEMO-XXXXX y
//     se vinculan exclusivamente a catálogos de la empresa DEMO).
//   - Vínculos del cargo → 5 llaves (familia, clasificación, responsabilidad, categoría, perfil).
//   - Cargo ↔ competencia (431) y cargo ↔ requisito de formación (92) → "CargoCatalogItem".
//   - Perfil ↔ competencia (431) → attributes.competencias del perfil [{codigo, id, tipo}] (el modelo no tiene tabla
//     relacional perfil–competencia; la interfaz la usa para proponer las competencias al elegir el perfil).
//   - Función estatutaria, aplicabilidad (Directa/Condicionada), fundamento, fuente y papel de cada requisito
//     (Principal/Complementaria) → attributes.cargoReferencia del perfil; la aplicabilidad también queda en la
//     descripción del cargo para que sea visible y buscable en el mantenedor.
//
// Reglas de reutilización (sin sobrescritura):
//   - Código existente en DEMO, mismo catálogo y misma denominación → REUTILIZADO; si difieren descripción o vigencia se
//     conserva el registro original y la diferencia queda en la traza.
//   - Código existente con otra denominación, en otra empresa o global → RECHAZADO (conflicto): se revierte todo.
//   - Nunca se actualiza un registro existente (ni de Salud ni de una ejecución previa de este lote).
//   - Cargo existente: no se cambia nombre, descripción, textos ni vigencia; solo se completan llaves vacías y se agregan
//     las asociaciones faltantes; una llave con otro valor se informa como conflicto.
//
// Seguridad: una transacción; triggers y CHECK activos (bitácora por trigger con el actor en gpr.org_user); aborta si
// la empresa no coincide con el ID esperado. No toca roles, permisos, usuarios, contratos ni remuneraciones.
// --dry-run valida y hace ROLLBACK.
//
// Uso (desde apps/api):
//   node scripts/catalogos-demo/carga-cargos-docentes-19070.mjs --db=<base> --le-code=DEMO-GPR --le-id=<id> [--dry-run] [--out=traza.json]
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
export const INPUT = args.input ?? path.join(HERE, 'GPR_DEMO_Estatuto_Docente_19070.json');
export const ACTOR = 'DOC-19070 carga masiva local (operación autorizada por el responsable GPR)';
export const BATCH = 'DOC-19070-ESTATUTO-DOCENTE';

export const SHEETS = [
  ['Familia ocupacional', 'OCCUPATIONAL_FAMILY', 'Familias ocupacionales', 14],
  ['Clasificación cargo', 'CARGO_CLASSIFICATION', 'Clasificaciones de cargo', 4],
  ['Nivel responsabilidad', 'RESPONSIBILITY_LEVEL', 'Niveles de responsabilidad', 6],
  ['Categoría profesional', 'PROFESSIONAL_CATEGORY', 'Categorías profesionales', 8],
  ['Requisitos formación', 'EDUCATION_REQUIREMENT', 'Requisitos de formación', 12],
  ['Competencias catálogo', 'COMPETENCY', 'Competencias', 117],
  ['Perfil competencias', 'COMPETENCY_PROFILE', 'Perfiles de competencias', 44],
];
export const EXPECTED = { catalogos: 205, cargos: 44, directa: 30, condicionada: 14, vinculos: 44, perfilCompetencia: 431, cargoFormacion: 92 };
const HEADER = ['Código', 'Denominación', 'Descripción', 'Empresa', 'Estado', 'Vigente desde', 'Vigente hasta'];
const CARGO_HEADER = ['Código cargo', 'Denominación', 'Descripción general de labores', 'Empresa', 'Estado', 'Vigente desde', 'Vigente hasta', 'Régimen referencial', 'Función Ley 19.070', 'Aplicabilidad',
  'Familia código', 'Clasificación código', 'Responsabilidad código', 'Categoría profesional código', 'Formación principal código', 'Perfil competencias código', 'Habilitación y formación específica',
  'Competencias técnicas/distintivas', 'Competencias transversales', 'Fundamento normativo', 'Fuente URL'];
export const CODE_RE = /^DEMO-[A-Z]{1,6}$/;
export const CARGO_RE = /^DEMO-[A-Z]{5}$/;
const s = (c) => (c == null ? '' : String(c));
const ddmmyyyy = (v) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s(v).trim()); if (!m) return null; const iso = `${m[3]}-${m[2]}-${m[1]}`; const d = new Date(`${iso}T00:00:00Z`); return d.toISOString().slice(0, 10) === iso ? iso : null; };
const cuid = () => 'c' + Date.now().toString(36) + randomBytes(8).toString('hex').slice(0, 13);
const iso = (d) => (d == null ? null : (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10)));
const body = (rows) => (rows ?? []).slice(1).filter((r) => r.some((c) => c != null && String(c).trim() !== ''));

export const CONDICIONADA_TXT = 'requiere validación expresa de función efectiva, título, habilitación, empleador y acto administrativo; no habilita por sí sola contratación, encuadre estatutario, asignaciones ni nombramientos';
/** Descripción del cargo: texto íntegro del Excel + marca visible de régimen, función y aplicabilidad. */
export const cargoDescription = (g) => `${g.desc} [DEMO · Ley 19.070 (DFL 1/1996) · Función: ${g.funcion} · Aplicabilidad: ${g.aplic}${g.aplic === 'Condicionada' ? ` — ${CONDICIONADA_TXT}` : ''}]`;
/** Detalle en texto libre de competencias (se conservan los textos de la matriz). */
export const cargoCompetencies = (g) => `Competencias técnicas/distintivas: ${g.tec}. Competencias transversales: ${g.trans}. Fundamento normativo: ${g.fund}.`;

/** Valida el archivo completo; devuelve los datos normalizados o lanza con la lista de errores. */
export function validate(data) {
  const errors = [], warnings = [], seen = new Map(), catalogs = [];
  for (const [sheet, type, label, expected] of SHEETS) {
    const rows = data[sheet];
    if (!rows) { errors.push(`Falta la hoja «${sheet}»`); continue; }
    if (JSON.stringify(rows[0].slice(0, 7)) !== JSON.stringify(HEADER)) errors.push(`«${sheet}»: encabezado A:G inesperado`);
    const b = body(rows);
    if (b.length !== expected) errors.push(`«${sheet}»: ${b.length} filas, se esperaban ${expected}`);
    const items = b.map((r, i) => {
      const [code, name, description, empresa, estado, desde, hasta] = r.slice(0, 7).map(s);
      const where = `«${sheet}» fila ${i + 2}`;
      if (!CODE_RE.test(code)) errors.push(`${where}: código no conforme (${code})`);
      if (seen.has(code)) errors.push(`${where}: código ${code} repetido (ya en «${seen.get(code)}»)`); else seen.set(code, sheet);
      if (!name.trim() || name.trim().length > 150) errors.push(`${where}: denominación vacía o > 150`);
      if (!description.trim() || description.trim().length > 500) errors.push(`${where}: descripción vacía o > 500`);
      if (empresa !== 'DEMO') errors.push(`${where}: empresa distinta de DEMO (${empresa})`);
      if (estado !== 'Activo') errors.push(`${where}: estado distinto de Activo (${estado})`);
      if (ddmmyyyy(desde) !== '2026-01-01') errors.push(`${where}: vigente desde inválida (${desde})`);
      if (ddmmyyyy(hasta) !== '9999-12-31') errors.push(`${where}: vigente hasta inválida (${hasta})`);
      return { sheet, type, code, name: name.trim(), description: description.trim(), from: '2026-01-01', to: '9999-12-31' };
    });
    catalogs.push({ sheet, type, label, expected, items });
  }
  const byType = Object.fromEntries(catalogs.map((c) => [c.type, new Map(c.items.map((x) => [x.code, x]))]));
  const refs = [['OCCUPATIONAL_FAMILY', 'fam'], ['CARGO_CLASSIFICATION', 'cls'], ['RESPONSIBILITY_LEVEL', 'resp'], ['PROFESSIONAL_CATEGORY', 'cat'], ['EDUCATION_REQUIREMENT', 'edu'], ['COMPETENCY_PROFILE', 'prof']];

  // Cargos.
  const cr = data['Cargos 19070'];
  if (!cr || JSON.stringify(cr[0]) !== JSON.stringify(CARGO_HEADER)) errors.push('«Cargos 19070»: falta la hoja o el encabezado es inesperado');
  const cargos = body(cr).map((r, i) => {
    const [code, name, desc, empresa, estado, desde, hasta, regimen, funcion, aplic, fam, cls, resp, cat, edu, prof, habil, tec, trans, fund, url] = r.map((c) => s(c).trim());
    const where = `«Cargos 19070» fila ${i + 2}`;
    if (!CARGO_RE.test(code)) errors.push(`${where}: código de cargo no conforme (${code})`);
    if (seen.has(code)) errors.push(`${where}: código ${code} repetido`); else seen.set(code, 'Cargos 19070');
    if (!name || name.length > 150) errors.push(`${where}: denominación vacía o > 150`);
    if (empresa !== 'DEMO' || estado !== 'Activo') errors.push(`${where}: empresa/estado inválidos (${empresa}/${estado})`);
    if (ddmmyyyy(desde) !== '2026-01-01' || ddmmyyyy(hasta) !== '9999-12-31') errors.push(`${where}: vigencia inválida (${desde}–${hasta})`);
    if (regimen !== '19.070') errors.push(`${where}: régimen referencial distinto de 19.070 (${regimen})`);
    if (!['Docencia de aula', 'Técnico-pedagógica', 'Directiva'].includes(funcion)) errors.push(`${where}: función estatutaria no reconocida (${funcion})`);
    if (!['Directa', 'Condicionada'].includes(aplic)) errors.push(`${where}: aplicabilidad no reconocida (${aplic})`);
    const g = { code, name, desc, funcion, aplic, fam, cls, resp, cat, edu, prof, habil, tec, trans, fund, url };
    for (const [t, k] of refs) if (!byType[t]?.has(g[k])) errors.push(`${where}: ${t} ${g[k]} no existe en el archivo`);
    if (!habil || habil.length > 500) errors.push(`${where}: habilitación vacía o > 500`);
    if (cargoDescription(g).length > 500) errors.push(`${where}: la descripción del cargo superaría 500 caracteres`);
    if (cargoCompetencies(g).length > 1000) errors.push(`${where}: el detalle de competencias superaría 1000 caracteres`);
    return g;
  });
  const byCargo = new Map(cargos.map((g) => [g.code, g]));
  if (cargos.length !== EXPECTED.cargos) errors.push(`«Cargos 19070»: ${cargos.length} filas, se esperaban ${EXPECTED.cargos}`);
  const nDir = cargos.filter((g) => g.aplic === 'Directa').length;
  if (nDir !== EXPECTED.directa || cargos.length - nDir !== EXPECTED.condicionada) errors.push(`Aplicabilidad: ${nDir} directas y ${cargos.length - nDir} condicionadas (se esperaban 30/14)`);
  const profUse = new Map();
  for (const g of cargos) { if (profUse.has(g.prof)) errors.push(`El perfil ${g.prof} está asignado a ${profUse.get(g.prof)} y ${g.code}`); profUse.set(g.prof, g.code); }

  // Vínculos de cargos: deben coincidir exactamente con la hoja de cargos.
  const vc = body(data['Vinculos cargos']);
  if (vc.length !== EXPECTED.vinculos) errors.push(`«Vinculos cargos»: ${vc.length} filas, se esperaban ${EXPECTED.vinculos}`);
  const links = vc.map((r, i) => {
    const [code, name, fam, cls, resp, cat, edu, prof, funcion, aplic, obs] = r.map((c) => s(c).trim());
    const g = byCargo.get(code), where = `«Vinculos cargos» fila ${i + 2}`;
    if (!g) errors.push(`${where}: cargo ${code} no está en «Cargos 19070»`);
    else if (g.name !== name || g.fam !== fam || g.cls !== cls || g.resp !== resp || g.cat !== cat || g.edu !== edu || g.prof !== prof || g.funcion !== funcion || g.aplic !== aplic)
      errors.push(`${where}: el vínculo de ${code} no coincide con «Cargos 19070»`);
    if (g) g.obs = obs;
    return code;
  });
  if (new Set(links).size !== links.length) errors.push('«Vinculos cargos»: cargos repetidos');

  // Perfil ↔ competencia.
  const profileComps = new Map(), pairs = new Set();
  for (const [i, r] of body(data['Perfil competencia']).entries()) {
    const [perfil, cargo, comp, compName, tipo] = r.map((c) => s(c).trim());
    const where = `«Perfil competencia» fila ${i + 2}`;
    if (!byType.COMPETENCY_PROFILE?.has(perfil)) errors.push(`${where}: perfil inexistente (${perfil})`);
    if (byCargo.get(cargo)?.prof !== perfil) errors.push(`${where}: el cargo ${cargo} no tiene el perfil ${perfil}`);
    const ci = byType.COMPETENCY?.get(comp);
    if (!ci) errors.push(`${where}: competencia inexistente (${comp})`);
    else if (ci.name.toLocaleLowerCase('es') !== compName.toLocaleLowerCase('es')) errors.push(`${where}: denominación de ${comp} no coincide con el catálogo`);
    else if (ci.name !== compName) warnings.push(`${where}: ${comp} difiere solo en mayúsculas («${compName}» vs catálogo «${ci.name}»); la relación es por código y se conserva la denominación del catálogo`);
    if (!['Específica', 'Transversal'].includes(tipo)) errors.push(`${where}: tipo no reconocido (${tipo})`);
    if (pairs.has(`${perfil}|${comp}`)) errors.push(`${where}: relación repetida ${perfil}–${comp}`); pairs.add(`${perfil}|${comp}`);
    if (!profileComps.has(perfil)) profileComps.set(perfil, []);
    profileComps.get(perfil).push({ codigo: comp, tipo });
  }
  if (pairs.size !== EXPECTED.perfilCompetencia) errors.push(`«Perfil competencia»: ${pairs.size} relaciones, se esperaban ${EXPECTED.perfilCompetencia}`);

  // Cargo ↔ requisito de formación.
  const cargoEdu = new Map(), ePairs = new Set();
  for (const [i, r] of body(data['Cargo formación']).entries()) {
    const [cargo, cargoName, req, reqName, papel, obs] = r.map((c) => s(c).trim());
    const where = `«Cargo formación» fila ${i + 2}`;
    const g = byCargo.get(cargo);
    if (!g) errors.push(`${where}: cargo inexistente (${cargo})`); else if (g.name !== cargoName) errors.push(`${where}: denominación de ${cargo} no coincide`);
    const ri = byType.EDUCATION_REQUIREMENT?.get(req);
    if (!ri) errors.push(`${where}: requisito inexistente (${req})`); else if (ri.name !== reqName) errors.push(`${where}: denominación de ${req} no coincide`);
    if (!['Principal', 'Complementaria'].includes(papel)) errors.push(`${where}: papel no reconocido (${papel})`);
    if (papel === 'Principal' && g && g.edu !== req) errors.push(`${where}: el requisito principal no coincide con «Formación principal código»`);
    if (ePairs.has(`${cargo}|${req}`)) errors.push(`${where}: relación repetida ${cargo}–${req}`); ePairs.add(`${cargo}|${req}`);
    if (!cargoEdu.has(cargo)) cargoEdu.set(cargo, []);
    cargoEdu.get(cargo).push({ codigo: req, papel, observacion: obs });
  }
  if (ePairs.size !== EXPECTED.cargoFormacion) errors.push(`«Cargo formación»: ${ePairs.size} relaciones, se esperaban ${EXPECTED.cargoFormacion}`);
  for (const g of cargos) if (!(cargoEdu.get(g.code) ?? []).some((x) => x.papel === 'Principal')) errors.push(`Cargo ${g.code}: sin requisito de formación principal`);

  const total = catalogs.reduce((n, c) => n + c.items.length, 0);
  if (total !== EXPECTED.catalogos) errors.push(`Catálogos: ${total} filas, se esperaban ${EXPECTED.catalogos}`);
  if (errors.length) { const e = new Error(`Archivo rechazado:\n- ${errors.join('\n- ')}`); e.errors = errors; throw e; }
  return { catalogs, byType, cargos, profileComps, cargoEdu, warnings };
}

/** attributes del perfil: competencias (relación perfil–competencia) y referencia del cargo (marcas legales). */
export const profileAttributes = (v, profCode, compIds) => {
  const g = v.cargos.find((x) => x.prof === profCode);
  return {
    competencias: (v.profileComps.get(profCode) ?? []).map((x) => ({ codigo: x.codigo, id: compIds.get(x.codigo), tipo: x.tipo })),
    cargoReferencia: g ? {
      codigo: g.code, denominacion: g.name, regimenReferencial: 'Ley 19.070 (DFL 1/1996, Estatuto Docente)', funcionEstatutaria: g.funcion, aplicabilidad: g.aplic,
      habilitacionEspecifica: g.habil, fundamentoNormativo: g.fund, fuenteURL: g.url, observacionImportacion: g.obs,
      formacion: v.cargoEdu.get(g.code) ?? [],
      nota: g.aplic === 'Condicionada'
        ? `Aplicabilidad condicionada: ${CONDICIONADA_TXT}.`
        : 'Aplicabilidad directa: la vinculación al maestro no establece régimen de contratación, tramo, horas, asignaciones ni nombramiento.',
      advertencia: 'Las categorías y niveles internos de GPR no son tramos de la Carrera Docente ni categorías A–F de la Ley 19.378.',
    } : null,
    lote: BATCH,
  };
};

export async function run({ db, leCode, leId, dryRun, out }) {
  const data = JSON.parse(readFileSync(INPUT, 'utf8'));
  const v = validate(data);
  const url = new URL(process.env.DATABASE_URL); url.searchParams.delete('schema'); if (db) url.pathname = `/${db}`;
  const c = new Client({ connectionString: url.toString() });
  await c.connect();
  const trace = { lote: BATCH, base: url.pathname.slice(1), fuente: data.__fuente__ ?? null, dryRun: !!dryRun, inicio: new Date().toISOString(), catalogos: [], perfilCompetencia: {}, cargos: [], avisosArchivo: v.warnings };
  try {
    await c.query('BEGIN');
    await c.query(`select set_config('gpr.org_user', $1, true)`, [ACTOR]);
    const le = (await c.query(`select id, code, name, status from "LegalEntity" where code = $1`, [leCode])).rows;
    if (le.length !== 1) throw new Error(`Empresa ${leCode} no encontrada de forma única`);
    if (!leId || le[0].id !== leId) throw new Error(`La empresa ${leCode} tiene id ${le[0].id}; se exige --le-id igual a ese ID interno: se aborta`);
    if (le[0].status !== 'ACTIVE') throw new Error(`La empresa ${leCode} no está activa`);
    const LE = le[0].id; trace.empresa = le[0];
    const ids = {};

    // 1) Catálogos, en el orden de dependencias (los perfiles al final: necesitan los ids de competencias).
    for (const cat of v.catalogs) {
      const res = { hoja: cat.sheet, catalogType: cat.type, mantenedor: cat.label, esperados: cat.expected, insertados: 0, reutilizados: 0, actualizados: 0, rechazados: 0, detalle: [] };
      ids[cat.type] = new Map();
      for (const it of cat.items) {
        const cur = (await c.query(`select id, "legalEntityId", name, description, status, "effectiveFrom", "effectiveTo", "createdBy" from "PositionCatalogItem" where "catalogType" = $1 and code = $2 for update`, [cat.type, it.code])).rows[0];
        const other = (await c.query(`select "catalogType" from "PositionCatalogItem" where code = $1 and "catalogType" <> $2`, [it.code, cat.type])).rows;
        if (other.length) res.detalle.push({ code: it.code, aviso: `El código también existe en otro catálogo (${other.map((o) => o.catalogType).join(', ')}); la unicidad es por catálogo` });
        if (!cur) {
          const attributes = cat.type === 'COMPETENCY_PROFILE' ? profileAttributes(v, it.code, ids.COMPETENCY) : null;
          const id = cuid();
          await c.query(`insert into "PositionCatalogItem" (id, "catalogType", code, name, description, "legalEntityId", attributes, status, "effectiveFrom", "effectiveTo", "createdBy", "updatedBy", "createdAt", "updatedAt")
                         values ($1,$2,$3,$4,$5,$6,$7::jsonb,'ACTIVE',$8::date,$9::date,$10,$10,now(),now())`, [id, cat.type, it.code, it.name, it.description, LE, attributes ? JSON.stringify(attributes) : null, it.from, it.to, ACTOR]);
          ids[cat.type].set(it.code, id); res.insertados++; res.detalle.push({ code: it.code, id, accion: 'INSERTADO' });
          continue;
        }
        if (cur.legalEntityId !== LE) { res.rechazados++; res.detalle.push({ code: it.code, accion: 'RECHAZADO', motivo: `El código ya existe en otra empresa o es global (${cur.legalEntityId ?? 'global'}); se preserva el original` }); continue; }
        if (cur.name !== it.name) { res.rechazados++; res.detalle.push({ code: it.code, accion: 'RECHAZADO', motivo: `Conflicto: el código existe con otra denominación («${cur.name}» ≠ «${it.name}»); se preserva el original` }); continue; }
        ids[cat.type].set(it.code, cur.id);
        const diferencias = {};
        if ((cur.description ?? '') !== it.description) diferencias.descripcion = { existente: cur.description, archivo: it.description };
        if (cur.status !== 'ACTIVE') diferencias.estado = { existente: cur.status, archivo: 'ACTIVE' };
        if (iso(cur.effectiveFrom) !== it.from || iso(cur.effectiveTo) !== it.to) diferencias.vigencia = { existente: [iso(cur.effectiveFrom), iso(cur.effectiveTo)], archivo: [it.from, it.to] };
        const origen = cur.createdBy === ACTOR ? 'este lote (reejecución)' : `registro previo (${cur.createdBy ?? 'sin autor'})`;
        res.reutilizados++;
        res.detalle.push({ code: it.code, id: cur.id, accion: cur.createdBy === ACTOR ? 'OMITIDO (ya cargado por este lote)' : 'REUTILIZADO', origen, ...(Object.keys(diferencias).length ? { diferenciasConservadas: diferencias } : {}) });
      }
      trace.catalogos.push(res);
      await c.query(`insert into "MasterDataHistory" (id, entity, "entityId", action, changes, "performedBy") values ($1, 'ImportacionMaestros', $2, 'IMPORTACION', $3::jsonb, $4)`,
        ['mdh_' + randomBytes(16).toString('hex'), `${BATCH}:${cat.type}`, JSON.stringify({ mantenedor: cat.label, lote: BATCH, empresa: leCode, archivo: data.__fuente__?.archivo, sha256: data.__fuente__?.sha256, filas: cat.items.length, creados: res.insertados, reutilizados: res.reutilizados, actualizados: 0, rechazados: res.rechazados, dryRun: !!dryRun }), ACTOR]);
    }
    if (trace.catalogos.some((r) => r.rechazados)) throw new Error('Hay registros rechazados por conflicto de código: se revierte la carga completa y se preservan los originales');

    // 2) Perfil ↔ competencia: verificación referencial de los 44 perfiles del archivo.
    const profCodes = v.catalogs.find((x) => x.type === 'COMPETENCY_PROFILE').items.map((x) => x.code);
    const chk = (await c.query(`select p.code, jsonb_array_length(coalesce(p.attributes->'competencias','[]'::jsonb)) n,
        (select count(*) from jsonb_array_elements(coalesce(p.attributes->'competencias','[]'::jsonb)) e join "PositionCatalogItem" k on k.id = e->>'id' and k.code = e->>'codigo' and k."catalogType" = 'COMPETENCY' and k."legalEntityId" = p."legalEntityId") ok
      from "PositionCatalogItem" p where p."catalogType" = 'COMPETENCY_PROFILE' and p."legalEntityId" = $1 and p.code = any($2)`, [LE, profCodes])).rows;
    const total = chk.reduce((n, r) => n + Number(r.n), 0), ok = chk.reduce((n, r) => n + Number(r.ok), 0);
    trace.perfilCompetencia = { esperadas: EXPECTED.perfilCompetencia, registradas: total, verificadas: ok, perfiles: chk.length, soporte: 'attributes.competencias del perfil' };
    if (chk.length !== 44 || total !== EXPECTED.perfilCompetencia || ok !== EXPECTED.perfilCompetencia) throw new Error(`Relaciones perfil–competencia inconsistentes (${chk.length} perfiles, ${total} registradas, ${ok} verificadas)`);

    // 3) Cargos, vínculos y asociaciones.
    const allIds = Object.values(ids).flatMap((m) => [...m.values()]);
    const active = new Set((await c.query(`select id from "PositionCatalogItem" where id = any($1) and status = 'ACTIVE'`, [allIds])).rows.map((r) => r.id));
    for (const g of v.cargos) {
      const want = { occupationalFamilyId: ids.OCCUPATIONAL_FAMILY.get(g.fam), classificationId: ids.CARGO_CLASSIFICATION.get(g.cls), responsibilityLevelId: ids.RESPONSIBILITY_LEVEL.get(g.resp), professionalCategoryId: ids.PROFESSIONAL_CATEGORY.get(g.cat), competencyProfileId: ids.COMPETENCY_PROFILE.get(g.prof) };
      const items = [...(v.cargoEdu.get(g.code) ?? []).map((x) => ['EDUCATION_REQUIREMENT', ids.EDUCATION_REQUIREMENT.get(x.codigo)]), ...(v.profileComps.get(g.prof) ?? []).map((x) => ['COMPETENCY', ids.COMPETENCY.get(x.codigo)])];
      let cg = (await c.query(`select id, "occupationalFamilyId", "classificationId", "responsibilityLevelId", "professionalCategoryId", "competencyProfileId" from "Cargo" where code = $1 for update`, [g.code])).rows[0];
      let created = false;
      if (!cg) {
        const inactive = [...Object.values(want), ...items.map((x) => x[1])].filter((id) => !active.has(id));
        if (inactive.length) throw new Error(`Cargo ${g.code}: ${inactive.length} referencias inactivas o inexistentes`);
        const id = cuid();
        await c.query(`insert into "Cargo" (id, code, name, description, "effectiveFrom", "effectiveTo", status, "createdBy", "updatedBy", "createdAt", "updatedAt", "educationRequirements", competencies,
                         "occupationalFamilyId", "classificationId", "responsibilityLevelId", "professionalCategoryId", "competencyProfileId")
                       values ($1,$2,$3,$4,'2026-01-01 00:00:00','9999-12-31 00:00:00','ACTIVE',$5,$5,now(),now(),$6,$7,$8,$9,$10,$11,$12)`,
          [id, g.code, g.name, cargoDescription(g), ACTOR, g.habil, cargoCompetencies(g), want.occupationalFamilyId, want.classificationId, want.responsibilityLevelId, want.professionalCategoryId, want.competencyProfileId]);
        cg = { id, ...want }; created = true;
      }
      const set = {}, conflicts = [];
      for (const [k, val] of Object.entries(want)) { if (cg[k] == null) set[k] = val; else if (cg[k] !== val) conflicts.push(k); }
      if (Object.keys(set).length) {
        const cols = Object.keys(set);
        await c.query(`update "Cargo" set ${cols.map((k, i) => `"${k}" = $${i + 2}`).join(', ')}, "updatedBy" = $${cols.length + 2}, "updatedAt" = now() where id = $1`, [cg.id, ...cols.map((k) => set[k]), ACTOR]);
      }
      const added = { competencias: [], requisitosFormacion: [] };
      for (const [kind, itemId] of items) {
        const r = await c.query(`insert into "CargoCatalogItem" (id, "cargoId", "catalogItemId", kind, "createdBy") values ($1,$2,$3,$4,$5) on conflict ("cargoId", "catalogItemId") do nothing`, [`cci_${randomUUID().replace(/-/g, '')}`, cg.id, itemId, kind, ACTOR]);
        if (r.rowCount) added[kind === 'COMPETENCY' ? 'competencias' : 'requisitosFormacion'].push(itemId);
      }
      const nLinks = added.competencias.length + added.requisitosFormacion.length;
      if (nLinks) {
        const changes = {};
        for (const [label, kind] of [['competencias', 'COMPETENCY'], ['requisitosFormacion', 'EDUCATION_REQUIREMENT']]) {
          if (!added[label].length) continue;
          const after = (await c.query(`select k.code from "CargoCatalogItem" x join "PositionCatalogItem" k on k.id = x."catalogItemId" where x."cargoId" = $1 and x.kind = $2 order by 1`, [cg.id, kind])).rows.map((r) => r.code);
          const addedCodes = new Set((await c.query(`select code from "PositionCatalogItem" where id = any($1)`, [added[label]])).rows.map((r) => r.code));
          changes[label] = { de: after.filter((x) => !addedCodes.has(x)), a: after };
        }
        await c.query(`insert into "MasterDataHistory" (id, entity, "entityId", action, changes, "performedBy") values ($1, 'Cargo', $2, 'MODIFICACION', $3::jsonb, $4)`, [`mdh_${randomUUID().replace(/-/g, '')}`, cg.id, JSON.stringify(changes), ACTOR]);
      }
      const accion = created ? 'CREADO Y VINCULADO' : conflicts.length ? 'PARCIAL (conflicto de llaves)' : (Object.keys(set).length || nLinks ? 'VINCULADO' : 'OMITIDO (ya cargado y vinculado)');
      trace.cargos.push({ cargo: g.code, denominacion: g.name, aplicabilidad: g.aplic, funcion: g.funcion, id: cg.id, accion, llavesAsignadas: created ? Object.keys(want) : Object.keys(set), conflictos: conflicts, asociacionesNuevas: { competencias: added.competencias.length, requisitosFormacion: added.requisitosFormacion.length } });
    }
    if (trace.cargos.some((x) => x.conflictos.length)) throw new Error('Hay cargos existentes con llaves distintas a las del archivo: se revierte la carga completa');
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

const count = (arr, f) => Object.entries(arr.reduce((a, x) => ((a[f(x)] = (a[f(x)] ?? 0) + 1), a), {})).map(([k, n]) => `${k} ${n}`).join(' | ');
const summary = (t) => [
  `Base: ${t.base} · Empresa: ${t.empresa?.code} (${t.empresa?.id}) · ${t.resultado}`,
  ...t.catalogos.map((r) => `${r.mantenedor.padEnd(28)} esperados ${String(r.esperados).padStart(3)} | insertados ${String(r.insertados).padStart(3)} | reutilizados ${String(r.reutilizados).padStart(3)} | actualizados 0 | rechazados ${r.rechazados}`),
  `Perfil–competencia: ${t.perfilCompetencia.registradas}/${t.perfilCompetencia.esperadas} registradas, ${t.perfilCompetencia.verificadas} verificadas`,
  `Cargos: ${count(t.cargos, (x) => x.accion)} · Aplicabilidad: ${count(t.cargos, (x) => x.aplicabilidad)}`,
  `Asociaciones nuevas: competencias ${t.cargos.reduce((n, x) => n + x.asociacionesNuevas.competencias, 0)} · requisitos de formación ${t.cargos.reduce((n, x) => n + x.asociacionesNuevas.requisitosFormacion, 0)}`,
].join('\n');

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!args['le-code'] || !args['le-id']) { console.error('Faltan --le-code y --le-id'); process.exit(2); }
  run({ db: args.db, leCode: args['le-code'], leId: args['le-id'], dryRun: !!args['dry-run'], out: args.out })
    .then((t) => { console.log(summary(t)); })
    .catch((e) => { console.error('ERROR:', e.message); if (e.trace?.catalogos) console.error(JSON.stringify(e.trace.catalogos.flatMap((r) => r.detalle.filter((d) => d.accion === 'RECHAZADO')), null, 1)); process.exit(1); });
}
