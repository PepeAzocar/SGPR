/**
 * PROC-001 — Aplicabilidad de un procedimiento legal del motor (p. ej. CT-06 Seguro de
 * cesantía) según su versión vigente, evaluada POR CONTRATO con el evaluador común
 * (cobertura y condiciones sobre Clases de Datos). Sin versión vigente el procedimiento se
 * ejecuta como siempre (los cálculos y definiciones anteriores no cambian). Un contrato
 * excluido no genera descuentos ni aportes del procedimiento y la exclusión queda en la
 * traza; un resultado NO VERIFICABLE bloquea la liquidación (nunca se omite en silencio).
 */
import type { PrismaService } from '../prisma/prisma.service.js';
import type { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import type { CalcContext } from '../payroll-run/calculation-types.js';
import { temporalValues } from './data-functions.js';
import { loadDataSnapshot } from './data-functions.service.js';
import { conditionChecks, coverageChecks, verdictOf, type ConditionDef, type EligibilityCheck, type Verdict } from './eligibility.js';

export interface ProcedureContractApplicability { contractId: string; applicable: boolean; verdict: Verdict; reason: string | null; checks: EligibilityCheck[] }
export interface ProcedureApplicability {
  procedureCode: string; versionId: string; version: number; simulated: boolean; exclusionNote: string | null;
  contracts: ProcedureContractApplicability[];
}

const dayStart = (d: string) => new Date(`${d}T00:00:00.000Z`);

export async function evaluateProcedure(deps: { prisma: PrismaService; reader?: DataClassReader }, ctx: CalcContext, procedureCode: string): Promise<ProcedureApplicability | null> {
  const end = dayStart(ctx.period.end);
  const simulatedId = ctx.simulation?.procedureVersionId;
  const simulated = simulatedId ? await deps.prisma.calculationProcedureVersion.findUnique({ where: { id: simulatedId } }) : null;
  const v = simulated && simulated.procedureCode === procedureCode && simulated.kind === 'APPLICABILITY'
    ? simulated
    : await deps.prisma.calculationProcedureVersion.findFirst({
      where: { procedureCode, kind: 'APPLICABILITY', status: 'ACTIVE', effectiveFrom: { lte: end }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: end } }] },
      orderBy: { version: 'desc' },
    });
  if (!v) return null;
  const coverage = (v.coverage ?? {}) as Record<string, unknown>;
  const conditions = (v.conditions ?? []) as unknown as ConditionDef[];
  const period = `${ctx.period.year}-${String(ctx.period.month).padStart(2, '0')}`;
  const snapshot = conditions.length && deps.reader ? await loadDataSnapshot(deps.prisma, deps.reader, ctx.employeeId, period, ctx.asOf) : { records: [], laborRegimeCodes: {}, costCenterCodes: {} };
  const contracts: ProcedureContractApplicability[] = [];
  for (const c of ctx.contracts) {
    const checks = coverageChecks(c.values, coverage, ctx.employeeId);
    const cond = conditionChecks(conditions, { variables: temporalValues(period), snapshot, contractId: c.contractId });
    checks.push(...cond.checks);
    const out = cond.definitionError ? { verdict: 'NO VERIFICABLE' as const, reason: cond.definitionError } : verdictOf(checks);
    contracts.push({ contractId: c.contractId, applicable: out.verdict === 'CUMPLE', verdict: out.verdict, reason: out.verdict === 'NO CUMPLE' && v.exclusionNote ? `${out.reason} — ${v.exclusionNote}` : out.reason, checks });
  }
  return { procedureCode, versionId: v.id, version: v.version, simulated: v.id === simulatedId, exclusionNote: v.exclusionNote, contracts };
}
