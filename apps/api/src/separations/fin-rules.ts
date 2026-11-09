/**
 * FIN-01: reglas puras de desvinculación. Los días, topes y plazos vienen de la matriz normativa
 * versionada; este módulo no decide si una regla es válida: lo no validado bloquea el definitivo.
 * Cotizaciones e impuestos del mes de término los determina Nómina, no este cálculo.
 */
import { Prisma } from '../generated/prisma/client.js';
import { addDays, monthsAndDays, weekday, type Day } from '../portal/engine/days.js';

type Decimal = Prisma.Decimal;
const D = Prisma.Decimal;
const peso = (v: Decimal) => v.toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
const ZERO = () => new D(0);
const sum = (xs: Decimal[]) => xs.reduce((s, x) => s.plus(x), ZERO());

export const STATES = ['SOLICITADO', 'EN_REVISION', 'OBSERVADO', 'APROBADO', 'RECHAZADO', 'NOTIFICADO', 'EN_CALCULO', 'PENDIENTE_RATIFICACION', 'RATIFICADO', 'EN_PAGO', 'CONCILIADO', 'CERRADO', 'JUDICIALIZADO'] as const;
export type CaseState = (typeof STATES)[number];
const FLOW: Record<CaseState, CaseState[]> = {
  SOLICITADO: ['EN_REVISION', 'RECHAZADO', 'JUDICIALIZADO'], EN_REVISION: ['OBSERVADO', 'APROBADO', 'RECHAZADO', 'JUDICIALIZADO'], OBSERVADO: ['EN_REVISION', 'RECHAZADO', 'JUDICIALIZADO'],
  APROBADO: ['NOTIFICADO', 'EN_REVISION', 'JUDICIALIZADO'], RECHAZADO: [], NOTIFICADO: ['EN_CALCULO', 'EN_REVISION', 'JUDICIALIZADO'], EN_CALCULO: ['PENDIENTE_RATIFICACION', 'EN_REVISION', 'JUDICIALIZADO'],
  PENDIENTE_RATIFICACION: ['RATIFICADO', 'EN_PAGO', 'EN_CALCULO', 'EN_REVISION', 'JUDICIALIZADO'], RATIFICADO: ['EN_PAGO', 'JUDICIALIZADO'], EN_PAGO: ['CONCILIADO', 'CERRADO', 'JUDICIALIZADO'], CONCILIADO: ['CERRADO', 'JUDICIALIZADO'], CERRADO: [], JUDICIALIZADO: ['EN_REVISION', 'EN_PAGO', 'CERRADO'],
};
export const canMove = (from: CaseState, to: CaseState) => FLOW[from].includes(to);

export const EXCLUDED_REGIMES = ['HONORARIOS'];
export const CONTROLS = ['FUERO_MATERNAL', 'FUERO_SINDICAL', 'OTROS_FUEROS', 'LICENCIA_MEDICA', 'ACCIDENTE_ENFERMEDAD', 'SITUACION_CONTRACTUAL', 'PROCEDIMIENTO_DISCIPLINARIO', 'TUTELA_ACOSO', 'JUDICIAL', 'RETENCIONES_JUDICIALES', 'DOCUMENTACION', 'CAUSAL_REGIMEN'] as const;
export type ControlOutcome = 'SIN_REVISAR' | 'OK' | 'ALERTA' | 'BLOQUEA';

export function controlIssues(rows: Array<{ code: string; outcome: string }>): string[] {
  const out: string[] = [];
  for (const c of CONTROLS) {
    const r = rows.find((x) => x.code === c);
    if (!r || r.outcome === 'SIN_REVISAR') out.push(`Control sin revisar: ${c}`);
    else if (r.outcome === 'BLOQUEA') out.push(`Control bloqueante: ${c}`);
  }
  return out;
}

/** Restricción automática: despido por art. 161 con licencia médica vigente al término. */
export const causeBlockedByLeave = (cause: string, hasLeaveAtEnd: boolean) => hasLeaveAtEnd && cause.startsWith('161');

export interface RuleRef { code: string; version: number; status: string; params: Record<string, unknown> }
export const pendingRules = (rules: Array<RuleRef | undefined>, codes: string[]) => codes.filter((c, i) => rules[i]?.status !== 'VALIDADA');

/** Suma días hábiles a una fecha, excluyendo domingos, feriados y, si la regla lo indica, sábados. */
export function addBusinessDays(from: Day, days: number, holidays: Set<string>, excludeSaturday = false): Day {
  let d = from, n = 0;
  while (n < days) { d = addDays(d, 1); const w = weekday(d); if (w !== 0 && !(excludeSaturday && w === 6) && !holidays.has(d)) n++; }
  return d;
}

/** Días corridos que cubre compensar N días hábiles de feriado desde el día siguiente al término (art. 73). */
export function feriadoCalendarDays(endDate: Day, businessDays: number, holidays: Set<string>) {
  const whole = Math.floor(businessDays), fraction = businessDays - whole;
  let d = endDate, count = 0, n = 0;
  while (n < whole) { d = addDays(d, 1); count++; const w = weekday(d); if (w !== 0 && w !== 6 && !holidays.has(d)) n++; }
  return Math.round((count + fraction) * 100) / 100;
}

export function serviceYears(from: Day, to: Day, fractionMonths: number) {
  const { months, days } = monthsAndDays(from, addDays(to, 1));
  const years = Math.floor(months / 12), rest = months % 12;
  const fraction = rest > fractionMonths || (rest === fractionMonths && days > 0);
  return { years, rest, days, computable: years + (fraction ? 1 : 0) };
}

export type Group = 'REMUNERACION' | 'INDEMNIZACION' | 'FERIADO' | 'DESCUENTO' | 'RETENCION';
export interface Line { code: string; group: Group; name: string; amount: string; legalBasis: string; nature: string; tax: string; formula: string; rule?: string }
export interface ExtraItem { code: string; name: string; group: 'REMUNERACION' | 'INDEMNIZACION'; amount: string; kind: 'REMUNERACION_NOMINA' | 'LEGAL' | 'CONVENCIONAL' | 'VOLUNTARIA' | 'SENTENCIA' | 'ESTATUTO'; basis: string; taxReviewed?: boolean }
export interface Deduction { code: string; name: string; amount: string; scope: 'REMUNERACION' | 'FINIQUITO'; basis: string; authorized: boolean }
export interface JudicialLine { orderNumber: number; component: 'REMUNERACION' | 'INDEMNIZACION' | 'FERIADO'; amount: string; basis: string }

export interface CalcInput {
  regime: string; cause: string; causeRule: RuleRef | undefined; rules: Record<string, RuleRef | undefined>; regimeActive: boolean;
  hiredOn: Day; endDate: Day; noticeGivenOn: Day | null; fixedMonthly: string; variableLast3: string[]; uf: string | null;
  payroll: { resultId: string; gross: string; legalDeductions: string; net: string; alreadyPaid: boolean } | null;
  feriado: { supported: boolean; pendingDays: number; proportionalDays: number; progressiveDays: number; calendarDays: number } | null;
  afc: { decision: 'IMPUTA' | 'NO_IMPUTA' | null; certificateAmount: string | null; indefinite: boolean };
  extras: ExtraItem[]; deductions: Deduction[]; judicial: JudicialLine[]; activeAlimonyOrders: number;
}
export interface CalcResult { lines: Line[]; totals: Record<string, string>; blocks: string[]; notes: string[]; rulesUsed: Array<{ code: string; version: number; status: string }> ; bases: Record<string, string> }

export function calculate(i: CalcInput): CalcResult {
  const lines: Line[] = [], blocks: string[] = [], notes: string[] = [], used = new Map<string, RuleRef>();
  const need = (code: string) => { const r = i.rules[code]; if (r) used.set(code, r); if (!r) blocks.push(`Sin regla ${code} para el régimen ${i.regime}`); else if (r.status !== 'VALIDADA') blocks.push(`Regla ${code} v${r.version} pendiente de validación jurídica`); return r; };
  const line = (l: Omit<Line, 'amount'> & { amount: Decimal }) => { if (l.amount.greaterThan(0)) lines.push({ ...l, amount: l.amount.toFixed(0) }); };
  if (!i.regimeActive) blocks.push(`El régimen ${i.regime} no tiene el cálculo definitivo activado`);
  if (!i.causeRule) blocks.push(`Causal ${i.cause} no procedente o no cargada para el régimen ${i.regime}`);
  else { used.set(i.causeRule.code, i.causeRule); if (i.causeRule.status !== 'VALIDADA') blocks.push(`Causal ${i.cause} pendiente de validación jurídica`); }
  const cp = (i.causeRule?.params ?? {}) as { substitutive?: boolean; years?: boolean; afc?: boolean };
  const isCT = i.regime === 'CODIGO_TRABAJO';
  const fixed = new D(i.fixedMonthly);
  const variableAvg = i.variableLast3.length ? peso(sum(i.variableLast3.map((v) => new D(v))).dividedBy(i.variableLast3.length)) : ZERO();
  const monthly = fixed.plus(variableAvg);

  // A. Remuneraciones: el mes de término lo liquida Nómina (cotizaciones e impuesto incluidos).
  if (i.payroll) {
    if (i.payroll.alreadyPaid) notes.push('La liquidación del mes de término ya tiene pago: no se vuelve a incluir');
    else line({ code: 'LIQUIDACION_TERMINO', group: 'REMUNERACION', name: 'Remuneración líquida del mes de término (Nómina)', amount: new D(i.payroll.net), legalBasis: 'Liquidación de Nómina', nature: 'Remuneración', tax: 'Cotizaciones e impuesto ya aplicados por Nómina', formula: `Haberes ${i.payroll.gross} − descuentos legales ${i.payroll.legalDeductions} (liquidación ${i.payroll.resultId})` });
  } else {
    blocks.push('Falta la liquidación del mes de término en Nómina');
    const worked = Math.min(Number(i.endDate.slice(8, 10)), 30);
    notes.push(`Estimación sin liquidación: sueldo proporcional bruto de ${peso(fixed.times(worked).dividedBy(30)).toFixed(0)} por ${worked} días; no incluye cotizaciones ni impuesto y no se suma al líquido`);
  }
  for (const e of i.extras) {
    const amount = new D(e.amount);
    if (e.kind === 'REMUNERACION_NOMINA') { blocks.push(`${e.name}: una remuneración imponible debe imputarse en Nómina`); continue; }
    if ((e.kind === 'CONVENCIONAL' || e.kind === 'VOLUNTARIA') && !e.taxReviewed) blocks.push(`${e.name}: falta la evaluación tributaria de la indemnización ${e.kind.toLowerCase()}`);
    line({ code: e.code, group: e.group, name: e.name, amount, legalBasis: e.basis, nature: e.kind, tax: e.kind === 'LEGAL' || e.kind === 'SENTENCIA' ? 'Por confirmar según título' : 'Sujeta a evaluación tributaria', formula: 'Monto según título registrado' });
  }

  // B. Indemnizaciones del Código del Trabajo. Los estatutos especiales no reciben estas reglas.
  let ias = ZERO();
  if (isCT && (cp.substitutive || cp.years)) {
    if (!i.uf) blocks.push('Falta la UF aprobada para el tope de la base');
    const iasR = need('CT_IAS'), sustR = cp.substitutive ? need('CT_SUSTITUTIVA') : undefined;
    const ip = (iasR?.params ?? {}) as { daysPerYear?: number; fractionMonths?: number; maxDays?: number; minYears?: number; capUF?: number };
    const cap = i.uf && ip.capUF ? new D(i.uf).times(ip.capUF) : null;
    const base = cap ? Prisma.Decimal.min(monthly, cap) : monthly;
    if (cap && monthly.greaterThan(cap)) notes.push(`Base topada a ${ip.capUF} UF`);
    if (i.variableLast3.length && i.variableLast3.length < 3) blocks.push('La remuneración variable exige los últimos tres meses');
    if (sustR && cp.substitutive) {
      const days = Number(sustR.params.days ?? 30);
      const given = i.noticeGivenOn ? Math.round((Date.parse(i.endDate) - Date.parse(i.noticeGivenOn)) / 86_400_000) : -1;
      if (given < days) line({ code: 'SUSTITUTIVA_AVISO', group: 'INDEMNIZACION', name: 'Indemnización sustitutiva del aviso previo', amount: peso(base), legalBasis: `${sustR.code} v${sustR.version}`, nature: 'Indemnización legal', tax: 'No constitutiva de renta según regla', formula: `Última remuneración ${base.toFixed(0)}`, rule: sustR.code });
      else notes.push(`Aviso con ${given} días de anticipación: no procede sustitutiva`);
    }
    if (cp.years && ip.daysPerYear !== undefined) {
      const y = serviceYears(i.hiredOn, i.endDate, ip.fractionMonths ?? 6);
      if (y.years < (ip.minYears ?? 1)) notes.push(`Antigüedad inferior a ${ip.minYears ?? 1} año: no procede por años de servicio`);
      else {
        const days = Math.min(y.computable * ip.daysPerYear, ip.maxDays ?? Number.MAX_SAFE_INTEGER);
        ias = peso(base.times(days).dividedBy(30));
        line({ code: 'INDEMNIZACION_ANOS', group: 'INDEMNIZACION', name: 'Indemnización por años de servicio', amount: ias, legalBasis: `${iasR!.code} v${iasR!.version}`, nature: 'Indemnización legal', tax: 'No constitutiva de renta según regla', formula: `${y.years} años y ${y.rest} meses → ${days} días × ${base.toFixed(0)} / 30`, rule: iasR!.code });
      }
    }
  } else if (!isCT) notes.push(`Las indemnizaciones del régimen ${i.regime} no se calculan con reglas del Código del Trabajo: requieren regla específica validada`);
  if (!isCT) blocks.push(`El régimen ${i.regime} no tiene motor de prestaciones implementado`);

  // C. Feriado desde el motor de Feriados Legales.
  if (i.feriado?.supported) {
    const r = need('CT_FERIADO');
    const daily = peso(monthly.dividedBy(30));
    const pending = i.feriado.pendingDays;
    if (pending > 30) notes.push(`Saldo de feriado de ${pending} días hábiles: la compensación de períodos acumulados por sobre lo permitido requiere validación jurídica`);
    if (pending > 0) line({ code: 'FERIADO_PENDIENTE', group: 'FERIADO', name: 'Compensación de feriado pendiente', amount: peso(daily.times(i.feriado.calendarDays)), legalBasis: r ? `${r.code} v${r.version}` : 'Sin regla', nature: 'Compensación de feriado', tax: 'Según regla por validar', formula: `${pending} días hábiles (progresivo incluido: ${i.feriado.progressiveDays}) = ${i.feriado.calendarDays} corridos × ${daily.toFixed(0)}`, rule: r?.code });
    if (i.feriado.proportionalDays > 0) line({ code: 'FERIADO_PROPORCIONAL', group: 'FERIADO', name: 'Feriado proporcional', amount: peso(daily.times(i.feriado.proportionalDays)), legalBasis: r ? `${r.code} v${r.version}` : 'Sin regla', nature: 'Compensación de feriado', tax: 'Según regla por validar', formula: `${i.feriado.proportionalDays} días × ${daily.toFixed(0)}`, rule: r?.code });
  } else { blocks.push(`El feriado del régimen ${i.regime} requiere regla específica: no se aplica 1,25 días mensuales`); }

  // D. Imputación AFC: solo con certificado oficial y decisión expresa.
  if (cp.afc && ias.greaterThan(0) && i.afc.indefinite) {
    const r = need('CT_AFC');
    if (!i.afc.decision) blocks.push('Falta decidir la imputación del Seguro de Cesantía');
    if (i.afc.decision === 'IMPUTA') {
      if (!i.afc.certificateAmount) blocks.push('La imputación AFC exige el certificado oficial; no se presume el saldo');
      else { const a = Prisma.Decimal.min(new D(i.afc.certificateAmount), ias); line({ code: 'IMPUTACION_AFC', group: 'DESCUENTO', name: 'Imputación de aportes al Seguro de Cesantía', amount: a, legalBasis: r ? `${r.code} v${r.version}` : 'Sin regla', nature: 'Imputación legal sobre indemnización', tax: 'No aplica', formula: `Mínimo entre certificado ${i.afc.certificateAmount} e indemnización ${ias.toFixed(0)}`, rule: r?.code }); }
    }
  }

  const of = (g: Group) => sum(lines.filter((l) => l.group === g).map((l) => new D(l.amount)));
  const rem = of('REMUNERACION');

  // E. Descuentos: los que solo proceden sobre remuneraciones no alcanzan indemnizaciones.
  let remLeft = rem;
  for (const d of i.deductions) {
    if (!d.authorized) blocks.push(`${d.name}: descuento sin autorización o respaldo`);
    const asked = new D(d.amount);
    const applied = d.scope === 'REMUNERACION' ? Prisma.Decimal.min(asked, remLeft) : asked;
    if (d.scope === 'REMUNERACION') { remLeft = remLeft.minus(applied); if (applied.lessThan(asked)) notes.push(`${d.name}: solo procede sobre remuneraciones; quedan ${asked.minus(applied).toFixed(0)} sin descontar`); }
    line({ code: d.code, group: 'DESCUENTO', name: d.name, amount: applied, legalBasis: d.basis, nature: d.scope === 'REMUNERACION' ? 'Descuento sobre remuneraciones' : 'Descuento sobre el finiquito', tax: 'No aplica', formula: 'Monto respaldado' });
  }

  // Retenciones judiciales por componente; nunca un porcentaje universal.
  for (const j of i.judicial) {
    const pool = of(j.component);
    if (new D(j.amount).greaterThan(pool)) blocks.push(`RJ-${j.orderNumber}: la retención supera el componente ${j.component}`);
    line({ code: `RJ_${j.orderNumber}_${j.component}`, group: 'RETENCION', name: `Retención judicial RJ-${j.orderNumber} (${j.component.toLowerCase()})`, amount: new D(j.amount), legalBasis: j.basis, nature: 'Retención judicial', tax: 'No aplica', formula: 'Determinada según resolución y componente' });
  }
  if (i.activeAlimonyOrders > 0 && !i.judicial.length) blocks.push('Hay retenciones alimenticias vigentes sin determinación sobre el finiquito');

  const totals = { remuneraciones: rem, indemnizaciones: of('INDEMNIZACION'), feriado: of('FERIADO'), descuentos: of('DESCUENTO'), retenciones: of('RETENCION') };
  const net = totals.remuneraciones.plus(totals.indemnizaciones).plus(totals.feriado).minus(totals.descuentos).minus(totals.retenciones);
  if (net.lessThan(0)) blocks.push('El líquido del finiquito es negativo');
  return { lines, blocks: [...new Set(blocks)], notes, rulesUsed: [...used.values()].map((r) => ({ code: r.code, version: r.version, status: r.status })), bases: { ultimaRemuneracion: monthly.toFixed(0), fijo: fixed.toFixed(0), promedioVariable: variableAvg.toFixed(0) }, totals: { ...Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, v.toFixed(0)])), liquido: net.toFixed(0) } };
}

/** Falta de certificado no es deuda: solo lo declarado sin pago con evidencia acredita incumplimiento. */
export function previsionalState(r: { declared: boolean | null; paid: boolean | null; certificateId: string | null }): 'SIN_EVIDENCIA' | 'AL_DIA' | 'DEUDA_ACREDITADA' | 'NO_DECLARADO' {
  if (!r.certificateId || r.paid === null) return 'SIN_EVIDENCIA';
  if (r.paid) return 'AL_DIA';
  return r.declared ? 'DEUDA_ACREDITADA' : 'NO_DECLARADO';
}

export function chainIssue(prior: Array<string | null | undefined>, userId: string) { return prior.includes(userId) ? 'Segregación de funciones: no se permite la autoaprobación ni repetir persona en la cadena' : null; }

/** Convenio de cuotas: la suma debe igualar el líquido y cada cuota debe tener vencimiento. */
export function installmentIssues(net: string, rows: Array<{ amount: string; dueDate: string }>, accelerationClause: string | null) {
  const out: string[] = [];
  if (!sum(rows.map((r) => new D(r.amount))).equals(net)) out.push('Las cuotas no suman el líquido del finiquito');
  if (rows.some((r) => !r.dueDate)) out.push('Cada cuota requiere vencimiento');
  if (rows.length > 1 && !accelerationClause) out.push('El convenio requiere cláusula de aceleración');
  return out;
}

export const paymentAfter = (amount: Decimal, paid: Decimal, paying: Decimal) => { const total = paid.plus(paying); return { total, over: total.greaterThan(amount) || paying.lessThanOrEqualTo(0), status: total.equals(amount) ? 'PAGADO' : 'PARCIAL' }; };
