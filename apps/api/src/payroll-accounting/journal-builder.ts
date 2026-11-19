import { createHash } from 'node:crypto';

/**
 * CONTAB-01 · Construcción de preasientos de nómina (función pura, sin base de datos).
 *
 * Reglas de Debe y Haber por línea de liquidación (la «cuenta del concepto» es la cuenta en tránsito asociada):
 *  - Haber del trabajador (imponible o no):  Debe cuenta del concepto (gasto)   · Haber contrapartida (líquido por pagar)
 *  - Descuento del trabajador (legal, voluntario o retención judicial):
 *                                            Debe contrapartida (líquido)        · Haber cuenta del concepto (pasivo)
 *  - Aporte del empleador (employerCost):    Debe cuenta del concepto (gasto)   · Haber contrapartida (obligatoria: pasivo)
 * Cada línea de liquidación genera DOS líneas contables; un monto negativo invierte los lados.
 * La contrapartida por defecto de haberes y descuentos es la cuenta con rol LIQUIDO_POR_PAGAR: su saldo
 * acreedor debe igualar la suma de los líquidos de las liquidaciones (control de cuadratura del líquido).
 * Correcciones: se contabiliza la DIFERENCIA entre la liquidación corregida y la que reemplaza.
 * Las líneas informativas y los conceptos no contabilizables no generan asiento.
 */

export type Side = 'DEBE' | 'HABER';
export type Group = 'HABER_IMPONIBLE' | 'HABER_NO_IMPONIBLE' | 'DESCUENTO_LEGAL' | 'DESCUENTO_VOLUNTARIO' | 'RETENCION_JUDICIAL' | 'APORTE_EMPLEADOR' | 'LIQUIDO_POR_PAGAR';
export type Pending = 'SIN_CUENTA_TRANSITO' | 'SIN_CONTRAPARTIDA' | 'SIN_CUENTA_FINANCIERA';

export interface ConceptInfo { id: string; code: string; type: 'EARNING' | 'DEDUCTION'; category: string; accountable: boolean }
export interface AccountInfo { id: string; code: string; imputation: 'CENTRO_COSTO' | 'EMPLEADOR' | 'TRABAJADOR'; usable: boolean }
export interface RuleInfo { id: string; conceptId: string; transitAccountId: string; counterpartAccountId: string | null }
export interface DetailIn { conceptId: string; conceptType: 'EARNING' | 'DEDUCTION'; amount: number; employerCost: boolean; informative: boolean; contractId: string | null }
export interface ResultIn {
  id: string; employeeId: string; netAmount: number;
  contracts: Array<{ contractId: string; costCenterId: string | null; isPrimary: boolean }>;
  details: DetailIn[];
  /** Liquidación reemplazada (corrección): se contabiliza la diferencia. */
  parent?: { netAmount: number; contracts: ResultIn['contracts']; details: DetailIn[] } | null;
}
export interface FinancialResolver { (transitAccountId: string, costCenterId: string | null): { id: string; code: string } | null }

export interface BuildInput {
  results: ResultIn[];
  concepts: Map<string, ConceptInfo>;
  accounts: Map<string, AccountInfo>;
  rules: Map<string, RuleInfo>; // conceptId → regla vigente a la fecha de referencia
  liquidAccountId: string | null;
  resolveFinancial: FinancialResolver;
}
export interface JournalLine {
  lineNo: number; side: Side; groupCode: Group;
  transitAccountId: string | null; transitAccountCode: string | null;
  financialAccountId: string | null; financialAccountCode: string | null;
  costCenterId: string | null; employeeId: string | null;
  amount: number; conceptCodes: string[]; ruleIds: string[]; detailCount: number; pendingReason: Pending | null;
}
export interface BuildOutput {
  lines: JournalLine[];
  totalDebit: number; totalCredit: number; isBalanced: boolean;
  netFromResults: number; netFromJournal: number | null;
  pendingConcepts: string[]; pendingTransitLines: number; pendingFinancialLines: number;
  readyForPosting: boolean; issues: string[]; fingerprint: string;
}

const cents = (n: number) => Math.round(n * 100);
const money = (c: number) => c / 100;

export function groupOf(c: ConceptInfo, d: Pick<DetailIn, 'conceptType' | 'employerCost'>): Group {
  if (d.employerCost) return 'APORTE_EMPLEADOR';
  if (d.conceptType === 'EARNING') return c.category === 'TAXABLE' ? 'HABER_IMPONIBLE' : 'HABER_NO_IMPONIBLE';
  if (c.code.startsWith('RJ_')) return 'RETENCION_JUDICIAL';
  return c.category === 'LEGAL_DEDUCTION' ? 'DESCUENTO_LEGAL' : 'DESCUENTO_VOLUNTARIO';
}

/** Montos firmados por (concepto, contrato, clase de línea) de una liquidación, en centavos. */
function signedDetails(r: { details: DetailIn[] }, sign: 1 | -1, into: Map<string, { d: DetailIn; cents: number }>) {
  for (const d of r.details) {
    if (d.informative) continue;
    const key = `${d.conceptId}|${d.contractId ?? ''}|${d.employerCost ? 'E' : 'T'}|${d.conceptType}`;
    const cur = into.get(key) ?? { d, cents: 0 };
    cur.cents += sign * cents(d.amount);
    into.set(key, cur);
  }
}

export function buildJournal(input: BuildInput): BuildOutput {
  const issues: string[] = [];
  const pendingConcepts = new Set<string>();
  type Acc = Omit<JournalLine, 'lineNo' | 'amount' | 'conceptCodes' | 'ruleIds'> & { debitCents: number; creditCents: number; concepts: Set<string>; rules: Set<string> };
  const agg = new Map<string, Acc>();
  let netCents = 0;

  const post = (side: Side, group: Group, accountId: string | null, pending: Pending | null, costCenterId: string | null, employeeId: string, amountCents: number, conceptCode: string, ruleId: string | null) => {
    const acc = accountId ? input.accounts.get(accountId) ?? null : null;
    const cc = acc ? (acc.imputation === 'CENTRO_COSTO' ? costCenterId : null) : costCenterId;
    const emp = acc?.imputation === 'TRABAJADOR' ? employeeId : null;
    let fin: { id: string; code: string } | null = null;
    let reason: Pending | null = pending;
    if (!acc) reason ??= 'SIN_CUENTA_TRANSITO';
    else { fin = input.resolveFinancial(acc.id, cc); if (!fin) reason ??= 'SIN_CUENTA_FINANCIERA'; }
    const key = [group, accountId ?? '-', fin?.id ?? '-', cc ?? '-', emp ?? '-', reason ?? '-'].join('|');
    const cur = agg.get(key) ?? { side, groupCode: group, transitAccountId: acc?.id ?? null, transitAccountCode: acc?.code ?? null, financialAccountId: fin?.id ?? null, financialAccountCode: fin?.code ?? null, costCenterId: cc, employeeId: emp, detailCount: 0, pendingReason: reason, debitCents: 0, creditCents: 0, concepts: new Set<string>(), rules: new Set<string>() };
    if (side === 'DEBE') cur.debitCents += amountCents; else cur.creditCents += amountCents;
    cur.detailCount += 1; cur.concepts.add(conceptCode); if (ruleId) cur.rules.add(ruleId);
    agg.set(key, cur);
  };

  for (const r of input.results) {
    const lines = new Map<string, { d: DetailIn; cents: number }>();
    signedDetails(r, 1, lines);
    netCents += cents(r.netAmount);
    if (r.parent) { signedDetails(r.parent, -1, lines); netCents -= cents(r.parent.netAmount); }
    const contracts = [...r.contracts, ...(r.parent?.contracts ?? [])];
    const primaryCc = (r.contracts.find((c) => c.isPrimary) ?? r.contracts[0])?.costCenterId ?? null;
    for (const { d, cents: signed } of lines.values()) {
      if (signed === 0) continue;
      const c = input.concepts.get(d.conceptId);
      if (!c) { issues.push(`Concepto ${d.conceptId} de la liquidación ${r.id} no existe en el maestro`); continue; }
      if (!c.accountable) continue;
      const rule = input.rules.get(c.id) ?? null;
      if (!rule) pendingConcepts.add(c.code);
      const group = groupOf(c, d);
      const own = rule?.transitAccountId ?? null;
      const counterpart = rule?.counterpartAccountId ?? (d.employerCost ? null : input.liquidAccountId);
      const counterGroup: Group = d.employerCost || rule?.counterpartAccountId ? group : 'LIQUIDO_POR_PAGAR';
      const counterPending: Pending | null = counterpart ? null : d.employerCost ? 'SIN_CONTRAPARTIDA' : 'SIN_CUENTA_TRANSITO';
      const cc = (d.contractId ? contracts.find((x) => x.contractId === d.contractId)?.costCenterId : null) ?? primaryCc;
      const amount = Math.abs(signed);
      // Lado de la cuenta del concepto: Debe en haberes y aportes; Haber en descuentos del trabajador.
      let ownSide: Side = d.employerCost || d.conceptType === 'EARNING' ? 'DEBE' : 'HABER';
      if (signed < 0) ownSide = ownSide === 'DEBE' ? 'HABER' : 'DEBE';
      const otherSide: Side = ownSide === 'DEBE' ? 'HABER' : 'DEBE';
      post(ownSide, group, own, null, cc, r.employeeId, amount, c.code, rule?.id ?? null);
      post(otherSide, counterGroup, counterpart, counterPending, cc, r.employeeId, amount, c.code, rule?.id ?? null);
    }
  }

  // Una línea por lado (Debe y Haber de una misma cuenta y dimensión se muestran por separado).
  const lines: JournalLine[] = [];
  const order: Group[] = ['HABER_IMPONIBLE', 'HABER_NO_IMPONIBLE', 'APORTE_EMPLEADOR', 'DESCUENTO_LEGAL', 'DESCUENTO_VOLUNTARIO', 'RETENCION_JUDICIAL', 'LIQUIDO_POR_PAGAR'];
  const sorted = [...agg.values()].sort((a, b) => order.indexOf(a.groupCode) - order.indexOf(b.groupCode) || (a.transitAccountCode ?? '~').localeCompare(b.transitAccountCode ?? '~') || (a.costCenterId ?? '').localeCompare(b.costCenterId ?? '') || (a.employeeId ?? '').localeCompare(b.employeeId ?? ''));
  for (const a of sorted) {
    for (const [side, c] of [['DEBE', a.debitCents], ['HABER', a.creditCents]] as const) {
      if (!c) continue;
      lines.push({ lineNo: lines.length + 1, side, groupCode: a.groupCode, transitAccountId: a.transitAccountId, transitAccountCode: a.transitAccountCode, financialAccountId: a.financialAccountId, financialAccountCode: a.financialAccountCode, costCenterId: a.costCenterId, employeeId: a.employeeId, amount: money(c), conceptCodes: [...a.concepts].sort(), ruleIds: [...a.rules].sort(), detailCount: a.detailCount, pendingReason: a.pendingReason });
    }
  }
  const debit = lines.filter((l) => l.side === 'DEBE').reduce((s, l) => s + cents(l.amount), 0);
  const credit = lines.filter((l) => l.side === 'HABER').reduce((s, l) => s + cents(l.amount), 0);
  const isBalanced = debit === credit;
  if (!isBalanced) issues.push(`Sin cuadratura: Debe ${money(debit)} ≠ Haber ${money(credit)}`);
  let netFromJournal: number | null = null;
  if (input.liquidAccountId) {
    const liq = lines.filter((l) => l.transitAccountId === input.liquidAccountId).reduce((s, l) => s + (l.side === 'HABER' ? 1 : -1) * cents(l.amount), 0);
    netFromJournal = money(liq);
    if (liq !== netCents) issues.push(`El saldo de remuneraciones líquidas por pagar (${money(liq)}) no coincide con la suma de líquidos de las liquidaciones (${money(netCents)})`);
  } else if (input.results.length) issues.push('No hay cuenta en tránsito activa con el rol «Remuneraciones líquidas por pagar» (contrapartida de haberes y descuentos)');
  const pendingTransitLines = lines.filter((l) => l.pendingReason === 'SIN_CUENTA_TRANSITO' || l.pendingReason === 'SIN_CONTRAPARTIDA').length;
  const pendingFinancialLines = lines.filter((l) => l.pendingReason === 'SIN_CUENTA_FINANCIERA').length;
  if (pendingConcepts.size) issues.push(`Conceptos pendientes de configuración contable: ${[...pendingConcepts].sort().join(', ')}`);
  if (pendingFinancialLines) issues.push(`${pendingFinancialLines} línea(s) sin cuenta financiera mapeada para el empleador`);
  if (!input.results.length) issues.push('El proceso no tiene liquidaciones vigentes');
  const readyForPosting = input.results.length > 0 && isBalanced && pendingTransitLines === 0 && pendingFinancialLines === 0 && issues.length === 0;
  const fingerprint = createHash('sha256').update(JSON.stringify({ lines: lines.map(({ lineNo: _n, ...l }) => l), net: netCents, results: input.results.map((r) => r.id).sort() })).digest('hex');
  return { lines, totalDebit: money(debit), totalCredit: money(credit), isBalanced, netFromResults: money(netCents), netFromJournal, pendingConcepts: [...pendingConcepts].sort(), pendingTransitLines, pendingFinancialLines, readyForPosting, issues, fingerprint };
}
