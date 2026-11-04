/**
 * ASF — Reglas puras de Asignación Familiar (sin base de datos).
 *
 * Principios: el pago se basa en la valorización OFICIAL validada y aprobada (CCAF o entidad
 * competente). El cálculo GPR es pasivo (control y conciliación): nunca genera haberes en la
 * modalidad CCAF. No se inventa información que no venga en el archivo: ni causantes, ni tipos,
 * ni distribuciones mensuales de retroactivos consolidados.
 */
import { checkRut } from '../common/validators/rut.util.js';
import { excelDate, type ReadCell } from '../common/utils/xlsx-reader.js';

export type Layout = 'CONSOLIDADO' | 'DETALLE';
export type Classification = 'VALIDO' | 'OBSERVADO' | 'RECHAZADO';
export type Severity = 'RECHAZO' | 'OBSERVACION' | 'INFO';
export interface Issue { code: string; severity: Severity; message: string }

/** Modelo normalizado de importación (interno de GPR; cada Caja se adapta por plantilla). */
export const FIELDS = [
  'employeeRun', 'employeeName', 'employerRut', 'payPeriod', 'originPeriod', 'tramo',
  'chargesCount', 'chargesSimple', 'chargesDouble', 'chargesMaternal', 'chargesWithoutPay',
  'unitAmount', 'monthAmount', 'retroAmount', 'totalAmount', 'folio', 'movementType', 'entity',
  'chargeRun', 'chargeName', 'causanteTypeCode', 'chargeBirthDate', 'relationship', 'chargeType', 'valuationType', 'chargeValidFrom', 'chargeValidTo',
] as const;
export type Field = (typeof FIELDS)[number];
export type TemplateColumns = Partial<Record<Field, string | string[]>>;

export const ISSUE_LABELS: Record<string, string> = {
  DATO_OBLIGATORIO: 'Dato obligatorio faltante', RUN_INVALIDO: 'RUN inválido (dígito verificador)', COLABORADOR_INEXISTENTE: 'Colaborador inexistente en GPR',
  IDENTIDAD_NO_COINCIDE: 'Nombre no coincide con GPR', EMPLEADOR_DISTINTO: 'RUT del empleador distinto al del lote', MONTO_INVALIDO: 'Monto inválido',
  MONTO_INCONSISTENTE: 'Monto inconsistente', CANTIDAD_INCONSISTENTE: 'Cantidad de cargas inconsistente', CANTIDAD_NO_INFORMADA: 'Cantidad de cargas no informada',
  PERIODO_INVALIDO: 'Período inválido', PERIODO_FUTURO: 'Período de origen posterior al de pago', PERIODO_PAGO_CERRADO: 'Período de pago cerrado',
  ORIGEN_NO_INFORMADO: 'Período de origen no informado', RETROACTIVO: 'Pago retroactivo', RETRO_SIN_DESGLOSE: 'Retroactivo consolidado sin desglose por período',
  RETRO_PERIODO_YA_PAGADO: 'Diferencia retroactiva sobre período ya pagado (se concilia)', RETRO_MAS_5_ANIOS: 'Retroactivo de más de 5 años', DESVINCULADO_RETROACTIVO: 'Excolaborador: definir pagador',
  SIN_RELACION_LABORAL: 'Sin relación laboral en el período', ORIGEN_FUERA_DE_CONTRATO: 'Período de origen fuera de contrato',
  CARGA_NO_REGISTRADA: 'Causante no registrado en el grupo familiar', CARGA_SIN_RECONOCIMIENTO: 'Causante sin reconocimiento vigente',
  CARGA_SIN_PAGO_AUTORIZADO: 'Causante sin pago autorizado en GPR', TIPO_CARGA_DIFIERE: 'Tipo de valorización distinto al reconocido',
  CANTIDAD_DIFIERE_GRUPO_FAMILIAR: 'Cantidad distinta a las cargas reconocidas en GPR', SIN_GRUPO_FAMILIAR: 'Sin grupo familiar registrado en GPR',
  CARGA_DUPLICADA_OTRO_TRABAJADOR: 'Causante informado para más de un trabajador', DUPLICADO_ARCHIVO: 'Duplicado dentro del archivo',
  DUPLICADO_PAGO_PREVIO: 'Ya aprobado en una importación anterior', DUPLICADO_IMPORTACION_PREVIA: 'Pendiente en otra importación',
  LICENCIA_MEDICA_PERIODO: 'Licencia médica todo el período de origen', MONTO_NEGATIVO: 'Regularización negativa',
};

const strip = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

/** Ubica cada campo de la plantilla en los encabezados del archivo (sin distinguir tildes ni mayúsculas). */
export function resolveColumns(columns: TemplateColumns, headers: ReadCell[]): { index: Partial<Record<Field, number>>; missing: Field[] } {
  const norm = headers.map((h) => (h === null || h === undefined ? '' : strip(String(h))));
  const index: Partial<Record<Field, number>> = {};
  const used = new Set<number>();
  for (const f of FIELDS) {
    const names = columns[f];
    if (!names) continue;
    const list = Array.isArray(names) ? names : [names];
    const i = norm.findIndex((h, k) => h && !used.has(k) && list.some((n) => strip(n) === h));
    if (i >= 0) { index[f] = i; used.add(i); }
  }
  const missing = (['employeeRun'] as Field[]).filter((f) => index[f] === undefined);
  if (index.totalAmount === undefined && index.monthAmount === undefined && index.retroAmount === undefined) missing.push('totalAmount');
  return { index, missing };
}

export function parsePeriod(v: ReadCell | undefined): string | null | 'INVALID' {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {
    if (v > 190001 && v < 210012 && Number.isInteger(v)) { const s = String(v); return Number(s.slice(4)) >= 1 && Number(s.slice(4)) <= 12 ? `${s.slice(0, 4)}-${s.slice(4)}` : 'INVALID'; }
    if (v > 20000 && v < 80000) return excelDate(v).slice(0, 7);
    return 'INVALID';
  }
  const s = String(v).trim();
  let m = /^(\d{4})[-/.]?(\d{1,2})(?:[-/.]\d{1,2})?$/.exec(s);
  if (m) return Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${m[1]}-${m[2].padStart(2, '0')}` : 'INVALID';
  m = /^(?:\d{1,2}[-/.])?(\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return Number(m[1]) >= 1 && Number(m[1]) <= 12 ? `${m[2]}-${m[1].padStart(2, '0')}` : 'INVALID';
  return 'INVALID';
}

export function parseDate(v: ReadCell | undefined): string | null | 'INVALID' {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v > 1 && v < 80000 ? excelDate(v) : 'INVALID';
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return 'INVALID';
}

/** Monto en pesos: número o texto chileno ("$ 1.234", "-3.500"). */
export function parseAmount(v: ReadCell | undefined): number | null | 'INVALID' {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Math.round(v);
  const s = String(v).replace(/\$|\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : 'INVALID';
}
const parseInt0 = (v: ReadCell | undefined) => { const n = parseAmount(v); return n === 'INVALID' ? null : n; };

/** Tipo de valorización: SIMPLE | DUPLO (invalidez) | MATERNAL. */
export function normValuation(v: ReadCell | undefined): string | null {
  if (v === null || v === undefined) return null;
  const s = strip(String(v));
  if (['S', 'SIMPLE', 'NORMAL', 'COMUN'].includes(s)) return 'SIMPLE';
  if (['D', 'DUPLO', 'DUPLA', 'DOBLE', 'INVALIDEZ', 'INVALIDA', 'INVALIDO'].includes(s)) return 'DUPLO';
  if (['M', 'MATERNAL', 'MATERNA'].includes(s)) return 'MATERNAL';
  return s || null;
}
export function normMovement(v: ReadCell | undefined): string {
  const s = v === null || v === undefined ? '' : strip(String(v));
  if (s.startsWith('RETRO')) return 'RETROACTIVO';
  if (s.startsWith('REGULAR') || s.startsWith('AJUSTE') || s.startsWith('REINTEGRO')) return 'REGULARIZACION';
  return 'NORMAL';
}

export interface ImportedRecord {
  rowNumber: number; raw: Record<string, ReadCell>;
  employeeRun: string | null; employeeName: string | null; employerRut: string | null;
  chargeRun: string | null; chargeName: string | null; causanteTypeCode: string | null; chargeBirthDate: string | null; relationship: string | null;
  valuationType: string | null; chargeValidFrom: string | null; chargeValidTo: string | null;
  chargesCount: number | null; chargesSimple: number | null; chargesDouble: number | null; chargesMaternal: number | null; chargesWithoutPay: number | null;
  tramo: string | null; unitAmount: number | null; monthAmount: number | null; retroAmount: number | null; totalAmount: number | null; folio: string | null;
  originPeriod: string | null; payPeriod: string | null; movementType: string; entity: string | null;
  parseIssues: Issue[];
}

/** Convierte las filas de la hoja en registros según la plantilla (solo datos presentes en el archivo). */
export function mapRows(rows: ReadCell[][], headerRow: number, columns: TemplateColumns): { records: ImportedRecord[]; missing: Field[]; headers: string[] } {
  const headers = (rows[headerRow - 1] ?? []).map((h) => (h === null ? '' : String(h)));
  const { index, missing } = resolveColumns(columns, rows[headerRow - 1] ?? []);
  const records: ImportedRecord[] = [];
  for (let r = headerRow; r < rows.length; r++) {
    const row = rows[r] ?? [];
    if (!row.some((c) => c !== null && c !== undefined && String(c).trim() !== '')) continue;
    const get = (f: Field) => (index[f] === undefined ? undefined : row[index[f]!]);
    const raw: Record<string, ReadCell> = {};
    headers.forEach((h, i) => { if (h) raw[h] = row[i] ?? null; });
    const issues: Issue[] = [];
    const amount = (f: Field) => { const a = parseAmount(get(f)); if (a === 'INVALID') { issues.push({ code: 'MONTO_INVALIDO', severity: 'RECHAZO', message: `${f}: valor no numérico «${get(f)}»` }); return null; } return a; };
    const period = (f: Field) => { const p = parsePeriod(get(f)); if (p === 'INVALID') { issues.push({ code: 'PERIODO_INVALIDO', severity: 'RECHAZO', message: `${f === 'originPeriod' ? 'Período de origen' : 'Período de pago'} inválido «${get(f)}»` }); return null; } return p; };
    const date = (f: Field) => { const d = parseDate(get(f)); if (d === 'INVALID') { issues.push({ code: 'DATO_OBLIGATORIO', severity: 'OBSERVACION', message: `${f}: fecha no reconocida «${get(f)}»` }); return null; } return d; };
    const txt = (f: Field) => { const v = get(f); return v === null || v === undefined ? null : String(v).trim() || null; };
    records.push({
      rowNumber: r + 1, raw,
      employeeRun: txt('employeeRun'), employeeName: txt('employeeName'), employerRut: txt('employerRut'),
      chargeRun: txt('chargeRun'), chargeName: txt('chargeName'), causanteTypeCode: txt('causanteTypeCode')?.toUpperCase().slice(0, 2) ?? null, chargeBirthDate: date('chargeBirthDate'),
      relationship: txt('relationship'), valuationType: normValuation(get('valuationType') ?? get('chargeType')), chargeValidFrom: date('chargeValidFrom'), chargeValidTo: date('chargeValidTo'),
      chargesCount: parseInt0(get('chargesCount')), chargesSimple: parseInt0(get('chargesSimple')), chargesDouble: parseInt0(get('chargesDouble')), chargesMaternal: parseInt0(get('chargesMaternal')), chargesWithoutPay: parseInt0(get('chargesWithoutPay')),
      tramo: txt('tramo')?.toUpperCase().replace(/^TRAMO\s*/, '').slice(0, 1) ?? null,
      unitAmount: amount('unitAmount'), monthAmount: amount('monthAmount'), retroAmount: amount('retroAmount'), totalAmount: amount('totalAmount'), folio: txt('folio'),
      originPeriod: period('originPeriod'), payPeriod: period('payPeriod'), movementType: normMovement(get('movementType')), entity: txt('entity'),
      parseIssues: issues,
    });
  }
  return { records, missing, headers };
}

export interface RecognitionView { run: string | null; status: string; valuationType: string; rightFrom: string; rightTo: string | null; paymentAuthorized: boolean }

export interface ValidationContext {
  layout: Layout;
  batchPayPeriod: string;
  /** RUT del empleador del lote (normalizado), si se informó. */
  employerRut: string | null;
  employeesByRun: Map<string, { id: string; name: string }>;
  /** Contratos por colaborador: [desde, hasta|null] (AAAA-MM-DD). */
  contracts: Map<string, Array<{ from: string; to: string | null; staffCategoryId?: string | null }>>;
  /** Reconocimientos de causantes por colaborador. */
  recognitions: Map<string, RecognitionView[]>;
  /** Colaboradores con algún integrante registrado. */
  withFamily: Set<string>;
  /** dedupKey ya aprobados como pago (no anulados). */
  paidKeys: Set<string>;
  /** dedupKey pendientes en otras importaciones. */
  pendingKeys: Set<string>;
  /** `${employeeId}|${AAAA-MM}` con asignación ya aprobada para ese período de origen. */
  paidOrigins: Set<string>;
  /** `${employeeId}|${AAAA-MM}` con licencia médica que cubre el mes completo. */
  fullMonthLeaves: Set<string>;
  /** Períodos de pago con nómina regular cerrada. */
  closedPayPeriods: Set<string>;
}

export interface ValidatedRecord extends ImportedRecord {
  employeeId: string | null; runNormalized: string | null; chargeRunNormalized: string | null;
  /** Desvinculado en el período de pago: el pagador debe definirse al aprobar. */
  formerEmployee: boolean; retroHasBreakdown: boolean;
  classification: Classification; issues: Issue[]; dedupKey: string | null;
}

const monthStart = (p: string) => `${p}-01`;
const monthEnd = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);
const overlaps = (from: string, to: string | null, p: string) => from <= monthEnd(p) && (!to || to >= monthStart(p));
const nameTokens = (s: string) => new Set(strip(s).split(' ').filter((t) => t.length > 2));
const normRut = (r: string | null) => { if (!r) return null; const c = checkRut(r); return c.valid ? c.normalized : null; };

/** Valida y clasifica los registros (VÁLIDO / OBSERVADO / RECHAZADO) con sus inconsistencias. */
export function validateRecords(records: ImportedRecord[], ctx: ValidationContext): ValidatedRecord[] {
  const seen = new Set<string>();
  const chargeOwners = new Map<string, Set<string>>();
  for (const r of records) if (r.chargeRun && r.employeeRun) {
    const k = `${normRut(r.chargeRun) ?? r.chargeRun}|${r.originPeriod ?? r.payPeriod ?? ctx.batchPayPeriod}`;
    chargeOwners.set(k, new Set([...(chargeOwners.get(k) ?? []), r.employeeRun]));
  }
  return records.map((r) => {
    const issues: Issue[] = [...r.parseIssues];
    const add = (code: string, severity: Severity, message?: string) => issues.push({ code, severity, message: message ?? ISSUE_LABELS[code] ?? code });
    let employeeId: string | null = null, runNormalized: string | null = null, chargeRunNormalized: string | null = null, formerEmployee = false;
    // Identificación del colaborador y del empleador.
    if (!r.employeeRun) add('DATO_OBLIGATORIO', 'RECHAZO', 'RUN del colaborador no informado');
    else {
      const c = checkRut(r.employeeRun);
      if (!c.valid) add('RUN_INVALIDO', 'RECHAZO', c.reason === 'DV' ? `RUN ${r.employeeRun}: dígito verificador inválido (corresponde ${c.expectedDv})` : `RUN ${r.employeeRun}: formato inválido`);
      else {
        runNormalized = c.normalized;
        const emp = ctx.employeesByRun.get(c.normalized);
        if (!emp) add('COLABORADOR_INEXISTENTE', 'RECHAZO', `RUN ${c.normalized} no existe en GPR`);
        else {
          employeeId = emp.id;
          if (r.employeeName) {
            const a = nameTokens(r.employeeName), b = nameTokens(emp.name);
            if (a.size && ![...a].some((t) => b.has(t))) add('IDENTIDAD_NO_COINCIDE', 'OBSERVACION', `Nombre del archivo «${r.employeeName}» no coincide con GPR «${emp.name}»`);
          }
        }
      }
    }
    if (r.employerRut && ctx.employerRut) {
      const er = normRut(r.employerRut);
      if (er !== ctx.employerRut) add('EMPLEADOR_DISTINTO', 'RECHAZO', `RUT del empleador ${r.employerRut} distinto al del lote ${ctx.employerRut}`);
    }
    // Períodos.
    const payPeriod = r.payPeriod ?? ctx.batchPayPeriod;
    let originPeriod = r.originPeriod;
    let movement = r.movementType;
    if (!originPeriod && !issues.some((i) => i.code === 'PERIODO_INVALIDO')) { originPeriod = payPeriod; add('ORIGEN_NO_INFORMADO', 'INFO', `Período de origen no informado: se toma el de pago ${payPeriod}`); }
    if (originPeriod && originPeriod > payPeriod) add('PERIODO_FUTURO', 'RECHAZO', `Período de origen ${originPeriod} posterior al de pago ${payPeriod}`);
    if (originPeriod && originPeriod < payPeriod && movement === 'NORMAL') { movement = 'RETROACTIVO'; add('RETROACTIVO', 'INFO', `Pago retroactivo del período ${originPeriod}`); }
    if (ctx.closedPayPeriods.has(payPeriod)) add('PERIODO_PAGO_CERRADO', 'OBSERVACION', `La nómina regular de ${payPeriod} está cerrada: se incorpora solo mediante corrección o reasignando el período de pago`);
    // Montos: mes + retroactivo = total (sin inventar distribuciones).
    let total = r.totalAmount, month = r.monthAmount, retro = r.retroAmount;
    if (total === null && (month !== null || retro !== null)) total = (month ?? 0) + (retro ?? 0);
    if (total === null && !issues.some((i) => i.code === 'MONTO_INVALIDO')) add('DATO_OBLIGATORIO', 'RECHAZO', 'Monto a pagar no informado');
    else if (total !== null && total < 0) add('MONTO_NEGATIVO', 'RECHAZO', `Monto negativo (${total}): una regularización a descontar se registra como descuento o reintegro, no como haber`);
    else if (total === 0) add('MONTO_INVALIDO', 'RECHAZO', 'Monto a pagar igual a cero');
    if (total !== null && total > 0) {
      if (month !== null && retro !== null && month + retro !== total) add('MONTO_INCONSISTENTE', 'RECHAZO', `Monto del mes ${month} + retroactivo ${retro} distinto del total ${total}`);
      if (month === null && retro === null) { if ((movement === 'RETROACTIVO' || movement === 'REGULARIZACION') && originPeriod && originPeriod < payPeriod) { retro = total; month = 0; } else { month = total; retro = 0; } }
      else { month = month ?? total - (retro ?? 0); retro = retro ?? total - month; }
      if (month < 0 || retro < 0) add('MONTO_INCONSISTENTE', 'RECHAZO', `Montos del mes (${month}) y retroactivo (${retro}) no cuadran con el total ${total}`);
    }
    // Retroactivo: con período de origen anterior = desglosado; dentro del mes de pago = consolidado sin desglose.
    const retroHasBreakdown = !!originPeriod && originPeriod < payPeriod;
    if ((retro ?? 0) > 0 && !retroHasBreakdown) add('RETRO_SIN_DESGLOSE', 'OBSERVACION', `Retroactivo de ${retro} sin desglose por período de origen: se conserva el monto oficial y se solicitan antecedentes a la entidad (no se distribuye por meses)`);
    // Un pago anterior del mismo período NO es por sí solo un duplicado: puede ser una diferencia retroactiva
    // legítima. Se observa para conciliar (monto original vs. ajuste) y aprobar con su respaldo; solo la fila
    // idéntica (misma clave: monto, folio y período) se rechaza como duplicado.
    if ((retro ?? 0) > 0 && retroHasBreakdown && employeeId && ctx.paidOrigins.has(`${employeeId}|${originPeriod}`)) add('RETRO_PERIODO_YA_PAGADO', 'OBSERVACION', `El período de origen ${originPeriod} ya tiene asignación aprobada: se concilia como diferencia retroactiva (monto original vs. ajuste) y requiere el respaldo de la autorización`);
    // Dictámenes SUSESO: el derecho no prescribe, pero no se adeudan asignaciones devengadas antes de 5 años.
    if (originPeriod && monthsBetween(originPeriod, payPeriod) > 60) add('RETRO_MAS_5_ANIOS', 'OBSERVACION', `El período de origen ${originPeriod} tiene más de 5 años respecto del pago ${payPeriod}: según SUSESO no se adeudan asignaciones devengadas antes de ese plazo; verifique la autorización de la entidad`);
    // Cantidades.
    let count = r.chargesCount;
    const parts = [r.chargesSimple, r.chargesDouble, r.chargesMaternal];
    const hasParts = parts.some((x) => x !== null);
    const partSum = parts.reduce<number>((s, x) => s + (x ?? 0), 0);
    if (ctx.layout === 'CONSOLIDADO') {
      if (hasParts && count !== null && partSum !== count) add('CANTIDAD_INCONSISTENTE', 'RECHAZO', `Cargas por tipo (${partSum}) no suman las cargas con pago informadas (${count})`);
      if (count === null && hasParts) count = partSum;
      if (count === null) add('CANTIDAD_NO_INFORMADA', 'OBSERVACION', 'El archivo no informa la cantidad de cargas: el monto se paga como total y la cabecera no mostrará cantidad');
      if (r.unitAmount !== null && month !== null && month > 0 && !(retro && retro > 0 && !retroHasBreakdown)) {
        const units = hasParts ? (r.chargesSimple ?? 0) + (r.chargesMaternal ?? 0) + 2 * (r.chargesDouble ?? 0) : count;
        const base = retroHasBreakdown ? (retro ?? 0) : month;
        if (units !== null && base > 0 && Math.abs(r.unitAmount * units - base) > 1) add('MONTO_INCONSISTENTE', 'RECHAZO', `Valor unitario ${r.unitAmount} × ${units} = ${r.unitAmount * units} distinto del monto ${base}`);
      }
    } else {
      count = 1;
      if (!r.chargeRun) add('DATO_OBLIGATORIO', 'OBSERVACION', 'RUN del causante no informado');
      else {
        const c = checkRut(r.chargeRun);
        if (!c.valid) add('RUN_INVALIDO', 'RECHAZO', `RUN del causante ${r.chargeRun}: ${c.reason === 'DV' ? 'dígito verificador inválido' : 'formato inválido'}`);
        else chargeRunNormalized = c.normalized;
      }
      if (r.unitAmount !== null && total !== null && total > 0) {
        const factor = r.valuationType === 'DUPLO' ? 2 : 1;
        if (Math.abs(r.unitAmount * factor - total) > 1) add('MONTO_INCONSISTENTE', 'RECHAZO', `Valor unitario ${r.unitAmount}${factor === 2 ? ' × 2 (duplo)' : ''} distinto del monto ${total}`);
      }
      const owners = chargeOwners.get(`${chargeRunNormalized ?? r.chargeRun}|${originPeriod}`);
      if (owners && owners.size > 1) add('CARGA_DUPLICADA_OTRO_TRABAJADOR', 'OBSERVACION', `El causante ${chargeRunNormalized ?? r.chargeRun} se informa para ${owners.size} trabajadores en ${originPeriod}`);
    }
    // Relación laboral. Un excolaborador con origen dentro de su relación NO se rechaza: se observa y se exige pagador.
    if (employeeId && originPeriod) {
      const cs = ctx.contracts.get(employeeId) ?? [];
      const inPay = cs.some((c) => overlaps(c.from, c.to, payPeriod));
      const inOrigin = cs.some((c) => overlaps(c.from, c.to, originPeriod!));
      if (!inPay && inOrigin) { formerEmployee = true; add('DESVINCULADO_RETROACTIVO', 'OBSERVACION', `Excolaborador: sin contrato en ${payPeriod}, con relación laboral en ${originPeriod}. Pago probablemente legítimo; antes de imputarlo defina quién debe pagarlo (empleador en liquidación/finiquito o la entidad directamente)`); }
      else if (!inPay && !inOrigin) add('SIN_RELACION_LABORAL', 'RECHAZO', `Sin contrato en el período de origen ${originPeriod} ni en el de pago ${payPeriod}`);
      else if (inPay && !inOrigin) add('ORIGEN_FUERA_DE_CONTRATO', 'OBSERVACION', `El período de origen ${originPeriod} no está cubierto por un contrato del colaborador`);
      if (ctx.fullMonthLeaves.has(`${employeeId}|${originPeriod}`)) add('LICENCIA_MEDICA_PERIODO', 'OBSERVACION', `Licencia médica durante todo ${originPeriod}: verifique que la asignación no se pague también por la entidad pagadora del subsidio`);
    }
    // Contraste con los reconocimientos de GPR (el oficial manda para el pago).
    if (employeeId && originPeriod) {
      const recs = ctx.recognitions.get(employeeId) ?? [];
      const vigentes = recs.filter((x) => x.status === 'VIGENTE' && overlaps(x.rightFrom, x.rightTo, originPeriod!));
      if (ctx.layout === 'DETALLE' && chargeRunNormalized) {
        const mine = recs.filter((x) => x.run === chargeRunNormalized);
        const v = vigentes.find((x) => x.run === chargeRunNormalized);
        if (!mine.length && !ctx.withFamily.has(employeeId)) add('CARGA_NO_REGISTRADA', 'OBSERVACION', `El causante ${chargeRunNormalized} no está registrado en el grupo familiar del colaborador`);
        else if (!mine.length) add('CARGA_NO_REGISTRADA', 'OBSERVACION', `El causante ${chargeRunNormalized} no tiene reconocimiento registrado en GPR`);
        else if (!v) add('CARGA_SIN_RECONOCIMIENTO', 'OBSERVACION', `El causante ${chargeRunNormalized} no tiene reconocimiento vigente en ${originPeriod}`);
        else {
          if (!v.paymentAuthorized) add('CARGA_SIN_PAGO_AUTORIZADO', 'OBSERVACION', `El causante ${chargeRunNormalized} está reconocido sin pago autorizado en GPR`);
          if (r.valuationType && r.valuationType !== v.valuationType) add('TIPO_CARGA_DIFIERE', 'OBSERVACION', `Valorización informada ${r.valuationType} distinta de la reconocida ${v.valuationType}`);
        }
      } else if (ctx.layout === 'CONSOLIDADO') {
        const payable = vigentes.filter((x) => x.paymentAuthorized).length;
        if (!ctx.withFamily.has(employeeId)) add('SIN_GRUPO_FAMILIAR', 'INFO', 'Sin grupo familiar registrado en GPR (se paga según la valorización oficial)');
        else if (count !== null && payable !== count) add('CANTIDAD_DIFIERE_GRUPO_FAMILIAR', 'OBSERVACION', `El archivo informa ${count} carga(s) con pago y GPR tiene ${payable} reconocida(s) con pago autorizado en ${originPeriod}`);
      }
    }
    // Duplicidades (dentro del archivo y con importaciones anteriores): idempotencia.
    const dedupKey = runNormalized && originPeriod && total !== null
      ? [runNormalized, ctx.layout === 'DETALLE' ? chargeRunNormalized ?? r.chargeRun ?? '-' : `n${count ?? '-'}`, originPeriod, payPeriod, movement, total, r.folio ?? '-'].join('|')
      : null;
    if (dedupKey) {
      if (seen.has(dedupKey)) add('DUPLICADO_ARCHIVO', 'RECHAZO', 'Registro repetido dentro del mismo archivo');
      else if (ctx.paidKeys.has(dedupKey)) add('DUPLICADO_PAGO_PREVIO', 'RECHAZO', 'El mismo beneficio ya fue aprobado para pago en una importación anterior');
      else if (ctx.pendingKeys.has(dedupKey)) add('DUPLICADO_IMPORTACION_PREVIA', 'OBSERVACION', 'El mismo registro está pendiente en otra importación');
      seen.add(dedupKey);
    }
    const classification: Classification = issues.some((i) => i.severity === 'RECHAZO') ? 'RECHAZADO' : issues.some((i) => i.severity === 'OBSERVACION') ? 'OBSERVADO' : 'VALIDO';
    return { ...r, payPeriod, originPeriod, movementType: movement, chargesCount: count, totalAmount: total, monthAmount: month, retroAmount: retro, employeeId, runNormalized, chargeRunNormalized, formerEmployee, retroHasBreakdown, classification, issues, dedupKey };
  });
}

// ---------------------------------------------------------------------------
// Cálculo GPR pasivo (control): nunca genera haberes en la modalidad CCAF.
// ---------------------------------------------------------------------------
export interface Tramos { A: { limit: number; amount: number }; B: { limit: number; amount: number }; C: { limit: number; amount: number } }
export interface PassiveResult {
  status: 'DETERMINADO' | 'ESTIMADO' | 'NO_DETERMINABLE' | 'SIN_CARGAS_RECONOCIDAS';
  tramo: 'A' | 'B' | 'C' | 'D' | null; tramoSource: 'ACREDITADO' | 'CALCULADO' | null; income: number | null;
  charges: { simple: number; double: number; maternal: number }; amount: number | null; reasons: string[];
}

export function passiveCalculation(input: {
  period: string;
  /** Reconocimientos del colaborador (solo VIGENTE con pago autorizado generan derecho). */
  recognitions: Array<{ status: string; valuationType: string; rightFrom: string; rightTo: string | null; paymentAuthorized: boolean; missingAccreditation?: string | null }>;
  /** Tramo acreditado (condición TRAMO vigente en el período), si existe. */
  tramoCondition?: { tramo: string; averageIncome: number | null } | null;
  /** Promedio de remuneraciones imponibles del semestre de referencia y meses con antecedente. */
  income: { average: number; months: number } | null;
  tramos: Tramos | null;
}): PassiveResult {
  const reasons: string[] = [];
  const start = monthStart(input.period), end = monthEnd(input.period);
  const valid = input.recognitions.filter((m) => m.status === 'VIGENTE' && m.paymentAuthorized && overlaps(m.rightFrom, m.rightTo, input.period));
  const charges = { simple: valid.filter((m) => m.valuationType === 'SIMPLE').length, double: valid.filter((m) => m.valuationType === 'DUPLO').length, maternal: valid.filter((m) => m.valuationType === 'MATERNAL').length };
  const empty = { tramo: null, tramoSource: null, income: input.tramoCondition?.averageIncome ?? input.income?.average ?? null, charges };
  if (!valid.length) return { status: 'SIN_CARGAS_RECONOCIDAS', ...empty, amount: 0, reasons: ['Sin cargas reconocidas con pago autorizado vigentes en el período: no se asume derecho'] };
  if (!input.tramos) return { status: 'NO_DETERMINABLE', ...empty, amount: null, reasons: ['Faltan los valores legales vigentes de los tramos de asignación familiar (parámetros ASIG_FAM_TRAMO_*)'] };
  const t = input.tramos;
  let tramo: 'A' | 'B' | 'C' | 'D', tramoSource: 'ACREDITADO' | 'CALCULADO', inc: number | null;
  let status: PassiveResult['status'] = 'DETERMINADO';
  if (input.tramoCondition && ['A', 'B', 'C', 'D'].includes(input.tramoCondition.tramo)) {
    tramo = input.tramoCondition.tramo as 'A' | 'B' | 'C' | 'D'; tramoSource = 'ACREDITADO'; inc = input.tramoCondition.averageIncome;
  } else {
    if (!input.income) return { status: 'NO_DETERMINABLE', ...empty, amount: null, reasons: ['Sin tramo acreditado ni remuneraciones del semestre de referencia en GPR'] };
    inc = input.income.average; tramoSource = 'CALCULADO';
    tramo = inc <= t.A.limit ? 'A' : inc <= t.B.limit ? 'B' : inc <= t.C.limit ? 'C' : 'D';
    if (input.income.months < 6) { status = 'ESTIMADO'; reasons.push(`Tramo calculado con ${input.income.months} de 6 meses del semestre de referencia (sin tramo acreditado)`); }
  }
  const unit = tramo === 'D' ? 0 : t[tramo].amount;
  const amount = unit * (charges.simple + charges.maternal + 2 * charges.double);
  if (valid.some((m) => m.rightFrom > start || (m.rightTo && m.rightTo < end))) { status = 'ESTIMADO'; reasons.push('Derecho que comienza o termina dentro del mes'); }
  for (const m of valid.filter((x) => x.missingAccreditation)) { status = 'ESTIMADO'; reasons.push(`Causante sin acreditación vigente de ${m.missingAccreditation!.toLowerCase()} en el período`); }
  if (tramo === 'D') reasons.push('Tramo D: sin derecho a monto');
  return { status, tramo, tramoSource, income: inc, charges, amount, reasons };
}

/** Semestre de referencia del tramo: enero–junio del año, que rige de julio a junio siguiente. */
export function referenceSemester(period: string): string[] {
  const y = Number(period.slice(0, 4)), m = Number(period.slice(5, 7));
  const year = m >= 7 ? y : y - 1;
  return [1, 2, 3, 4, 5, 6].map((x) => `${year}-${String(x).padStart(2, '0')}`);
}

// ---------------------------------------------------------------------------
// Cabecera de la liquidación: cargas que generan pago, tipo y clasificación.
// ---------------------------------------------------------------------------
export interface HeaderCharges { count: number | null; simple: number; double: number; maternal: number; unknown: number; paidAmount: number; classification?: Record<string, number> | null }

export const CAUSANTE_LABELS: Record<string, [string, string]> = {
  CO: ['cónyuge/conviviente', 'cónyuges/convivientes'], HI: ['hijo/a', 'hijos/as'], NI: ['nieto/a', 'nietos/as'], MV: ['madre viuda', 'madres viudas'],
  AS: ['ascendiente', 'ascendientes'], MC: ['menor a cargo', 'menores a cargo'], ME: ['maternal', 'maternales'],
};

export function chargesSummary(payments: Array<{ chargesCount: number | null; chargesSimple: number; chargesDouble: number; chargesMaternal: number; chargesUnknown: number; amount: number; classification?: Record<string, number> | null }>): HeaderCharges {
  const s = payments.reduce((a, p) => ({ simple: a.simple + p.chargesSimple, double: a.double + p.chargesDouble, maternal: a.maternal + p.chargesMaternal, unknown: a.unknown + p.chargesUnknown, amount: a.amount + p.amount }), { simple: 0, double: 0, maternal: 0, unknown: 0, amount: 0 });
  const unknownCount = payments.some((p) => p.chargesCount === null);
  const cls: Record<string, number> = {};
  const allClassified = payments.length > 0 && payments.every((p) => p.classification && Object.keys(p.classification).length);
  if (allClassified) for (const p of payments) for (const [k, v] of Object.entries(p.classification!)) cls[k] = (cls[k] ?? 0) + v;
  return { count: unknownCount ? null : s.simple + s.double + s.maternal + s.unknown, simple: s.simple, double: s.double, maternal: s.maternal, unknown: s.unknown, paidAmount: s.amount, classification: allClassified ? cls : null };
}

export function chargesText(h: HeaderCharges | null): { count: string; type: string; classification: string } {
  if (!h || h.paidAmount <= 0) return { count: 'Sin asignación familiar pagada en el período', type: '—', classification: '—' };
  const parts = [h.simple && `${h.simple} ${h.simple === 1 ? 'simple' : 'simples'}`, h.double && `${h.double} ${h.double === 1 ? 'doble' : 'dobles'}`, h.maternal && `${h.maternal} ${h.maternal === 1 ? 'maternal' : 'maternales'}`, h.unknown && `${h.unknown} sin tipo informado`].filter(Boolean);
  const cls = h.classification ? Object.entries(h.classification).map(([k, v]) => `${v} ${CAUSANTE_LABELS[k]?.[v === 1 ? 0 : 1] ?? k}`).join(' / ') : null;
  return { count: h.count === null ? 'No informado por la entidad' : String(h.count), type: parts.length ? parts.join(' / ') : 'No informado por la entidad', classification: cls ?? 'No informada por la entidad' };
}

/** Desglose por tipo de un registro aprobado (solo lo que informa el archivo). */
export function paymentBreakdown(r: { layout: Layout; valuationType: string | null; causanteTypeCode?: string | null; chargesCount: number | null; chargesSimple: number | null; chargesDouble: number | null; chargesMaternal: number | null; chargesWithoutPay?: number | null }) {
  if (r.layout === 'DETALLE') {
    const t = r.valuationType;
    return {
      chargesCount: 1, chargesSimple: t === 'SIMPLE' ? 1 : 0, chargesDouble: t === 'DUPLO' ? 1 : 0, chargesMaternal: t === 'MATERNAL' ? 1 : 0,
      chargesUnknown: t && ['SIMPLE', 'DUPLO', 'MATERNAL'].includes(t) ? 0 : 1, chargesWithoutPay: 0,
      classification: r.causanteTypeCode ? { [r.causanteTypeCode]: 1 } : null,
    };
  }
  const s = r.chargesSimple ?? 0, d = r.chargesDouble ?? 0, m = r.chargesMaternal ?? 0;
  const count = r.chargesCount;
  return { chargesCount: count, chargesSimple: s, chargesDouble: d, chargesMaternal: m, chargesUnknown: count === null ? 0 : Math.max(0, count - s - d - m), chargesWithoutPay: r.chargesWithoutPay ?? 0, classification: null };
}

// ---------------------------------------------------------------------------
// ASF-03: reglas normativas (Circular SUSESO 3844, Anexo N°1; tabla de tramos SUSESO; dictámenes).
// ---------------------------------------------------------------------------
export interface CausanteAttributes { relationships?: string[]; valuation?: string; valuations?: string[]; benefit?: string; benefitByValuation?: Record<string, string>; requires?: string; requiresByValuation?: Record<string, string>; maxAge?: number; minAge?: number }
export interface CausanteRule { code: string; name: string; validFrom: string; validTo: string | null; attributes: CausanteAttributes | null }

/** Acreditaciones que exige el causante para su valorización (p. ej. 15 conviviente: AUC vigente; duplo: invalidez). */
export function requiredAccreditations(a: CausanteAttributes | null | undefined, valuationType: string): string[] {
  return [a?.requires, a?.requiresByValuation?.[valuationType]].filter((x): x is string => !!x);
}

/** Edad cumplida a una fecha (AAAA-MM-DD). */
export function ageAt(birth: string, on: string): number {
  const [by, bm, bd] = birth.split('-').map(Number), [y, m, d] = on.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/**
 * Valida un reconocimiento contra el tipo de causante SIAGF: parentesco admitido (el parentesco
 * familiar no es la condición legal de causante), valorización y edad. Devuelve el error o null.
 */
export function causanteError(input: { relationshipCode: string; causanteTypeCode: string; valuationType: string; benefitType: string; rightFrom: string; birthDate: string | null }, rule: CausanteRule | null): string | null {
  if (!rule) return `El tipo de causante ${input.causanteTypeCode} no existe en el catálogo SIAGF vigente al ${input.rightFrom}`;
  if (rule.validTo && input.rightFrom > rule.validTo) return `El código ${rule.code} (${rule.name}) es histórico hasta el ${rule.validTo}; use el código vigente`;
  if (input.rightFrom < rule.validFrom) return `El código ${rule.code} (${rule.name}) rige desde el ${rule.validFrom}${rule.code === '15' ? ' (Circular SUSESO 3882: el reconocimiento del conviviente civil no puede ser anterior al 01-10-2025)' : ''}`;
  const a = rule.attributes ?? {};
  if (a.relationships && !a.relationships.includes(input.relationshipCode)) return `El tipo de causante ${rule.code} (${rule.name}) no corresponde al parentesco ${input.relationshipCode}`;
  if (a.valuations && !a.valuations.includes(input.valuationType)) return `El tipo de causante ${rule.code} se valoriza como ${a.valuations.join(' o ')} (no ${input.valuationType})`;
  if (!a.valuations && a.valuation && a.valuation !== input.valuationType) return `El tipo de causante ${rule.code} se valoriza como ${a.valuation} (no ${input.valuationType})`;
  const benefit = a.benefitByValuation?.[input.valuationType] ?? a.benefit;
  if (benefit && benefit !== input.benefitType) return `El tipo de causante ${rule.code} con valorización ${input.valuationType} corresponde al beneficio ${benefit}`;
  if (input.birthDate && a.maxAge !== undefined && ageAt(input.birthDate, input.rightFrom) > a.maxAge) return `El causante tiene más de ${a.maxAge} años al ${input.rightFrom}: corresponde otro tipo de causante (estudiante o inválido)`;
  if (input.birthDate && a.minAge !== undefined && ageAt(input.birthDate, input.rightFrom) < a.minAge) return `El causante no cumple ${a.minAge} años al ${input.rightFrom}`;
  return null;
}

/** Período de tramo SUSESO vigente en el mes y su semestre de ingresos (o la regla general ene–jun). */
export function tramoPeriodFor(period: string, periods: Array<{ code: string; validFrom: string; validTo: string | null; attributes: { semester?: [string, string] } | null }>): { code: string | null; semester: string[] } {
  const day = `${period}-15`;
  const p = periods.find((x) => x.validFrom <= day && (!x.validTo || x.validTo >= day));
  if (p?.attributes?.semester) {
    const [from, to] = p.attributes.semester;
    const out: string[] = [];
    for (let y = +from.slice(0, 4), m = +from.slice(5, 7); `${y}-${String(m).padStart(2, '0')}` <= to; m === 12 ? (y++, (m = 1)) : m++) out.push(`${y}-${String(m).padStart(2, '0')}`);
    return { code: p.code, semester: out };
  }
  return { code: null, semester: referenceSemester(period) };
}

/** Meses entre dos períodos AAAA-MM (b − a). */
export const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));

// ---------------------------------------------------------------------------
// ASF-04: fuente de pago por empleador y período (afiliación CCAF del empleador).
// ---------------------------------------------------------------------------
/**
 * CCAF: solo la valorización oficial importada, validada y aprobada se imputa; el cálculo GPR es pasivo.
 * IPS: el empleador no afiliado (registro explícito SIN_AFILIACION) determina el monto con el cálculo GPR.
 * SIN_CONFIGURAR: sin registro de afiliación vigente no se paga por ninguna fuente (alerta).
 */
export type PaymentMode = 'CCAF' | 'IPS_DIRECTO' | 'SIN_CONFIGURAR';
export type PaymentPath = 'IMPORTACION' | 'CALCULO_GPR';

export function modeFromAffiliation(a: { status: string } | null | undefined): PaymentMode {
  if (!a) return 'SIN_CONFIGURAR';
  if (a.status === 'AFILIADA') return 'CCAF';
  if (a.status === 'SIN_AFILIACION') return 'IPS_DIRECTO';
  return 'SIN_CONFIGURAR';
}

/** ¿Puede esta vía generar un pago en la modalidad del empleador? Devuelve el motivo del rechazo o null. */
export function paymentSourceError(input: { mode: PaymentMode; path: PaymentPath; movementType: string; authorizationRef?: string | null }): string | null {
  const ref = !!input.authorizationRef?.trim();
  if (input.mode === 'SIN_CONFIGURAR') return 'El empleador no tiene modalidad de pago de asignación familiar vigente en el período (afiliación CCAF «Afiliada» o «Sin afiliación» en Entidades legales): no se paga por ninguna fuente hasta configurarla';
  if (input.movementType === 'REGULARIZACION' && !ref) return 'Una regularización requiere el respaldo oficial (folio o resolución de la entidad) y aprobación individual';
  if (input.path === 'CALCULO_GPR') {
    if (input.mode === 'CCAF') return 'Modalidad CCAF: el cálculo GPR es solo de control; el pago usa la valorización oficial importada y aprobada';
    if (input.movementType !== 'NORMAL') return 'La determinación directa solo genera el pago mensual normal';
    return null;
  }
  // Importación
  if (input.mode === 'IPS_DIRECTO' && !ref) return input.movementType === 'NORMAL'
    ? 'Modalidad IPS: el monto mensual lo determina GPR (cargas reconocidas, autorizaciones y parámetros legales); una nómina importada no genera el pago mensual'
    : 'Modalidad IPS: un retroactivo o regularización importado requiere el respaldo oficial de la entidad';
  if (input.mode === 'IPS_DIRECTO' && input.movementType === 'NORMAL') return 'Modalidad IPS: el monto mensual lo determina GPR; registre la diferencia como regularización con respaldo';
  return null;
}

/** Dos fuentes no pagan el mismo mes normal: devuelve el conflicto con pagos ya aprobados o null. */
export function sourceConflict(existing: Array<{ source: string; movementType: string; status: string }>, candidate: { source: string; movementType: string }): string | null {
  if (candidate.movementType !== 'NORMAL') return null;
  const normal = existing.filter((p) => p.status === 'APROBADO' && p.movementType === 'NORMAL');
  const other = normal.find((p) => p.source !== candidate.source);
  if (other) return `Ya existe un pago mensual aprobado por la fuente ${other.source} para el mismo colaborador y período: dos fuentes no pueden pagar el mismo beneficio`;
  if (candidate.source === 'IPS_DIRECTO' && normal.length) return 'Ya existe una determinación directa aprobada para el colaborador y período: anúlela antes de aprobar otra';
  return null;
}
