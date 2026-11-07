import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { completedYears, incomeTax } from '../payroll-engine/ct-rules.js';
import { MedicalLeavesService } from './medical-leaves.service.js';
import { LOOKBACK_MONTHS, type MonthNet, type Obligation, valuate, VALUATION_RULESET, ymLabel } from './valuation-rules.js';
import type { EconomicEntryDto, EconomicReportQuery, EmployerPolicyDto, ValuateDto } from './dto/medical-leave.dto.js';
import { componentBalances, isPrincipal } from './economic-rules.js';

const MS = 86_400_000;
const ymOf = (d: Date) => d.getUTCFullYear() * 100 + d.getUTCMonth() + 1;
const ymAdd = (ym: number, n: number) => { const t = Math.floor(ym / 100) * 12 + (ym % 100) - 1 + n; return Math.floor(t / 12) * 100 + (t % 12) + 1; };
const ymStart = (ym: number) => new Date(Date.UTC(Math.floor(ym / 100), (ym % 100) - 1, 1));
const ymEnd = (ym: number) => new Date(Date.UTC(Math.floor(ym / 100), ym % 100, 0));
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const r2 = (n: number) => Math.round(n * 100) / 100;
const RECOVERY = new Set(['RECUPERACION', 'REGULARIZACION']);
const TAX_CODE = 'IMPUESTO_UNICO', HEALTH = 'SALUD', HEALTH_EXTRA = 'SALUD_ADICIONAL';
export const CONTRIBUTION_CATEGORIES = ['CARENCIA', 'DIFERENCIA_TOPE', 'OTRO'] as const;
/** LM-5: conceptos de Nómina que constituyen aporte empresarial efectivo, por naturaleza. */
const PAYROLL_CONTRIBUTION: Record<string, string> = { LICENCIA_MEDICA_CARENCIA: 'CARENCIA', LICENCIA_MEDICA_COMPLEMENTO_TOPE: 'DIFERENCIA_TOPE' };
/** LM-5A: subsidio anticipado por Nómina (convenio): recuperable de la entidad, no es aporte empresarial. */
const PAYROLL_ADVANCE = 'LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO';
type Right = { kind?: string; basis?: string } | null | undefined;
/** Derecho a reembolso: legal por continuidad remuneracional o pactado (convenio de anticipo) en la valorización vigente. */
const rightOf = (l: { remunerationResponsible: string | null }, v: { detail?: unknown } | null): Right =>
  l.remunerationResponsible === 'EMPLEADOR' ? { kind: 'LEGAL', basis: 'continuidad remuneracional' } : (v?.detail as { reimbursementRight?: Right } | undefined)?.reimbursementRight ?? null;
type Entry = { id?: string; type: string; amount: Prisma.Decimal | number; reversesId?: string | null; category?: string | null; payrollResultId?: string | null; payroll?: boolean; component?: string | null; conceptCode?: string | null; contributionTypeCode?: string | null };
/** LM-8: permiso efectivo (ADMIN conserva la compatibilidad transitoria del guard). */
export const canDo = (user: AuthenticatedUser | null | undefined, permission: string) => hasEffectivePermission(user, permission);
export const APPROVE = 'medical_leaves.economic.approve';
/** Hay pronunciamiento de la entidad: un reconocimiento o rechazo no revertido. */
const recognitionActive = (entries: Entry[]) => {
  const reversed = new Set(entries.map((e) => e.reversesId).filter(Boolean));
  return entries.some((e) => (e.type === 'RECONOCIMIENTO' || e.type === 'RECHAZO') && !e.reversesId && !reversed.has(e.id));
};

/**
 * LM-3 — Valorización económica, aportes empresariales y recuperación de subsidios. Lee las
 * liquidaciones definitivas de GPR (sin recalcularlas) y reutiliza la tabla oficial del Impuesto
 * Único y la función del motor para el impuesto teórico; no genera conceptos de Nómina ni registra
 * gastos sin respaldo (los aportes efectivos referencian la liquidación o un comprobante).
 */
@Injectable()
export class MedicalLeaveEconomicsService {
  constructor(private readonly prisma: PrismaService, private readonly leaves: MedicalLeavesService, private readonly legal: LegalParameterResolverService) {}

  private async leave(id: string, user: AuthenticatedUser) {
    const l = await this.prisma.medicalLeave.findUnique({ where: { id }, include: { contract: { select: { baseSalary: true, startDate: true, contractType: { select: { code: true } } } }, laborRegime: { select: { name: true } } } });
    if (!l) throw new NotFoundException('Licencia médica no encontrada');
    await this.leaves.assertScope(user, l.legalEntityId);
    return l;
  }

  private async taxContext(ym: number, cache: Map<number, { utm: Prisma.Decimal; brackets: Parameters<typeof incomeTax>[2] } | null>) {
    if (!cache.has(ym)) {
      try {
        const [table, utm] = await Promise.all([this.legal.resolveTaxTable(ymStart(ym)), this.legal.resolveNumber('UTM', ymStart(ym))]);
        cache.set(ym, { utm: utm.value, brackets: table.brackets });
      } catch { cache.set(ym, null); }
    }
    return cache.get(ym)!;
  }

  /**
   * Remuneración neta por mes (DFL 44, art. 7): imponible computable (con y sin tope) menos
   * cotizaciones personales recalculadas sobre lo computable con la tasa y base registradas en cada
   * línea, salud pactada si supera el 7 % e impuesto teórico con la tabla oficial del período.
   */
  private async netByMonth(employeeId: string, legalEntityId: string, beforeYm: number) {
    const results = await this.prisma.payrollResult.findMany({
      where: { employeeId, isCurrent: true, status: 'FINAL', contract: { legalEntityId } },
      select: {
        id: true, totalPensionable: true, payrollPeriod: { select: { year: true, month: true } },
        details: { select: { conceptCode: true, conceptName: true, conceptType: true, amount: true, rate: true, baseAmount: true, pensionable: true, employerCost: true, concept: { select: { category: true, periodicity: true } } } },
      },
    });
    const taxCache = new Map<number, { utm: Prisma.Decimal; brackets: Parameters<typeof incomeTax>[2] } | null>();
    const months = new Map<number, { remuneration: number; netUncapped: number; uncertain: string[]; payslips: unknown[] }>();
    for (const r of results) {
      const ym = r.payrollPeriod.year * 100 + r.payrollPeriod.month;
      if (ym >= beforeYm) continue;
      const uncertain: string[] = [];
      const earn = r.details.filter((d) => d.conceptType === 'EARNING' && d.pensionable);
      const included = earn.filter((d) => d.concept.periodicity === 'MENSUAL' || !d.concept.periodicity);
      const excluded = earn.filter((d) => d.concept.periodicity && d.concept.periodicity !== 'MENSUAL');
      const unclassified = earn.filter((d) => !d.concept.periodicity);
      if (unclassified.length) uncertain.push(`conceptos imponibles sin periodicidad definida (${unclassified.map((d) => d.conceptCode).join(', ')})`);
      const gross = earn.reduce((a, d) => a + num(d.amount), 0), comp = included.reduce((a, d) => a + num(d.amount), 0);
      const cap = num(r.totalPensionable) > 0 ? num(r.totalPensionable) : gross;
      const compCapped = Math.min(comp, cap);
      const ded = r.details.filter((d) => d.conceptType === 'DEDUCTION' && !d.employerCost && d.concept.category === 'LEGAL_DEDUCTION');
      // Cotización recalculada sobre lo computable: base = mín(computable, base registrada con su tope) × tasa.
      const recompute = (d: (typeof ded)[number]) => {
        if (d.rate !== null && d.baseAmount !== null) return Math.round(Math.min(comp, num(d.baseAmount)) * num(d.rate) / 100);
        if (comp === gross) return num(d.amount);
        uncertain.push(`${d.conceptCode} sin tasa y base registradas: prorrateada`);
        return gross > 0 ? num(d.amount) * comp / gross : 0;
      };
      const pension = ded.filter((d) => d.conceptCode !== TAX_CODE && d.conceptCode !== HEALTH && d.conceptCode !== HEALTH_EXTRA).map((d) => ({ code: d.conceptCode, amount: recompute(d) }));
      const salud = ded.filter((d) => d.conceptCode === HEALTH).reduce((a, d) => a + recompute(d), 0);
      const plan = ded.some((d) => d.conceptCode === HEALTH_EXTRA) ? ded.filter((d) => d.conceptCode === HEALTH || d.conceptCode === HEALTH_EXTRA).reduce((a, d) => a + num(d.amount), 0) : 0;
      const health = Math.max(salud, plan);
      const pensionSum = pension.reduce((a, p) => a + p.amount, 0);
      const tc = await this.taxContext(ym, taxCache);
      let taxCapped: number, taxUncapped: number;
      if (tc) {
        taxCapped = num(incomeTax(new Prisma.Decimal(Math.max(0, compCapped - pensionSum - salud)), tc.utm, tc.brackets));
        taxUncapped = num(incomeTax(new Prisma.Decimal(Math.max(0, comp - pensionSum - salud)), tc.utm, tc.brackets));
      } else {
        const actual = ded.filter((d) => d.conceptCode === TAX_CODE).reduce((a, d) => a + num(d.amount), 0);
        uncertain.push('sin tabla del Impuesto Único o UTM del período: se usa el impuesto de la liquidación (no el teórico)');
        taxCapped = taxUncapped = actual;
      }
      const net = compCapped - pensionSum - health - taxCapped, netUncapped = comp - pensionSum - health - taxUncapped;
      const m = months.get(ym) ?? { remuneration: 0, netUncapped: 0, uncertain: [], payslips: [] };
      m.remuneration += net; m.netUncapped += netUncapped; m.uncertain.push(...uncertain);
      m.payslips.push({
        resultId: r.id, imponibleComputable: r2(comp), imponibleConTope: r2(compCapped), tope: r2(cap),
        incluidos: included.map((d) => ({ code: d.conceptCode, name: d.conceptName, amount: num(d.amount), periodicity: d.concept.periodicity ?? 'SIN DEFINIR' })),
        excluidos: excluded.map((d) => ({ code: d.conceptCode, name: d.conceptName, amount: num(d.amount), reason: `Periodicidad ${d.concept.periodicity} (art. 10)` })),
        cotizaciones: pension, salud: { legal7: salud, pactada: plan, descontada: health }, impuesto: { conTope: taxCapped, sinTope: taxUncapped, teorico: !!tc },
        neta: r2(net), netaSinTope: r2(netUncapped),
      });
      months.set(ym, m);
    }
    return months;
  }

  /**
   * LM-5A — Neta estimada de la remuneración pactada (sin liquidaciones previas): mismas reglas que
   * netByMonth sobre el sueldo del contrato, con los parámetros legales vigentes al inicio de la
   * licencia (tope imponible en UF, cotización y comisión de su AFP, salud legal o plan Isapre en UF,
   * seguro de cesantía según tipo de contrato e impuesto teórico). Un parámetro ausente no se
   * supone: el descuento se omite y queda declarado como incertidumbre.
   */
  private async contractNet(l: { employeeId: string; startDate: Date; contract: { baseSalary: Prisma.Decimal; startDate: Date; contractType: { code: string } } | null }) {
    if (!l.contract) return null;
    const on = l.startDate, gross = num(l.contract.baseSalary), uncertain: string[] = [];
    const opt = async (code: string, label: string, scope?: string | null) => {
      try { return num((await this.legal.resolveNumber(code, on, scope)).value); } catch { uncertain.push(`sin parámetro ${code} vigente (${label}): no se descuenta`); return null; }
    };
    const active = { employeeId: l.employeeId, status: { in: ['ACTIVE' as const, 'FINISHED' as const] }, effectiveFrom: { lte: on }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: on } }] };
    const [afp, health] = await Promise.all([
      this.prisma.employeeAfp.findFirst({ where: active, orderBy: { effectiveFrom: 'desc' }, select: { afpId: true, afp: { select: { name: true } } } }),
      this.prisma.healthAffiliation.findFirst({ where: active, orderBy: { effectiveFrom: 'desc' }, select: { planUfValue: true, healthInstitution: { select: { name: true, type: true } } } }),
    ]);
    const [uf, capUf, capAfcUf] = await Promise.all([opt('UF', 'valor UF'), opt('TOPE_IMPONIBLE_AFP_SALUD_UF', 'tope imponible AFP y salud'), opt('TOPE_IMPONIBLE_AFC_UF', 'tope imponible AFC')]);
    const cap = uf !== null && capUf !== null ? Math.round(capUf * uf) : null;
    const capAfc = uf !== null && capAfcUf !== null ? Math.round(capAfcUf * uf) : null;
    if (cap === null) uncertain.push('sin tope imponible verificable: la neta se estima sobre la remuneración completa');
    const base = cap === null ? gross : Math.min(gross, cap), afcBase = capAfc === null ? gross : Math.min(gross, capAfc);
    const pension: { code: string; rate: number | null; base: number; amount: number }[] = [];
    const add = (code: string, rate: number | null, b: number) => { if (rate !== null) pension.push({ code, rate, base: b, amount: Math.round(b * rate / 100) }); };
    if (afp) {
      add('AFP', await opt('AFP_COTIZACION_OBLIGATORIA_PCT', 'cotización AFP'), base);
      add('AFP_COMISION', await opt('AFP_COMISION_PCT', `comisión ${afp.afp.name}`, afp.afpId), base);
    } else uncertain.push('sin afiliación AFP vigente al inicio: no se descuenta cotización previsional');
    const type = l.contract.contractType.code;
    if (type === 'INDEFINIDO') {
      const eleven = completedYears(dayOfDate(l.contract.startDate), dayOfDate(on)) >= 11;
      add('AFC', await opt(eleven ? 'AFC_TRABAJADOR_INDEFINIDO_11_ANIOS_PCT' : 'AFC_TRABAJADOR_INDEFINIDO_PCT', 'seguro de cesantía'), afcBase);
    } else if (type === 'PLAZO_FIJO' || type === 'POR_OBRA_O_FAENA') add('AFC', await opt('AFC_TRABAJADOR_PLAZO_FIJO_PCT', 'seguro de cesantía'), afcBase);
    else uncertain.push(`tipo de contrato ${type}: sin regla de seguro de cesantía del trabajador`);
    const healthPct = await opt('SALUD_COTIZACION_PCT', 'cotización de salud');
    const salud = healthPct === null ? 0 : Math.round(base * healthPct / 100);
    const plan = health?.healthInstitution.type === 'ISAPRE' && health.planUfValue && uf !== null ? Math.round(num(health.planUfValue) * uf) : 0;
    if (!health) uncertain.push('sin afiliación de salud vigente al inicio');
    const healthDed = Math.max(salud, plan);
    const pensionSum = pension.reduce((a, p) => a + p.amount, 0);
    let tc: { utm: Prisma.Decimal; brackets: Parameters<typeof incomeTax>[2] } | null = null;
    try { const [t, utm] = await Promise.all([this.legal.resolveTaxTable(on), this.legal.resolveNumber('UTM', on)]); tc = { utm: utm.value, brackets: t.brackets }; } catch { uncertain.push('sin tabla del Impuesto Único o UTM vigente: impuesto teórico no descontado'); }
    const tax = (b: number) => (tc ? num(incomeTax(new Prisma.Decimal(Math.max(0, b - pensionSum - salud)), tc.utm, tc.brackets)) : 0);
    const taxCapped = tax(base), taxUncapped = tax(gross);
    return {
      net: base - pensionSum - healthDed - taxCapped, netUncapped: gross - pensionSum - healthDed - taxUncapped, uncertain,
      detail: {
        remuneracionPactada: gross, uf, topeUf: capUf, tope: cap, imponibleConTope: base, cotizaciones: pension,
        salud: { institucion: health?.healthInstitution.name ?? null, legal7: salud, pactada: plan, descontada: healthDed },
        impuesto: { conTope: taxCapped, sinTope: taxUncapped, teorico: !!tc }, neta: r2(base - pensionSum - healthDed - taxCapped), netaSinTope: r2(gross - pensionSum - healthDed - taxUncapped),
      },
    };
  }

  /** Serie continuada declarada: licencias anteriores (hasta la inicial) y posteriores. */
  private async series(l: { id: string; continuationOfId: string | null; days: number }) {
    const before: { id: string; leaveNumber: string; days: number }[] = [];
    let cur = l.continuationOfId;
    while (cur) {
      const p = await this.prisma.medicalLeave.findUnique({ where: { id: cur }, select: { id: true, leaveNumber: true, days: true, continuationOfId: true, annulledAt: true } });
      if (!p || p.annulledAt) break;
      before.unshift(p); cur = p.continuationOfId;
    }
    const after: { id: string; days: number }[] = [];
    let next = await this.prisma.medicalLeave.findFirst({ where: { continuationOfId: l.id, annulledAt: null }, select: { id: true, days: true } });
    while (next) { after.push(next); next = await this.prisma.medicalLeave.findFirst({ where: { continuationOfId: next.id, annulledAt: null }, select: { id: true, days: true } }); }
    return { root: before[0] ?? null, ids: [...before.map((b) => b.id), ...after.map((a) => a.id)], daysBefore: before.reduce((a, b) => a + b.days, 0), total: before.reduce((a, b) => a + b.days, 0) + l.days + after.reduce((a, b) => a + b.days, 0) };
  }

  /** Subsidios devengados por licencias anteriores con subsidio al trabajador, por mes. */
  private async previousSubsidies(employeeId: string, exceptIds: string[], from: Date, to: Date) {
    const prev = await this.prisma.medicalLeave.findMany({
      where: { employeeId, id: { notIn: exceptIds }, annulledAt: null, remunerationResponsible: 'SUBSIDIO', startDate: { lte: to }, endDate: { gte: from } },
      include: { valuations: { where: { status: 'VIGENTE' } }, economicEntries: { where: { component: 'PRINCIPAL' }, select: { id: true, type: true, amount: true, reversesId: true } } },
    });
    const byMonth = new Map<number, { amount: number; estimated: boolean; items: unknown[] }>();
    for (const l of prev) {
      const v = l.valuations[0];
      if (!v || !v.subsidizedDays) continue;
      const hasRecognition = recognitionActive(l.economicEntries);
      const recognized = l.economicEntries.filter((e) => ['RECONOCIMIENTO', 'AJUSTE', 'RECHAZO'].includes(e.type)).reduce((a, e) => a + (e.type === 'RECHAZO' ? -num(e.amount) : num(e.amount)), 0);
      const daily = (hasRecognition ? recognized : num(v.amount)) / v.subsidizedDays;
      const perMonth = new Map<number, number>();
      for (let d = v.carenciaDays; d < v.totalDays; d++) { const ym = ymOf(new Date(l.startDate.getTime() + d * MS)); perMonth.set(ym, (perMonth.get(ym) ?? 0) + 1); }
      for (const [ym, days] of perMonth) {
        const m = byMonth.get(ym) ?? { amount: 0, estimated: false, items: [] };
        m.amount += daily * days; m.estimated ||= !hasRecognition;
        m.items.push({ leaveNumber: l.leaveNumber, valuationVersion: v.version, days, amount: r2(daily * days), origin: hasRecognition ? 'RECONOCIDO' : 'PROYECTADO' });
        byMonth.set(ym, m);
      }
    }
    return byMonth;
  }

  private async parameter(code: string, on: Date) {
    return this.prisma.legalParameter.findFirst({
      where: { parameterCode: code, status: 'APPROVED', isExample: false, scopeKey: 'GLOBAL', effectiveFrom: { lte: on }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: on } }] },
      orderBy: { effectiveFrom: 'desc' }, select: { id: true, numericValue: true, effectiveFrom: true, sourceName: true },
    });
  }

  /** Obligación del empleador: legal por régimen con continuidad o pactada (política más específica vigente). */
  private async obligation(l: { legalEntityId: string; laborRegimeId: string | null; employeeId: string; startDate: Date; remunerationResponsible: string | null; payerType: string | null; payerName: string | null; laborRegime: { name: string } | null }, benefit: 'CARENCIA' | 'COMPLEMENTO_TOPE' | 'ANTICIPO_SUBSIDIO'): Promise<Obligation> {
    if (benefit !== 'ANTICIPO_SUBSIDIO' && l.remunerationResponsible === 'EMPLEADOR') return { kind: 'LEGAL', basis: `${l.laborRegime?.name ?? 'Régimen'}: el empleador mantiene la remuneración íntegra durante la licencia (continuidad remuneracional)` };
    const policies = await this.prisma.medicalLeaveEmployerPolicy.findMany({
      where: { legalEntityId: l.legalEntityId, benefit, effectiveFrom: { lte: l.startDate }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: l.startDate } }],
        AND: [{ OR: [{ employeeId: null }, { employeeId: l.employeeId }] }, { OR: [{ laborRegimeId: null }, { laborRegimeId: l.laborRegimeId }] }, { OR: [{ payerType: null }, { payerType: l.payerType }] },
          { OR: [{ payerName: null }, ...(l.payerName ? [{ payerName: { equals: l.payerName, mode: 'insensitive' as const } }] : [])] }] },
    });
    const rank = (p: (typeof policies)[number]) => (p.employeeId ? 8 : 0) + (p.payerName ? 4 : 0) + (p.payerType ? 2 : 0) + (p.laborRegimeId ? 1 : 0);
    const p = policies.sort((a, b) => rank(b) - rank(a))[0];
    if (p?.mode !== 'PAGA') return null;
    const coverage = benefit === 'COMPLEMENTO_TOPE' ? { base: (p.coverageBase === 'TOTAL' ? 'TOTAL' : 'TOPE') as 'TOPE' | 'TOTAL', pct: p.coveragePct === null ? 100 : num(p.coveragePct) } : undefined;
    return { kind: 'POLITICA', basis: `${p.basisType}: ${p.reference}${coverage && (coverage.base === 'TOTAL' || coverage.pct !== 100) ? ` (cubre ${coverage.pct} % de la ${coverage.base === 'TOTAL' ? 'brecha total' : 'diferencia por tope'})` : ''}`, ...(coverage ? { coverage } : {}) };
  }

  /** IPC oficial (índice INE aprobado): variación de los siete meses anteriores al mes precedente al inicio. */
  private async officialIpc(startYm: number) {
    try {
      const [end, base] = await Promise.all([this.legal.resolveNumber('IPC_INDICE_GENERAL', ymStart(ymAdd(startYm, -2))), this.legal.resolveNumber('IPC_INDICE_GENERAL', ymStart(ymAdd(startYm, -9)))]);
      const variationPct = (num(end.value) / num(base.value) - 1) * 100;
      return { variationPct: Math.round(variationPct * 10000) / 10000, official: true, source: `IPC INE ${ymLabel(ymAdd(startYm, -9))} → ${ymLabel(ymAdd(startYm, -2))}` };
    } catch { return null; }
  }

  /** Calcula y guarda una nueva versión de la valorización (la anterior queda reemplazada, no se borra). */
  async valuate(id: string, dto: ValuateDto, user: AuthenticatedUser) {
    const l = await this.leave(id, user);
    if (l.annulledAt) throw new BadRequestException('Una licencia anulada no se valoriza');
    const current = await this.prisma.medicalLeaveValuation.findFirst({ where: { leaveId: id, status: 'VIGENTE' } });
    if (current && !dto.reason?.trim()) throw new BadRequestException('Indique el motivo del recálculo (la versión anterior se conserva)');
    if ((dto.ipcVariationPct === undefined) !== (dto.ipcSource === undefined)) throw new BadRequestException('La variación del IPC requiere su fuente');
    const startYm = ymOf(l.startDate);
    const ser = await this.series(l);
    let series = null;
    if (ser.root) {
      const rv = await this.prisma.medicalLeaveValuation.findFirst({ where: { leaveId: ser.root.id, status: 'VIGENTE' } });
      if (!rv?.dailyBase) throw new BadRequestException(`Valorice primero la licencia inicial ${ser.root.leaveNumber} de la serie continuada`);
      // LM-7: la continuación conserva también las bases comparables de la brecha de la licencia inicial.
      const rd = rv.detail as { gap?: { habitualDaily?: number | null }; contributions?: { tope?: { dailyDifference?: number } } } | null;
      const rootGap = rd?.gap?.habitualDaily != null ? { habitualDaily: num(rd.gap.habitualDaily), capDaily: num(rd.contributions?.tope?.dailyDifference) } : null;
      series = { rootLeaveNumber: ser.root.leaveNumber, rootDaily: num(rv.dailyBase), rootMethod: rv.method, daysBefore: ser.daysBefore, seriesDays: ser.total, rootGap };
    }
    const [net, contracts] = await Promise.all([
      this.netByMonth(l.employeeId, l.legalEntityId, startYm),
      this.prisma.contract.findMany({ where: { employeeId: l.employeeId, legalEntityId: l.legalEntityId }, select: { startDate: true, endDate: true } }),
    ]);
    const subs = await this.previousSubsidies(l.employeeId, [id, ...ser.ids], ymStart(ymAdd(startYm, -LOOKBACK_MONTHS)), new Date(l.startDate.getTime() - MS));
    const months: MonthNet[] = [];
    for (let n = 1; n <= LOOKBACK_MONTHS; n++) {
      const ym = ymAdd(startYm, -n), p = net.get(ym), s = subs.get(ym);
      const active = contracts.some((c) => c.startDate <= ymEnd(ym) && (!c.endDate || c.endDate >= ymStart(ym)));
      const total = (p?.remuneration ?? 0) + (s?.amount ?? 0);
      const status = p ? (total > 0 ? 'DATA' : 'ZERO') : s?.amount ? 'DATA' : active ? 'MISSING' : 'OUT';
      months.push({ ym, status, remuneration: p?.remuneration ?? 0, netUncapped: p?.netUncapped ?? 0, subsidy: s?.amount ?? 0,
        uncertain: [...(p?.uncertain ?? []), ...(s?.estimated ? ['subsidio anterior aún no reconocido por la entidad (proyectado)'] : [])] });
    }
    const imm = await this.parameter('IMM_NO_REMUNERACIONAL', l.startDate);
    const prev = await this.prisma.medicalLeave.findFirst({ where: { employeeId: l.employeeId, id: { not: id }, annulledAt: null, endDate: new Date(l.startDate.getTime() - MS) }, select: { id: true } });
    const ipc = l.leaveTypeCode === 'TIPO_3' ? (await this.officialIpc(startYm)) ?? (dto.ipcVariationPct === undefined ? null : { variationPct: dto.ipcVariationPct, official: false, source: dto.ipcSource! }) : null;
    const [carOb, topeOb, advance] = await Promise.all([this.obligation(l, 'CARENCIA'), this.obligation(l, 'COMPLEMENTO_TOPE'), this.obligation(l, 'ANTICIPO_SUBSIDIO')]);
    const contractNet = await this.contractNet(l);
    const v = valuate({
      leaveTypeCode: l.leaveTypeCode, startYm, totalDays: l.days, remunerationResponsible: l.remunerationResponsible, months,
      contractSalary: l.contract ? num(l.contract.baseSalary) : null, minimumIncome: imm?.numericValue ? num(imm.numericValue) : null, ipc, series,
      contiguousUndeclared: !!prev && prev.id !== l.continuationOfId, seriesTotalDays: ser.total, dailyGross: l.contract ? num(l.contract.baseSalary) / 30 : null,
      carenciaObligation: carOb, topeObligation: topeOb, contractNet, advanceAgreement: advance,
    });
    if (ser.root && ser.total > 10) {
      const rv = await this.prisma.medicalLeaveValuation.findFirst({ where: { leaveId: ser.root.id, status: 'VIGENTE' }, select: { carenciaDays: true } });
      if (rv?.carenciaDays) v.warnings.push(`La serie supera 10 días: recalcule la licencia inicial ${ser.root.leaveNumber} (sin carencia).`);
    }
    const detail = {
      ...v,
      months: months.filter((m) => m.status !== 'OUT').map((m) => ({ period: ymLabel(m.ym), status: m.status, remuneration: r2(m.remuneration), netUncapped: r2(m.netUncapped), subsidy: r2(m.subsidy), payslips: net.get(m.ym)?.payslips ?? [], subsidies: subs.get(m.ym)?.items ?? [] })),
      contractNet: v.source === 'CONTRATO' ? contractNet?.detail ?? null : null,
      parameters: { IMM_NO_REMUNERACIONAL: imm ? { id: imm.id, value: num(imm.numericValue), effectiveFrom: dayOfDate(imm.effectiveFrom), source: imm.sourceName } : null, ipc },
      payer: { payerType: l.payerType, payerName: l.payerName, payerStatus: l.payerStatus, remunerationResponsible: l.remunerationResponsible },
    };
    // LM-6: solo se genera una versión nueva si cambian los resultados (la vigente se conserva tal cual).
    if (current) {
      const n = (x: unknown) => (x === null || x === undefined ? null : Math.round(Number(x) * 10000) / 10000);
      const curDet = current.detail as { reimbursementRight?: { kind?: string } | null; contributions?: { carencia?: { potential?: number; referential?: number }; other?: { projected?: number } }; gap?: { totalGap?: number | null; covered?: number; maintainedBySalary?: number } } | null;
      const same = current.method === v.method && current.source === v.source && current.completeness === v.completeness
        && n(current.monthlyBase) === n(v.monthlyBase) && n(current.dailyBase) === n(v.dailyApplied) && current.totalDays === v.totalDays && current.carenciaDays === v.carenciaDays
        && current.subsidizedDays === v.subsidizedDays && n(current.amount) === n(v.amount) && n(current.recoverableAmount) === n(v.recoverableAmount) && n(current.employerContinuityCost) === n(v.employerContinuityCost)
        && n(current.carenciaContribution) === n(v.contributions.carencia.projected) && n(current.topeContribution) === n(v.contributions.tope.projected) && n(current.topeDifference) === n(v.contributions.tope.potential)
        && (curDet?.reimbursementRight?.kind ?? null) === (v.reimbursementRight?.kind ?? null)
        && n(curDet?.contributions?.carencia?.referential ?? curDet?.contributions?.carencia?.potential ?? 0) === n(v.contributions.carencia.referential)
        // LM-7: la brecha y su cobertura son resultados (una versión sin brecha determinada cambia al determinarla).
        && curDet?.gap !== undefined && n(curDet.gap.totalGap) === n(v.gap.totalGap) && n(curDet.gap.covered) === n(v.gap.covered) && n(curDet.gap.maintainedBySalary) === n(v.gap.maintainedBySalary)
        && n(curDet.contributions?.other?.projected ?? 0) === n(v.contributions.other.projected);
      if (same) {
        await this.leaves.audit(this.prisma, id, 'VALUATION_UNCHANGED', user, { version: current.version, ruleset: VALUATION_RULESET, reason: dto.reason?.trim() || null });
        return { ...current, unchanged: true };
      }
    }
    return this.prisma.$transaction(async (tx) => {
      if (current) await tx.medicalLeaveValuation.update({ where: { id: current.id }, data: { status: 'REEMPLAZADA' } });
      const created = await tx.medicalLeaveValuation.create({
        data: {
          leaveId: id, version: (current?.version ?? 0) + 1, ruleset: VALUATION_RULESET, method: v.method, source: v.source, completeness: v.completeness,
          monthlyBase: v.monthlyBase, dailyBase: v.dailyApplied, totalDays: v.totalDays, carenciaDays: v.carenciaDays, subsidizedDays: v.subsidizedDays,
          amount: v.amount, recoverableAmount: v.recoverableAmount, employerContinuityCost: v.employerContinuityCost,
          carenciaContribution: v.contributions.carencia.projected, topeContribution: v.contributions.tope.projected, topeDifference: v.contributions.tope.potential,
          detail: detail as unknown as Prisma.InputJsonValue, reason: dto.reason?.trim() || null, createdBy: user?.email ?? null,
        },
      });
      await this.leaves.audit(tx, id, 'VALUATION', user, { version: created.version, method: v.method, source: v.source, amount: v.amount, carencia: v.contributions.carencia.projected, tope: v.contributions.tope.projected, reason: created.reason });
      await this.leaves.emitPayroll(tx, l, 'UPDATE');
      await this.syncStatus(tx, id);
      return created;
    });
  }

  /** LM-5: aportes pagados en liquidaciones definitivas vigentes (Nómina), como movimientos sintéticos. */
  async payrollContributions(leaveIds: string[]) {
    const rows = leaveIds.length ? await this.prisma.payrollResultDetail.findMany({
      where: { sourceRecordId: { in: leaveIds }, conceptCode: { in: [...Object.keys(PAYROLL_CONTRIBUTION), PAYROLL_ADVANCE] }, payrollResult: { isCurrent: true } },
      select: { sourceRecordId: true, conceptCode: true, amount: true, payrollResultId: true, payrollResult: { select: { status: true } } },
    }) : [];
    const out = new Map<string, Entry[]>();
    for (const r of rows) {
      // LM-6: liquidación calculada vigente = devengado; definitiva (cierre) = pagado.
      const final = r.payrollResult.status === 'FINAL';
      if (r.conceptCode === PAYROLL_ADVANCE && !final) continue;
      const e: Entry = r.conceptCode === PAYROLL_ADVANCE ? { type: 'ANTICIPO_NOMINA', amount: r.amount, payrollResultId: r.payrollResultId, payroll: true, conceptCode: r.conceptCode }
        : { type: final ? 'COSTO_EMPLEADOR' : 'DEVENGO_NOMINA', category: PAYROLL_CONTRIBUTION[r.conceptCode], amount: r.amount, payrollResultId: r.payrollResultId, payroll: true, conceptCode: r.conceptCode };
      out.set(r.sourceRecordId!, [...(out.get(r.sourceRecordId!) ?? []), e]);
    }
    return out;
  }

  // ── Control económico ──────────────────────────────────────────────────
  balances(l: { remunerationResponsible: string | null }, v: { amount: Prisma.Decimal; recoverableAmount: Prisma.Decimal | null; carenciaContribution: Prisma.Decimal; topeContribution: Prisma.Decimal; topeDifference: Prisma.Decimal; detail?: unknown } | null, allEntries: Entry[]) {
    // LM-8: las reglas de recuperación se aplican al componente principal; cotizaciones, reajustes e
    // intereses se concilian por separado (componentBalances), sin mezclarse con el subsidio.
    const entries = allEntries.filter(isPrincipal);
    const sum = (pred: (e: Entry) => boolean) => entries.filter(pred).reduce((a, e) => a + num(e.amount), 0);
    const recognitions = sum((e) => e.type === 'RECONOCIMIENTO');
    const recognized = recognitions + sum((e) => e.type === 'AJUSTE') - sum((e) => e.type === 'RECHAZO');
    const hasRecognition = recognitionActive(entries);
    const right = rightOf(l, v ?? null);
    const recoverable = !!right;
    const projectedRecoverable = recoverable ? num(v?.recoverableAmount) : 0;
    const recovered = sum((e) => RECOVERY.has(e.type));
    const target = recoverable ? (hasRecognition ? recognized : projectedRecoverable) : 0;
    const paid = (cat: string) => r2(sum((e) => e.type === 'COSTO_EMPLEADOR' && e.category === cat));
    // LM-6: devengado = pagado (cierre o comprobante) + calculado en Nómina aún no cerrado.
    const accruedRaw = (cat: string) => r2(paid(cat) + sum((e) => e.type === 'DEVENGO_NOMINA' && e.category === cat));
    // LM-7: el complemento de Nómina es un solo concepto; con cobertura de la brecha total se imputa a
    // "otras diferencias" en la proporción cubierta (sin duplicar el importe).
    const vg = (v?.detail as { gap?: { coveredCap?: number; coveredOther?: number } } | undefined)?.gap;
    const otherShare = vg && num(vg.coveredCap) + num(vg.coveredOther) > 0 ? num(vg.coveredOther) / (num(vg.coveredCap) + num(vg.coveredOther)) : 0;
    const payrollComp = (types: string[]) => sum((e) => !!e.payroll && types.includes(e.type) && e.category === 'DIFERENCIA_TOPE');
    const shift = (types: string[]) => r2(payrollComp(types) * otherShare);
    const paidOf = (cat: string) => cat === 'DIFERENCIA_TOPE' ? r2(paid(cat) - shift(['COSTO_EMPLEADOR'])) : cat === 'OTRO' ? r2(paid(cat) + shift(['COSTO_EMPLEADOR'])) : paid(cat);
    const accrued = (cat: string) => cat === 'DIFERENCIA_TOPE' ? r2(accruedRaw(cat) - shift(['COSTO_EMPLEADOR', 'DEVENGO_NOMINA'])) : cat === 'OTRO' ? r2(accruedRaw(cat) + shift(['COSTO_EMPLEADOR', 'DEVENGO_NOMINA'])) : accruedRaw(cat);
    const carDet = (v?.detail as { contributions?: { carencia?: { potential?: number; referential?: number } } } | undefined)?.contributions?.carencia;
    const otherDet = (v?.detail as { contributions?: { other?: { potential?: number; projected?: number } } } | undefined)?.contributions?.other;
    const referentialCarencia = num(carDet?.referential ?? carDet?.potential);
    // Por naturaleza: valor referencial (informativo), potencial condicionado a obligación (projected), devengado y pagado.
    const c = {
      carencia: { referential: referentialCarencia, potential: referentialCarencia, conditional: num(v?.carenciaContribution), projected: num(v?.carenciaContribution), accrued: accrued('CARENCIA'), paid: paid('CARENCIA') },
      tope: { referential: num(v?.topeDifference), potential: num(v?.topeDifference), conditional: num(v?.topeContribution), projected: num(v?.topeContribution), accrued: accrued('DIFERENCIA_TOPE'), paid: paidOf('DIFERENCIA_TOPE') },
      other: { referential: num(otherDet?.potential), potential: num(otherDet?.potential), conditional: num(otherDet?.projected), projected: num(otherDet?.projected), accrued: accrued('OTRO'), paid: paidOf('OTRO') },
    };
    // LM-7: saldo pendiente de pago = obligación (condicionado) − pagado, por naturaleza.
    const pendingPay = (x: { projected: number; paid: number }) => r2(Math.max(0, x.projected - x.paid));
    // Total sin duplicar, por naturaleza: lo pagado; si no, lo devengado; si aún no se devenga, lo condicionado a la obligación.
    const effective = (x: { projected: number; accrued: number; paid: number }) => (x.paid > 0 ? x.paid : x.accrued > 0 ? x.accrued : x.projected);
    return {
      projected: v ? num(v.amount) : null, projectedRecoverable: r2(projectedRecoverable), recognized: hasRecognition ? r2(recognized) : null, recovered: r2(recovered), recoverable,
      // LM-5A: sin derecho a reembolso el subsidio es solo referencial (lo paga la entidad al trabajador).
      reimbursementRight: right ? { kind: right.kind ?? null, basis: right.basis ?? null } : null, referentialSubsidy: v && !recoverable ? r2(num(v.amount)) : 0,
      rejected: r2(sum((e) => e.type === 'RECHAZO')), recoveries: entries.filter((e) => e.type === 'RECUPERACION' && !e.reversesId && !entries.some((x) => x.reversesId && x.reversesId === e.id)).length,
      advancedByPayroll: r2(sum((e) => e.type === 'ANTICIPO_NOMINA')),
      pending: recoverable ? r2(Math.max(0, target - recovered)) : 0, difference: hasRecognition && v ? r2(recognized - num(v.amount)) : null, target: r2(target),
      // LM-8: lo recibido sobre lo reconocido vigente (p. ej. rechazo posterior al reembolso) se restituye.
      refundPending: r2(Math.max(0, recovered - target)), components: componentBalances(allEntries), otherShare,
      gap: (v?.detail as { gap?: unknown } | undefined)?.gap ?? null,
      contributions: { ...c, pendingPayment: { carencia: pendingPay(c.carencia), tope: pendingPay(c.tope), other: pendingPay(c.other), total: r2(pendingPay(c.carencia) + pendingPay(c.tope) + pendingPay(c.other)) },
        totalProjected: r2(c.carencia.projected + c.tope.projected + c.other.projected), totalAccrued: r2(c.carencia.accrued + c.tope.accrued + c.other.accrued), totalPaid: r2(c.carencia.paid + c.tope.paid + c.other.paid), total: r2(effective(c.carencia) + effective(c.tope) + effective(c.other)) },
    };
  }

  /** Estado financiero derivado (nunca declara pérdida/incobrable automáticamente). */
  async syncStatus(tx: Prisma.TransactionClient, id: string, user?: AuthenticatedUser | null, reason?: string) {
    const l = await tx.medicalLeave.findUniqueOrThrow({ where: { id }, include: { valuations: { where: { status: 'VIGENTE' } }, economicEntries: true, differences: { where: { status: 'EN_REVISION' }, select: { id: true } } } });
    if (['INCOBRABLE', 'OBSERVADA', 'CERRADA'].includes(l.financialStatus)) return;
    const b = this.balances(l, l.valuations[0] ?? null, l.economicEntries);
    const fullyRejected = b.recognized !== null && b.recognized <= 0 && l.economicEntries.some((e) => e.type === 'RECHAZO' && isPrincipal(e));
    const comps = Object.values(b.components);
    const refund = b.refundPending > 0 || comps.some((c) => c.excess > 0);
    const recoveredAll = b.recovered + comps.reduce((a, c) => a + c.recovered, 0), pendingAll = b.pending + comps.reduce((a, c) => a + c.pending, 0);
    // LM-8: devolución y diferencia en revisión prevalecen; el estado económico es independiente del administrativo.
    const status = !l.valuations[0] ? 'PENDIENTE_VALORIZACION'
      : refund ? 'DEVOLUCION_PENDIENTE'
        : l.differences.length ? 'DIFERENCIA_EN_REVISION'
          : fullyRejected ? 'SIN_DERECHO'
            : !b.recoverable ? (l.remunerationResponsible === 'SUBSIDIO' && b.recognized !== null ? 'PAGADA_TRABAJADOR' : 'PROYECTADA')
              : recoveredAll <= 0 ? (b.recognized !== null ? 'PENDIENTE_COBRO' : 'PROYECTADA')
                : pendingAll > 0 ? 'PARCIALMENTE_RECUPERADA' : 'TOTALMENTE_RECUPERADA';
    if (status !== l.financialStatus) {
      await tx.medicalLeave.update({ where: { id }, data: { financialStatus: status } });
      await this.leaves.audit(tx, id, 'FINANCIAL_STATUS', user ?? null, { from: l.financialStatus, to: status, reason: reason ?? 'Derivado de los movimientos económicos' });
    }
  }

  /** Liquidaciones definitivas de los meses de la licencia: indicio de días remunerados por Nómina. */
  private async payrollEvidence(l: { employeeId: string; legalEntityId: string; startDate: Date; endDate: Date; contract: { baseSalary: Prisma.Decimal } | null }, entries: { payrollResultId: string | null; category: string | null; reversesId: string | null; id: string }[]) {
    const yms = new Set<number>(); for (let t = l.startDate.getTime(); t <= l.endDate.getTime(); t += MS) yms.add(ymOf(new Date(t)));
    const results = await this.prisma.payrollResult.findMany({
      where: { employeeId: l.employeeId, isCurrent: true, status: 'FINAL', contract: { legalEntityId: l.legalEntityId }, OR: [...yms].map((ym) => ({ payrollPeriod: { year: Math.floor(ym / 100), month: ym % 100 } })) },
      select: { id: true, payrollPeriod: { select: { year: true, month: true } }, details: { where: { conceptCode: 'SUELDO_BASE' }, select: { amount: true } } },
    });
    const reversed = new Set(entries.map((e) => e.reversesId).filter(Boolean));
    return results.map((r) => {
      const sueldo = r.details.reduce((a, d) => a + num(d.amount), 0), monthly = l.contract ? num(l.contract.baseSalary) : null;
      return { resultId: r.id, period: ymLabel(r.payrollPeriod.year * 100 + r.payrollPeriod.month), sueldoBase: sueldo, sueldoPactado: monthly, fullMonthPaid: monthly !== null && sueldo >= monthly - 1,
        registered: entries.filter((e) => e.payrollResultId === r.id && !e.reversesId && !reversed.has(e.id)).map((e) => e.category) };
    });
  }

  async economics(id: string, user: AuthenticatedUser) {
    const l = await this.leave(id, user);
    const [valuations, entries] = await Promise.all([
      this.prisma.medicalLeaveValuation.findMany({ where: { leaveId: id }, orderBy: { version: 'desc' } }),
      this.prisma.medicalLeaveEconomicEntry.findMany({ where: { leaveId: id }, orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }], include: { document: { select: { originalName: true, documentType: true } } } }),
    ]);
    const current = valuations.find((v) => v.status === 'VIGENTE') ?? null;
    const fromPayroll = (await this.payrollContributions([id])).get(id) ?? [];
    return { financialStatus: l.financialStatus, remunerationResponsible: l.remunerationResponsible, balances: this.balances(l, current, [...entries, ...fromPayroll]), payroll: await this.payrollEvidence(l, entries),
      payrollContributions: fromPayroll.map((e) => ({ category: e.category, amount: Number(e.amount), payrollResultId: e.payrollResultId })), valuations, entries };
  }

  async addEntry(id: string, dto: EconomicEntryDto, user: AuthenticatedUser) {
    const l = await this.leave(id, user);
    if (l.annulledAt) throw new BadRequestException('Una licencia anulada no registra movimientos');
    if (l.financialStatus === 'CERRADA') throw new BadRequestException('El caso económico está cerrado: reábralo con autorización para registrar movimientos');
    const current = await this.prisma.medicalLeaveValuation.findFirst({ where: { leaveId: id, status: 'VIGENTE' } });
    if (!current) throw new BadRequestException('Valorice la licencia antes de registrar movimientos económicos');
    const t = (s?: string) => s?.trim() || null;
    if (!['AJUSTE', 'REGULARIZACION'].includes(dto.type) && dto.amount <= 0) throw new BadRequestException('El importe debe ser positivo');
    if (dto.amount === 0) throw new BadRequestException('El importe no puede ser cero');
    if (['AJUSTE', 'REGULARIZACION', 'RECHAZO'].includes(dto.type) && !t(dto.notes)) throw new BadRequestException('Indique el motivo en las notas');
    if (RECOVERY.has(dto.type) && !rightOf(l, current)) throw new BadRequestException('Sin derecho a reembolso (continuidad remuneracional del régimen o convenio de anticipo): el subsidio lo percibe el trabajador y su pago no constituye recuperación del empleador');
    if (dto.type === 'RECUPERACION' && (!t(dto.institutionName) || !t(dto.reference) || !dto.documentId)) throw new BadRequestException('Una recuperación requiere institución, referencia y comprobante');
    const component = dto.component ?? 'PRINCIPAL';
    if (component !== 'PRINCIPAL' && dto.type === 'COSTO_EMPLEADOR') throw new BadRequestException('Los aportes empresariales no tienen componentes: use el componente PRINCIPAL');
    if (dto.contributionTypeCode) {
      if (dto.type !== 'COSTO_EMPLEADOR') throw new BadRequestException('El tipo de aporte solo se indica en aportes empresariales (COSTO_EMPLEADOR)');
      const day = dayOfDate(l.startDate);
      const v = await this.prisma.medicalLeaveContributionTypeVersion.findFirst({ where: { typeCode: dto.contributionTypeCode, status: { not: 'INACTIVA' }, effectiveFrom: { lte: l.startDate }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: l.startDate } }], type: { isActive: true } } });
      if (!v) throw new BadRequestException(`El tipo de aporte ${dto.contributionTypeCode} no existe, está inactivo o no rige al ${day}`);
      if (v.economicCategory !== dto.category) throw new BadRequestException(`El tipo ${dto.contributionTypeCode} es de naturaleza ${v.economicCategory}, no ${dto.category}`);
    }
    if (dto.documentId) {
      const doc = await this.prisma.medicalLeaveDocument.findUnique({ where: { id: dto.documentId }, select: { leaveId: true, status: true } });
      if (!doc || doc.leaveId !== id || doc.status !== 'ACTIVE') throw new BadRequestException('El comprobante debe ser un documento vigente de esta licencia');
    }
    const entries = await this.prisma.medicalLeaveEconomicEntry.findMany({ where: { leaveId: id } });
    if (dto.type === 'COSTO_EMPLEADOR') {
      if (!dto.category || !(CONTRIBUTION_CATEGORIES as readonly string[]).includes(dto.category)) throw new BadRequestException('Clasifique el aporte: CARENCIA, DIFERENCIA_TOPE u OTRO');
      if (!dto.payrollResultId && !dto.documentId) throw new BadRequestException('Un aporte efectivo requiere respaldo: la liquidación de Nómina que lo pagó o un comprobante');
      if (dto.payrollResultId) {
        const pr = await this.prisma.payrollResult.findUnique({ where: { id: dto.payrollResultId }, select: { employeeId: true, isCurrent: true, status: true, payrollPeriod: { select: { year: true, month: true } }, contract: { select: { legalEntityId: true } } } });
        const ym = pr ? pr.payrollPeriod.year * 100 + pr.payrollPeriod.month : 0;
        if (!pr || pr.employeeId !== l.employeeId || pr.contract.legalEntityId !== l.legalEntityId || !pr.isCurrent || pr.status !== 'FINAL' || ym < ymOf(l.startDate) || ym > ymOf(l.endDate)) {
          throw new BadRequestException('La liquidación debe ser definitiva y vigente, del colaborador y de un mes de la licencia');
        }
        const reversed = new Set(entries.map((e) => e.reversesId).filter(Boolean));
        const inPayroll = ((await this.payrollContributions([id])).get(id) ?? []).some((e) => e.category === dto.category && e.payrollResultId === dto.payrollResultId);
        if (inPayroll) throw new ConflictException('Ese aporte ya fue pagado e incorporado por Nómina en esa liquidación (se contabiliza automáticamente)');
        if (entries.some((e) => e.type === 'COSTO_EMPLEADOR' && e.category === dto.category && e.payrollResultId === dto.payrollResultId && !e.reversesId && !reversed.has(e.id))) {
          throw new ConflictException('Ese pago de Nómina ya está registrado como aporte de la misma naturaleza en esta licencia');
        }
      }
      const det = current.detail as { contributions?: { carencia?: { potential?: number; obligation?: Obligation }; tope?: { potential?: number; obligation?: Obligation } } };
      const b = this.balances(l, current, [...entries, ...((await this.payrollContributions([id])).get(id) ?? [])]);
      const cap = dto.category === 'CARENCIA' ? det.contributions?.carencia?.potential : dto.category === 'DIFERENCIA_TOPE' ? det.contributions?.tope?.potential : undefined;
      const already = dto.category === 'CARENCIA' ? b.contributions.carencia.paid : dto.category === 'DIFERENCIA_TOPE' ? b.contributions.tope.paid : 0;
      if (cap !== undefined && already + dto.amount > cap + 0.5) throw new ConflictException(`El aporte (${already + dto.amount}) excede el valor determinado para esta naturaleza (${cap}): revise la valorización o registre como otro complemento con su fundamento`);
      const ob = dto.category === 'CARENCIA' ? det.contributions?.carencia?.obligation : dto.category === 'DIFERENCIA_TOPE' ? det.contributions?.tope?.obligation : null;
      if (!ob && !t(dto.basis)) throw new BadRequestException('No hay obligación legal ni pactada registrada: indique el fundamento del pago (contrato, convenio, política o liberalidad)');
    }
    return this.prisma.$transaction(async (tx) => {
      // LM-8: la fila de la licencia serializa movimientos concurrentes (el saldo no se aplica dos veces).
      const locked = await this.lockLeaves(tx, [id]);
      const b = this.balances(l, current, [...locked.get(id)!, { type: dto.type, amount: dto.amount, component }]);
      const err = this.recoveryExcess(b, dto.type, component);
      if (err) throw new ConflictException(`${err}: registre primero el reconocimiento o un ajuste, o la diferencia para su revisión`);
      if (b.recovered < -0.005) throw new ConflictException('El monto recuperado no puede quedar negativo');
      const e = await tx.medicalLeaveEconomicEntry.create({
        data: { leaveId: id, type: dto.type, entryDate: dto.entryDate, amount: dto.amount, institutionName: t(dto.institutionName), reference: t(dto.reference), documentId: dto.documentId ?? null,
          category: dto.type === 'COSTO_EMPLEADOR' ? dto.category ?? null : null, basis: t(dto.basis), payrollReference: t(dto.payrollReference), payrollResultId: dto.type === 'COSTO_EMPLEADOR' ? dto.payrollResultId ?? null : null,
          component, contributionTypeCode: dto.type === 'COSTO_EMPLEADOR' ? dto.contributionTypeCode ?? null : null, notes: t(dto.notes), createdBy: user?.email ?? null },
      });
      await this.leaves.audit(tx, id, 'ECONOMIC_ENTRY', user, { type: e.type, component, category: e.category, contributionTypeCode: e.contributionTypeCode, amount: num(e.amount), entryDate: dayOfDate(e.entryDate), reference: e.reference, payrollResultId: e.payrollResultId });
      await this.syncStatus(tx, id, user);
      return e;
    });
  }

  /** Bloquea las licencias (orden por id: sin interbloqueos) y devuelve sus movimientos ya serializados. */
  async lockLeaves(tx: Prisma.TransactionClient, ids: string[]) {
    const sorted = [...new Set(ids)].sort();
    await tx.$queryRaw`SELECT id FROM "MedicalLeave" WHERE id = ANY(${sorted}::text[]) ORDER BY id FOR UPDATE`;
    const rows = await tx.medicalLeaveEconomicEntry.findMany({ where: { leaveId: { in: sorted } } });
    return new Map(sorted.map((i) => [i, rows.filter((r) => r.leaveId === i)]));
  }

  /** Recuperación sobre lo reconocido: principal contra el monto a recuperar; otro componente contra su propio reconocimiento. */
  private recoveryExcess(b: ReturnType<MedicalLeaveEconomicsService['balances']>, type: string, component: string) {
    if (!RECOVERY.has(type)) return null;
    if (component === 'PRINCIPAL') return b.recovered > b.target + 0.005 ? `La recuperación (${b.recovered}) excede el monto a recuperar (${b.target})` : null;
    const c = b.components[component];
    if (c && c.recovered < -0.005) return `Lo recuperado por ${component} no puede quedar negativo`;
    return c && c.excess > 0.005 ? `La recuperación de ${component} (${c.recovered}) excede lo reconocido para ese componente (${c.recognized})` : null;
  }

  /**
   * LM-5B: asignación de un reintegro institucional a una licencia (movimiento RECUPERACION ligado a la
   * cabecera), con las mismas reglas que una recuperación: derecho a reembolso, valorización vigente y
   * sin exceder lo reconocido (o proyectado). Se ejecuta dentro de la transacción de la cabecera.
   */
  async allocateRecovery(tx: Prisma.TransactionClient, leaveId: string, header: { id: string; legalEntityId: string; institutionType: string; institutionName: string; receiptDate: Date; reference: string }, amount: number, user: AuthenticatedUser,
    opts: { component?: string; informedAmount?: number | null; notes?: string | null } = {}) {
    // LM-8: bloqueo de la licencia antes de leer su saldo (dos conciliaciones simultáneas no aplican dos veces el mismo saldo).
    await this.lockLeaves(tx, [leaveId]);
    const component = opts.component ?? 'PRINCIPAL';
    const l = await tx.medicalLeave.findUnique({ where: { id: leaveId }, include: { valuations: { where: { status: 'VIGENTE' } }, economicEntries: true } });
    if (!l) throw new NotFoundException(`Licencia ${leaveId} no encontrada`);
    await this.leaves.assertScope(user, l.legalEntityId);
    const tag = `Licencia ${l.leaveNumber}`;
    if (l.annulledAt) throw new BadRequestException(`${tag}: anulada`);
    if (l.legalEntityId !== header.legalEntityId) throw new BadRequestException(`${tag}: pertenece a otra empresa que el reintegro`);
    if (l.payerType && l.payerType !== header.institutionType) throw new BadRequestException(`${tag}: su entidad pagadora (${l.payerType}) no es la del reintegro (${header.institutionType})`);
    if (!(amount > 0)) throw new BadRequestException(`${tag}: el monto asignado debe ser positivo`);
    const current = l.valuations[0];
    if (!current) throw new BadRequestException(`${tag}: valorice la licencia antes de asignarle un reintegro`);
    if (!rightOf(l, current)) throw new BadRequestException(`${tag}: sin derecho a reembolso (continuidad remuneracional o convenio de anticipo): no admite recuperaciones`);
    if (l.financialStatus === 'CERRADA') throw new BadRequestException(`${tag}: el caso económico está cerrado (reábralo con autorización)`);
    const b = this.balances(l, current, [...l.economicEntries, { type: 'RECUPERACION', amount, component }]);
    const err = this.recoveryExcess(b, 'RECUPERACION', component);
    if (err) throw new ConflictException(`${tag}: ${err}; registre la diferencia para su revisión`);
    const e = await tx.medicalLeaveEconomicEntry.create({
      data: { leaveId, type: 'RECUPERACION', entryDate: header.receiptDate, amount, institutionName: header.institutionName, reference: header.reference, reimbursementId: header.id, component, informedAmount: opts.informedAmount ?? null,
        notes: opts.notes?.trim() || 'Asignación de reintegro institucional', createdBy: user?.email ?? null },
    });
    await this.leaves.audit(tx, leaveId, 'ECONOMIC_ENTRY', user, { type: e.type, component, amount, informedAmount: opts.informedAmount ?? null, entryDate: dayOfDate(e.entryDate), reference: e.reference, reimbursementId: header.id });
    await this.syncStatus(tx, leaveId, user);
    return e;
  }

  /**
   * LM-5B: cuenta corriente de la licencia: movimientos en orden cronológico con el saldo por
   * cobrar después de cada uno (derivado con las mismas reglas de saldos; sin totales guardados).
   */
  async account(id: string, user: AuthenticatedUser) {
    const l = await this.leave(id, user);
    const [current, entries] = await Promise.all([
      this.prisma.medicalLeaveValuation.findFirst({ where: { leaveId: id, status: 'VIGENTE' } }),
      this.prisma.medicalLeaveEconomicEntry.findMany({ where: { leaveId: id }, orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }], include: { reimbursement: { select: { id: true, reference: true, receiptDate: true } } } }),
    ]);
    const payroll = (await this.payrollContributions([id])).get(id) ?? [];
    const seen: Entry[] = [...payroll];
    const start = this.balances(l, current, seen);
    const movements = entries.map((e) => {
      seen.push(e);
      const b = this.balances(l, current, seen);
      return { id: e.id, date: dayOfDate(e.entryDate), type: e.type, amount: num(e.amount), category: e.category, institutionName: e.institutionName, reference: e.reference, reversesId: e.reversesId,
        reimbursement: e.reimbursement ? { id: e.reimbursement.id, reference: e.reimbursement.reference, receiptDate: dayOfDate(e.reimbursement.receiptDate) } : null,
        recognized: b.recognized, recovered: b.recovered, target: b.target, balance: b.pending };
    });
    const end = this.balances(l, current, seen);
    return { leaveId: id, leaveNumber: l.leaveNumber, financialStatus: l.financialStatus, reimbursementRight: end.reimbursementRight,
      opening: { projected: start.projected, projectedRecoverable: start.projectedRecoverable, balance: start.pending, advancedByPayroll: start.advancedByPayroll },
      movements, closing: { recognized: end.recognized, recovered: end.recovered, rejected: end.rejected, target: end.target, balance: end.pending, recoveries: end.recoveries } };
  }

  /** Reverso de un movimiento (no se modifica ni elimina el original). */
  async reverse(id: string, entryId: string, reason: string, user: AuthenticatedUser, approval?: string) {
    await this.leave(id, user);
    const e = await this.prisma.medicalLeaveEconomicEntry.findUnique({ where: { id: entryId }, include: { reversedBy: { select: { id: true } }, payrollResult: { select: { status: true, payrollPeriod: { select: { year: true, month: true } } } }, reimbursement: { select: { closedAt: true } } } });
    if (!e || e.leaveId !== id) throw new NotFoundException('Movimiento no encontrado');
    if (e.reversesId) throw new BadRequestException('Un reverso no se revierte: registre un nuevo movimiento');
    if (e.reversedBy) throw new BadRequestException('El movimiento ya fue revertido');
    if (e.reimbursement?.closedAt) throw new ConflictException('La conciliación del reintegro está cerrada: reábrala con autorización antes de revertir la asignación');
    // LM-8: un aporte respaldado por una liquidación definitiva (período de Nómina cerrado) no se corrige
    // libremente: requiere autorización expresa; la liquidación no se modifica (se corrige por proceso de corrección).
    if (e.payrollResult?.status === 'FINAL') {
      const period = `${e.payrollResult.payrollPeriod.year}-${String(e.payrollResult.payrollPeriod.month).padStart(2, '0')}`;
      if (!approval?.trim()) throw new ConflictException(`El aporte está respaldado por la liquidación definitiva del período cerrado ${period}: la corrección requiere autorización (approval) y no modifica la liquidación`);
      if (!canDo(user, APPROVE)) throw new ForbiddenException('La corrección sobre un período de Nómina cerrado requiere el permiso de aprobación de ajustes');
    }
    return this.prisma.$transaction(async (tx) => {
      await this.lockLeaves(tx, [id]);
      const r = await tx.medicalLeaveEconomicEntry.create({
        data: { leaveId: id, type: e.type, entryDate: new Date(`${dayOfDate(new Date())}T00:00:00Z`), amount: -num(e.amount), institutionName: e.institutionName, reference: e.reference, category: e.category,
          component: e.component, contributionTypeCode: e.contributionTypeCode,
          notes: `Reverso: ${reason.trim()}`, reversesId: e.id, reimbursementId: e.reimbursementId, createdBy: user?.email ?? null },
      });
      await this.leaves.audit(tx, id, 'ECONOMIC_REVERSE', user, { reverses: e.id, type: e.type, component: e.component, amount: -num(e.amount), reason: reason.trim(), reimbursementId: e.reimbursementId, ...(approval?.trim() ? { approval: approval.trim(), closedPayrollResultId: e.payrollResultId } : {}) });
      if (e.reimbursementId) await tx.institutionalReimbursementEvent.create({ data: { reimbursementId: e.reimbursementId, action: 'REVERSO_ASIGNACION', detail: { entryId: e.id, leaveId: id, amount: -num(e.amount), reason: reason.trim() }, performedBy: user?.email ?? null } });
      await this.syncStatus(tx, id, user, `Reverso: ${reason.trim()}`);
      return r;
    });
  }

  // ── Reportes de gestión ────────────────────────────────────────────────
  /** Acumulados por empresa, colaborador, período, régimen, pagador, tipo o naturaleza económica. */
  async report(q: EconomicReportQuery, user: AuthenticatedUser) {
    const scope = await this.leaves.scope(user);
    const leaves = await this.prisma.medicalLeave.findMany({
      where: { annulledAt: null, ...(scope ? { legalEntityId: { in: scope } } : {}), ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}),
        ...(q.from ? { startDate: { gte: new Date(`${q.from}T00:00:00Z`) } } : {}), ...(q.to ? { endDate: { lte: new Date(`${q.to}T00:00:00Z`) } } : {}),
        ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.laborRegimeId ? { laborRegimeId: q.laborRegimeId } : {}), ...(q.payerType ? { payerType: q.payerType } : {}),
        ...(q.financialStatus ? { financialStatus: q.financialStatus } : {}) },
      include: { valuations: { where: { status: 'VIGENTE' } }, economicEntries: true, employee: { select: { rut: true, firstName: true, lastName: true } }, legalEntity: { select: { name: true } }, laborRegime: { select: { name: true } }, leaveType: { select: { name: true } } },
    });
    const groupBy = q.groupBy ?? 'legalEntity';
    const fromPayroll = await this.payrollContributions(leaves.map((l) => l.id));
    const key = (l: (typeof leaves)[number]): [string, string] => {
      switch (groupBy) {
        case 'employee': return [l.employeeId, `${l.employee.rut ?? ''} · ${l.employee.firstName} ${l.employee.lastName}`];
        case 'period': { const p = ymLabel(ymOf(l.startDate)); return [p, p]; }
        case 'regime': return [l.laborRegimeId ?? '-', l.laborRegime?.name ?? 'Sin régimen'];
        case 'payer': return [l.payerType ?? '-', l.payerName ?? l.payerType ?? 'Sin determinar'];
        case 'leaveType': return [l.leaveTypeCode, l.leaveType.name];
        default: return [l.legalEntityId, l.legalEntity.name];
      }
    };
    const zero = () => ({ leaves: 0, valued: 0, withRight: 0, projectedRecoverable: 0, referentialSubsidy: 0, recognized: 0, recovered: 0, recoveries: 0, rejected: 0, pending: 0, advancedByPayroll: 0,
      carenciaPotential: 0, carenciaProjected: 0, carenciaAccrued: 0, carenciaPaid: 0, topeProjected: 0, topeAccrued: 0, topePaid: 0, topePotential: 0, otherAccrued: 0, otherPaid: 0, otherProjected: 0, otherPotential: 0, totalContribution: 0,
      pendingCarencia: 0, pendingTope: 0, pendingOther: 0, gapTotal: 0, gapCap: 0, gapOther: 0, gapCovered: 0, gapMaintained: 0 });
    const statuses: Record<string, number> = {};
    const rows = new Map<string, { key: string; label: string } & ReturnType<typeof zero>>();
    const totals = zero();
    for (const l of leaves) {
      const b = this.balances(l, l.valuations[0] ?? null, [...l.economicEntries, ...(fromPayroll.get(l.id) ?? [])]);
      const add = (t: ReturnType<typeof zero>) => {
        t.leaves += 1; t.valued += l.valuations[0] ? 1 : 0; t.projectedRecoverable += b.projectedRecoverable; t.recognized += b.recognized ?? 0; t.recovered += b.recovered; t.pending += b.pending;
        t.withRight += b.recoverable ? 1 : 0; t.referentialSubsidy += b.referentialSubsidy; t.recoveries += b.recoveries; t.rejected += b.rejected; t.advancedByPayroll += b.advancedByPayroll; t.carenciaPotential += b.contributions.carencia.potential; t.carenciaAccrued += b.contributions.carencia.accrued; t.topeAccrued += b.contributions.tope.accrued; t.otherAccrued += b.contributions.other.accrued;
        t.otherProjected += b.contributions.other.projected; t.otherPotential += b.contributions.other.potential; t.pendingCarencia += b.contributions.pendingPayment.carencia; t.pendingTope += b.contributions.pendingPayment.tope; t.pendingOther += b.contributions.pendingPayment.other;
        const g = b.gap as { totalGap?: number | null; capGap?: number; otherGap?: number | null; covered?: number; maintainedBySalary?: number } | null;
        t.gapTotal += num(g?.totalGap); t.gapCap += num(g?.capGap); t.gapOther += num(g?.otherGap); t.gapCovered += num(g?.covered); t.gapMaintained += num(g?.maintainedBySalary);
        t.carenciaProjected += b.contributions.carencia.projected; t.carenciaPaid += b.contributions.carencia.paid; t.topeProjected += b.contributions.tope.projected; t.topePaid += b.contributions.tope.paid;
        t.topePotential += b.contributions.tope.potential; t.otherPaid += b.contributions.other.paid; t.totalContribution += b.contributions.total;
      };
      if (groupBy !== 'nature') { const [k, label] = key(l); const row = rows.get(k) ?? { key: k, label, ...zero() }; add(row); rows.set(k, row); }
      add(totals);
      statuses[l.financialStatus] = (statuses[l.financialStatus] ?? 0) + 1;
    }
    // LM-5A: tres indicadores independientes (no se suman entre sí).
    const round = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? r2(v) : v])) as T;
    const T = round(totals);
    const indicators = {
      // LM-6: valor referencial de la carencia (informativo, no es gasto), potencial condicionado a obligación, devengado y pagado.
      // LM-7: carencia empresarial, complementos por tope, otros complementos; devengado, pagado y saldo pendiente de pago.
      A_aportesEmpresariales: { potencial: r2(T.carenciaPotential + T.topePotential), valorReferencialCarencia: T.carenciaPotential, potencialCondicionado: r2(T.carenciaProjected + T.topeProjected + T.otherProjected), devengado: r2(T.carenciaAccrued + T.topeAccrued + T.otherAccrued), pagado: r2(T.carenciaPaid + T.topePaid + T.otherPaid), pendientePago: r2(T.pendingCarencia + T.pendingTope + T.pendingOther),
        carencia: { valorReferencial: T.carenciaPotential, potencialCondicionado: T.carenciaProjected, devengado: T.carenciaAccrued, pagado: T.carenciaPaid, pendientePago: T.pendingCarencia },
        complementoTope: { potencial: T.topePotential, potencialCondicionado: T.topeProjected, devengado: T.topeAccrued, pagado: T.topePaid, pendientePago: T.pendingTope },
        otrosComplementos: { potencial: T.otherPotential, potencialCondicionado: T.otherProjected, devengado: T.otherAccrued, pagado: T.otherPaid, pendientePago: T.pendingOther },
        tope: { potencial: T.topePotential, potencialCondicionado: T.topeProjected, devengado: T.topeAccrued, pagado: T.topePaid }, otros: { devengado: T.otherAccrued, pagado: T.otherPaid },
        brechaReferencial: { total: T.gapTotal, porTope: T.gapCap, otrasDiferencias: T.gapOther, cubiertaPorObligacion: T.gapCovered, cubiertaPorRemuneracion: T.gapMaintained } },
      B_recuperableProyectado: { licenciasConDerecho: T.withRight, recuperableProyectado: T.projectedRecoverable, subsidioReferencialSinDerecho: T.referentialSubsidy, anticipadoPorNomina: T.advancedByPayroll },
      C_recuperacionesEfectivas: { reconocido: T.recognized, recuperado: T.recovered, pagos: T.recoveries, rechazado: T.rejected, pendiente: T.pending, estadoCobranza: statuses },
    };
    if (groupBy === 'nature') {
      const t = round(totals);
      return { groupBy, totals: t, indicators, rows: [
        { key: 'SUBSIDIO_PROYECTADO_RECUPERABLE', label: 'Subsidio proyectado recuperable', projected: t.projectedRecoverable, paid: null },
        { key: 'SUBSIDIO_RECONOCIDO', label: 'Subsidio reconocido', projected: t.recognized, paid: null },
        { key: 'SUBSIDIO_RECUPERADO', label: 'Subsidio efectivamente recuperado', projected: null, paid: t.recovered },
        { key: 'SALDO_PENDIENTE', label: 'Saldo pendiente de recuperación (no es pérdida)', projected: t.pending, paid: null },
        { key: 'APORTE_CARENCIA', label: 'Aporte empresarial por carencia', projected: t.carenciaProjected, paid: t.carenciaPaid },
        { key: 'APORTE_TOPE', label: 'Aporte empresarial por diferencia de tope legal', projected: t.topeProjected, paid: t.topePaid },
        { key: 'OTROS_COMPLEMENTOS', label: 'Otros complementos empresariales', projected: 0, paid: t.otherPaid },
        { key: 'TOTAL_APORTE', label: 'Total aporte empresarial (sin duplicar)', projected: r2(t.carenciaProjected + t.topeProjected), paid: t.totalContribution },
      ] };
    }
    return { groupBy, totals: T, indicators, rows: [...rows.values()].map(round).sort((a, b) => a.label.localeCompare(b.label)) };
  }

  // ── Políticas del empleador ────────────────────────────────────────────
  policies() {
    return this.prisma.medicalLeaveEmployerPolicy.findMany({ include: { legalEntity: { select: { name: true } }, laborRegime: { select: { name: true } }, employee: { select: { rut: true, firstName: true, lastName: true } } }, orderBy: [{ legalEntityId: 'asc' }, { benefit: 'asc' }, { effectiveFrom: 'desc' }] });
  }

  /** LM-7: cobertura del complemento (solo COMPLEMENTO_TOPE): base y porcentaje del instrumento. */
  private coverageOf(d: EmployerPolicyDto) {
    if (d.benefit !== 'COMPLEMENTO_TOPE') {
      if (d.coverageBase || d.coveragePct !== undefined && d.coveragePct !== null) throw new BadRequestException('La cobertura (base y porcentaje) solo aplica al complemento de la brecha');
      return { coverageBase: null, coveragePct: null };
    }
    return { coverageBase: d.coverageBase || 'TOPE', coveragePct: d.coveragePct ?? 100 };
  }

  private policyData(d: EmployerPolicyDto) {
    if (!d.legalEntityId || !d.benefit || !d.mode || !d.basisType || !d.reference?.trim() || !d.effectiveFrom) throw new BadRequestException('Indique empresa, beneficio, modalidad, tipo y referencia del fundamento y vigencia desde');
    if (d.effectiveTo && d.effectiveTo < d.effectiveFrom) throw new BadRequestException('La vigencia hasta no puede ser anterior a la vigencia desde');
    return { legalEntityId: d.legalEntityId, laborRegimeId: d.laborRegimeId || null, employeeId: d.employeeId || null, benefit: d.benefit, mode: d.mode, basisType: d.basisType,
      payerType: d.payerType || null, payerName: d.payerName?.trim() || null,
      ...this.coverageOf(d),
      reference: d.reference.trim(), effectiveFrom: d.effectiveFrom, effectiveTo: d.effectiveTo ?? null, notes: d.notes?.trim() || null };
  }

  private async savePolicy(run: () => Promise<unknown>) {
    try { return await run(); } catch (err) {
      if (String((err as Error).message).includes('MLP_no_overlap')) throw new ConflictException('La vigencia se superpone con otra política del mismo alcance y beneficio: cierre la anterior');
      throw err;
    }
  }

  createPolicy(dto: EmployerPolicyDto, user: AuthenticatedUser) {
    const data = this.policyData(dto);
    return this.savePolicy(() => this.prisma.medicalLeaveEmployerPolicy.create({ data: { ...data, createdBy: user?.email ?? null, updatedBy: user?.email ?? null } }));
  }

  async updatePolicy(id: string, dto: EmployerPolicyDto, user: AuthenticatedUser) {
    const cur = await this.prisma.medicalLeaveEmployerPolicy.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Política no encontrada');
    const data = this.policyData({ ...cur, ...Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)) } as unknown as EmployerPolicyDto);
    return this.savePolicy(() => this.prisma.medicalLeaveEmployerPolicy.update({ where: { id }, data: { ...data, updatedBy: user?.email ?? null } }));
  }
}
