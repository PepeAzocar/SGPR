import { EmployerScopeService } from '../common/security/employer-scope.js';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RegularPayrollService, type ScopeRequest } from '../payroll-run/regular-payroll.service.js';
import type { ConceptEvaluation } from '../payroll-engine/configurable-formulas.js';

const D = Prisma.Decimal;
const ANNUAL: Record<string, number> = { MENSUAL: 12, TRIMESTRAL: 4, SEMESTRAL: 2, ANUAL: 1, EVENTUAL: 1 };

export interface SimulationRequest extends ScopeRequest { processId: string }

/**
 * Fase 14 — Simulación de una versión de concepto configurable antes de activarla (o
 * sobre una activa): ejecuta el MISMO motor que la nómina (RegularPayrollService.calculateScope
 * con la versión indicada, sin escribir liquidaciones) para el colaborador o grupo, y
 * registra el resultado (append-only) para compararlo con simulaciones anteriores.
 */
@Injectable()
export class ConceptSimulationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payroll: RegularPayrollService,
    private readonly scope: EmployerScopeService,
  ) {}

  async simulate(formulaId: string, req: SimulationRequest, user: string | null) {
    const formula = await this.prisma.payrollFormula.findUnique({ where: { id: formulaId }, include: { concept: true } });
    if (!formula) throw new NotFoundException('Versión de concepto no encontrada');
    if (!['DRAFT', 'TESTING', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE'].includes(formula.status)) throw new BadRequestException(`Una versión ${formula.status} no se simula`);
    const loaded = await this.payroll.loadProcess(req.processId);
    if (loaded.process.type !== 'REGULAR') throw new BadRequestException('La simulación se realiza sobre un proceso regular');
    const label = await this.payroll.scopeLabel(req);
    const asOf = new Date();
    const outcomes = await this.payroll.calculateScope(loaded, req, asOf, { formulaId });

    const ccIds = new Set<string>();
    const employees = await this.prisma.employee.findMany({ where: { id: { in: outcomes.map((o) => o.employeeId) } }, select: { id: true, firstName: true, lastName: true } });
    const results = outcomes.map((o) => {
      const name = employees.find((e) => e.id === o.employeeId);
      const base = { employeeId: o.employeeId, name: name ? `${name.firstName} ${name.lastName}` : o.employeeId };
      if (o.outcome.kind !== 'CALCULATED' && o.outcome.kind !== 'CONCEPT_SIMULATION') return { ...base, outcome: 'NO CALCULADO', amount: null, reason: o.outcome.message, evaluation: null, evaluations: [], costCenterId: null, legalEngine: false };
      const legalEngine = o.outcome.kind === 'CALCULATED';
      const trace = o.outcome.trace as unknown as { eligibility?: ConceptEvaluation[] };
      // BIE-004: una evaluación por contrato; el resultado del colaborador las consolida.
      const evs = (trace.eligibility ?? []).filter((e) => e.conceptCode === formula.concept.code && e.formulaId === formulaId);
      const pending = evs.find((e) => e.outcome === 'NO VERIFICABLE' || e.outcome === 'BLOQUEADO');
      const eligible = evs.filter((e) => e.outcome === 'ELEGIBLE');
      const ev = pending ?? eligible[0] ?? evs[0] ?? null;
      const outcome = pending?.outcome ?? (eligible.length ? 'ELEGIBLE' : (evs[0]?.outcome ?? 'NO EVALUADO'));
      const amount = eligible.length ? eligible.reduce((t, e) => t.plus(e.amount ?? 0), new D(0)).toString() : null;
      if (ev?.costCenterId) ccIds.add(ev.costCenterId);
      const reason = pending?.reason ?? (eligible.length ? null : (ev?.reason ?? 'La versión no se evaluó (régimen o empleador fuera del alcance de la versión)'));
      return { ...base, outcome, amount, reason: o.outcome.kind === 'CALCULATED' ? reason : [reason, o.outcome.message].filter(Boolean).join(' · '), evaluation: ev, evaluations: evs, costCenterId: ev?.costCenterId ?? null, legalEngine };
    });
    const centers = await this.prisma.costCenter.findMany({ where: { id: { in: [...ccIds] } }, select: { id: true, code: true, name: true } });
    const ccName = (id: string | null) => { const c = centers.find((x) => x.id === id); return c ? `${c.code} — ${c.name}` : 'Sin centro de costo'; };

    const eligible = results.filter((r) => r.outcome === 'ELEGIBLE');
    const total = eligible.reduce((s, r) => s.plus(r.amount ?? 0), new D(0));
    const group = (key: (r: (typeof results)[number]) => string) => {
      const m = new Map<string, { beneficiaries: number; total: Prisma.Decimal }>();
      for (const r of eligible) { const k = key(r); const g = m.get(k) ?? { beneficiaries: 0, total: new D(0) }; g.beneficiaries += r.amount && new D(r.amount).greaterThan(0) ? 1 : 0; g.total = g.total.plus(r.amount ?? 0); m.set(k, g); }
      return [...m].map(([k, g]) => ({ key: k, beneficiaries: g.beneficiaries, total: g.total.toFixed(0) }));
    };
    const annual = total.times(ANNUAL[formula.concept.periodicity ?? 'MENSUAL'] ?? 12);
    const budget = formula.concept.budgetAmount;
    const count = (o: string) => results.filter((r) => r.outcome === o).length;
    const summary = {
      evaluated: results.length, eligible: count('ELEGIBLE'), notEligible: count('NO ELEGIBLE'), notVerifiable: count('NO VERIFICABLE'), blocked: count('BLOQUEADO'),
      notCalculated: results.length - count('ELEGIBLE') - count('NO ELEGIBLE') - count('NO VERIFICABLE') - count('BLOQUEADO'),
      beneficiaries: eligible.filter((r) => r.amount && new D(r.amount).greaterThan(0)).length, totalCost: total.toFixed(0),
      annualProjection: annual.toFixed(0), periodicity: formula.concept.periodicity ?? 'MENSUAL',
      budget: budget?.toFixed(0) ?? null, budgetAvailable: budget ? budget.minus(annual).toFixed(0) : null, withinBudget: budget ? annual.lessThanOrEqualTo(budget) : null,
      byCostCenter: group((r) => ccName(r.costCenterId)), byFundingSource: group(() => formula.concept.fundingSource ?? 'Sin fuente de financiamiento'),
    };

    // Diferencias respecto de la simulación anterior del mismo concepto y proceso.
    const previous = await this.prisma.payrollConceptSimulation.findFirst({ where: { conceptId: formula.conceptId, processId: req.processId }, orderBy: { createdAt: 'desc' } });
    let differences = null;
    if (previous) {
      const prev = previous.results as unknown as Array<{ employeeId: string; outcome: string; amount: string | null; name: string }>;
      const changes = results.flatMap((r) => {
        const p = prev.find((x) => x.employeeId === r.employeeId);
        const before = p?.amount ?? null, after = r.amount;
        if (p && p.outcome === r.outcome && before === after) return [];
        return [{ employeeId: r.employeeId, name: r.name, outcomeBefore: p?.outcome ?? 'NO SIMULADO', outcomeAfter: r.outcome, amountBefore: before, amountAfter: after }];
      });
      const prevSummary = previous.summary as unknown as { totalCost: string; beneficiaries: number };
      differences = {
        previousId: previous.id, previousAt: previous.createdAt, previousVersion: previous.formulaVersion,
        totalCostBefore: prevSummary.totalCost, totalCostAfter: summary.totalCost, deltaCost: new D(summary.totalCost).minus(prevSummary.totalCost).toFixed(0),
        beneficiariesBefore: prevSummary.beneficiaries, beneficiariesAfter: summary.beneficiaries, changes,
      };
    }
    const period = `${loaded.period.year}-${String(loaded.period.month).padStart(2, '0')}`;
    const saved = await this.prisma.payrollConceptSimulation.create({
      data: {
        formulaId, conceptId: formula.conceptId, formulaVersion: formula.version, processId: req.processId, period, scopeLabel: label,
        summary: summary as unknown as Prisma.InputJsonValue, results: results.map((r) => ({ ...r, evaluation: r.evaluation })) as unknown as Prisma.InputJsonValue, createdBy: user,
      },
    });
    return { id: saved.id, createdAt: saved.createdAt, concept: { code: formula.concept.code, name: formula.concept.name }, version: formula.version, status: formula.status, period, scope: label, summary, differences, results };
  }

  async history(formulaId: string) {
    const allowed = await this.scope.current();
    return this.prisma.payrollConceptSimulation.findMany({
      where: { formulaId, ...(allowed ? { process: { legalEntityId: { in: allowed } } } : {}) },
      select: { id: true, formulaVersion: true, period: true, scopeLabel: true, summary: true, createdBy: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
  }
}
