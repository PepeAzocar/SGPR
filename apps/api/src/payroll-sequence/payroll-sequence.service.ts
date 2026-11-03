import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PayrollEngineService } from '../payroll-engine/payroll-engine.service.js';
import { isLegalConcept } from '../payroll-engine/configurable-formulas.js';
import { DEFAULT_FORMULA_STEP, formulaReferences, FUNCTIONAL_STAGES, positionBetween, type SeqStep, STEP_CODE_RE, validateSequence, ZONE_ANCHORS, type Zone } from '../payroll-engine/sequence.js';
import type { ActivatePlanDto, ComparePlanDto, CreatePlanDto, InsertStepDto, MoveStepDto } from './dto/payroll-sequence.dto.js';
import { RegularPayrollService } from '../payroll-run/regular-payroll.service.js';

type Tx = Prisma.TransactionClient | PrismaService;
const DAY = (s: string) => new Date(`${s}T00:00:00Z`);
const prevDay = (d: Date) => new Date(d.getTime() - 86_400_000);
const toStep = (s: { code: string; kind: string; sequence: number; zone: string | null; dependsOn: unknown; name: string | null; functionalStage: string | null; description?: string | null; active?: boolean }): SeqStep & { description?: string | null } => ({
  code: s.code, kind: s.kind as SeqStep['kind'], sequence: s.sequence, zone: s.zone as Zone | null, dependsOn: (s.dependsOn as string[]) ?? [], name: s.name, functionalStage: s.functionalStage, description: s.description ?? null, active: s.active !== false,
});
const NOT_ACTIVE_STATUSES = ['DRAFT', 'TESTING', 'PENDING_APPROVAL', 'APPROVED'] as const;

/**
 * SEQ-001 — Secuenciador configurable de Nómina: planes versionados con vigencia, posición numérica
 * independiente, inserción y movimiento de pasos configurables, validación (dependencias, ciclos,
 * zonas, protecciones legales y resultados disponibles), simulación del orden y activación auditada.
 */
@Injectable()
export class PayrollSequenceService {
  constructor(private readonly prisma: PrismaService, private readonly engine: PayrollEngineService, private readonly payroll: RegularPayrollService) {}

  private event(tx: Tx, planId: string, action: string, user: AuthenticatedUser | null, detail: Record<string, unknown>) {
    return tx.payrollSequenceEvent.create({ data: { planId, action, detail: detail as Prisma.InputJsonValue, performedBy: user?.email ?? null } });
  }

  private async plan(id: string) {
    const p = await this.prisma.payrollSequencePlan.findUnique({ where: { id }, include: { steps: { orderBy: { sequence: 'asc' } } } });
    if (!p) throw new NotFoundException('Plan de secuencia no encontrado');
    return p;
  }

  private async draft(id: string) {
    const p = await this.plan(id);
    if (p.status !== 'BORRADOR') throw new BadRequestException(`El plan v${p.version} está ${p.status}: solo un borrador se modifica (cree una nueva versión)`);
    return p;
  }

  /** Fórmulas que se ejecutarán (vigentes a la fecha o futuras, más borradores ligados a pasos), con el paso que las evalúa. */
  private async formulaRefs(on: Date | null) {
    const rows = await this.prisma.payrollFormula.findMany({
      where: { concept: { isActive: true }, OR: [
        { status: { in: ['ACTIVE', 'INACTIVE'] }, OR: [{ effectiveTo: null }, ...(on ? [{ effectiveTo: { gte: on } }] : [])] },
        { status: { in: ['DRAFT', 'TESTING', 'PENDING_APPROVAL', 'APPROVED'] }, sequenceStepCode: { not: null } },
      ] },
      select: { id: true, version: true, stage: true, status: true, sequenceStepCode: true, formulaExpression: true, condition: true, dependsOn: true, concept: { select: { code: true, isSystem: true } } },
    });
    // Las fórmulas de conceptos legales nunca se aplican (las calcula el algoritmo legal): no cuentan.
    return rows.filter((f) => !isLegalConcept(f.concept)).map((f) => ({ formulaId: f.id, version: f.version, conceptCode: f.concept.code, pending: !['ACTIVE', 'INACTIVE'].includes(f.status), stage: f.stage, stepCode: f.sequenceStepCode ?? DEFAULT_FORMULA_STEP[(f.stage === 'POST' ? 'POST' : 'PRE') as Zone], references: formulaReferences(f.formulaExpression, f.condition, f.dependsOn ?? []) }));
  }

  private async validation(p: { engineRegime: string; steps: Parameters<typeof toStep>[0][]; effectiveFrom?: Date | null }, on?: Date | null) {
    return validateSequence({ steps: p.steps.map(toStep), ...this.engine.algorithmCatalog(p.engineRegime), formulas: await this.formulaRefs(on ?? p.effectiveFrom ?? null) });
  }

  // ── Consulta ───────────────────────────────────────────────────────────
  async catalog(regime = 'CODIGO_TRABAJO') {
    const c = this.engine.algorithmCatalog(regime);
    // Pasos configurables de planes activos o en borrador: destino posible de una fórmula.
    const steps = await this.prisma.payrollSequenceStep.findMany({ where: { kind: 'CONFIGURABLE', plan: { engineRegime: regime, status: { in: ['ACTIVO', 'BORRADOR'] } } }, select: { code: true, name: true, zone: true, functionalStage: true, sequence: true, plan: { select: { version: true, status: true } } }, orderBy: { sequence: 'asc' } });
    return { ...c, zones: Object.fromEntries(Object.entries(ZONE_ANCHORS).map(([z, a]) => [z, { ...a, functionalStages: FUNCTIONAL_STAGES[z as Zone] }])),
      configurableSteps: steps.map((s) => ({ code: s.code, name: s.name, zone: s.zone, functionalStage: s.functionalStage, sequence: s.sequence, planVersion: s.plan.version, planStatus: s.plan.status })) };
  }

  async list(regime = 'CODIGO_TRABAJO') {
    const rows = await this.prisma.payrollSequencePlan.findMany({ where: { engineRegime: regime }, orderBy: { version: 'desc' }, include: { _count: { select: { steps: true } }, steps: { where: { kind: 'CONFIGURABLE' }, select: { code: true, active: true } } } });
    return rows.map(({ _count, steps, ...p }) => ({ ...p, effectiveFrom: p.effectiveFrom ? dayOfDate(p.effectiveFrom) : null, effectiveTo: p.effectiveTo ? dayOfDate(p.effectiveTo) : null, steps: _count.steps, configurable: steps.map((s) => (s.active ? s.code : `${s.code} (desactivado)`)) }));
  }

  async get(id: string) {
    const p = await this.plan(id);
    const events = await this.prisma.payrollSequenceEvent.findMany({ where: { planId: id }, orderBy: { performedAt: 'asc' } });
    const v = await this.validation(p);
    const catalog = new Map(this.engine.algorithmCatalog(p.engineRegime).algorithms.map((a) => [a.code, a]));
    // SEQ-002: versiones de fórmula ligadas a cada paso configurable (se editan en el Maestro de conceptos).
    const cfg = p.steps.filter((s) => s.kind === 'CONFIGURABLE').map((s) => s.code);
    const formulas = cfg.length ? await this.prisma.payrollFormula.findMany({
      where: { sequenceStepCode: { in: cfg }, status: { not: 'REJECTED' } }, orderBy: [{ sequenceStepCode: 'asc' }, { conceptId: 'asc' }, { version: 'desc' }],
      select: { id: true, version: true, status: true, stage: true, sequenceStepCode: true, formulaExpression: true, condition: true, dependsOn: true, effectiveFrom: true, effectiveTo: true, rounding: true, concept: { select: { id: true, code: true, name: true, type: true } } },
    }) : [];
    return {
      ...p, effectiveFrom: p.effectiveFrom ? dayOfDate(p.effectiveFrom) : null, effectiveTo: p.effectiveTo ? dayOfDate(p.effectiveTo) : null,
      steps: p.steps.map((s) => ({ ...toStep(s), id: s.id, description: s.description ?? catalog.get(s.code)?.description ?? null, algorithmVersion: catalog.get(s.code)?.version ?? null,
        formulas: formulas.filter((f) => f.sequenceStepCode === s.code).map((f) => ({ ...f, effectiveFrom: dayOfDate(f.effectiveFrom), effectiveTo: f.effectiveTo ? dayOfDate(f.effectiveTo) : null })) })),
      validation: v, events,
    };
  }

  /**
   * Simulación del orden de ejecución: el orden completo, posición a posición, que ejecutaría el motor
   * con este plan (con dependencias efectivas, zona, etapa funcional y fórmulas ligadas) y su validación.
   */
  async simulate(id: string) {
    const p = await this.plan(id);
    const v = await this.validation(p);
    const built = this.engine.buildPlan(p.engineRegime, p.steps.map(toStep));
    return { planId: p.id, version: p.version, status: p.status, executable: !!built.algorithms, errors: v.errors, warnings: v.warnings,
      order: v.order.map((o) => ({ ...o, executes: built.algorithms ? built.algorithms[o.position - 1]?.code === o.code : false })) };
  }

  /** Plan efectivo a una fecha (el que usaría el cálculo de un período que cierra ese día). */
  async effective(regime: string, on: string) {
    const p = await this.prisma.payrollSequencePlan.findFirst({
      where: { engineRegime: regime, status: 'ACTIVO', effectiveFrom: { lte: DAY(on) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: DAY(on) } }] },
      include: { steps: { orderBy: { sequence: 'asc' } } },
    });
    const { algorithms } = await this.engine.executionPlan(regime, DAY(on));
    return { on, plan: p ? { id: p.id, version: p.version } : null, order: algorithms.map((a, i) => ({ position: i + 1, code: a.code, version: a.version, sequence: p?.steps.find((s) => s.code === a.code)?.sequence ?? null, kind: a.kind ?? 'LEGAL', dependsOn: a.dependsOn })) };
  }

  /**
   * SEQ-002 — Simulación previa con comparación de resultados: calcula el proceso (sin grabar
   * liquidaciones) con el plan vigente y con este plan, incluidas las versiones de fórmula aún no
   * activas ligadas a sus pasos, y entrega las diferencias por colaborador y concepto.
   */
  async compare(id: string, dto: ComparePlanDto, user: AuthenticatedUser) {
    const p = await this.plan(id);
    if (p.status === 'DESCARTADO') throw new BadRequestException('Un plan descartado no se simula');
    const loaded = await this.payroll.loadProcess(dto.processId);
    if (loaded.process.type !== 'REGULAR') throw new BadRequestException('La comparación se realiza sobre un proceso regular');
    const cfg = p.steps.filter((s) => s.kind === 'CONFIGURABLE').map((s) => s.code);
    const pending = cfg.length ? await this.prisma.payrollFormula.findMany({ where: { sequenceStepCode: { in: cfg }, status: { in: [...NOT_ACTIVE_STATUSES] }, effectiveFrom: { lte: DAY(loaded.period.end) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: DAY(loaded.period.start) } }] }, select: { id: true, version: true, concept: { select: { code: true } } } }) : [];
    const req = { scope: dto.scope, scopeReferenceId: dto.scopeReferenceId, employeeIds: dto.employeeIds };
    const asOf = new Date();
    const before = await this.payroll.calculateScope(loaded, req, asOf);
    const after = await this.payroll.calculateScope(loaded, req, asOf, { sequencePlanId: p.id, formulaIds: pending.map((f) => f.id) });
    const names = new Map((await this.prisma.employee.findMany({ where: { id: { in: before.map((o) => o.employeeId) } }, select: { id: true, firstName: true, lastName: true, rut: true } })).map((e) => [e.id, `${e.rut ?? ''} · ${e.firstName} ${e.lastName}`]));
    type Out = (typeof before)[number]['outcome'];
    const view = (o: Out) => {
      if (o.kind !== 'CALCULATED') return { status: o.kind as string, message: 'message' in o ? (o.message as string) : null, net: null as string | null, lines: new Map<string, number>(), blocks: [] as string[], order: [] as string[], notes: [] as string[] };
      const lines = new Map<string, number>();
      for (const l of o.lines) if (!l.informative) lines.set(l.conceptCode, Math.round(((lines.get(l.conceptCode) ?? 0) + Number(l.amount)) * 100) / 100);
      const t = o.trace as unknown as { algorithms?: { code: string }[]; notes?: string[] };
      const blocks = (o.blocks ?? []).map((b) => (typeof b === 'string' ? b : JSON.stringify(b)));
      return { status: blocks.length ? 'BLOQUEADO' : 'CALCULADO', message: null, net: o.totals.netAmount.toString(), lines, blocks, order: (t.algorithms ?? []).map((a) => a.code), notes: t.notes ?? [] };
    };
    const rows = before.map((b) => {
      const a = after.find((x) => x.employeeId === b.employeeId)!;
      const vb = view(b.outcome), va = view(a.outcome);
      const codes = [...new Set([...vb.lines.keys(), ...va.lines.keys()])].sort();
      const changes = codes.map((c) => ({ conceptCode: c, before: vb.lines.get(c) ?? null, after: va.lines.get(c) ?? null })).filter((x) => x.before !== x.after);
      const net = vb.net !== null && va.net !== null ? Math.round((Number(va.net) - Number(vb.net)) * 100) / 100 : null;
      return { employeeId: b.employeeId, name: names.get(b.employeeId) ?? b.employeeId, before: { status: vb.status, net: vb.net, message: vb.message, blocks: vb.blocks }, after: { status: va.status, net: va.net, message: va.message, blocks: va.blocks, notes: va.notes },
        netDelta: net, changes, changed: changes.length > 0 || vb.status !== va.status, order: va.order };
    });
    const summary = { employees: rows.length, changed: rows.filter((r) => r.changed).length, netDelta: Math.round(rows.reduce((s, r) => s + (r.netDelta ?? 0), 0) * 100) / 100,
      notCalculatedBefore: rows.filter((r) => r.before.status !== 'CALCULADO').length, notCalculatedAfter: rows.filter((r) => r.after.status !== 'CALCULADO').length, simulatedFormulas: pending.map((f) => `${f.concept.code} v${f.version}`) };
    const period = `${loaded.period.year}-${String(loaded.period.month).padStart(2, '0')}`;
    await this.event(this.prisma, id, 'SIMULACION', user, { processId: dto.processId, period, ...summary });
    return { planId: p.id, version: p.version, status: p.status, processId: dto.processId, period, summary, order: rows.find((r) => r.order.length)?.order ?? [], rows };
  }

  // ── Borradores ─────────────────────────────────────────────────────────
  /** Nueva versión en borrador: copia de un plan existente (por defecto el activo más reciente). */
  async create(dto: CreatePlanDto, user: AuthenticatedUser) {
    const regime = dto.engineRegime ?? 'CODIGO_TRABAJO';
    const base = dto.basedOnId ? await this.plan(dto.basedOnId)
      : await this.prisma.payrollSequencePlan.findFirst({ where: { engineRegime: regime, status: 'ACTIVO' }, orderBy: { effectiveFrom: 'desc' }, include: { steps: true } });
    if (!base) throw new BadRequestException('No hay un plan base para copiar');
    if (base.engineRegime !== regime) throw new BadRequestException('El plan base es de otro régimen');
    return this.prisma.$transaction(async (tx) => {
      const last = await tx.payrollSequencePlan.findFirst({ where: { engineRegime: regime }, orderBy: { version: 'desc' }, select: { version: true } });
      const p = await tx.payrollSequencePlan.create({ data: { engineRegime: regime, version: (last?.version ?? 0) + 1, reason: dto.reason.trim(), basedOnId: base.id, createdBy: user?.email ?? null } });
      await tx.payrollSequenceStep.createMany({ data: base.steps.map((s) => ({ planId: p.id, code: s.code, kind: s.kind, sequence: s.sequence, active: s.active, name: s.name, description: s.description, zone: s.zone, functionalStage: s.functionalStage, dependsOn: s.dependsOn as Prisma.InputJsonValue })) });
      await this.event(tx, p.id, 'CREACION', user, { basedOn: { id: base.id, version: base.version }, reason: dto.reason.trim() });
      return p;
    });
  }

  /** Posición solicitada: explícita o entre el paso indicado y el siguiente. */
  private position(p: { steps: { code: string; sequence: number }[] }, dto: { sequence?: number; afterCode?: string }, self?: string) {
    if (dto.sequence !== undefined) return dto.sequence;
    if (!dto.afterCode) throw new BadRequestException('Indique la posición (sequence) o el paso después del cual se ubica (afterCode)');
    const steps = p.steps.filter((s) => s.code !== self).sort((a, b) => a.sequence - b.sequence);
    const i = steps.findIndex((s) => s.code === dto.afterCode);
    if (i < 0) throw new BadRequestException(`El paso ${dto.afterCode} no existe en el plan`);
    const next = steps[i + 1];
    const n = next ? positionBetween(steps[i].sequence, next.sequence) : steps[i].sequence + 100;
    if (n === null) throw new ConflictException(`No hay una posición entera libre entre ${steps[i].code} (${steps[i].sequence}) y ${next!.code} (${next!.sequence}): renumere los pasos`);
    return n;
  }

  /** Inserta un paso configurable (CFG-*) en el borrador. */
  async insert(id: string, dto: InsertStepDto, user: AuthenticatedUser) {
    const p = await this.draft(id);
    const code = dto.code.trim().toUpperCase();
    if (!STEP_CODE_RE.test(code)) throw new BadRequestException('El identificador de un paso configurable es CFG-<CÓDIGO> (mayúsculas, números o guion)');
    if (p.steps.some((s) => s.code === code)) throw new ConflictException(`El paso ${code} ya existe en el plan`);
    const sequence = this.position(p, dto);
    const data = { planId: id, code, kind: 'CONFIGURABLE', sequence, name: dto.name.trim(), description: dto.description?.trim() || null, zone: dto.zone, functionalStage: dto.functionalStage, dependsOn: [...new Set(dto.dependsOn ?? [])] as Prisma.InputJsonValue };
    // Se valida el plan resultante antes de guardar (dependencias, ciclos y zona); las advertencias no impiden guardar.
    const v = validateSequence({ steps: [...p.steps.map(toStep), toStep({ ...data, dependsOn: data.dependsOn })], ...this.engine.algorithmCatalog(p.engineRegime) });
    if (!v.ok) throw new BadRequestException(v.errors.join(' · '));
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.payrollSequenceStep.create({ data });
      await this.event(tx, id, 'INSERCION', user, { code, sequence, zone: dto.zone, functionalStage: dto.functionalStage, dependsOn: dto.dependsOn ?? [], afterCode: dto.afterCode ?? null });
      return s;
    });
  }

  /** Mueve (o edita) un paso del borrador. Los LEGAL/CORE solo se renumeran sin alterar su orden relativo. */
  async move(id: string, code: string, dto: MoveStepDto, user: AuthenticatedUser) {
    const p = await this.draft(id);
    const cur = p.steps.find((s) => s.code === code);
    if (!cur) throw new NotFoundException(`El paso ${code} no existe en el plan`);
    if (cur.kind !== 'CONFIGURABLE' && (dto.name !== undefined || dto.description !== undefined || dto.zone !== undefined || dto.functionalStage !== undefined || dto.dependsOn !== undefined || dto.active !== undefined)) {
      throw new BadRequestException(`${code} es un algoritmo ${cur.kind === 'LEGAL' ? 'legal' : 'de núcleo'} implementado en el motor: solo puede renumerarse (sus dependencias y su cálculo no se editan)`);
    }
    const sequence = dto.sequence !== undefined || dto.afterCode ? this.position(p, dto, code) : cur.sequence;
    const next = { ...cur, sequence, active: dto.active ?? cur.active, name: dto.name?.trim() ?? cur.name, description: dto.description !== undefined ? dto.description?.trim() || null : cur.description, zone: dto.zone ?? cur.zone, functionalStage: dto.functionalStage ?? cur.functionalStage, dependsOn: dto.dependsOn ?? (cur.dependsOn as string[]) };
    const v = validateSequence({ steps: p.steps.map((s) => (s.code === code ? toStep(next) : toStep(s))), ...this.engine.algorithmCatalog(p.engineRegime) });
    if (!v.ok) throw new BadRequestException(v.errors.join(' · '));
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.payrollSequenceStep.update({ where: { id: cur.id }, data: { sequence, active: next.active, name: next.name, description: next.description, zone: next.zone, functionalStage: next.functionalStage, dependsOn: next.dependsOn as Prisma.InputJsonValue } });
      const action = dto.active !== undefined && dto.active !== cur.active ? (dto.active ? 'ACTIVACION_PASO' : 'DESACTIVACION_PASO') : sequence !== cur.sequence ? 'MOVIMIENTO' : 'EDICION';
      await this.event(tx, id, action, user, { code, from: cur.sequence, to: sequence, changes: Object.keys(dto), before: { name: cur.name, zone: cur.zone, functionalStage: cur.functionalStage, dependsOn: cur.dependsOn, active: cur.active }, after: { name: next.name, zone: next.zone, functionalStage: next.functionalStage, dependsOn: next.dependsOn, active: next.active } });
      return s;
    });
  }

  /** Quita un paso configurable del borrador (sin fórmulas ligadas que dejarían de calcularse). */
  async remove(id: string, code: string, user: AuthenticatedUser) {
    const p = await this.draft(id);
    const cur = p.steps.find((s) => s.code === code);
    if (!cur) throw new NotFoundException(`El paso ${code} no existe en el plan`);
    if (cur.kind !== 'CONFIGURABLE') throw new BadRequestException('Los algoritmos legales y de núcleo no se quitan del plan');
    if (p.steps.some((s) => ((s.dependsOn as string[]) ?? []).includes(code))) throw new ConflictException(`Otro paso depende de ${code}`);
    return this.prisma.$transaction(async (tx) => {
      await tx.payrollSequenceStep.delete({ where: { id: cur.id } });
      await this.event(tx, id, 'RETIRO', user, { code, sequence: cur.sequence });
      return { removed: code };
    });
  }

  /** Activación: plan válido (incluidas las fórmulas), sin afectar períodos de Nómina cerrados; cierra la vigencia del anterior. */
  async activate(id: string, dto: ActivatePlanDto, user: AuthenticatedUser) {
    const p = await this.draft(id);
    const from = dto.effectiveFrom;
    const v = await this.validation(p, from);
    if (!v.ok) throw new BadRequestException(`El plan no es válido: ${v.errors.join(' · ')}`);
    const closed = await this.prisma.payrollProcess.findFirst({ where: { status: 'CLOSED' }, orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }], select: { payrollPeriod: { select: { year: true, month: true } } } });
    if (closed) {
      const end = new Date(Date.UTC(closed.payrollPeriod.year, closed.payrollPeriod.month, 0));
      if (from <= end) throw new ConflictException(`La vigencia desde ${dayOfDate(from)} afecta períodos de Nómina cerrados (hasta ${dayOfDate(end)}): un plan nuevo rige desde un período abierto`);
    }
    return this.prisma.$transaction(async (tx) => {
      const prev = await tx.payrollSequencePlan.findMany({ where: { engineRegime: p.engineRegime, status: 'ACTIVO', OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }] } });
      for (const x of prev) {
        if (x.effectiveFrom! >= from) throw new ConflictException(`El plan v${x.version} rige desde ${dayOfDate(x.effectiveFrom!)}: la nueva vigencia debe ser posterior`);
        await tx.payrollSequencePlan.update({ where: { id: x.id }, data: { effectiveTo: prevDay(from), updatedAt: new Date() } });
        await this.event(tx, x.id, 'CIERRE_VIGENCIA', user, { effectiveTo: dayOfDate(prevDay(from)), replacedBy: { id: p.id, version: p.version } });
      }
      const r = await tx.payrollSequencePlan.update({ where: { id }, data: { status: 'ACTIVO', effectiveFrom: from, activatedBy: user?.email ?? null, activatedAt: new Date(), updatedAt: new Date(), reason: dto.reason?.trim() || p.reason } });
      await this.event(tx, id, 'ACTIVACION', user, { effectiveFrom: dayOfDate(from), order: v.order.map((o) => `${o.sequence}:${o.code}`), warnings: v.warnings });
      return r;
    });
  }

  async discard(id: string, reason: string, user: AuthenticatedUser) {
    const p = await this.draft(id);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.payrollSequencePlan.update({ where: { id: p.id }, data: { status: 'DESCARTADO', updatedAt: new Date() } });
      await this.event(tx, id, 'DESCARTE', user, { reason: reason.trim() });
      return r;
    });
  }
}
