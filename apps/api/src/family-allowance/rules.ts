/**
 * ASF-01 — Reglas puras de Asignación Familiar (sin base de datos).
 *
 * Principios: el pago se basa en la valorización OFICIAL validada y aprobada (CCAF o entidad
 * competente). El cálculo GPR es pasivo (control y conciliación): nunca genera haberes en la
 * modalidad CCAF. No se inventa información familiar que no venga en el archivo.
 */
import { checkRut } from '../common/validators/rut.util.js';
import { excelDate, type ReadCell } from '../common/utils/xlsx-reader.js';

export type Layout = 'CONSOLIDADO' | 'DETALLE';
export type Classification = 'VALIDO' | 'OBSERVADO' | 'RECHAZADO';
export type Severity = 'RECHAZO' | 'OBSERVACION' | 'INFO';
export interface Issue { code: string; severity: Severity; message: string }

export const FIELDS = [
  'employeeRun', 'employeeName', 'chargeRun', 'chargeName', 'relationship', 'chargeType', 'chargesCount', 'chargesSimple', 'chargesDouble', 'chargesMaternal',
  'tramo', 'unitAmount', 'totalAmount', 'originPeriod', 'payPeriod', 'movementType', 'entity',
] as const;
export type Field = (typeof FIELDS)[number];
export type TemplateColumns = Partial<Record<Field, string | string[]>>;

export const ISSUE_LABELS: Record<string, string> = {
  DATO_OBLIGATORIO: 'Dato obligatorio faltante', RUN_INVALIDO: 'RUN inválido (dígito verificador)', COLABORADOR_INEXISTENTE: 'Colaborador inexistente en GPR',
  IDENTIDAD_NO_COINCIDE: 'Nombre no coincide con GPR', MONTO_INVALIDO: 'Monto inválido', MONTO_INCONSISTENTE: 'Monto inconsistente', CANTIDAD_INCONSISTENTE: 'Cantidad de cargas inconsistente',
  CANTIDAD_NO_INFORMADA: 'Cantidad de cargas no informada', PERIODO_INVALIDO: 'Período inválido', PERIODO_FUTURO: 'Período de origen posterior al de pago',
  PERIODO_PAGO_CERRADO: 'Período de pago cerrado', ORIGEN_NO_INFORMADO: 'Período de origen no informado', RETROACTIVO: 'Pago retroactivo',
  DESVINCULADO_RETROACTIVO: 'Trabajador desvinculado (retroactivo)', SIN_RELACION_LABORAL: 'Sin relación laboral en el período', ORIGEN_FUERA_DE_CONTRATO: 'Período de origen fuera de contrato',
  CARGA_NO_REGISTRADA: 'Carga no registrada en el grupo familiar', CARGA_SIN_RECONOCIMIENTO: 'Carga sin reconocimiento vigente', TIPO_CARGA_DIFIERE: 'Tipo de carga distinto al registrado',
  CANTIDAD_DIFIERE_GRUPO_FAMILIAR: 'Cantidad distinta a las cargas reconocidas en GPR', SIN_GRUPO_FAMILIAR: 'Sin grupo familiar registrado en GPR',
  CARGA_DUPLICADA_OTRO_TRABAJADOR: 'Carga informada para más de un trabajador', DUPLICADO_ARCHIVO: 'Duplicado dentro del archivo',
  DUPLICADO_PAGO_PREVIO: 'Ya pagado o aprobado en una importación anterior', DUPLICADO_IMPORTACION_PREVIA: 'Pendiente en otra importación',
  LICENCIA_MEDICA_PERIODO: 'Licencia médica todo el período de origen', MONTO_NEGATIVO: 'Regularización negativa',
};

const strip = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

/** Ubica cada campo de la plantilla en los encabezados del archivo (sin distinguir tildes ni mayúsculas). */
export function resolveColumns(columns: TemplateColumns, headers: ReadCell[]): { index: Partial<Record<Field, number>>; missing: Field[] } {
  const norm = headers.map((h) => (h === null || h === undefined ? '' : strip(String(h))));
  const index: Partial<Record<Field, number>> = {};
  for (const f of FIELDS) {
    const names = columns[f];
    if (!names) continue;
    const list = Array.isArray(names) ? names : [names];
    const i = norm.findIndex((h) => h && list.some((n) => strip(n) === h));
    if (i >= 0) index[f] = i;
  }
  const missing = (['employeeRun', 'totalAmount'] as Field[]).filter((f) => index[f] === undefined);
  return { index, missing };
}

export function parsePeriod(v: ReadCell | undefined): string | null | 'INVALID' {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {
    if (v > 190001 && v < 210012 && Number.isInteger(v)) { const s = String(v); return `${s.slice(0, 4)}-${s.slice(4)}`; }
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

/** Monto en pesos: número o texto chileno ("$ 1.234", "-3.500"). */
export function parseAmount(v: ReadCell | undefined): number | null | 'INVALID' {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Math.round(v);
  const s = String(v).replace(/\$|\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : 'INVALID';
}
const parseInt0 = (v: ReadCell | undefined) => { const n = parseAmount(v); return n === 'INVALID' ? null : n; };

export function normChargeType(v: ReadCell | undefined): string | null {
  if (v === null || v === undefined) return null;
  const s = strip(String(v));
  if (['S', 'SIMPLE', 'NORMAL', 'COMUN'].includes(s)) return 'SIMPLE';
  if (['D', 'DOBLE', 'INVALIDEZ', 'INVALIDA', 'INVALIDO'].includes(s)) return 'DOBLE';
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
  employeeRun: string | null; employeeName: string | null; chargeRun: string | null; chargeName: string | null; relationship: string | null; chargeType: string | null;
  chargesCount: number | null; chargesSimple: number | null; chargesDouble: number | null; chargesMaternal: number | null;
  tramo: string | null; unitAmount: number | null; totalAmount: number | null; originPeriod: string | null; payPeriod: string | null; movementType: string; entity: string | null;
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
    const txt = (f: Field) => { const v = get(f); return v === null || v === undefined ? null : String(v).trim() || null; };
    records.push({
      rowNumber: r + 1, raw,
      employeeRun: txt('employeeRun'), employeeName: txt('employeeName'), chargeRun: txt('chargeRun'), chargeName: txt('chargeName'),
      relationship: txt('relationship'), chargeType: normChargeType(get('chargeType')),
      chargesCount: parseInt0(get('chargesCount')), chargesSimple: parseInt0(get('chargesSimple')), chargesDouble: parseInt0(get('chargesDouble')), chargesMaternal: parseInt0(get('chargesMaternal')),
      tramo: txt('tramo')?.toUpperCase().replace(/^TRAMO\s*/, '') ?? null, unitAmount: amount('unitAmount'), totalAmount: amount('totalAmount'),
      originPeriod: period('originPeriod'), payPeriod: period('payPeriod'), movementType: normMovement(get('movementType')), entity: txt('entity'),
      parseIssues: issues,
    });
  }
  return { records, missing, headers };
}

export interface ValidationContext {
  layout: Layout;
  batchPayPeriod: string;
  employeesByRun: Map<string, { id: string; name: string }>;
  /** Contratos por colaborador: [desde, hasta|null] (AAAA-MM-DD) y estamento. */
  contracts: Map<string, Array<{ from: string; to: string | null; staffCategoryId?: string | null }>>;
  members: Map<string, Array<{ run: string | null; status: string; chargeType: string | null; recognitionFrom: string | null; recognitionTo: string | null }>>;
  /** dedupKey ya aprobados como pago (no anulados). */
  paidKeys: Set<string>;
  /** dedupKey pendientes en otras importaciones. */
  pendingKeys: Set<string>;
  /** `${employeeId}|${AAAA-MM}` con licencia médica que cubre el mes completo. */
  fullMonthLeaves: Set<string>;
  /** Períodos de pago con nómina regular cerrada. */
  closedPayPeriods: Set<string>;
}

export interface ValidatedRecord extends ImportedRecord {
  employeeId: string | null; runNormalized: string | null; chargeRunNormalized: string | null;
  classification: Classification; issues: Issue[]; dedupKey: string | null;
}

const monthStart = (p: string) => `${p}-01`;
const monthEnd = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);
const overlaps = (from: string, to: string | null, p: string) => from <= monthEnd(p) && (!to || to >= monthStart(p));
const nameTokens = (s: string) => new Set(strip(s).split(' ').filter((t) => t.length > 2));

/** Valida y clasifica los registros (VÁLIDO / OBSERVADO / RECHAZADO) con sus inconsistencias. */
export function validateRecords(records: ImportedRecord[], ctx: ValidationContext): ValidatedRecord[] {
  const seen = new Set<string>();
  const chargeOwners = new Map<string, Set<string>>();
  for (const r of records) if (r.chargeRun && r.employeeRun) {
    const k = `${checkRut(r.chargeRun).valid ? (checkRut(r.chargeRun) as { normalized: string }).normalized : r.chargeRun}|${r.originPeriod ?? r.payPeriod ?? ctx.batchPayPeriod}`;
    chargeOwners.set(k, new Set([...(chargeOwners.get(k) ?? []), r.employeeRun]));
  }
  return records.map((r) => {
    const issues: Issue[] = [...r.parseIssues];
    const add = (code: string, severity: Severity, message?: string) => issues.push({ code, severity, message: message ?? ISSUE_LABELS[code] ?? code });
    let employeeId: string | null = null, runNormalized: string | null = null, chargeRunNormalized: string | null = null;
    // Identificación del colaborador.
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
    // Períodos.
    const payPeriod = r.payPeriod ?? ctx.batchPayPeriod;
    let originPeriod = r.originPeriod;
    let movement = r.movementType;
    if (!originPeriod && !issues.some((i) => i.code === 'PERIODO_INVALIDO')) { originPeriod = payPeriod; add('ORIGEN_NO_INFORMADO', 'INFO', `Período de origen no informado: se toma el de pago ${payPeriod}`); }
    if (originPeriod && originPeriod > payPeriod) add('PERIODO_FUTURO', 'RECHAZO', `Período de origen ${originPeriod} posterior al de pago ${payPeriod}`);
    if (originPeriod && originPeriod < payPeriod && movement === 'NORMAL') { movement = 'RETROACTIVO'; add('RETROACTIVO', 'INFO', `Pago retroactivo del período ${originPeriod}`); }
    if (ctx.closedPayPeriods.has(payPeriod)) add('PERIODO_PAGO_CERRADO', 'OBSERVACION', `La nómina regular de ${payPeriod} está cerrada: se incorpora solo mediante corrección o reasignando el período de pago`);
    // Montos y cantidades.
    const total = r.totalAmount;
    if (total === null && !issues.some((i) => i.code === 'MONTO_INVALIDO')) add('DATO_OBLIGATORIO', 'RECHAZO', 'Monto a pagar no informado');
    else if (total !== null && total < 0) add('MONTO_NEGATIVO', 'RECHAZO', `Monto negativo (${total}): una regularización a descontar se registra como descuento o reintegro, no como haber`);
    else if (total === 0) add('MONTO_INVALIDO', 'RECHAZO', 'Monto a pagar igual a cero');
    let count = r.chargesCount;
    const parts = [r.chargesSimple, r.chargesDouble, r.chargesMaternal];
    const hasParts = parts.some((x) => x !== null);
    const partSum = parts.reduce<number>((s, x) => s + (x ?? 0), 0);
    if (ctx.layout === 'CONSOLIDADO') {
      if (hasParts && count !== null && partSum !== count) add('CANTIDAD_INCONSISTENTE', 'RECHAZO', `Cargas por tipo (${partSum}) no suman el total informado (${count})`);
      if (count === null && hasParts) count = partSum;
      if (count === null) add('CANTIDAD_NO_INFORMADA', 'OBSERVACION', 'El archivo no informa la cantidad de cargas: el monto se paga como total y la cabecera no mostrará cantidad');
      if (r.unitAmount !== null && total !== null && total > 0) {
        const units = hasParts ? (r.chargesSimple ?? 0) + (r.chargesMaternal ?? 0) + 2 * (r.chargesDouble ?? 0) : count;
        if (units !== null && Math.abs(r.unitAmount * units - total) > 1) add('MONTO_INCONSISTENTE', 'RECHAZO', `Valor unitario ${r.unitAmount} × ${units} = ${r.unitAmount * units} distinto del total ${total}`);
      }
    } else {
      count = 1;
      if (!r.chargeRun) add('DATO_OBLIGATORIO', 'OBSERVACION', 'RUN de la carga no informado');
      else {
        const c = checkRut(r.chargeRun);
        if (!c.valid) add('RUN_INVALIDO', 'RECHAZO', `RUN de la carga ${r.chargeRun}: ${c.reason === 'DV' ? 'dígito verificador inválido' : 'formato inválido'}`);
        else chargeRunNormalized = c.normalized;
      }
      if (r.unitAmount !== null && total !== null && total > 0) {
        const factor = r.chargeType === 'DOBLE' ? 2 : 1;
        if (Math.abs(r.unitAmount * factor - total) > 1) add('MONTO_INCONSISTENTE', 'RECHAZO', `Valor unitario ${r.unitAmount}${factor === 2 ? ' × 2 (doble)' : ''} distinto del monto ${total}`);
      }
      const owners = chargeOwners.get(`${chargeRunNormalized ?? r.chargeRun}|${originPeriod}`);
      if (owners && owners.size > 1) add('CARGA_DUPLICADA_OTRO_TRABAJADOR', 'OBSERVACION', `La carga ${chargeRunNormalized ?? r.chargeRun} se informa para ${owners.size} trabajadores en ${originPeriod}`);
    }
    // Relación laboral (un desvinculado con origen dentro de su relación NO se rechaza).
    if (employeeId && originPeriod) {
      const cs = ctx.contracts.get(employeeId) ?? [];
      const inPay = cs.some((c) => overlaps(c.from, c.to, payPeriod));
      const inOrigin = cs.some((c) => overlaps(c.from, c.to, originPeriod!));
      if (!inPay && inOrigin) add('DESVINCULADO_RETROACTIVO', 'OBSERVACION', `Sin contrato vigente en ${payPeriod}, pero sí en el período de origen ${originPeriod}: pago retroactivo probablemente legítimo; no se liquida en nómina sin decisión (finiquito o pago fuera de nómina)`);
      else if (!inPay && !inOrigin) add('SIN_RELACION_LABORAL', 'RECHAZO', `Sin contrato en el período de origen ${originPeriod} ni en el de pago ${payPeriod}`);
      else if (inPay && !inOrigin) add('ORIGEN_FUERA_DE_CONTRATO', 'OBSERVACION', `El período de origen ${originPeriod} no está cubierto por un contrato del colaborador`);
      if (ctx.fullMonthLeaves.has(`${employeeId}|${originPeriod}`)) add('LICENCIA_MEDICA_PERIODO', 'OBSERVACION', `Licencia médica durante todo ${originPeriod}: verifique que la asignación no se pague también por la entidad pagadora del subsidio`);
    }
    // Grupo familiar en GPR (contraste; el oficial manda para el pago).
    if (employeeId && originPeriod) {
      const ms = ctx.members.get(employeeId) ?? [];
      const recognized = ms.filter((m) => (m.status === 'RECONOCIDA' || m.status === 'PAGO_AUTORIZADO') && m.recognitionFrom && overlaps(m.recognitionFrom, m.recognitionTo, originPeriod!));
      if (ctx.layout === 'DETALLE' && chargeRunNormalized) {
        const m = ms.find((x) => x.run === chargeRunNormalized);
        if (!m) add('CARGA_NO_REGISTRADA', 'OBSERVACION', `La carga ${chargeRunNormalized} no está registrada en el grupo familiar del colaborador`);
        else if (!recognized.includes(m)) add('CARGA_SIN_RECONOCIMIENTO', 'OBSERVACION', `La carga ${chargeRunNormalized} no tiene reconocimiento vigente en ${originPeriod} (estado ${m.status})`);
        else if (r.chargeType && m.chargeType && r.chargeType !== m.chargeType) add('TIPO_CARGA_DIFIERE', 'OBSERVACION', `Tipo informado ${r.chargeType} distinto del registrado ${m.chargeType}`);
      } else if (ctx.layout === 'CONSOLIDADO') {
        if (!ms.length) add('SIN_GRUPO_FAMILIAR', 'INFO', 'Sin grupo familiar registrado en GPR (se paga según la valorización oficial)');
        else if (count !== null && recognized.length !== count) add('CANTIDAD_DIFIERE_GRUPO_FAMILIAR', 'OBSERVACION', `El archivo informa ${count} carga(s) y GPR tiene ${recognized.length} reconocida(s) en ${originPeriod}`);
      }
    }
    // Duplicidades (dentro del archivo y con importaciones anteriores).
    const dedupKey = runNormalized && originPeriod && total !== null
      ? [runNormalized, ctx.layout === 'DETALLE' ? chargeRunNormalized ?? r.chargeRun ?? '-' : `n${count ?? '-'}`, originPeriod, movement, total].join('|')
      : null;
    if (dedupKey) {
      if (seen.has(dedupKey)) add('DUPLICADO_ARCHIVO', 'RECHAZO', 'Registro repetido dentro del mismo archivo');
      else if (ctx.paidKeys.has(dedupKey)) add('DUPLICADO_PAGO_PREVIO', 'RECHAZO', 'El mismo beneficio ya fue aprobado para pago en una importación anterior');
      else if (ctx.pendingKeys.has(dedupKey)) add('DUPLICADO_IMPORTACION_PREVIA', 'OBSERVACION', 'El mismo registro está pendiente en otra importación');
      seen.add(dedupKey);
    }
    const classification: Classification = issues.some((i) => i.severity === 'RECHAZO') ? 'RECHAZADO' : issues.some((i) => i.severity === 'OBSERVACION') ? 'OBSERVADO' : 'VALIDO';
    return { ...r, payPeriod, originPeriod, movementType: movement, chargesCount: count, employeeId, runNormalized, chargeRunNormalized, classification, issues, dedupKey };
  });
}

// ---------------------------------------------------------------------------
// Cálculo GPR pasivo (control): nunca genera haberes en la modalidad CCAF.
// ---------------------------------------------------------------------------
export interface Tramos { A: { limit: number; amount: number }; B: { limit: number; amount: number }; C: { limit: number; amount: number } }
export interface PassiveResult {
  status: 'DETERMINADO' | 'ESTIMADO' | 'NO_DETERMINABLE' | 'SIN_CARGAS_RECONOCIDAS';
  tramo: 'A' | 'B' | 'C' | 'D' | null; income: number | null; charges: { simple: number; double: number; maternal: number }; amount: number | null; reasons: string[];
}

export function passiveCalculation(input: {
  period: string;
  members: Array<{ status: string; chargeType: string | null; recognitionFrom: string | null; recognitionTo: string | null }>;
  /** Promedio de remuneraciones imponibles del semestre de referencia y meses con antecedente. */
  income: { average: number; months: number } | null;
  tramos: Tramos | null;
}): PassiveResult {
  const reasons: string[] = [];
  const start = monthStart(input.period), end = monthEnd(input.period);
  const valid = input.members.filter((m) => (m.status === 'RECONOCIDA' || m.status === 'PAGO_AUTORIZADO') && m.recognitionFrom && overlaps(m.recognitionFrom, m.recognitionTo, input.period));
  const charges = { simple: valid.filter((m) => !m.chargeType || m.chargeType === 'SIMPLE').length, double: valid.filter((m) => m.chargeType === 'DOBLE').length, maternal: valid.filter((m) => m.chargeType === 'MATERNAL').length };
  if (!valid.length) return { status: 'SIN_CARGAS_RECONOCIDAS', tramo: null, income: input.income?.average ?? null, charges, amount: 0, reasons: ['Sin cargas legalmente reconocidas y vigentes en el período: no se asume derecho'] };
  if (!input.tramos) return { status: 'NO_DETERMINABLE', tramo: null, income: input.income?.average ?? null, charges, amount: null, reasons: ['Faltan los valores legales vigentes de los tramos de asignación familiar (parámetros ASIG_FAM_TRAMO_*)'] };
  if (!input.income) return { status: 'NO_DETERMINABLE', tramo: null, income: null, charges, amount: null, reasons: ['Sin remuneraciones del semestre de referencia en GPR para determinar el tramo'] };
  const t = input.tramos, inc = input.income.average;
  const tramo = inc <= t.A.limit ? 'A' : inc <= t.B.limit ? 'B' : inc <= t.C.limit ? 'C' : 'D';
  const unit = tramo === 'D' ? 0 : t[tramo].amount;
  const amount = unit * (charges.simple + charges.maternal + 2 * charges.double);
  let status: PassiveResult['status'] = 'DETERMINADO';
  if (input.income.months < 6) { status = 'ESTIMADO'; reasons.push(`Ingreso promedio con ${input.income.months} de 6 meses del semestre de referencia`); }
  if (valid.some((m) => m.chargeType === null)) { status = 'ESTIMADO'; reasons.push('Cargas sin tipo registrado: se consideran simples'); }
  if (valid.some((m) => (m.recognitionFrom! > start) || (m.recognitionTo && m.recognitionTo < end))) { status = 'ESTIMADO'; reasons.push('Reconocimiento que comienza o termina dentro del mes'); }
  if (tramo === 'D') reasons.push('Tramo D: ingreso sobre el límite del tramo C (sin derecho a monto)');
  return { status, tramo, income: inc, charges, amount, reasons };
}

/** Semestre de referencia del tramo: enero–junio del año, que rige de julio a junio siguiente. */
export function referenceSemester(period: string): string[] {
  const y = Number(period.slice(0, 4)), m = Number(period.slice(5, 7));
  const year = m >= 7 ? y : y - 1;
  return [1, 2, 3, 4, 5, 6].map((x) => `${year}-${String(x).padStart(2, '0')}`);
}

// ---------------------------------------------------------------------------
// Cabecera de la liquidación: cargas por las que efectivamente se paga.
// ---------------------------------------------------------------------------
export interface HeaderCharges { count: number | null; simple: number; double: number; maternal: number; unknown: number; paidAmount: number }

export function chargesSummary(payments: Array<{ chargesCount: number | null; chargesSimple: number; chargesDouble: number; chargesMaternal: number; chargesUnknown: number; amount: number }>): HeaderCharges {
  const s = payments.reduce((a, p) => ({ simple: a.simple + p.chargesSimple, double: a.double + p.chargesDouble, maternal: a.maternal + p.chargesMaternal, unknown: a.unknown + p.chargesUnknown, amount: a.amount + p.amount }), { simple: 0, double: 0, maternal: 0, unknown: 0, amount: 0 });
  const unknownCount = payments.some((p) => p.chargesCount === null);
  return { count: unknownCount ? null : s.simple + s.double + s.maternal + s.unknown, simple: s.simple, double: s.double, maternal: s.maternal, unknown: s.unknown, paidAmount: s.amount };
}

export function chargesText(h: HeaderCharges | null): { count: string; type: string } {
  if (!h || h.paidAmount <= 0) return { count: 'Sin asignación familiar pagada en el período', type: '—' };
  const parts = [h.simple && `${h.simple} ${h.simple === 1 ? 'simple' : 'simples'}`, h.double && `${h.double} ${h.double === 1 ? 'doble' : 'dobles'}`, h.maternal && `${h.maternal} ${h.maternal === 1 ? 'maternal' : 'maternales'}`, h.unknown && `${h.unknown} sin tipo informado`].filter(Boolean);
  return { count: h.count === null ? 'No informado por la entidad' : String(h.count), type: parts.length ? parts.join(' / ') : 'No informado por la entidad' };
}

/** Desglose por tipo de un registro aprobado (solo lo que informa el archivo). */
export function paymentBreakdown(r: { layout: Layout; chargeType: string | null; chargesCount: number | null; chargesSimple: number | null; chargesDouble: number | null; chargesMaternal: number | null }) {
  if (r.layout === 'DETALLE') {
    const t = r.chargeType;
    return { chargesCount: 1, chargesSimple: t === 'SIMPLE' ? 1 : 0, chargesDouble: t === 'DOBLE' ? 1 : 0, chargesMaternal: t === 'MATERNAL' ? 1 : 0, chargesUnknown: t && ['SIMPLE', 'DOBLE', 'MATERNAL'].includes(t) ? 0 : 1 };
  }
  const s = r.chargesSimple ?? 0, d = r.chargesDouble ?? 0, m = r.chargesMaternal ?? 0;
  const count = r.chargesCount;
  return { chargesCount: count, chargesSimple: s, chargesDouble: d, chargesMaternal: m, chargesUnknown: count === null ? 0 : Math.max(0, count - s - d - m) };
}
