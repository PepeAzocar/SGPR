/**
 * Diferencias de una nómina de corrección (B7). Lo que corresponde pagar hoy (cálculo
 * con lo conocido ahora) menos lo ya liquidado (regular + correcciones anteriores), por
 * concepto y contrato. Así una novedad rezagada se paga UNA vez: si ya se liquidó en
 * una corrección anterior, su diferencia es cero. Aritmética decimal exacta.
 */
import { Dec, type Decimal, type OutLine, type Totals } from './calculation-types.js';

export interface PriorLine {
  conceptCode: string;
  conceptId: string;
  contractId: string | null;
  amount: Decimal;
  /** Retención judicial: cada obligación se compara por separado. */
  sourceRecordId?: string | null;
  conceptName?: string;
  employerCost?: boolean;
  informative?: boolean;
}

export const TOTAL_KEYS: Array<keyof Totals> = [
  'totalEarnings', 'taxableEarnings', 'nonTaxableEarnings', 'totalDeductions', 'totalLegalDeductions',
  'totalOtherDeductions', 'totalTaxable', 'totalPensionable', 'totalHealthBase', 'netAmount',
];

const key = (l: { conceptCode: string; contractId: string | null; sourceRecordId?: string | null }) => `${l.conceptCode}|${l.contractId ?? ''}${l.conceptCode.startsWith('RJ_') ? `|${l.sourceRecordId ?? ''}` : ''}`;

export function diffLines(should: OutLine[], prior: PriorLine[]): OutLine[] {
  const acc = new Map<string, { line: OutLine; amount: Decimal }>();
  for (const l of should) {
    const k = key(l);
    const cur = acc.get(k);
    acc.set(k, { line: cur?.line ?? l, amount: (cur?.amount ?? new Dec(0)).plus(l.amount) });
  }
  for (const p of prior) {
    const k = key(p);
    const cur = acc.get(k);
    const line: OutLine = cur?.line ?? { conceptCode: p.conceptCode, conceptId: p.conceptId, amount: new Dec(0), contractId: p.contractId, origin: 'CORRECTION', ...(p.conceptCode.startsWith('RJ_') ? { sourceRecordId: p.sourceRecordId, displayName: p.conceptName } : {}), employerCost: p.employerCost, informative: p.informative };
    acc.set(k, { line, amount: (cur?.amount ?? new Dec(0)).minus(p.amount) });
  }
  return [...acc.values()]
    .filter((x) => !x.amount.isZero())
    .map((x) => ({ ...x.line, amount: x.amount, origin: 'CORRECTION' as const }));
}

export function zeroTotals(): Totals {
  return Object.fromEntries(TOTAL_KEYS.map((k) => [k, new Dec(0)])) as unknown as Totals;
}

export function sumTotals(list: Array<Partial<Record<keyof Totals, Decimal | { toString(): string }>>>): Totals {
  const t = zeroTotals();
  for (const x of list) for (const k of TOTAL_KEYS) t[k] = t[k].plus(new Dec((x[k] ?? 0).toString()));
  return t;
}

export function diffTotals(should: Totals, prior: Totals): Totals {
  return Object.fromEntries(TOTAL_KEYS.map((k) => [k, should[k].minus(prior[k])])) as unknown as Totals;
}
