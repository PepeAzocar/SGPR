/**
 * CALC-002 — Auditoría del cálculo a partir de lo REGISTRADO al calcular (detalle de la
 * liquidación, traza del motor y versiones de parámetros legales referidas por id).
 * No recalcula ni reemplaza al motor: con los valores registrados de cada concepto
 * rehace su operación y la compara con el importe guardado (coincide / no coincide / no
 * verificable), y concilia los subtotales con sus componentes. Lo que no quedó
 * registrado se informa como limitación, nunca se presenta como cálculo ejecutado.
 */
import { Prisma } from '../generated/prisma/client.js';

type Dec = Prisma.Decimal;
const D = Prisma.Decimal;
const peso = (d: Dec) => d.toDecimalPlaces(0, D.ROUND_HALF_UP);

export const ROUNDING_RULE = 'Redondeo al peso por concepto: 0,5 o más sube al peso siguiente (mitad hacia arriba)';

/** Formato chileno para montos y factores (sin redondear lo que no se redondeó). */
export function fmt(d: Dec | number | string | null | undefined, decimals?: number): string {
  if (d === null || d === undefined) return '—';
  const v = new D(d.toString());
  const s = decimals === undefined ? v.toFixed() : v.toFixed(decimals);
  const [int, frac] = s.split('.');
  const neg = int.startsWith('-');
  const digits = (neg ? int.slice(1) : int).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${neg ? '−' : ''}${digits}${frac ? `,${frac}` : ''}`;
}
const money = (d: Dec | number | string | null | undefined) => (d === null || d === undefined ? '—' : `$${fmt(new D(d.toString()).toFixed(0))}`);

export interface LineForAudit {
  conceptCode: string;
  amount: Dec;
  baseAmount: Dec | null;
  rate: Dec | null;
  quantity: Dec | null;
  formula: string | null;
  origin: string | null;
  algorithmCode: string | null;
  employerCost: boolean;
  contractId?: string | null;
}

export interface Operation {
  /** Operación completa con los valores registrados. */
  text: string;
  /** Resultado antes de redondear (cuando corresponde). */
  raw: string | null;
  rounding: string | null;
  /** true: la operación reproduce el importe registrado; false: no coincide; null: no verificable con lo registrado. */
  matches: boolean | null;
  note?: string;
}

const PERCENT_CODES = new Set(['AFP', 'AFP_COMISION', 'SALUD', 'AFC', 'AFC_EMPLEADOR', 'SIS_EMPLEADOR', 'APORTE_21735_CCI', 'APORTE_21735_CEV', 'APORTE_21735_CRP', 'MUTUAL_BASICA', 'MUTUAL_EXTRAORDINARIA', 'MUTUAL_SANNA', 'MUTUAL_ADICIONAL']);

/**
 * Operación de un concepto con sus valores registrados. `ctx.utm`: UTM aplicada (de la
 * versión registrada); `ctx.legalHealth`: cotización legal de salud de la misma liquidación.
 */
export function lineOperation(l: LineForAudit, ctx: { utm?: Dec | null; legalHealth?: Dec | null; uf?: Dec | null } = {}): Operation {
  const amount = l.amount;
  const result = (raw: Dec, text: string): Operation => {
    const rounded = peso(raw);
    return { text: `${text} = ${fmt(raw)} → ${money(rounded)}`, raw: raw.toString(), rounding: ROUNDING_RULE, matches: rounded.equals(amount) };
  };
  const b = l.baseAmount, r = l.rate, q = l.quantity;

  if (l.origin === 'VARIABLE_MOVEMENT') {
    if (q && r) return result(q.times(r), `${fmt(q)} × ${money(r)} (cantidad × valor unitario de la imputación aprobada)`);
    return { text: `Monto de la imputación aprobada: ${money(amount)}`, raw: null, rounding: null, matches: null, note: 'Importe informado en la imputación; no lo calcula el motor' };
  }
  if (l.conceptCode === 'SUELDO_BASE' && b && q) {
    if (q.greaterThanOrEqualTo(30)) return { text: `Sueldo base mensual ${money(b)} (mes completo, ${fmt(q)} días)`, raw: b.toString(), rounding: null, matches: b.equals(amount) };
    return result(b.times(q).dividedBy(30), `${money(b)} × ${fmt(q)} / 30 días (mes comercial)`);
  }
  if (l.conceptCode === 'GRATIFICACION' && b && r) {
    const cap = l.formula?.match(/=\s*([\d.]+)\)/)?.[1];
    const byRate = b.times(r).dividedBy(100);
    if (cap) {
      const capD = new D(cap);
      const raw = D.min(byRate, capD);
      return result(raw, `mín(${money(b)} × ${fmt(r)} % = ${fmt(byRate)}; tope mensual ${money(capD)})`);
    }
    return result(byRate, `${money(b)} × ${fmt(r)} %`);
  }
  if (l.conceptCode === 'IMPUESTO_UNICO') {
    const rebate = l.formula?.match(/−\s*([\d.]+)\s*UTM/)?.[1];
    if (b && r && rebate && ctx.utm) {
      const raw = b.times(r).minus(new D(rebate).times(ctx.utm));
      const op = result(D.max(raw, new D(0)), `${money(b)} × ${fmt(r)} − ${fmt(rebate)} UTM × ${money(ctx.utm)}`);
      return raw.lessThan(0) ? { ...op, note: 'Resultado negativo: el impuesto es $0' } : op;
    }
    if (b && amount.isZero()) return { text: `Base tributable ${money(b)}: tramo exento`, raw: '0', rounding: null, matches: true };
    return { text: l.formula ?? 'Sin fórmula registrada', raw: null, rounding: null, matches: null, note: 'Falta la UTM o el tramo registrados para verificar' };
  }
  if (l.conceptCode === 'SALUD_ADICIONAL' && b && r && ctx.legalHealth) {
    const plan = peso(b.times(r));
    return { text: `Plan ${fmt(b)} UF × UF ${money(r)} = ${money(plan)} − cotización legal ${money(ctx.legalHealth)} = ${money(plan.minus(ctx.legalHealth))}`, raw: plan.minus(ctx.legalHealth).toString(), rounding: ROUNDING_RULE, matches: plan.minus(ctx.legalHealth).equals(amount) };
  }
  if (PERCENT_CODES.has(l.conceptCode) && b && r) return result(b.times(r).dividedBy(100), `${money(b)} × ${fmt(r)} %`);
  return { text: l.formula ?? `Importe registrado ${money(amount)}`, raw: null, rounding: null, matches: null, note: l.algorithmCode === 'CORE-FORMULAS' ? 'Resultado del motor de expresiones con los valores de variables registrados en la fórmula' : 'Operación registrada sin valores suficientes para rehacerla' };
}

export interface CheckItem {
  label: string;
  operation: string;
  expected: string;
  registered: string;
  ok: boolean | null;
  components?: Array<{ label: string; amount: string; sign?: '+' | '−' }>;
  note?: string;
}

export const LEGAL_DEDUCTION_CODES = new Set(['AFP', 'AFP_COMISION', 'SALUD', 'SALUD_ADICIONAL', 'AFC', 'IMPUESTO_UNICO']);

interface ReconLine extends LineForAudit {
  conceptName: string;
  conceptType: 'EARNING' | 'DEDUCTION';
  pensionable: boolean;
  healthTaxable: boolean;
  unemploymentTaxable: boolean;
  incomeTaxable: boolean;
}

type Totals = Record<'totalEarnings' | 'taxableEarnings' | 'nonTaxableEarnings' | 'totalPensionable' | 'totalHealthBase' | 'totalTaxable' | 'totalLegalDeductions' | 'totalOtherDeductions' | 'totalDeductions' | 'netAmount' | 'totalEmployerCost', Dec>;

const sum = (ls: Array<{ amount: Dec }>) => ls.reduce((s, l) => s.plus(l.amount), new D(0));
const comp = (ls: ReconLine[], sign?: '+' | '−') => ls.map((l) => ({ label: l.conceptName, amount: money(l.amount), sign }));

/**
 * Resumen y conciliación con sus componentes. `caps`: topes aplicados (en pesos, con la
 * operación UF × tope) tomados de las versiones registradas; `apvBCap`: tope tributario APV B.
 * En una liquidación por diferencias las bases y topes no aplican (sus importes son diferencias).
 */
export function reconcile(lines: ReconLine[], t: Totals, opts: { difference: boolean; caps: { afp?: { cap: Dec; text: string }; afc?: { cap: Dec; text: string } }; apvBCap?: { cap: Dec; text: string } | null }): CheckItem[] {
  const worker = lines.filter((l) => !l.employerCost);
  const earnings = worker.filter((l) => l.conceptType === 'EARNING');
  const deductions = worker.filter((l) => l.conceptType === 'DEDUCTION');
  const pens = earnings.filter((l) => l.pensionable), nonPens = earnings.filter((l) => !l.pensionable);
  const legal = deductions.filter((l) => LEGAL_DEDUCTION_CODES.has(l.conceptCode)), other = deductions.filter((l) => !LEGAL_DEDUCTION_CODES.has(l.conceptCode));
  const employer = lines.filter((l) => l.employerCost);
  const out: CheckItem[] = [];
  const add = (label: string, operation: string, expected: Dec, registered: Dec, components?: CheckItem['components'], note?: string) =>
    out.push({ label, operation, expected: money(expected), registered: money(registered), ok: expected.equals(registered), components, note });

  out.push({ label: 'Haberes imponibles', operation: pens.map((l) => money(l.amount)).join(' + ') || '0', expected: money(sum(pens)), registered: '—', ok: null, components: comp(pens, '+'), note: 'Sin subtotal propio en la liquidación: se verifica en la base imponible' });
  const tax = earnings.filter((l) => l.incomeTaxable);
  add('Haberes tributables', tax.map((l) => money(l.amount)).join(' + ') || '0', sum(tax), t.taxableEarnings, comp(tax, '+'));
  add('Haberes no imponibles', nonPens.map((l) => money(l.amount)).join(' + ') || '0', sum(nonPens), t.nonTaxableEarnings, comp(nonPens, '+'));
  add('Total haberes', `${money(sum(pens))} + ${money(sum(nonPens))}`, sum(earnings), t.totalEarnings);

  if (opts.difference) {
    out.push({ label: 'Bases imponibles y topes', operation: 'Liquidación por diferencias: las bases y topes corresponden a la liquidación completa recalculada', expected: '—', registered: money(t.totalPensionable), ok: null, note: 'Ver la liquidación regular y el recálculo de referencia' });
  } else {
    const p = sum(pens);
    if (opts.caps.afp) {
      const topado = D.min(p, opts.caps.afp.cap);
      add('Base imponible AFP (topada)', `mín(imponible ${money(p)}; tope ${opts.caps.afp.text})`, topado, t.totalPensionable);
      const h = sum(earnings.filter((l) => l.healthTaxable));
      add('Base imponible salud (topada)', `mín(imponible salud ${money(h)}; tope ${opts.caps.afp.text})`, D.min(h, opts.caps.afp.cap), t.totalHealthBase);
    } else {
      out.push({ label: 'Base imponible AFP (topada)', operation: `Imponible ${money(p)}; tope no registrado en la traza`, expected: '—', registered: money(t.totalPensionable), ok: null, note: 'Limitación: la traza no registra el tope aplicado' });
    }
    const afcLines = worker.filter((l) => l.conceptCode === 'AFC' || l.conceptCode === 'AFC_EMPLEADOR');
    if (opts.caps.afc && afcLines.length) {
      const a = sum(earnings.filter((l) => l.unemploymentTaxable));
      // Una base por contrato (la registran el aporte del trabajador y el del empleador).
      const bases = new Map<string, Dec>();
      for (const l of lines.filter((x) => (x.conceptCode === 'AFC' || x.conceptCode === 'AFC_EMPLEADOR') && x.baseAmount)) bases.set(l.contractId ?? '', l.baseAmount!);
      const registered = [...bases.values()].reduce((s, b) => s.plus(b), new D(0));
      add('Base seguro de cesantía (topada)', `mín(remuneración ${money(a)}; tope ${opts.caps.afc.text})`, D.min(a, opts.caps.afc.cap), registered, undefined, 'Con varios contratos el tope se reparte en proporción a cada uno');
    }
    const income = sum(earnings.filter((l) => l.incomeTaxable));
    const get = (code: string) => sum(worker.filter((l) => l.conceptCode === code));
    const apvB = get('APV_B');
    const apvBded = opts.apvBCap && apvB.greaterThan(0) ? D.min(apvB, opts.apvBCap.cap) : apvB;
    const taxBase = D.max(new D(0), income.minus(get('AFP')).minus(get('AFP_COMISION')).minus(get('SALUD')).minus(get('AFC')).minus(apvBded));
    add('Base tributable', `${money(income)} − AFP ${money(get('AFP'))} − comisión ${money(get('AFP_COMISION'))} − salud legal ${money(get('SALUD'))} − cesantía ${money(get('AFC'))}${apvB.greaterThan(0) ? ` − APV B ${money(apvBded)}${opts.apvBCap ? ` (tope ${opts.apvBCap.text})` : ''}` : ''}`, taxBase, t.totalTaxable, undefined,
      'La cotización adicional de Isapre no rebaja la base tributable');
  }
  add('Descuentos legales y previsionales', legal.map((l) => money(l.amount)).join(' + ') || '0', sum(legal), t.totalLegalDeductions, comp(legal, '+'));
  add('Otros descuentos', other.map((l) => money(l.amount)).join(' + ') || '0', sum(other), t.totalOtherDeductions, comp(other, '+'));
  add('Total descuentos', `${money(sum(legal))} + ${money(sum(other))}`, sum(legal).plus(sum(other)), t.totalDeductions);
  add('Líquido a pagar', `total haberes ${money(t.totalEarnings)} − total descuentos ${money(t.totalDeductions)}`, t.totalEarnings.minus(t.totalDeductions), t.netAmount);
  add('Aportes del empleador (no se descuentan al trabajador)', employer.map((l) => money(l.amount)).join(' + ') || '0', sum(employer), t.totalEmployerCost, comp(employer, '+'));
  return out;
}
