/**
 * CT-HAB-01 · «Duplicar concepto»: reglas puras (sin base de datos) para copiar un concepto configurable
 * —típicamente un modelo de la biblioteca de formatos F01–F10— como un concepto NUEVO e independiente.
 *
 * Se copia la configuración y la fórmula; NO se copian resultados, pagos, novedades, simulaciones, historiales,
 * presupuesto comprometido ni validaciones, y nunca el identificador. La copia nace con versión 1 en BORRADOR.
 */
export interface DuplicateSource {
  code: string; name: string; isSystem: boolean; legal: boolean; isLibraryModel: boolean;
  formulas: Array<{ version: number; status: string; adjustment: unknown }>;
}
export interface DuplicateRequest {
  code: string; name: string; effectiveFrom: string; effectiveTo?: string | null;
  formulaVersion?: number | null; adjustmentAmount?: number | null;
}

/** Prefijo reservado a los modelos de la biblioteca (solo la migración los crea). */
export const LIBRARY_PREFIX = 'MOD_';
const CODE_RE = /^[A-Z][A-Z0-9_]{2,39}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Nombre comparable: sin mayúsculas, tildes ni espacios repetidos (dos conceptos no pueden llamarse igual). */
export const normalizeName = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
export const normalizeCode = (s: string) => String(s ?? '').trim().toUpperCase();

/** Versión de fórmula que se copia: la indicada o la más reciente que no esté rechazada. */
export function sourceVersion(src: DuplicateSource, wanted?: number | null) {
  const list = [...src.formulas].sort((a, b) => b.version - a.version);
  return wanted ? list.find((f) => f.version === wanted) ?? null : list.find((f) => f.status !== 'REJECTED') ?? null;
}

export function duplicateErrors(src: DuplicateSource, req: DuplicateRequest, existing: { codes: Set<string>; names: Set<string> }, systemCodes: Set<string>): string[] {
  const errors: string[] = [];
  const code = normalizeCode(req.code);
  if (src.legal || src.isSystem) errors.push(`${src.code} es un concepto legal: lo calcula el motor del régimen y no se duplica`);
  if (!CODE_RE.test(code)) errors.push('Código nuevo inválido: use MAYÚSCULAS, números y _ (3 a 40 caracteres, comenzando con una letra)');
  else if (code.startsWith(LIBRARY_PREFIX)) errors.push(`El prefijo ${LIBRARY_PREFIX} está reservado a los modelos de la biblioteca: elija otro código`);
  else if (systemCodes.has(code)) errors.push(`${code} es un código legal del sistema`);
  else if (existing.codes.has(code)) errors.push(`Ya existe un concepto con el código ${code}`);
  const name = String(req.name ?? '').trim();
  if (name.length < 3 || name.length > 150) errors.push('Indique un nombre de 3 a 150 caracteres');
  else if (existing.names.has(normalizeName(name))) errors.push(`Ya existe un concepto llamado «${name}»`);
  if (!DAY_RE.test(req.effectiveFrom ?? '') || Number.isNaN(Date.parse(req.effectiveFrom))) errors.push('Indique la vigencia desde (AAAA-MM-DD)');
  if (req.effectiveTo) {
    if (!DAY_RE.test(req.effectiveTo) || Number.isNaN(Date.parse(req.effectiveTo))) errors.push('Vigencia hasta inválida (AAAA-MM-DD)');
    else if (DAY_RE.test(req.effectiveFrom ?? '') && req.effectiveTo < req.effectiveFrom) errors.push('La vigencia hasta no puede ser anterior a la vigencia desde');
  }
  const f = sourceVersion(src, req.formulaVersion);
  if (!f) errors.push(req.formulaVersion ? `${src.code} no tiene la versión ${req.formulaVersion}` : `${src.code} no tiene una versión de fórmula que copiar`);
  else if (f.status === 'REJECTED') errors.push(`La versión ${f.version} de ${src.code} está rechazada: no se copia`);
  if (req.adjustmentAmount != null) {
    if (!(Number.isFinite(req.adjustmentAmount) && req.adjustmentAmount > 0)) errors.push('El nuevo monto base debe ser un número mayor que 0');
    else if (f && !f.adjustment) errors.push(`La versión ${f.version} de ${src.code} no usa monto base (MONTO_BASE): ajuste el valor en su parámetro o tabla`);
  }
  return errors;
}
