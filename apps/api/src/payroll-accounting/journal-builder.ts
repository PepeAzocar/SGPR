import { createHash } from 'node:crypto';

/**
 * CONTAB-02 · Construcción de preasientos de nómina (función pura, sin base de datos).
 *
 * Movimientos económicos (sin espejos artificiales por concepto):
 *  - Haber del trabajador (devengo, ajuste, compensación): UN movimiento al Debe de su cuenta (gasto o activo).
 *  - Descuento del trabajador (legal, voluntario, judicial): UN movimiento al Haber de la obligación correspondiente.
 *  - Aporte del empleador: Debe gasto patronal y Haber obligación previsional (dos cuentas distintas, ambas justificadas).
 *  - Líquido: UNA línea por liquidación al Haber de «Remuneraciones líquidas por pagar» por su líquido. Si una corrección
 *    deja un líquido negativo con cobro registrado al trabajador, va al Debe de «pagado en exceso por recuperar».
 * El asiento cuadra solo si cada concepto se contabiliza exactamente una vez (cobertura 100 % de sus lados) y los
 * líquidos de las liquidaciones concilian con sus líneas: la cuadratura es una consecuencia, no un relleno.
 * Un monto negativo (corrección por diferencia, ajuste) invierte los lados. Las líneas informativas no se contabilizan.
 */

export type Side = 'DEBE' | 'HABER';
export type RuleSide = Side | 'SEGUN_OPERACION';
export type Group = 'HABER_IMPONIBLE' | 'HABER_NO_IMPONIBLE' | 'DESCUENTO_LEGAL' | 'DESCUENTO_VOLUNTARIO' | 'RETENCION_JUDICIAL' | 'APORTE_EMPLEADOR' | 'LIQUIDO_POR_PAGAR' | 'COBRO_TRABAJADOR';
export type Operation = 'DEVENGO' | 'AJUSTE_REGULARIZACION' | 'COMPENSACION' | 'DESCUENTO_LEGAL' | 'RETENCION_VOLUNTARIA' | 'DESCUENTO_JUDICIAL' | 'APORTE_EMPLEADOR' | 'ANTICIPO' | 'OBLIGACION_POR_PAGAR';
export type Pending = 'SIN_REGLA' | 'COBERTURA_INCOMPLETA' | 'CLASIFICACION_ECONOMICA' | 'SIN_CUENTA_FINANCIERA' | 'SIN_CUENTA_LIQUIDO' | 'SIN_CENTRO_COSTO';
export type EconomicClass = 'REMUNERACION' | 'INDEMNIZACION' | 'AJUSTE' | 'APORTE_PATRONAL' | 'OBLIGACION_PREVISIONAL' | 'OBLIGACION_TRIBUTARIA' | 'OBLIGACION_TERCEROS' | 'RETENCION_JUDICIAL' | 'LIQUIDO_POR_PAGAR' | 'ANTICIPO' | 'COMPENSACION';

export const OPERATIONS: Operation[] = ['DEVENGO', 'AJUSTE_REGULARIZACION', 'COMPENSACION', 'DESCUENTO_LEGAL', 'RETENCION_VOLUNTARIA', 'DESCUENTO_JUDICIAL', 'APORTE_EMPLEADOR', 'ANTICIPO'];
export const ECONOMIC_CLASSES: EconomicClass[] = ['REMUNERACION', 'INDEMNIZACION', 'AJUSTE', 'APORTE_PATRONAL', 'OBLIGACION_PREVISIONAL', 'OBLIGACION_TRIBUTARIA', 'OBLIGACION_TERCEROS', 'RETENCION_JUDICIAL', 'LIQUIDO_POR_PAGAR', 'ANTICIPO', 'COMPENSACION'];

/** Operaciones admitidas según la naturaleza de la línea de liquidación. */
export const OPS_BY_GROUP: Record<string, Operation[]> = {
  HABER_IMPONIBLE: ['DEVENGO', 'AJUSTE_REGULARIZACION', 'COMPENSACION'],
  HABER_NO_IMPONIBLE: ['DEVENGO', 'AJUSTE_REGULARIZACION', 'COMPENSACION'],
  DESCUENTO_LEGAL: ['DESCUENTO_LEGAL'],
  DESCUENTO_VOLUNTARIO: ['RETENCION_VOLUNTARIA', 'ANTICIPO'],
  RETENCION_JUDICIAL: ['DESCUENTO_JUDICIAL'],
  APORTE_EMPLEADOR: ['APORTE_EMPLEADOR'],
};
/** Clasificación económica admitida para la cuenta según la operación y el lado natural en que se imputa. */
export function allowedEconomic(op: Operation, side: Side): EconomicClass[] {
  switch (op) {
    case 'DEVENGO': return ['REMUNERACION', 'INDEMNIZACION'];
    case 'AJUSTE_REGULARIZACION': return ['AJUSTE', 'REMUNERACION'];
    case 'COMPENSACION': return ['COMPENSACION'];
    case 'ANTICIPO': return ['ANTICIPO'];
    case 'DESCUENTO_LEGAL': return ['OBLIGACION_PREVISIONAL', 'OBLIGACION_TRIBUTARIA'];
    case 'RETENCION_VOLUNTARIA': return ['OBLIGACION_PREVISIONAL', 'OBLIGACION_TERCEROS'];
    case 'DESCUENTO_JUDICIAL': return ['RETENCION_JUDICIAL'];
    case 'APORTE_EMPLEADOR': return side === 'DEBE' ? ['APORTE_PATRONAL'] : ['OBLIGACION_PREVISIONAL'];
    case 'OBLIGACION_POR_PAGAR': return side === 'HABER' ? ['LIQUIDO_POR_PAGAR'] : ['LIQUIDO_POR_PAGAR', 'COMPENSACION'];
  }
}

export interface ConceptInfo { id: string; code: string; type: 'EARNING' | 'DEDUCTION'; category: string; accountable: boolean }
export interface AccountInfo { id: string; code: string; imputation: 'CENTRO_COSTO' | 'EMPLEADOR' | 'TRABAJADOR'; economicClass: string | null }
export interface RuleConditions { laborRegimeIds?: string[]; legalEntityIds?: string[]; processTypes?: string[]; sign?: 'POSITIVO' | 'NEGATIVO' }
export interface RuleInfo { id: string; conceptId: string; transitAccountId: string; counterpartAccountId: string | null; side: RuleSide; operationType: Operation | null; percent: number; priority: number; conditions: RuleConditions }
export interface DetailIn { conceptId: string; conceptType: 'EARNING' | 'DEDUCTION'; amount: number; employerCost: boolean; informative: boolean; contractId: string | null }
export interface ResultIn {
  id: string; employeeId: string; netAmount: number;
  contracts: Array<{ contractId: string; costCenterId: string | null; isPrimary: boolean }>;
  details: DetailIn[];
  /** Liquidación reemplazada (solo correcciones en modo COMPLETO): se contabiliza la diferencia. */
  parent?: { netAmount: number; contracts: ResultIn['contracts']; details: DetailIn[] } | null;
  /** Corrección con cobro registrado al trabajador (PayrollReceivable). */
  receivable?: boolean;
}
export interface Context { legalEntityId: string; laborRegimeId: string; processType: string }
export interface FinancialResolver { (transitAccountId: string, costCenterId: string | null): { id: string; code: string } | null }
export interface Issue { code: string; severity: 'BLOQUEA' | 'ADVIERTE'; message: string; concept?: string }

export interface BuildInput {
  context: Context;
  results: ResultIn[];
  concepts: Map<string, ConceptInfo>;
  accounts: Map<string, AccountInfo>;
  rules: RuleInfo[];
  liquidAccountId: string | null;
  collectAccountId: string | null;
  resolveFinancial: FinancialResolver;
  costCenterEntity?: Map<string, string | null>;
  extraIssues?: Issue[];
}
export interface JournalLine {
  lineNo: number; side: Side; groupCode: Group; operationType: Operation;
  transitAccountId: string | null; transitAccountCode: string | null;
  financialAccountId: string | null; financialAccountCode: string | null;
  costCenterId: string | null; employeeId: string | null;
  amount: number; conceptCodes: string[]; ruleIds: string[]; resultIds: string[]; detailCount: number; pendingReason: Pending | null;
}
export interface BuildOutput {
  lines: JournalLine[];
  totalDebit: number; totalCredit: number; isBalanced: boolean;
  netFromResults: number; netFromJournal: number | null;
  pendingConcepts: string[]; pendingTransitLines: number; pendingFinancialLines: number;
  readyForPosting: boolean; issues: Issue[]; fingerprint: string;
}

const cents = (n: number) => Math.round(n * 100);
const money = (c: number) => c / 100;
const flip = (s: Side): Side => (s === 'DEBE' ? 'HABER' : 'DEBE');

export function groupOf(c: Pick<ConceptInfo, 'code' | 'category'>, d: Pick<DetailIn, 'conceptType' | 'employerCost'>): Group {
  if (d.employerCost) return 'APORTE_EMPLEADOR';
  if (d.conceptType === 'EARNING') return c.category === 'TAXABLE' ? 'HABER_IMPONIBLE' : 'HABER_NO_IMPONIBLE';
  if (c.code.startsWith('RJ_')) return 'RETENCION_JUDICIAL';
  return c.category === 'LEGAL_DEDUCTION' ? 'DESCUENTO_LEGAL' : 'DESCUENTO_VOLUNTARIO';
}
/** Lados que una línea de liquidación debe cubrir al 100 % (en su signo natural). */
export function requiredLegs(g: Group): Side[] {
  if (g === 'APORTE_EMPLEADOR') return ['DEBE', 'HABER'];
  return g === 'HABER_IMPONIBLE' || g === 'HABER_NO_IMPONIBLE' ? ['DEBE'] : ['HABER'];
}
const naturalSide = (g: Group): Side => (g === 'APORTE_EMPLEADOR' || g === 'HABER_IMPONIBLE' || g === 'HABER_NO_IMPONIBLE' ? 'DEBE' : 'HABER');
const defaultOp = (g: Group): Operation => OPS_BY_GROUP[g]?.[0] ?? 'OBLIGACION_POR_PAGAR';
export const resolveSide = (r: Pick<RuleInfo, 'side'>, g: Group): Side => (r.side === 'SEGUN_OPERACION' ? naturalSide(g) : r.side);

/**
 * Coherencia económica de una regla para un concepto: operación según la naturaleza del concepto, lado de imputación,
 * contrapartida justificada y clasificación económica de las cuentas. La usan el mantenedor y el preasiento.
 */
export function ruleProblems(g: Group, r: Pick<RuleInfo, 'side' | 'operationType' | 'counterpartAccountId'>, own: Pick<AccountInfo, 'code' | 'economicClass'> | null, counter: Pick<AccountInfo, 'code' | 'economicClass'> | null): string[] {
  const out: string[] = [];
  const op = r.operationType ?? defaultOp(g);
  if (!(OPS_BY_GROUP[g] ?? []).includes(op)) out.push(`operación ${op} no corresponde a ${g} (admite ${(OPS_BY_GROUP[g] ?? []).join(', ')})`);
  const side = resolveSide(r, g);
  if (g !== 'APORTE_EMPLEADOR') {
    if (r.counterpartAccountId) out.push('haberes y descuentos del trabajador no llevan contrapartida propia: su contrapartida es el líquido por pagar de la liquidación');
    if (side !== naturalSide(g)) out.push(`${g.startsWith('HABER') ? 'un haber' : 'un descuento'} del trabajador se imputa al ${naturalSide(g) === 'DEBE' ? 'Debe' : 'Haber'}`);
  }
  const check = (acc: Pick<AccountInfo, 'code' | 'economicClass'> | null, s: Side) => {
    if (!acc) return;
    if (!acc.economicClass) { out.push(`la cuenta ${acc.code} no tiene clasificación económica`); return; }
    const ok = allowedEconomic(op, s);
    if (!ok.includes(acc.economicClass as EconomicClass)) out.push(`la cuenta ${acc.code} (${acc.economicClass}) no corresponde a ${op} en el ${s === 'DEBE' ? 'Debe' : 'Haber'} (admite ${ok.join(', ')})`);
  };
  check(own, side);
  check(counter, flip(side));
  return out;
}

export function matchRules(rules: RuleInfo[], conceptId: string, ctx: Context, signed: number): RuleInfo[] {
  const ok = rules.filter((r) => r.conceptId === conceptId
    && (!r.conditions.laborRegimeIds?.length || r.conditions.laborRegimeIds.includes(ctx.laborRegimeId))
    && (!r.conditions.legalEntityIds?.length || r.conditions.legalEntityIds.includes(ctx.legalEntityId))
    && (!r.conditions.processTypes?.length || r.conditions.processTypes.includes(ctx.processType))
    && (!r.conditions.sign || (r.conditions.sign === 'POSITIVO' ? signed > 0 : signed < 0)));
  if (!ok.length) return [];
  const best = Math.min(...ok.map((r) => r.priority));
  return ok.filter((r) => r.priority === best).sort((a, b) => a.id.localeCompare(b.id));
}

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
  const issues = new Map<string, Issue>();
  const issue = (i: Issue) => { const k = `${i.code}|${i.concept ?? ''}|${i.message}`; if (!issues.has(k)) issues.set(k, i); };
  for (const i of input.extraIssues ?? []) issue(i);
  const pendingConcepts = new Set<string>();
  type Acc = Omit<JournalLine, 'lineNo' | 'amount' | 'conceptCodes' | 'ruleIds' | 'resultIds'> & { debitCents: number; creditCents: number; concepts: Set<string>; rules: Set<string>; results: Set<string> };
  const agg = new Map<string, Acc>();
  let netCents = 0;
  const ctx = input.context;

  const post = (p: { side: Side; group: Group; op: Operation; accountId: string | null; pending: Pending | null; costCenterId: string | null; employeeId: string; amountCents: number; concept: string; ruleId: string | null; resultId: string }) => {
    if (!p.amountCents) return;
    const acc = p.accountId ? input.accounts.get(p.accountId) ?? null : null;
    let reason = p.pending;
    if (p.accountId && !acc) reason ??= 'SIN_REGLA';
    const cc = acc ? (acc.imputation === 'CENTRO_COSTO' ? p.costCenterId : null) : p.costCenterId;
    const emp = acc?.imputation === 'TRABAJADOR' ? p.employeeId : null;
    if (acc?.imputation === 'CENTRO_COSTO' && !p.costCenterId) { reason ??= 'SIN_CENTRO_COSTO'; issue({ code: 'SIN_CENTRO_COSTO', severity: 'BLOQUEA', message: `La cuenta ${acc.code} se imputa por centro de costo, pero el contrato de la liquidación no tiene centro de costo`, concept: p.concept }); }
    if (cc && input.costCenterEntity) {
      const owner = input.costCenterEntity.get(cc);
      if (owner && owner !== ctx.legalEntityId) issue({ code: 'CENTRO_COSTO_OTRO_EMPLEADOR', severity: 'BLOQUEA', message: `El centro de costo de la línea pertenece a otro empleador`, concept: p.concept });
    }
    let fin: { id: string; code: string } | null = null;
    if (acc) { fin = input.resolveFinancial(acc.id, cc); if (!fin) reason ??= 'SIN_CUENTA_FINANCIERA'; }
    const key = [p.side, p.group, p.op, p.accountId ?? '-', fin?.id ?? '-', cc ?? '-', emp ?? '-', reason ?? '-'].join('|');
    const cur = agg.get(key) ?? { side: p.side, groupCode: p.group, operationType: p.op, transitAccountId: acc?.id ?? null, transitAccountCode: acc?.code ?? null, financialAccountId: fin?.id ?? null, financialAccountCode: fin?.code ?? null, costCenterId: cc, employeeId: emp, detailCount: 0, pendingReason: reason, debitCents: 0, creditCents: 0, concepts: new Set<string>(), rules: new Set<string>(), results: new Set<string>() };
    if (p.side === 'DEBE') cur.debitCents += p.amountCents; else cur.creditCents += p.amountCents;
    cur.detailCount += 1; cur.concepts.add(p.concept); if (p.ruleId) cur.rules.add(p.ruleId); cur.results.add(p.resultId);
    agg.set(key, cur);
  };

  for (const r of input.results) {
    const lines = new Map<string, { d: DetailIn; cents: number }>();
    signedDetails(r, 1, lines);
    let resultNet = cents(r.netAmount);
    if (r.parent) { signedDetails(r.parent, -1, lines); resultNet -= cents(r.parent.netAmount); }
    netCents += resultNet;
    const contracts = [...r.contracts, ...(r.parent?.contracts ?? [])];
    const primaryCc = (r.contracts.find((c) => c.isPrimary) ?? r.contracts[0])?.costCenterId ?? null;
    let detailNet = 0;
    for (const { d, cents: signed } of lines.values()) {
      if (signed === 0) continue;
      if (!d.employerCost) detailNet += d.conceptType === 'EARNING' ? signed : -signed;
      const c = input.concepts.get(d.conceptId);
      if (!c) { issue({ code: 'CONCEPTO_INEXISTENTE', severity: 'BLOQUEA', message: `La liquidación ${r.id} tiene un concepto inexistente en el maestro` }); continue; }
      const group = groupOf(c, d);
      if (!c.accountable) { issue({ code: 'NO_CONTABILIZABLE_CON_MONTO', severity: 'BLOQUEA', message: `${c.code} es no contabilizable pero tiene monto en una liquidación`, concept: c.code }); continue; }
      const cc = (d.contractId ? contracts.find((x) => x.contractId === d.contractId)?.costCenterId : null) ?? primaryCc;
      const amount = Math.abs(signed);
      const orient = (s: Side) => (signed < 0 ? flip(s) : s);
      const applied = matchRules(input.rules, c.id, ctx, signed);
      if (!applied.length) {
        pendingConcepts.add(c.code);
        issue({ code: 'SIN_REGLA', severity: 'BLOQUEA', message: `${c.code} originó movimientos y no tiene regla de contabilización vigente que cumpla sus condiciones`, concept: c.code });
        for (const leg of requiredLegs(group)) post({ side: orient(leg), group, op: defaultOp(group), accountId: null, pending: 'SIN_REGLA', costCenterId: cc, employeeId: r.employeeId, amountCents: amount, concept: c.code, ruleId: null, resultId: r.id });
        continue;
      }
      // Asignación por lado natural: cuenta de la regla y, si existe, su contrapartida en el lado opuesto.
      const legs: Record<Side, Array<{ rule: RuleInfo; accountId: string; pct: number }>> = { DEBE: [], HABER: [] };
      for (const rule of applied) {
        const s = resolveSide(rule, group);
        const problems = ruleProblems(group, rule, input.accounts.get(rule.transitAccountId) ?? null, rule.counterpartAccountId ? input.accounts.get(rule.counterpartAccountId) ?? null : null);
        if (problems.length) issue({ code: 'CLASIFICACION_ECONOMICA', severity: 'BLOQUEA', message: `${c.code}: ${problems.join('; ')}`, concept: c.code });
        legs[s].push({ rule, accountId: rule.transitAccountId, pct: rule.percent });
        if (rule.counterpartAccountId) legs[flip(s)].push({ rule, accountId: rule.counterpartAccountId, pct: rule.percent });
      }
      const need = requiredLegs(group);
      for (const leg of ['DEBE', 'HABER'] as Side[]) {
        const total = legs[leg].reduce((s, x) => s + x.pct, 0);
        const expected = need.includes(leg) ? 100 : 0;
        if (Math.abs(total - expected) > 1e-9) issue({ code: 'COBERTURA_INCOMPLETA', severity: 'BLOQUEA', message: `${c.code}: sus reglas cubren ${total}% del ${leg === 'DEBE' ? 'Debe' : 'Haber'} (debe ser ${expected}%): cada concepto se contabiliza exactamente una vez`, concept: c.code });
        let used = 0;
        legs[leg].forEach((x, i) => {
          const last = i === legs[leg].length - 1 && Math.abs(total - 100) < 1e-9;
          const share = last ? amount - used : Math.round((amount * x.pct) / 100);
          used += share;
          const op = x.rule.operationType ?? defaultOp(group);
          const acc = input.accounts.get(x.accountId) ?? null;
          const misclassified = !!acc && (!acc.economicClass || !allowedEconomic(op, leg).includes(acc.economicClass as EconomicClass));
          post({ side: orient(leg), group, op, accountId: x.accountId, pending: misclassified ? 'CLASIFICACION_ECONOMICA' : null, costCenterId: cc, employeeId: r.employeeId, amountCents: share, concept: c.code, ruleId: x.rule.id, resultId: r.id });
        });
        if (expected === 100 && total < 100 - 1e-9) post({ side: orient(leg), group, op: defaultOp(group), accountId: null, pending: 'COBERTURA_INCOMPLETA', costCenterId: cc, employeeId: r.employeeId, amountCents: amount - used, concept: c.code, ruleId: null, resultId: r.id });
      }
    }
    // Conciliación del líquido: haberes − descuentos del trabajador de la liquidación = su líquido.
    if (detailNet !== resultNet) issue({ code: 'LIQUIDO_NO_CONCILIADO', severity: 'BLOQUEA', message: `La liquidación ${r.id}: haberes − descuentos (${money(detailNet)}) ≠ líquido registrado (${money(resultNet)})` });
    if (resultNet !== 0) {
      const toCollect = resultNet < 0 && r.receivable;
      const accountId = toCollect ? input.collectAccountId : input.liquidAccountId;
      post({ side: resultNet > 0 ? 'HABER' : 'DEBE', group: toCollect ? 'COBRO_TRABAJADOR' : 'LIQUIDO_POR_PAGAR', op: toCollect ? 'COMPENSACION' : 'OBLIGACION_POR_PAGAR', accountId, pending: accountId ? null : 'SIN_CUENTA_LIQUIDO', costCenterId: primaryCc, employeeId: r.employeeId, amountCents: Math.abs(resultNet), concept: toCollect ? 'COBRO_TRABAJADOR' : 'LIQUIDO', ruleId: null, resultId: r.id });
      if (!accountId) issue({ code: 'SIN_CUENTA_LIQUIDO', severity: 'BLOQUEA', message: toCollect ? 'No hay cuenta activa con el rol «Remuneraciones pagadas en exceso por recuperar»' : 'No hay cuenta activa con el rol «Remuneraciones líquidas por pagar»' });
    }
  }

  const lines: JournalLine[] = [];
  const order: Group[] = ['HABER_IMPONIBLE', 'HABER_NO_IMPONIBLE', 'APORTE_EMPLEADOR', 'DESCUENTO_LEGAL', 'DESCUENTO_VOLUNTARIO', 'RETENCION_JUDICIAL', 'LIQUIDO_POR_PAGAR', 'COBRO_TRABAJADOR'];
  const sorted = [...agg.values()].sort((a, b) => order.indexOf(a.groupCode) - order.indexOf(b.groupCode) || (a.transitAccountCode ?? '~').localeCompare(b.transitAccountCode ?? '~') || (a.costCenterId ?? '').localeCompare(b.costCenterId ?? '') || (a.employeeId ?? '').localeCompare(b.employeeId ?? '') || (a.pendingReason ?? '').localeCompare(b.pendingReason ?? ''));
  for (const a of sorted) {
    for (const [side, c] of [['DEBE', a.debitCents], ['HABER', a.creditCents]] as const) {
      if (!c) continue;
      lines.push({ lineNo: lines.length + 1, side, groupCode: a.groupCode, operationType: a.operationType, transitAccountId: a.transitAccountId, transitAccountCode: a.transitAccountCode, financialAccountId: a.financialAccountId, financialAccountCode: a.financialAccountCode, costCenterId: a.costCenterId, employeeId: a.employeeId, amount: money(c), conceptCodes: [...a.concepts].sort(), ruleIds: [...a.rules].sort(), resultIds: [...a.results].sort(), detailCount: a.detailCount, pendingReason: a.pendingReason });
    }
  }
  const debit = lines.filter((l) => l.side === 'DEBE').reduce((s, l) => s + cents(l.amount), 0);
  const credit = lines.filter((l) => l.side === 'HABER').reduce((s, l) => s + cents(l.amount), 0);
  const isBalanced = debit === credit;
  if (!isBalanced) issue({ code: 'SIN_CUADRATURA', severity: 'BLOQUEA', message: `Debe ${money(debit)} ≠ Haber ${money(credit)}` });
  const liq = lines.filter((l) => l.groupCode === 'LIQUIDO_POR_PAGAR' || l.groupCode === 'COBRO_TRABAJADOR').reduce((s, l) => s + (l.side === 'HABER' ? 1 : -1) * cents(l.amount), 0);
  const pendingTransitLines = lines.filter((l) => !l.transitAccountId || l.pendingReason === 'SIN_REGLA' || l.pendingReason === 'COBERTURA_INCOMPLETA' || l.pendingReason === 'CLASIFICACION_ECONOMICA').length;
  const pendingFinancialLines = lines.filter((l) => l.pendingReason === 'SIN_CUENTA_FINANCIERA').length;
  if (pendingFinancialLines) issue({ code: 'SIN_CUENTA_FINANCIERA', severity: 'BLOQUEA', message: `${pendingFinancialLines} línea(s) sin cuenta financiera mapeada para el empleador (no impide calcular ni liquidar; sí contabilizar)` });
  if (!input.results.length) issue({ code: 'SIN_LIQUIDACIONES', severity: 'BLOQUEA', message: 'El proceso no tiene liquidaciones vigentes' });
  const list = [...issues.values()];
  const blocking = list.some((i) => i.severity === 'BLOQUEA');
  const readyForPosting = input.results.length > 0 && isBalanced && !blocking && lines.every((l) => !l.pendingReason && l.transitAccountId && l.financialAccountId);
  const fingerprint = createHash('sha256').update(JSON.stringify({ lines: lines.map(({ lineNo: _n, ...l }) => l), net: netCents, results: input.results.map((r) => r.id).sort(), issues: list.map((i) => `${i.code}|${i.concept ?? ''}`).sort() })).digest('hex');
  return { lines, totalDebit: money(debit), totalCredit: money(credit), isBalanced, netFromResults: money(netCents), netFromJournal: money(liq), pendingConcepts: [...pendingConcepts].sort(), pendingTransitLines, pendingFinancialLines, readyForPosting, issues: list, fingerprint };
}

/** Reversa de un preasiento validado: mismas líneas y cuentas con los lados invertidos. */
export function reverseLines<T extends { side: Side }>(lines: T[]): T[] {
  return lines.map((l) => ({ ...l, side: flip(l.side) }));
}
