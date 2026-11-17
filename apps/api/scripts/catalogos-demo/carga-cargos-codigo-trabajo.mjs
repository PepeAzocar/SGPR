// CT-DEMO — Carga masiva idempotente de cargos y catálogos del Código del Trabajo para la EMPRESA DEMO.
//
// Fuente: GPR_DEMO_Codigo_del_Trabajo_Cargos_y_Catalogos.xlsx (instantánea JSON con sha256).
// Destino (mismo modelo que DOC-19070 y CAT-DEMO):
//   - 7 catálogos → "PositionCatalogItem" (legalEntityId = DEMO), columnas A:G (H «Fuente/criterio», I «Acción sugerida» y
//     J «Observaciones» son metadatos: la acción sugerida se contrasta con el estado real de la base, no se persiste).
//   - 103 cargos → "Cargo" (maestro global; código DEMO-XXXXX, vinculado solo a catálogos de DEMO).
//   - Vínculos (5 llaves), cargo ↔ competencia (927) y cargo ↔ formación (106) → "CargoCatalogItem".
//   - Perfil ↔ competencia (927) → attributes.competencias del perfil; área, aplicabilidad, condición, control legal
//     previo, estado de validación y papel de cada requisito → attributes.cargoReferencia.
//
// Reglas (LEEME y «Normativa y reglas» del Excel):
//   - Código existente en DEMO con la misma denominación (se admite diferencia solo de mayúsculas) → REUTILIZADO, sin
//     cambiar descripción, estado ni vigencia (las diferencias quedan en la traza).
//   - Código existente con distinta denominación, en otra empresa o global → se detiene SOLO ese registro (RECHAZADO) y se
//     informa el conflicto; los perfiles y cargos que dependen de él quedan PENDIENTES (no se crean a medias).
//   - Nunca se actualiza un registro existente. Cargo existente: solo se completan llaves vacías y asociaciones faltantes;
//     una llave distinta se informa como conflicto y el cargo queda PARCIAL.
//   - El cargo no asigna régimen: no se tocan contratos, personas, nómina ni reglas de régimen.
//
// Seguridad: una transacción; triggers, CHECK y bitácora activos (actor en gpr.org_user); exige el ID interno de la
// empresa. --dry-run valida y hace ROLLBACK.
//
// Uso (desde apps/api):
//   node scripts/catalogos-demo/carga-cargos-codigo-trabajo.mjs --db=<base> --le-code=DEMO-GPR --le-id=<id> [--dry-run] [--out=traza.json]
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
export const INPUT = args.input ?? path.join(HERE, 'GPR_DEMO_Codigo_del_Trabajo.json');
export const ACTOR = 'CT-DEMO carga masiva local (operación autorizada por el responsable GPR)';
export const BATCH = 'CT-DEMO-CODIGO-DEL-TRABAJO';

export const SHEETS = [
  ['Familia ocupacional', 'OCCUPATIONAL_FAMILY', 'Familias ocupacionales', 22],
  ['Clasificación cargo', 'CARGO_CLASSIFICATION', 'Clasificaciones de cargo', 7],
  ['Nivel responsabilidad', 'RESPONSIBILITY_LEVEL', 'Niveles de responsabilidad', 6],
  ['Categoría profesional', 'PROFESSIONAL_CATEGORY', 'Categorías profesionales', 7],
  ['Requisitos formación', 'EDUCATION_REQUIREMENT', 'Requisitos de formación', 24],
  ['Competencias catálogo', 'COMPETENCY', 'Competencias', 168],
  ['Perfil competencias', 'COMPETENCY_PROFILE', 'Perfiles de competencias', 103],
];
export const EXPECTED = { catalogos: 337, reutilizarSugeridos: 34, cargos: 103, areas: { Administración: 85, Educación: 11, Salud: 7 }, vinculos: 103, perfilCompetencia: 927, cargoFormacion: 106 };
export const APLICABILIDAD = {
  Administración: 'CT sujeto a validación',
  Educación: 'CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor',
  Salud: 'CONDICIONAL · Salud Ley 19.378 / función y empleador',
};
const HEADER = ['Código', 'Denominación', 'Descripción', 'Empresa', 'Estado', 'Vigente desde', 'Vigente hasta'];
const CARGO_HEADER = ['Código cargo', 'Denominación', 'Descripción general de labores', 'Empresa', 'Estado', 'Vigente desde', 'Vigente hasta', 'Régimen referencial', 'Área', 'Aplicabilidad',
  'Familia código', 'Clasificación código', 'Responsabilidad código', 'Categoría profesional código', 'Formación principal código', 'Perfil competencias código', 'Habilitación / formación específica',
  'Competencias técnicas', 'Competencias transversales', 'Observaciones régimen', 'Fuente URL'];
export const CODE_RE = /^DEMO-[A-Z]{1,6}$/;
export const CARGO_RE = /^DEMO-[A-Z]{5}$/;
export const PROFILE_RE = /^DEMO-P[A-Z]{5}$/;
const s = (c) => (c == null ? '' : String(c));
const ddmmyyyy = (v) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s(v).trim()); if (!m) return null; const iso = `${m[3]}-${m[2]}-${m[1]}`; const d = new Date(`${iso}T00:00:00Z`); return d.toISOString().slice(0, 10) === iso ? iso : null; };
const cuid = () => 'c' + Date.now().toString(36) + randomBytes(8).toString('hex').slice(0, 13);
const iso = (d) => (d == null ? null : (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10)));
const body = (rows) => (rows ?? []).slice(1).filter((r) => r.some((c) => c != null && String(c).trim() !== ''));
const lc = (x) => x.toLocaleLowerCase('es');

export const SIN_REGIMEN_TXT = 'no asigna por sí solo el Código del Trabajo ni otro régimen; verificar empleador, vínculo y funciones reales';
/** Descripción del cargo: texto íntegro del Excel + marca visible de régimen propuesto, área y aplicabilidad. */
export const cargoDescription = (g) => `${g.desc} [DEMO · Código del Trabajo (propuesto) · Área: ${g.area} · Aplicabilidad: ${g.aplic} — ${SIN_REGIMEN_TXT}]`;
/** Detalle en texto libre de competencias y observaciones de régimen (textos íntegros de la matriz). */
export const cargoCompetencies = (g) => `Competencias técnicas: ${g.tec}. Competencias transversales: ${g.trans}. Observaciones régimen: ${g.obsReg}`;

/** Valida el archivo completo; devuelve los datos normalizados o lanza con la lista de errores. */
export function validate(data) {
  const errors = [], warnings = [], seen = new Map(), catalogs = [];
  for (const [sheet, type, label, expected] of SHEETS) {
    const rows = data[sheet];
    if (!rows) { errors.push(`Falta la hoja «${sheet}»`); continue; }
    if (JSON.stringify(rows[0].slice(0, 7)) !== JSON.stringify(HEADER) || s(rows[0][8]) !== 'Acción sugerida') errors.push(`«${sheet}»: encabezado inesperado`);
    const b = body(rows);
    if (b.length !== expected) errors.push(`«${sheet}»: ${b.length} filas, se esperaban ${expected}`);
    const items = b.map((r, i) => {
      const [code, name, description, empresa, estado, desde, hasta] = r.slice(0, 7).map(s);
      const accion = s(r[8]).trim(), where = `«${sheet}» fila ${i + 2}`;
      if (!CODE_RE.test(code)) errors.push(`${where}: código no conforme (${code})`);
      if (type === 'COMPETENCY_PROFILE' && !PROFILE_RE.test(code)) errors.push(`${where}: código de perfil no conforme a DEMO-P + 5 letras (${code})`);
      if (seen.has(code)) errors.push(`${where}: código ${code} repetido (ya en «${seen.get(code)}»)`); else seen.set(code, sheet);
      if (!name.trim() || name.trim().length > 150) errors.push(`${where}: denominación vacía o > 150`);
      if (!description.trim() || description.trim().length > 500) errors.push(`${where}: descripción vacía o > 500`);
      if (empresa !== 'DEMO') errors.push(`${where}: empresa distinta de DEMO (${empresa})`);
      if (estado !== 'Activo') errors.push(`${where}: estado distinto de Activo (${estado})`);
      if (ddmmyyyy(desde) !== '2026-01-01') errors.push(`${where}: vigente desde inválida (${desde})`);
      if (ddmmyyyy(hasta) !== '9999-12-31') errors.push(`${where}: vigente hasta inválida (${hasta})`);
      if (!['CREAR', 'REUTILIZAR_SIN_SOBRESCRIBIR'].includes(accion)) errors.push(`${where}: acción sugerida no reconocida (${accion})`);
      return { sheet, type, code, name: name.trim(), description: description.trim(), from: '2026-01-01', to: '9999-12-31', accionSugerida: accion };
    });
    catalogs.push({ sheet, type, label, expected, items });
  }
  const byType = Object.fromEntries(catalogs.map((c) => [c.type, new Map(c.items.map((x) => [x.code, x]))]));
  const sugeridos = catalogs.flatMap((c) => c.items).filter((x) => x.accionSugerida === 'REUTILIZAR_SIN_SOBRESCRIBIR').length;
  if (sugeridos !== EXPECTED.reutilizarSugeridos) errors.push(`Se esperaban ${EXPECTED.reutilizarSugeridos} registros marcados REUTILIZAR_SIN_SOBRESCRIBIR y hay ${sugeridos}`);
  const refs = [['OCCUPATIONAL_FAMILY', 'fam'], ['CARGO_CLASSIFICATION', 'cls'], ['RESPONSIBILITY_LEVEL', 'resp'], ['PROFESSIONAL_CATEGORY', 'cat'], ['EDUCATION_REQUIREMENT', 'edu'], ['COMPETENCY_PROFILE', 'prof']];

  // Cargos.
  const cr = data['Cargos CT'];
  if (!cr || JSON.stringify(cr[0]) !== JSON.stringify(CARGO_HEADER)) errors.push('«Cargos CT»: falta la hoja o el encabezado es inesperado');
  const cargos = body(cr).map((r, i) => {
    const [code, name, desc, empresa, estado, desde, hasta, regimen, area, aplic, fam, cls, resp, cat, edu, prof, habil, tec, trans, obsReg, url] = r.map((c) => s(c).trim());
    const where = `«Cargos CT» fila ${i + 2}`;
    if (!CARGO_RE.test(code)) errors.push(`${where}: código de cargo no conforme (${code})`);
    if (seen.has(code)) errors.push(`${where}: código ${code} repetido`); else seen.set(code, 'Cargos CT');
    if (!name || name.length > 150) errors.push(`${where}: denominación vacía o > 150`);
    if (empresa !== 'DEMO' || estado !== 'Activo') errors.push(`${where}: empresa/estado inválidos (${empresa}/${estado})`);
    if (ddmmyyyy(desde) !== '2026-01-01' || ddmmyyyy(hasta) !== '9999-12-31') errors.push(`${where}: vigencia inválida (${desde}–${hasta})`);
    if (regimen !== 'Código del Trabajo - propuesto') errors.push(`${where}: régimen referencial inesperado (${regimen})`);
    if (!(area in APLICABILIDAD)) errors.push(`${where}: área no reconocida (${area})`);
    else if (APLICABILIDAD[area] !== aplic) errors.push(`${where}: aplicabilidad «${aplic}» no corresponde al área ${area}`);
    if (prof !== `DEMO-P${code.slice(5)}`) errors.push(`${where}: el perfil ${prof} no sigue la regla DEMO-P + letras del cargo`);
    const g = { code, name, desc, area, aplic, fam, cls, resp, cat, edu, prof, habil, tec, trans, obsReg, url };
    for (const [t, k] of refs) if (!byType[t]?.has(g[k])) errors.push(`${where}: ${t} ${g[k]} no existe en el archivo`);
    if (!habil || habil.length > 500) errors.push(`${where}: habilitación vacía o > 500`);
    if (cargoDescription(g).length > 500) errors.push(`${where}: la descripción del cargo superaría 500 caracteres`);
    if (cargoCompetencies(g).length > 1000) errors.push(`${where}: el detalle de competencias superaría 1000 caracteres`);
    return g;
  });
  const byCargo = new Map(cargos.map((g) => [g.code, g]));
  if (cargos.length !== EXPECTED.cargos) errors.push(`«Cargos CT»: ${cargos.length} filas, se esperaban ${EXPECTED.cargos}`);
  for (const [area, n] of Object.entries(EXPECTED.areas)) { const k = cargos.filter((g) => g.area === area).length; if (k !== n) errors.push(`Área ${area}: ${k} cargos, se esperaban ${n}`); }
  const profUse = new Map();
  for (const g of cargos) { if (profUse.has(g.prof)) errors.push(`El perfil ${g.prof} está asignado a ${profUse.get(g.prof)} y ${g.code}`); profUse.set(g.prof, g.code); }

  // Vínculos y verificación de régimen: deben coincidir con la hoja de cargos.
  const vc = body(data['Vinculos cargos']);
  if (vc.length !== EXPECTED.vinculos) errors.push(`«Vinculos cargos»: ${vc.length} filas, se esperaban ${EXPECTED.vinculos}`);
  const vSeen = new Set();
  for (const [i, r] of vc.entries()) {
    const [code, name, fam, cls, resp, cat, edu, prof, area, aplic, obs] = r.map((c) => s(c).trim());
    const g = byCargo.get(code), where = `«Vinculos cargos» fila ${i + 2}`;
    if (vSeen.has(code)) errors.push(`${where}: cargo repetido`); vSeen.add(code);
    if (!g) { errors.push(`${where}: cargo ${code} no está en «Cargos CT»`); continue; }
    if (g.name !== name || g.fam !== fam || g.cls !== cls || g.resp !== resp || g.cat !== cat || g.edu !== edu || g.prof !== prof || g.area !== area || g.aplic !== aplic) errors.push(`${where}: el vínculo de ${code} no coincide con «Cargos CT»`);
    g.obs = obs;
  }
  const vr = body(data['Verificación régimen']);
  for (const [i, r] of vr.entries()) {
    const [code, name, area, cond, control, estadoVal, url] = r.map((c) => s(c).trim());
    const g = byCargo.get(code), where = `«Verificación régimen» fila ${i + 2}`;
    if (!g) { errors.push(`${where}: cargo ${code} no está en «Cargos CT»`); continue; }
    if (g.name !== name || g.area !== area || g.aplic !== cond) errors.push(`${where}: la condición de ${code} no coincide con «Cargos CT»`);
    g.regimen = { condicion: cond, controlLegalPrevio: control, estadoValidacion: estadoVal, fuenteURL: url };
  }
  for (const g of cargos) if (!g.regimen) errors.push(`Cargo ${g.code}: sin fila en «Verificación régimen»`);

  // Perfil ↔ competencia.
  const profileComps = new Map(), pairs = new Set();
  for (const [i, r] of body(data['Perfil competencia']).entries()) {
    const [perfil, cargo, comp, compName, tipo] = r.map((c) => s(c).trim());
    const where = `«Perfil competencia» fila ${i + 2}`;
    if (!byType.COMPETENCY_PROFILE?.has(perfil)) errors.push(`${where}: perfil inexistente (${perfil})`);
    if (byCargo.get(cargo)?.prof !== perfil) errors.push(`${where}: el cargo ${cargo} no tiene el perfil ${perfil}`);
    const ci = byType.COMPETENCY?.get(comp);
    if (!ci) errors.push(`${where}: competencia inexistente (${comp})`);
    else if (lc(ci.name) !== lc(compName)) errors.push(`${where}: denominación de ${comp} no coincide con el catálogo`);
    else if (ci.name !== compName) warnings.push(`${where}: ${comp} difiere solo en mayúsculas («${compName}» vs catálogo «${ci.name}»)`);
    if (!['Técnica/distintiva', 'Conductual/transversal'].includes(tipo)) errors.push(`${where}: tipo no reconocido (${tipo})`);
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
    if (!ri) errors.push(`${where}: requisito inexistente (${req})`); else if (lc(ri.name) !== lc(reqName)) errors.push(`${where}: denominación de ${req} no coincide`);
    if (!['Principal', 'Complementario/habilitante'].includes(papel)) errors.push(`${where}: papel no reconocido (${papel})`);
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

/** attributes del perfil: competencias (perfil–competencia) y referencia del cargo con sus condiciones de régimen. */
export const profileAttributes = (v, profCode, compIds) => {
  const g = v.cargos.find((x) => x.prof === profCode);
  return {
    competencias: (v.profileComps.get(profCode) ?? []).map((x) => ({ codigo: x.codigo, id: compIds.get(x.codigo), tipo: x.tipo })),
    cargoReferencia: g ? {
      codigo: g.code, denominacion: g.name, regimenReferencial: 'Código del Trabajo (propuesto)', area: g.area, aplicabilidad: g.aplic,
      condicion: g.regimen.condicion, controlLegalPrevio: g.regimen.controlLegalPrevio, estadoValidacion: g.regimen.estadoValidacion,
      habilitacionEspecifica: g.habil, observacionesRegimen: g.obsReg, fuenteURL: g.url, observacionImportacion: g.obs,
      formacion: v.cargoEdu.get(g.code) ?? [],
      nota: `El cargo ${SIN_REGIMEN_TXT}. Jefaturas y direcciones no implican exclusión automática de jornada.`,
      advertencia: 'Las categorías y niveles internos de GPR no son categorías legales, ni categorías A–F de la Ley 19.378, ni tramos docentes.',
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
  const trace = { lote: BATCH, base: url.pathname.slice(1), fuente: data.__fuente__ ?? null, dryRun: !!dryRun, inicio: new Date().toISOString(), catalogos: [], perfilCompetencia: {}, cargos: [], avisosArchivo: v.warnings, pendientes: [] };
  try {
    await c.query('BEGIN');
    await c.query(`select set_config('gpr.org_user', $1, true)`, [ACTOR]);
    const le = (await c.query(`select id, code, name, status from "LegalEntity" where code = $1`, [leCode])).rows;
    if (le.length !== 1) throw new Error(`Empresa ${leCode} no encontrada de forma única`);
    if (!leId || le[0].id !== leId) throw new Error(`La empresa ${leCode} tiene id ${le[0].id}; se exige --le-id igual a ese ID interno: se aborta`);
    if (le[0].status !== 'ACTIVE') throw new Error(`La empresa ${leCode} no está activa`);
    const LE = le[0].id; trace.empresa = le[0];
    const ids = {}, rejected = new Set();
    // Cargo con la misma denominación (código distinto): el modelo tiene un solo juego de llaves y un perfil por cargo,
    // por lo que no admite un cargo común multi-régimen. Se detiene SOLO ese cargo (y su perfil), sin duplicarlo.
    const cargoNameConflict = new Map();
    for (const g of v.cargos) {
      const same = (await c.query(`select code, name, "createdBy" from "Cargo" where lower(btrim(name)) = lower($1) and code <> $2`, [g.name, g.code])).rows;
      if (same.length) cargoNameConflict.set(g.code, same.map((x) => `${x.code} «${x.name}» (${x.createdBy ?? 'sin autor'})`).join('; '));
    }
    const profileOfConflict = new Map(v.cargos.filter((g) => cargoNameConflict.has(g.code)).map((g) => [g.prof, g.code]));

    // 1) Catálogos, en orden de dependencias (perfiles al final).
    for (const cat of v.catalogs) {
      const res = { hoja: cat.sheet, catalogType: cat.type, mantenedor: cat.label, esperados: cat.expected, insertados: 0, reutilizados: 0, actualizados: 0, rechazados: 0, pendientes: 0, detalle: [] };
      ids[cat.type] = new Map();
      for (const it of cat.items) {
        const cur = (await c.query(`select id, "legalEntityId", name, description, status, "effectiveFrom", "effectiveTo", "createdBy" from "PositionCatalogItem" where "catalogType" = $1 and code = $2 for update`, [cat.type, it.code])).rows[0];
        if (!cur) {
          if (cat.type === 'COMPETENCY_PROFILE' && profileOfConflict.has(it.code)) { res.pendientes++; rejected.add(`${cat.type}|${it.code}`); res.detalle.push({ code: it.code, accion: 'PENDIENTE', motivo: `Perfil del cargo ${profileOfConflict.get(it.code)}, detenido por denominación coincidente con un cargo existente` }); continue; }
          const equiv = (await c.query(`select code, name from "PositionCatalogItem" where "catalogType" = $1 and "legalEntityId" = $2 and lower(btrim(name)) = lower($3) and code <> $4`, [cat.type, LE, it.name, it.code])).rows;
          if (equiv.length) { res.pendientes++; rejected.add(`${cat.type}|${it.code}`); res.detalle.push({ code: it.code, accion: 'PENDIENTE', motivo: `Denominación equivalente ya existente en DEMO: ${equiv.map((x) => x.code).join(', ')}; no se duplica sin justificación` }); continue; }
          if (cat.type === 'COMPETENCY_PROFILE') {
            const bad = (v.profileComps.get(it.code) ?? []).filter((x) => rejected.has(`COMPETENCY|${x.codigo}`)).map((x) => x.codigo);
            if (bad.length) { res.pendientes++; rejected.add(`${cat.type}|${it.code}`); res.detalle.push({ code: it.code, accion: 'PENDIENTE', motivo: `Depende de competencias rechazadas: ${bad.join(', ')}` }); continue; }
          }
          const attributes = cat.type === 'COMPETENCY_PROFILE' ? profileAttributes(v, it.code, ids.COMPETENCY) : null;
          const id = cuid();
          await c.query(`insert into "PositionCatalogItem" (id, "catalogType", code, name, description, "legalEntityId", attributes, status, "effectiveFrom", "effectiveTo", "createdBy", "updatedBy", "createdAt", "updatedAt")
                         values ($1,$2,$3,$4,$5,$6,$7::jsonb,'ACTIVE',$8::date,$9::date,$10,$10,now(),now())`, [id, cat.type, it.code, it.name, it.description, LE, attributes ? JSON.stringify(attributes) : null, it.from, it.to, ACTOR]);
          ids[cat.type].set(it.code, id); res.insertados++;
          res.detalle.push({ code: it.code, id, accion: 'INSERTADO', ...(it.accionSugerida !== 'CREAR' ? { aviso: `El Excel sugería ${it.accionSugerida}, pero el código no existía en la base: se creó` } : {}) });
          continue;
        }
        const conflict = cur.legalEntityId !== LE ? `El código ya existe en otra empresa o es global (${cur.legalEntityId ?? 'global'})`
          : lc(cur.name) !== lc(it.name) ? `El código existe con otra denominación («${cur.name}» ≠ «${it.name}»)` : null;
        if (conflict) { res.rechazados++; rejected.add(`${cat.type}|${it.code}`); res.detalle.push({ code: it.code, accion: 'RECHAZADO', motivo: `${conflict}; se detiene solo este registro y se preserva el original` }); continue; }
        ids[cat.type].set(it.code, cur.id);
        const diferencias = {};
        if (cur.name !== it.name) diferencias.denominacion = { existente: cur.name, archivo: it.name, tipo: 'solo mayúsculas' };
        if ((cur.description ?? '') !== it.description) diferencias.descripcion = { existente: cur.description, archivo: it.description };
        if (cur.status !== 'ACTIVE') diferencias.estado = { existente: cur.status, archivo: 'ACTIVE' };
        if (iso(cur.effectiveFrom) !== it.from || iso(cur.effectiveTo) !== it.to) diferencias.vigencia = { existente: [iso(cur.effectiveFrom), iso(cur.effectiveTo)], archivo: [it.from, it.to] };
        res.reutilizados++;
        res.detalle.push({ code: it.code, id: cur.id, accion: cur.createdBy === ACTOR ? 'OMITIDO (ya cargado por este lote)' : 'REUTILIZADO', origen: cur.createdBy ?? 'sin autor', accionSugerida: it.accionSugerida,
          ...(cur.createdBy !== ACTOR && it.accionSugerida === 'CREAR' ? { aviso: 'El Excel sugería CREAR, pero el código ya existía con la misma denominación: se reutilizó' } : {}),
          ...(Object.keys(diferencias).length ? { diferenciasConservadas: diferencias } : {}) });
      }
      trace.catalogos.push(res);
      await c.query(`insert into "MasterDataHistory" (id, entity, "entityId", action, changes, "performedBy") values ($1, 'ImportacionMaestros', $2, 'IMPORTACION', $3::jsonb, $4)`,
        ['mdh_' + randomBytes(16).toString('hex'), `${BATCH}:${cat.type}`, JSON.stringify({ mantenedor: cat.label, lote: BATCH, empresa: leCode, archivo: data.__fuente__?.archivo, sha256: data.__fuente__?.sha256, filas: cat.items.length, creados: res.insertados, reutilizados: res.reutilizados, actualizados: 0, rechazados: res.rechazados, pendientes: res.pendientes, dryRun: !!dryRun }), ACTOR]);
    }

    // 2) Perfil ↔ competencia (perfiles creados o reutilizados del archivo).
    const profCodes = v.catalogs.find((x) => x.type === 'COMPETENCY_PROFILE').items.map((x) => x.code).filter((code) => !rejected.has(`COMPETENCY_PROFILE|${code}`));
    const chk = (await c.query(`select p.code, jsonb_array_length(coalesce(p.attributes->'competencias','[]'::jsonb)) n,
        (select count(*) from jsonb_array_elements(coalesce(p.attributes->'competencias','[]'::jsonb)) e join "PositionCatalogItem" k on k.id = e->>'id' and k.code = e->>'codigo' and k."catalogType" = 'COMPETENCY' and k."legalEntityId" = p."legalEntityId") ok
      from "PositionCatalogItem" p where p."catalogType" = 'COMPETENCY_PROFILE' and p."legalEntityId" = $1 and p.code = any($2)`, [LE, profCodes])).rows;
    const want = profCodes.reduce((n, code) => n + (v.profileComps.get(code)?.length ?? 0), 0);
    const total = chk.reduce((n, r) => n + Number(r.n), 0), ok = chk.reduce((n, r) => n + Number(r.ok), 0);
    trace.perfilCompetencia = { esperadas: EXPECTED.perfilCompetencia, aplicables: want, registradas: total, verificadas: ok, perfiles: chk.length, soporte: 'attributes.competencias del perfil' };
    if (chk.length !== profCodes.length || total !== want || ok !== want) throw new Error(`Relaciones perfil–competencia inconsistentes (${chk.length} perfiles, ${total} registradas, ${ok} verificadas, ${want} esperadas)`);

    // 3) Cargos, vínculos y asociaciones.
    const allIds = Object.values(ids).flatMap((m) => [...m.values()]);
    const active = new Set((await c.query(`select id from "PositionCatalogItem" where id = any($1) and status = 'ACTIVE'`, [allIds])).rows.map((r) => r.id));
    const keyType = { fam: 'OCCUPATIONAL_FAMILY', cls: 'CARGO_CLASSIFICATION', resp: 'RESPONSIBILITY_LEVEL', cat: 'PROFESSIONAL_CATEGORY', prof: 'COMPETENCY_PROFILE' };
    for (const g of v.cargos) {
      const deps = [...Object.entries(keyType).map(([k, t]) => `${t}|${g[k]}`), ...(v.cargoEdu.get(g.code) ?? []).map((x) => `EDUCATION_REQUIREMENT|${x.codigo}`), ...(v.profileComps.get(g.prof) ?? []).map((x) => `COMPETENCY|${x.codigo}`)].filter((k) => rejected.has(k));
      if (cargoNameConflict.has(g.code)) { trace.cargos.push({ cargo: g.code, denominacion: g.name, area: g.area, aplicabilidad: g.aplic, accion: 'PENDIENTE (denominación coincidente)', motivo: `Ya existe ${cargoNameConflict.get(g.code)}; el modelo no admite un cargo multi-régimen (una familia y un perfil por cargo) y reutilizarlo exigiría sobrescribir sus llaves o tocar un cargo de otra empresa: se detiene solo este cargo`, conflictos: [], asociacionesNuevas: { competencias: 0, requisitosFormacion: 0 } }); continue; }
      if (deps.length) { trace.cargos.push({ cargo: g.code, denominacion: g.name, area: g.area, aplicabilidad: g.aplic, accion: 'PENDIENTE', motivo: `Depende de registros rechazados o pendientes: ${deps.join(', ')}`, conflictos: [], asociacionesNuevas: { competencias: 0, requisitosFormacion: 0 } }); continue; }
      const wantK = { occupationalFamilyId: ids.OCCUPATIONAL_FAMILY.get(g.fam), classificationId: ids.CARGO_CLASSIFICATION.get(g.cls), responsibilityLevelId: ids.RESPONSIBILITY_LEVEL.get(g.resp), professionalCategoryId: ids.PROFESSIONAL_CATEGORY.get(g.cat), competencyProfileId: ids.COMPETENCY_PROFILE.get(g.prof) };
      const items = [...(v.cargoEdu.get(g.code) ?? []).map((x) => ['EDUCATION_REQUIREMENT', ids.EDUCATION_REQUIREMENT.get(x.codigo)]), ...(v.profileComps.get(g.prof) ?? []).map((x) => ['COMPETENCY', ids.COMPETENCY.get(x.codigo)])];
      let cg = (await c.query(`select id, "occupationalFamilyId", "classificationId", "responsibilityLevelId", "professionalCategoryId", "competencyProfileId" from "Cargo" where code = $1 for update`, [g.code])).rows[0];
      let created = false;
      if (!cg) {
        const inactive = [...Object.values(wantK), ...items.map((x) => x[1])].filter((id) => !active.has(id));
        if (inactive.length) { trace.cargos.push({ cargo: g.code, denominacion: g.name, area: g.area, aplicabilidad: g.aplic, accion: 'PENDIENTE', motivo: `${inactive.length} referencias inactivas`, conflictos: [], asociacionesNuevas: { competencias: 0, requisitosFormacion: 0 } }); continue; }
        const id = cuid();
        await c.query(`insert into "Cargo" (id, code, name, description, "effectiveFrom", "effectiveTo", status, "createdBy", "updatedBy", "createdAt", "updatedAt", "educationRequirements", competencies,
                         "occupationalFamilyId", "classificationId", "responsibilityLevelId", "professionalCategoryId", "competencyProfileId")
                       values ($1,$2,$3,$4,'2026-01-01 00:00:00','9999-12-31 00:00:00','ACTIVE',$5,$5,now(),now(),$6,$7,$8,$9,$10,$11,$12)`,
          [id, g.code, g.name, cargoDescription(g), ACTOR, g.habil, cargoCompetencies(g), wantK.occupationalFamilyId, wantK.classificationId, wantK.responsibilityLevelId, wantK.professionalCategoryId, wantK.competencyProfileId]);
        cg = { id, ...wantK }; created = true;
      }
      const set = {}, conflicts = [];
      for (const [k, val] of Object.entries(wantK)) { if (cg[k] == null) set[k] = val; else if (cg[k] !== val) conflicts.push(k); }
      if (conflicts.length) { trace.cargos.push({ cargo: g.code, denominacion: g.name, area: g.area, aplicabilidad: g.aplic, id: cg.id, accion: 'PARCIAL (conflicto de llaves; no se modifica)', conflictos: conflicts, asociacionesNuevas: { competencias: 0, requisitosFormacion: 0 } }); continue; }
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
      const accion = created ? 'CREADO Y VINCULADO' : (Object.keys(set).length || nLinks ? 'VINCULADO' : 'OMITIDO (ya cargado y vinculado)');
      trace.cargos.push({ cargo: g.code, denominacion: g.name, area: g.area, aplicabilidad: g.aplic, id: cg.id, accion, llavesAsignadas: created ? Object.keys(wantK) : Object.keys(set), conflictos: [], asociacionesNuevas: { competencias: added.competencias.length, requisitosFormacion: added.requisitosFormacion.length } });
    }
    trace.pendientes = [...trace.catalogos.flatMap((r) => r.detalle.filter((d) => d.accion === 'RECHAZADO' || d.accion === 'PENDIENTE').map((d) => ({ hoja: r.hoja, ...d }))), ...trace.cargos.filter((x) => x.accion.startsWith('PENDIENTE') || x.accion.startsWith('PARCIAL'))];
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
  ...t.catalogos.map((r) => `${r.mantenedor.padEnd(28)} esperados ${String(r.esperados).padStart(3)} | insertados ${String(r.insertados).padStart(3)} | reutilizados ${String(r.reutilizados).padStart(3)} | actualizados 0 | rechazados ${r.rechazados} | pendientes ${r.pendientes}`),
  `Perfil–competencia: ${t.perfilCompetencia.registradas}/${t.perfilCompetencia.esperadas} registradas, ${t.perfilCompetencia.verificadas} verificadas`,
  `Cargos: ${count(t.cargos, (x) => x.accion)} · Área: ${count(t.cargos, (x) => x.area)}`,
  `Asociaciones nuevas: competencias ${t.cargos.reduce((n, x) => n + x.asociacionesNuevas.competencias, 0)} · requisitos de formación ${t.cargos.reduce((n, x) => n + x.asociacionesNuevas.requisitosFormacion, 0)}`,
  `Pendientes/rechazados: ${t.pendientes.length}${t.pendientes.length ? ' → ' + t.pendientes.map((p) => p.code ?? p.cargo).join(', ') : ''}`,
].join('\n');

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!args['le-code'] || !args['le-id']) { console.error('Faltan --le-code y --le-id'); process.exit(2); }
  run({ db: args.db, leCode: args['le-code'], leId: args['le-id'], dryRun: !!args['dry-run'], out: args.out })
    .then((t) => { console.log(summary(t)); })
    .catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
}
