import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type PayrollFormulaStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PayrollEngineService } from '../payroll-engine/payroll-engine.service.js';
import { RegularPayrollService, type ScopeRequest } from '../payroll-run/regular-payroll.service.js';
import { DATA_FUNCTIONS, TEMPORAL_VARIABLES } from '../payroll-engine/data-functions.js';
import { COVERAGE_ITEMS, type ConditionDef } from '../payroll-engine/eligibility.js';
import type { ProcedureApplicability } from '../payroll-engine/procedure-applicability.js';
import { DEFINITION_TEMPLATES, PROCEDURE_INPUTS, validateDefinition, type DefinitionEvaluation, type ProcedureDefinition } from '../payroll-engine/procedure-definition.js';
import { extractCalls, extractVariables, FormulaError, parseFormula } from '../payroll-formulas/formula-engine.js';

const BUILTINS = new Set(['IF', 'ROUND', 'MIN', 'MAX', 'SUM', 'ABS', 'LOOKUP']);
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const dateOf = (d: string) => new Date(`${d}T00:00:00.000Z`);
/** Criterios de cobertura admitidos en un procedimiento y la entidad que los valida. */
const COVERAGE_ENTITIES: Record<string, (p: PrismaService, ids: string[]) => Promise<number>> = {
  legalEntityIds: (p, ids) => p.legalEntity.count({ where: { id: { in: ids } } }),
  laborRegimeIds: (p, ids) => p.laborRegime.count({ where: { id: { in: ids } } }),
  contractTypeIds: (p, ids) => p.contractType.count({ where: { id: { in: ids } } }),
  staffCategoryIds: (p, ids) => p.staffCategory.count({ where: { id: { in: ids } } }),
  departmentIds: (p, ids) => p.department.count({ where: { id: { in: ids } } }),
  positionIds: (p, ids) => p.position.count({ where: { id: { in: ids } } }),
  costCenterIds: (p, ids) => p.costCenter.count({ where: { id: { in: ids } } }),
};

export type ProcedureKind = 'APPLICABILITY' | 'DEFINITION';
export interface ProcedureVersionInput {
  procedureCode: string; kind?: ProcedureKind; definition?: ProcedureDefinition | null; effectiveFrom: Date; effectiveTo?: Date | null;
  coverage?: Record<string, string[]>; conditions?: ConditionDef[]; exclusionNote?: string; notes?: string;
}
export type ProcedureSimulationRequest = ScopeRequest & { processId: string };

/**
 * PROC-001 — Administración de procedimientos de cálculo (primera etapa). Los procedimientos
 * legales del motor se describen desde su registro (código, versión, conceptos, parámetros y
 * dependencias); los marcados como configurables admiten versiones de APLICABILIDAD (régimen
 * jurídico, tipo de contrato, estamento… y condiciones), con el mismo ciclo de vida de los
 * conceptos configurables: borrador → en prueba → pendiente de aprobación → aprobada → activa.
 * Simular compara la versión con el comportamiento vigente sin escribir liquidaciones.
 * La regla de cálculo legal no se modifica: solo su aplicabilidad.
 */
@Injectable()
export class CalculationProceduresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: PayrollEngineService,
    private readonly payroll: RegularPayrollService,
  ) {}

  private algorithm(code: string) {
    const a = this.engine.registry.list().find((x) => x.code === code);
    if (!a) throw new NotFoundException(`Procedimiento ${code} inexistente`);
    return a;
  }

  /** Catálogo: procedimientos del motor, sus versiones de aplicabilidad y los catálogos del editor. */
  async catalog() {
    const [versions, regimes, contractTypes, categories, formulas] = await Promise.all([
      this.prisma.calculationProcedureVersion.findMany({ orderBy: [{ procedureCode: 'asc' }, { version: 'desc' }] }),
      this.prisma.laborRegime.findMany({ select: { id: true, code: true, name: true, engineRegime: true }, orderBy: { code: 'asc' } }),
      this.prisma.contractType.findMany({ select: { id: true, code: true, name: true, laborRegimeId: true }, orderBy: { code: 'asc' } }),
      this.prisma.staffCategory.findMany({ select: { id: true, code: true, name: true, laborRegimeId: true }, orderBy: { code: 'asc' } }),
      this.prisma.payrollFormula.count({ where: { status: 'ACTIVE' } }),
    ]);
    const today = new Date().toISOString().slice(0, 10);
    return {
      procedures: this.engine.registry.list().map((a) => {
        const own = versions.filter((v) => v.procedureCode === a.code);
        const active = own.find((v) => v.kind === 'APPLICABILITY' && v.status === 'ACTIVE' && day(v.effectiveFrom)! <= today && (!v.effectiveTo || day(v.effectiveTo)! >= today)) ?? null;
        return {
          code: a.code, version: a.version, kind: a.kind ?? 'LEGAL', description: a.description, regimes: a.regimes, dependsOn: a.dependsOn,
          concepts: a.concepts ?? [], parameterCodes: a.parameterCodes ?? [], applicabilityConfigurable: a.applicability === 'PER_CONTRACT',
          definitionEditable: !!PROCEDURE_INPUTS[a.code], inputs: (PROCEDURE_INPUTS[a.code] ?? []).map((i) => ({ code: i.code, description: i.description, source: i.source })),
          definitionTemplate: DEFINITION_TEMPLATES[a.code] ?? null,
          activeDefinitionId: own.find((v) => v.kind === 'DEFINITION' && v.status === 'ACTIVE' && day(v.effectiveFrom)! <= today && (!v.effectiveTo || day(v.effectiveTo)! >= today))?.id ?? null,
          activeVersionId: active?.id ?? null,
          versions: own.map((v) => this.view(v)),
        };
      }),
      configurableFormulasActive: formulas,
      coverageCriteria: COVERAGE_ITEMS.filter(([k]) => COVERAGE_ENTITIES[k]).map(([key, label, item]) => ({ key, label, item })),
      regimes, contractTypes, categories,
      functions: DATA_FUNCTIONS.map((f) => ({ code: f.code, description: f.description, params: f.params })),
      temporal: Object.keys(TEMPORAL_VARIABLES),
    };
  }

  private view(v: Prisma.CalculationProcedureVersionGetPayload<object>) {
    return { ...v, effectiveFrom: day(v.effectiveFrom), effectiveTo: day(v.effectiveTo) };
  }

  private async find(id: string) {
    const v = await this.prisma.calculationProcedureVersion.findUnique({ where: { id } });
    if (!v) throw new NotFoundException('Versión de procedimiento no encontrada');
    return v;
  }

  /** Validación (una sola regla para guardar, validar y activar). */
  async validate(d: ProcedureVersionInput) {
    const errors: string[] = [];
    const a = this.engine.registry.list().find((x) => x.code === d.procedureCode);
    if (!a) return { errors: [`Procedimiento ${d.procedureCode} inexistente`] };
    if (d.effectiveTo && d.effectiveTo < d.effectiveFrom) errors.push('La vigencia «hasta» no puede ser anterior a «desde»');
    if (d.kind === 'DEFINITION') {
      if (Object.values(d.coverage ?? {}).some((x) => x?.length) || d.conditions?.length) errors.push('Una versión de definición no lleva cobertura ni condiciones de aplicabilidad (se administran en versiones de aplicabilidad)');
      errors.push(...validateDefinition(d.definition, { code: a.code, concepts: a.concepts ?? [], parameterCodes: a.parameterCodes ?? [] }));
      return { errors };
    }
    if (a.applicability !== 'PER_CONTRACT') errors.push(`${a.code}: su aplicabilidad aún no es configurable (primera etapa: solo los procedimientos por contrato marcados en el motor)`);
    const cov = d.coverage ?? {};
    for (const [key, ids] of Object.entries(cov)) {
      if (!COVERAGE_ENTITIES[key]) { errors.push(`Criterio de cobertura desconocido: ${key}`); continue; }
      if (!Array.isArray(ids)) { errors.push(`Cobertura ${key}: se espera una lista`); continue; }
      if (ids.length && (await COVERAGE_ENTITIES[key](this.prisma, ids)) !== new Set(ids).size) errors.push(`Cobertura ${key}: hay referencias inexistentes`);
    }
    const conditions = d.conditions ?? [];
    const codes = new Set<string>();
    for (const c of conditions) {
      if (!c.code?.trim() || !c.label?.trim() || !c.expression?.trim()) { errors.push('Cada condición requiere código, descripción y expresión'); continue; }
      if (codes.has(c.code)) errors.push(`Condición duplicada: ${c.code}`);
      codes.add(c.code);
      try { parseFormula(c.expression); } catch (err) { errors.push(`Condición ${c.code}: ${err instanceof FormulaError ? err.message : String(err)}`); continue; }
      for (const call of extractCalls(c.expression)) {
        if (BUILTINS.has(call.name)) continue;
        const def = DATA_FUNCTIONS.find((f) => f.code === call.name);
        if (!def) errors.push(`Condición ${c.code}: función desconocida ${call.name}`);
        else if (def.params.length !== call.argc) errors.push(`Condición ${c.code}: ${call.name} requiere ${def.params.length} argumento(s)`);
      }
      for (const v of extractVariables(c.expression)) if (!(v in TEMPORAL_VARIABLES)) errors.push(`Condición ${c.code}: variable ${v} no disponible (solo palabras temporales y consultas especializadas)`);
    }
    if (!Object.values(cov).some((x) => x?.length) && !conditions.length) errors.push('Defina al menos un criterio de cobertura o una condición de aplicabilidad');
    return { errors };
  }

  private async assertValid(d: ProcedureVersionInput) {
    const r = await this.validate(d);
    if (r.errors.length) throw new BadRequestException(r.errors.join(' · '));
  }

  private data(d: ProcedureVersionInput) {
    const coverage = Object.fromEntries(Object.entries(d.coverage ?? {}).filter(([, v]) => v?.length));
    return {
      effectiveFrom: d.effectiveFrom, effectiveTo: d.effectiveTo ?? null, coverage: coverage as Prisma.InputJsonValue,
      conditions: (d.conditions ?? []).map((c) => ({ code: c.code.trim(), label: c.label.trim(), expression: c.expression.trim() })) as unknown as Prisma.InputJsonValue,
      exclusionNote: d.exclusionNote?.trim() || null, notes: d.notes?.trim() || null,
      definition: d.kind === 'DEFINITION' ? (d.definition as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
    };
  }

  /** Nueva versión (borrador). Para modificar una versión vigente se crea una nueva. */
  async create(d: ProcedureVersionInput, user: string | null) {
    this.algorithm(d.procedureCode);
    await this.assertValid(d);
    const last = await this.prisma.calculationProcedureVersion.findFirst({ where: { procedureCode: d.procedureCode }, orderBy: { version: 'desc' } });
    const v = await this.prisma.calculationProcedureVersion.create({ data: { procedureCode: d.procedureCode, kind: d.kind ?? 'APPLICABILITY', version: (last?.version ?? 0) + 1, ...this.data(d), createdBy: user } });
    return this.view(v);
  }

  async update(id: string, d: Partial<Omit<ProcedureVersionInput, 'procedureCode'>>) {
    const cur = await this.find(id);
    if (cur.status !== 'DRAFT') throw new BadRequestException('Solo se edita una versión en borrador; cree una nueva versión');
    const merged: ProcedureVersionInput = {
      procedureCode: cur.procedureCode, kind: cur.kind as ProcedureKind, definition: d.definition ?? (cur.definition as unknown as ProcedureDefinition | null), effectiveFrom: d.effectiveFrom ?? cur.effectiveFrom, effectiveTo: d.effectiveTo !== undefined ? d.effectiveTo : cur.effectiveTo,
      coverage: d.coverage ?? (cur.coverage as Record<string, string[]>), conditions: d.conditions ?? (cur.conditions as unknown as ConditionDef[]),
      exclusionNote: d.exclusionNote ?? cur.exclusionNote ?? undefined, notes: d.notes ?? cur.notes ?? undefined,
    };
    await this.assertValid(merged);
    return this.view(await this.prisma.calculationProcedureVersion.update({ where: { id }, data: this.data(merged) }));
  }

  async remove(id: string) {
    const cur = await this.find(id);
    if (cur.status !== 'DRAFT') throw new BadRequestException('Solo se elimina una versión en borrador');
    if (await this.prisma.calculationProcedureSimulation.count({ where: { versionId: id } })) throw new BadRequestException('La versión tiene simulaciones registradas: no se elimina (desactívela o rechácela)');
    await this.prisma.calculationProcedureVersion.delete({ where: { id } });
    return { deleted: true };
  }

  private async transition(id: string, from: PayrollFormulaStatus[], to: PayrollFormulaStatus, extra: Prisma.CalculationProcedureVersionUpdateInput = {}) {
    const cur = await this.find(id);
    if (!from.includes(cur.status)) throw new BadRequestException(`No se puede pasar de ${cur.status} a ${to} (se esperaba: ${from.join(', ')})`);
    return this.view(await this.prisma.calculationProcedureVersion.update({ where: { id }, data: { status: to, ...extra } }));
  }

  submitForTesting(id: string) { return this.transition(id, ['DRAFT'], 'TESTING'); }
  submitForApproval(id: string) { return this.transition(id, ['TESTING'], 'PENDING_APPROVAL'); }
  reject(id: string) { return this.transition(id, ['PENDING_APPROVAL'], 'REJECTED'); }

  /** Aprobación: exige al menos una simulación registrada de la versión. */
  async approve(id: string, user: string | null) {
    if (!(await this.prisma.calculationProcedureSimulation.count({ where: { versionId: id } }))) throw new BadRequestException('Simule la versión antes de aprobarla (comparación con el comportamiento vigente)');
    return this.transition(id, ['PENDING_APPROVAL'], 'APPROVED', { approvedBy: user, approvedAt: new Date() });
  }

  /**
   * Activación: la versión rige desde su vigencia; la versión activa anterior con vigencia
   * abierta se cierra el día previo. Dos versiones activas nunca se superponen.
   */
  async activate(id: string, user: string | null) {
    const v = await this.find(id);
    if (v.status !== 'APPROVED') throw new BadRequestException('Solo se activa una versión aprobada');
    await this.assertValid({ procedureCode: v.procedureCode, kind: v.kind as ProcedureKind, definition: v.definition as unknown as ProcedureDefinition | null, effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo, coverage: v.coverage as Record<string, string[]>, conditions: v.conditions as unknown as ConditionDef[] });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const prevEnd = new Date(v.effectiveFrom.getTime() - 86_400_000);
        await tx.calculationProcedureVersion.updateMany({ where: { procedureCode: v.procedureCode, kind: v.kind, status: 'ACTIVE', effectiveTo: null, effectiveFrom: { lt: v.effectiveFrom } }, data: { effectiveTo: prevEnd } });
        return this.view(await tx.calculationProcedureVersion.update({ where: { id }, data: { status: 'ACTIVE', activatedBy: user, activatedAt: new Date() } }));
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError || /active_no_overlap|exclusion/i.test(String(err))) throw new ConflictException('La vigencia se superpone con otra versión activa del procedimiento');
      throw err;
    }
  }

  async deactivate(id: string, effectiveTo?: string) {
    const v = await this.find(id);
    if (v.status !== 'ACTIVE') throw new BadRequestException('Solo se desactiva una versión activa');
    const to = effectiveTo ? dateOf(effectiveTo) : new Date(dateOf(new Date().toISOString().slice(0, 10)).getTime() - 86_400_000);
    if (to < v.effectiveFrom) throw new BadRequestException('El cierre no puede ser anterior al inicio de la vigencia');
    return this.view(await this.prisma.calculationProcedureVersion.update({ where: { id }, data: { status: 'INACTIVE', effectiveTo: to } }));
  }

  /**
   * Simulación: el MISMO motor de la nómina, sin escribir liquidaciones, con la versión
   * indicada frente al comportamiento vigente (versión activa o el original). Compara por
   * colaborador y contrato las líneas de los conceptos del procedimiento e informa la
   * aplicabilidad (incluidas las exclusiones). Se registra (append-only).
   */
  async simulate(id: string, req: ProcedureSimulationRequest, user: string | null) {
    const v = await this.find(id);
    if (!['DRAFT', 'TESTING', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE'].includes(v.status)) throw new BadRequestException(`Una versión ${v.status} no se simula`);
    const a = this.algorithm(v.procedureCode);
    const concepts = new Set(a.concepts ?? []);
    const loaded = await this.payroll.loadProcess(req.processId);
    if (loaded.process.type !== 'REGULAR') throw new BadRequestException('La simulación se realiza sobre un proceso regular');
    const label = await this.payroll.scopeLabel(req);
    const asOf = new Date();
    if (v.kind === 'DEFINITION') return this.simulateDefinition(v, loaded, req, label, asOf, user);
    const [current, simulated] = [await this.payroll.calculateScope(loaded, req, asOf), await this.payroll.calculateScope(loaded, req, asOf, { procedureVersionId: id })];
    const employees = await this.prisma.employee.findMany({ where: { id: { in: simulated.map((o) => o.employeeId) } }, select: { id: true, firstName: true, lastName: true } });
    const amounts = (o: (typeof simulated)[number] | undefined) => {
      const m = new Map<string, Prisma.Decimal>();
      if (o?.outcome.kind === 'CALCULATED') for (const l of o.outcome.lines.filter((x) => concepts.has(x.conceptCode))) m.set(`${l.conceptCode}|${l.contractId ?? ''}`, (m.get(`${l.conceptCode}|${l.contractId ?? ''}`) ?? new Prisma.Decimal(0)).plus(l.amount));
      return m;
    };
    const results = simulated.map((o) => {
      const before = amounts(current.find((x) => x.employeeId === o.employeeId)), after = amounts(o);
      const trace = (o.outcome.kind === 'CALCULATED' || o.outcome.kind === 'CONCEPT_SIMULATION') ? (o.outcome.trace as unknown as { algorithms?: Array<{ code: string; procedure?: ProcedureApplicability }>; procedures?: ProcedureApplicability[] }) : null;
      const applicability = trace?.algorithms?.find((x) => x.code === v.procedureCode)?.procedure ?? trace?.procedures?.find((x) => x.procedureCode === v.procedureCode) ?? null;
      const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
      const lines = keys.map((k) => { const [conceptCode, contractId] = k.split('|'); const b = before.get(k) ?? new Prisma.Decimal(0), s = after.get(k) ?? new Prisma.Decimal(0); return { conceptCode, contractId: contractId || null, current: b.toFixed(0), simulated: s.toFixed(0), difference: s.minus(b).toFixed(0) }; });
      const e = employees.find((x) => x.id === o.employeeId);
      return {
        employeeId: o.employeeId, name: e ? `${e.firstName} ${e.lastName}` : o.employeeId, outcome: o.outcome.kind,
        legalEngine: o.outcome.kind === 'CALCULATED', message: o.outcome.kind === 'CALCULATED' ? null : o.outcome.message,
        applicability: applicability?.contracts ?? [], lines,
      };
    });
    const flat = results.flatMap((r) => r.applicability);
    const totals = (pick: 'current' | 'simulated') => results.flatMap((r) => r.lines).reduce((s, l) => s.plus(l[pick]), new Prisma.Decimal(0));
    const summary = {
      evaluated: results.length, contracts: flat.length, applicable: flat.filter((x) => x.applicable).length, excluded: flat.filter((x) => x.verdict === 'NO CUMPLE').length,
      notVerifiable: flat.filter((x) => x.verdict === 'NO VERIFICABLE').length, withoutLegalEngine: results.filter((r) => r.outcome === 'CONCEPT_SIMULATION').length,
      changedEmployees: results.filter((r) => r.lines.some((l) => l.difference !== '0')).length,
      currentTotal: totals('current').toFixed(0), simulatedTotal: totals('simulated').toFixed(0), difference: totals('simulated').minus(totals('current')).toFixed(0),
      equivalent: results.every((r) => r.lines.every((l) => l.difference === '0')),
    };
    const period = `${loaded.period.year}-${String(loaded.period.month).padStart(2, '0')}`;
    const saved = await this.prisma.calculationProcedureSimulation.create({
      data: { versionId: id, procedureCode: v.procedureCode, processId: req.processId, period, scopeLabel: label, summary: summary as unknown as Prisma.InputJsonValue, results: results as unknown as Prisma.InputJsonValue, createdBy: user },
    });
    return { id: saved.id, createdAt: saved.createdAt, procedureCode: v.procedureCode, version: v.version, status: v.status, period, scope: label, summary, results };
  }

  /**
   * PROC-002: simulación de una definición. El motor ejecuta el algoritmo legal (oficial) y la
   * definición en paralelo sobre las mismas entradas; se compara por concepto y contrato.
   */
  private async simulateDefinition(v: { id: string; version: number; status: string; procedureCode: string }, loaded: Awaited<ReturnType<RegularPayrollService['loadProcess']>>, req: ProcedureSimulationRequest, label: string, asOf: Date, user: string | null) {
    const outcomes = await this.payroll.calculateScope(loaded, req, asOf, { procedureVersionId: v.id });
    const employees = await this.prisma.employee.findMany({ where: { id: { in: outcomes.map((o) => o.employeeId) } }, select: { id: true, firstName: true, lastName: true } });
    const results = outcomes.map((o) => {
      const trace = o.outcome.kind === 'CALCULATED' ? (o.outcome.trace as unknown as { algorithms?: Array<{ code: string; definition?: DefinitionEvaluation }> }) : null;
      const d = trace?.algorithms?.find((x) => x.code === v.procedureCode)?.definition ?? null;
      const e = employees.find((x) => x.id === o.employeeId);
      return {
        employeeId: o.employeeId, name: e ? `${e.firstName} ${e.lastName}` : o.employeeId, outcome: o.outcome.kind, legalEngine: o.outcome.kind === 'CALCULATED',
        message: o.outcome.kind === 'CALCULATED' ? (d ? null : 'El procedimiento no se ejecutó para este colaborador') : o.outcome.message,
        applicability: (d?.contracts ?? []).map((c) => ({ contractId: c.contractId, applicable: c.status === 'CALCULADO', verdict: c.status, reason: c.reason, checks: [], steps: c.steps })),
        lines: (d?.comparison ?? []).map((x) => ({ conceptCode: x.conceptCode, contractId: x.contractId || null, current: x.legal, simulated: x.configurable, difference: x.difference })),
        parameters: d?.parameters ?? [],
      };
    });
    const flat = results.flatMap((r) => r.applicability);
    const total = (pick: 'current' | 'simulated') => results.flatMap((r) => r.lines).reduce((t, l) => t.plus(l[pick]), new Prisma.Decimal(0));
    const summary = {
      evaluated: results.length, contracts: flat.length, applicable: flat.filter((x) => x.applicable).length, excluded: flat.filter((x) => x.verdict === 'EXCLUIDO').length,
      notVerifiable: flat.filter((x) => x.verdict === 'NO VERIFICABLE' || x.verdict === 'BLOQUEADO').length, withoutLegalEngine: results.filter((r) => !r.legalEngine).length,
      changedEmployees: results.filter((r) => r.lines.some((l) => l.difference !== '0')).length,
      currentTotal: total('current').toFixed(0), simulatedTotal: total('simulated').toFixed(0), difference: total('simulated').minus(total('current')).toFixed(0),
      equivalent: results.every((r) => r.lines.every((l) => l.difference === '0')), mode: 'DEFINITION',
    };
    const period = `${loaded.period.year}-${String(loaded.period.month).padStart(2, '0')}`;
    const saved = await this.prisma.calculationProcedureSimulation.create({
      data: { versionId: v.id, procedureCode: v.procedureCode, processId: req.processId, period, scopeLabel: label, summary: summary as unknown as Prisma.InputJsonValue, results: results as unknown as Prisma.InputJsonValue, createdBy: user },
    });
    return { id: saved.id, createdAt: saved.createdAt, procedureCode: v.procedureCode, version: v.version, status: v.status, kind: 'DEFINITION', period, scope: label, summary, results };
  }

  simulations(id: string) {
    return this.prisma.calculationProcedureSimulation.findMany({ where: { versionId: id }, select: { id: true, processId: true, period: true, scopeLabel: true, summary: true, createdBy: true, createdAt: true }, orderBy: { createdAt: 'desc' } });
  }
}
