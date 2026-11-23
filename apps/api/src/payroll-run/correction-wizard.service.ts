import { EmployerScopeService } from '../common/security/employer-scope.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PayrollGateService } from '../payroll-calendar/payroll-gate.service.js';
import { PayrollProcessesService } from '../payroll-calendar/payroll-processes.service.js';
import { dayOf } from '../payroll-calendar/gates.js';
import { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { CorrectionPayrollService } from './correction-payroll.service.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { calculationStale, circuitErrors, compareConcepts, hasPermission, MIN_REASON, nextApproval, reasonValid, wizardSteps, type CircuitLevel, type Decision } from './correction-workflow.js';

const OPEN = ['DRAFT', 'CALCULATED', 'APPROVED'] as const;
const P = { request: 'payroll.correction.request', close: 'payroll.correction.close' };
const name = (e: { firstName: string; lastName: string }) => `${e.firstName} ${e.lastName}`.trim();
const actorOf = (u: AuthenticatedUser) => ({ userId: u.userId, email: u.email, role: u.role, permissions: u.permissions ?? [] });

/**
 * Asistente operativo de nóminas de corrección (COR-01): crear → seleccionar
 * colaboradores → calcular (motor existente, por diferencias B7) → revisar, aprobar por
 * circuito y cerrar. Cada operación queda en la bitácora inmutable con usuario, fecha y
 * hora, motivo y resultado. Nunca modifica la nómina regular ni sus liquidaciones.
 */
@Injectable()
export class CorrectionWizardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: PayrollGateService,
    private readonly processes: PayrollProcessesService,
    private readonly corrections: CorrectionPayrollService,
    private readonly identity: IdentityService,
    private readonly scope: EmployerScopeService,
    private readonly reader: DataClassReader,
  ) {}

  /**
   * SEG-ID: segregación por PERSONA (todas sus cuentas y fichas). Quien aprueba debe tener identidad
   * (RUN), no puede ser la persona que solicitó o calculó, ni haber decidido otro nivel, ni ser beneficiaria.
   */
  private async identityReasons(user: AuthenticatedUser, p: { id: string; createdBy: string | null }, deciders: Array<{ userId: string }>, mode: 'approve' | 'close') {
    const reasons: string[] = [];
    const me = await this.identity.resolve({ userId: user.userId, email: user.email, employeeId: user.employeeId });
    if (!me.ruts.size) reasons.push('Su cuenta no tiene identidad (RUN) registrada: solicite al administrador de seguridad que la registre');
    if (mode === 'approve') {
      for (const r of await this.requesters(p)) if (me.emails.has(r.toLowerCase()) && r.toLowerCase() !== user.email.toLowerCase()) { reasons.push('Usted (con otra cuenta) solicitó o calculó esta corrección'); break; }
      if (deciders.some((d) => d.userId !== user.userId && me.userIds.has(d.userId))) reasons.push('Usted (con otra cuenta) ya decidió otro nivel de este cálculo');
    }
    const selection = await this.prisma.payrollCorrectionEmployee.findMany({ where: { processId: p.id }, select: { employeeId: true } });
    try { await this.identity.assertNotOwnEmployees(user, selection.map((s) => s.employeeId), 'x'); } catch { reasons.push('Usted está incluido en esta corrección: no puede aprobarla ni cerrarla'); }
    return reasons;
  }

  private log(processId: string | null, operation: string, user: AuthenticatedUser, result: 'OK' | 'ERROR', reason?: string | null, detail?: unknown, tx: Prisma.TransactionClient | PrismaService = this.prisma) {
    return tx.payrollCorrectionLog.create({
      data: { processId, operation, result, userId: user.userId, userEmail: user.email, reason: reason?.slice(0, 500) ?? null, detail: (detail ?? undefined) as Prisma.InputJsonValue },
    });
  }

  /** Ejecuta la operación y la registra en la bitácora (también si falla). */
  private async audited<T>(processId: string | null, operation: string, user: AuthenticatedUser, reason: string | null | undefined, fn: () => Promise<T>, detail?: (r: T) => unknown): Promise<T> {
    try {
      const r = await fn();
      await this.log(processId, operation, user, 'OK', reason, detail ? detail(r) : undefined);
      return r;
    } catch (err) {
      await this.log(processId, operation, user, 'ERROR', reason, { error: (err as Error).message }).catch(() => undefined);
      (err as { __logged?: boolean }).__logged = true;
      throw err;
    }
  }

  /** Intentos rechazados (permisos, segregación, estado, ventana) también quedan en la bitácora. */
  private async tracked<T>(processId: string, operation: string, user: AuthenticatedUser, reason: string | null | undefined, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (!(err as { __logged?: boolean }).__logged) {
        await this.log(processId, operation, user, 'ERROR', reason, { error: (err as Error).message, denegado: true }).catch(() => undefined);
      }
      throw err;
    }
  }

  private require(user: AuthenticatedUser, code: string, label: string) {
    if (!hasPermission(actorOf(user), code)) throw new ForbiddenException(`${label}: requiere el permiso ${code}`);
  }

  private async correction(id: string) {
    const p = await this.prisma.payrollProcess.findUnique({ where: { id }, include: { regularProcess: { select: { id: true, status: true } } } });
    if (!p || p.type !== 'CORRECTION' || !p.regularProcessId) throw new NotFoundException('Nómina de corrección no encontrada');
    return p;
  }

  private assertEditable(p: { status: string }) {
    if (!['DRAFT', 'CALCULATED'].includes(p.status)) throw new ConflictException('La corrección ya no admite cambios (está aprobada, cerrada o anulada)');
  }

  /** Ventana de corrección del calendario (aprobar y cerrar también la respetan). */
  private async windowReasons(p: { payrollPeriodId: string; legalEntityId: string; laborRegimeId: string; regularProcess?: { status: string } | null }) {
    const cal = await this.gate.calendarFor(p.payrollPeriodId, p.legalEntityId, p.laborRegimeId);
    const today = this.gate.today();
    const reasons: string[] = [];
    if (!cal) reasons.push('El período no tiene calendario de nómina para este empleador y régimen');
    else if (today < dayOf(cal.correctionFrom)) reasons.push(`La ventana de corrección abre el ${dayOf(cal.correctionFrom)}`);
    else if (today > dayOf(cal.correctionTo)) reasons.push(`La ventana de corrección cerró el ${dayOf(cal.correctionTo)}`);
    if (p.regularProcess && p.regularProcess.status !== 'CLOSED') reasons.push('La nómina regular asociada no está cerrada');
    return reasons;
  }

  async circuitFor(legalEntityId: string) {
    const circuits = await this.prisma.payrollCorrectionCircuit.findMany({ where: { active: true, OR: [{ legalEntityId }, { legalEntityId: null }] } });
    const circuit = circuits.find((c) => c.legalEntityId === legalEntityId) ?? circuits.find((c) => c.legalEntityId === null);
    if (!circuit) return null;
    const levels = await this.prisma.payrollCorrectionCircuitLevel.findMany({ where: { circuitId: circuit.id }, orderBy: { level: 'asc' } });
    return { ...circuit, scope: circuit.legalEntityId ? 'EMPLEADOR' : 'COMUN', levels: levels.map((l) => ({ level: l.level, label: l.label, permissionCode: l.permissionCode })) as CircuitLevel[] };
  }

  async saveCircuit(dto: { legalEntityId?: string | null; name: string; levels: CircuitLevel[] }, user: AuthenticatedUser) {
    const errors = circuitErrors(dto.levels);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    const known = await this.prisma.accessPermission.findMany({ where: { code: { in: dto.levels.map((l) => l.permissionCode) } }, select: { code: true } });
    const missing = dto.levels.filter((l) => !known.some((k) => k.code === l.permissionCode));
    if (missing.length) throw new BadRequestException(`Permiso inexistente: ${missing.map((m) => m.permissionCode).join(', ')}`);
    const legalEntityId = dto.legalEntityId || null;
    return this.audited(null, 'CIRCUITO_GUARDAR', user, dto.name, () => this.prisma.$transaction(async (tx) => {
      // El circuito anterior se desactiva (se conserva: las aprobaciones históricas lo referencian).
      await tx.payrollCorrectionCircuit.updateMany({ where: { legalEntityId, active: true }, data: { active: false, updatedBy: user.email, updatedAt: new Date() } });
      const c = await tx.payrollCorrectionCircuit.create({ data: { legalEntityId, name: dto.name.trim(), active: true, createdBy: user.email } });
      await tx.payrollCorrectionCircuitLevel.createMany({ data: dto.levels.map((l) => ({ circuitId: c.id, level: l.level, label: l.label.trim(), permissionCode: l.permissionCode.trim() })) });
      return c;
    }), (c) => ({ circuitId: c.id, legalEntityId, levels: dto.levels }));
  }

  /** Correcciones abiertas (para «Continuar corrección»). */
  async open(payrollPeriodId?: string) {
    const rows = await this.prisma.payrollProcess.findMany({
      where: { type: 'CORRECTION', status: { in: [...OPEN] }, payrollPeriodId: payrollPeriodId || undefined, ...(await this.scope.where('legalEntityId')) },
      include: { payrollPeriod: { select: { code: true } }, legalEntity: { select: { name: true } }, laborRegime: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return Promise.all(rows.map(async (r) => ({ id: r.id, correctionNumber: r.correctionNumber, status: r.status, period: r.payrollPeriod.code, legalEntity: r.legalEntity.name, laborRegime: r.laborRegime.name, description: r.description, ...(await this.stepsOf(r)) })));
  }

  private async lastRun(processId: string) {
    return this.prisma.payrollRun.findFirst({ where: { processId, status: { not: 'RUNNING' } }, orderBy: [{ runNumber: 'desc' }, { createdAt: 'desc' }] });
  }

  private async selectionChangedAt(processId: string) {
    const [sel, ops] = await Promise.all([
      this.prisma.payrollCorrectionEmployee.aggregate({ where: { processId }, _max: { addedAt: true } }),
      this.prisma.payrollCorrectionLog.aggregate({ where: { processId, operation: 'COLABORADORES_RETIRAR', result: 'OK' }, _max: { createdAt: true } }),
    ]);
    const d = [sel._max.addedAt, ops._max.createdAt].filter((x): x is Date => !!x).sort((a, b) => b.getTime() - a.getTime());
    return d[0] ?? null;
  }

  private async stepsOf(p: { id: string; status: string; description: string | null }) {
    const [count, run, changed] = await Promise.all([this.prisma.payrollCorrectionEmployee.count({ where: { processId: p.id } }), this.lastRun(p.id), this.selectionChangedAt(p.id)]);
    const facts = { status: p.status, reason: p.description, selectedCount: count, lastRun: run && { status: run.status, createdAt: run.createdAt }, selectionChangedAt: changed };
    return { ...wizardSteps(facts), selectedCount: count, stale: calculationStale(facts) };
  }

  /** Etapa 1: crea la corrección o devuelve la abierta existente (sin duplicar). */
  async create(dto: { payrollPeriodId: string; legalEntityId: string; laborRegimeId: string; reason: string }, user: AuthenticatedUser) {
    this.require(user, P.request, 'Crear corrección');
    if (!reasonValid(dto.reason)) throw new BadRequestException(`El motivo es obligatorio (mínimo ${MIN_REASON} caracteres)`);
    const regular = await this.gate.findRegular(dto.legalEntityId, dto.payrollPeriodId, dto.laborRegimeId);
    if (!regular) throw new BadRequestException('No existe la nómina regular de ese período, empleador y régimen jurídico');
    const open = await this.prisma.payrollProcess.findFirst({ where: { regularProcessId: regular.id, type: 'CORRECTION', status: { in: [...OPEN] } } });
    if (open) return { id: open.id, existing: true, correctionNumber: open.correctionNumber };
    let created: Awaited<ReturnType<PayrollProcessesService['createCorrection']>>;
    try {
      created = await this.processes.createCorrection(regular.id, dto.reason.trim(), user.email);
    } catch (err) {
      await this.log(null, 'CREAR', user, 'ERROR', dto.reason, { regularId: regular.id, error: (err as Error).message }).catch(() => undefined);
      throw err;
    }
    await this.log(created.id, 'CREAR', user, 'OK', dto.reason, { correctionNumber: created.correctionNumber, regularId: regular.id });
    return { id: created.id, existing: false, correctionNumber: created.correctionNumber };
  }

  async updateReason(id: string, reason: string, user: AuthenticatedUser) {
    return this.tracked(id, 'MOTIVO', user, reason, async () => {
      this.require(user, P.request, 'Motivo de la corrección');
      const p = await this.correction(id);
      this.assertEditable(p);
      if (!reasonValid(reason)) throw new BadRequestException(`El motivo es obligatorio (mínimo ${MIN_REASON} caracteres)`);
      await this.audited(id, 'MOTIVO', user, reason, () => this.prisma.payrollProcess.update({ where: { id }, data: { description: reason.trim().slice(0, 300) } }), () => ({ anterior: p.description, nuevo: reason.trim() }));
      return this.state(id, user);
    });
  }

  /**
   * Etapa 2: colaboradores elegibles (de la nómina regular o con antecedentes del empleador y régimen vigentes en el período).
   * La población sale SOLO de las Clases de Datos (CTR.EMPLEADOR y CTR.REGIMEN), igual que el cálculo: nunca de la tabla de contratos.
   */
  async candidates(id: string, q?: string) {
    const p = await this.correction(id);
    const period = await this.prisma.payrollPeriod.findUniqueOrThrow({ where: { id: p.payrollPeriodId } });
    const start = dayOf(new Date(Date.UTC(period.year, period.month - 1, 1)));
    const end = dayOf(new Date(Date.UTC(period.year, period.month, 0)));
    const [regularResults, contracts, selected, pending] = await Promise.all([
      this.prisma.payrollResult.findMany({ where: { processId: p.regularProcessId!, isCurrent: true }, select: { employeeId: true, netAmount: true, status: true } }),
      this.reader.contractsInScope({ legalEntityId: p.legalEntityId, laborRegimeId: p.laborRegimeId, from: start, to: end }),
      this.prisma.payrollCorrectionEmployee.findMany({ where: { processId: id } }),
      this.prisma.integrationRetroactivity.findMany({ where: { processId: p.regularProcessId!, status: 'PENDING_CORRECTION' }, select: { employeeId: true } }),
    ]);
    const ids = [...new Set([...regularResults.map((r) => r.employeeId), ...contracts.map((c) => c.employeeId)])];
    const employees = await this.prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, rut: true, firstName: true, lastName: true } });
    const term = (q ?? '').trim().toLowerCase();
    const norm = (s: string) => s.replace(/[.\-\s]/g, '').toLowerCase();
    return employees
      .filter((e) => !term || name(e).toLowerCase().includes(term) || (e.rut && norm(e.rut).includes(norm(term))))
      .map((e) => {
        const r = regularResults.find((x) => x.employeeId === e.id);
        return { employeeId: e.id, rut: e.rut, name: name(e), inRegular: !!r, regularNet: r?.netAmount.toString() ?? null, pendingRetroactivity: pending.some((x) => x.employeeId === e.id), selected: selected.some((s) => s.employeeId === e.id) };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  async addEmployees(id: string, dto: { employeeIds?: string[]; all?: boolean }, user: AuthenticatedUser) {
    return this.tracked(id, 'COLABORADORES_AGREGAR', user, null, async () => {
      this.require(user, P.request, 'Seleccionar colaboradores');
      const p = await this.correction(id);
      this.assertEditable(p);
      const eligible = (await this.candidates(id)).map((c) => c.employeeId);
      const wanted = dto.all ? eligible : [...new Set(dto.employeeIds ?? [])];
      if (!wanted.length) throw new BadRequestException('Indique al menos un colaborador');
      await this.identity.assertNotOwnEmployees(user, wanted, 'no puede incluirse a sí mismo en una corrección; debe hacerlo otra persona');
      const invalid = wanted.filter((e) => !eligible.includes(e));
      if (invalid.length) throw new BadRequestException('Hay colaboradores que no pertenecen al empleador y régimen de la nómina corregida');
      const r = await this.audited(id, 'COLABORADORES_AGREGAR', user, dto.all ? 'Todos los colaboradores del proceso' : null, () =>
        this.prisma.payrollCorrectionEmployee.createMany({ data: wanted.map((employeeId) => ({ processId: id, employeeId, addedBy: user.email })), skipDuplicates: true }), (x) => ({ agregados: x.count, solicitados: wanted.length }));
      return { added: r.count, state: await this.state(id, user) };
    });
  }

  async removeEmployees(id: string, employeeIds: string[], user: AuthenticatedUser) {
    return this.tracked(id, 'COLABORADORES_RETIRAR', user, null, async () => {
      this.require(user, P.request, 'Seleccionar colaboradores');
      const p = await this.correction(id);
      this.assertEditable(p);
      if (!employeeIds?.length) throw new BadRequestException('Indique al menos un colaborador');
      const r = await this.audited(id, 'COLABORADORES_RETIRAR', user, null, () => this.prisma.payrollCorrectionEmployee.deleteMany({ where: { processId: id, employeeId: { in: employeeIds } } }), (x) => ({ retirados: x.count, employeeIds }));
      return { removed: r.count, state: await this.state(id, user) };
    });
  }

  /** Etapa 3: cálculo con el motor existente sobre la selección (por diferencias, sin tocar la regular). */
  async calculate(id: string, user: AuthenticatedUser) {
    return this.tracked(id, 'CALCULAR', user, null, async () => {
      this.require(user, P.request, 'Calcular corrección');
      const p = await this.correction(id);
      this.assertEditable(p);
      if (!reasonValid(p.description)) throw new BadRequestException(`Complete el motivo de la corrección (mínimo ${MIN_REASON} caracteres) antes de calcular`);
      const selection = await this.prisma.payrollCorrectionEmployee.findMany({ where: { processId: id }, select: { employeeId: true } });
      if (!selection.length) throw new BadRequestException('Seleccione al menos un colaborador antes de calcular');
      await this.identity.assertNotOwnEmployees(user, selection.map((s) => s.employeeId), 'no puede calcular una corrección en la que usted está incluido; debe hacerlo otra persona');
      const result = await this.audited(id, 'CALCULAR', user, p.description, () => this.corrections.calculate(id, { employeeIds: selection.map((s) => s.employeeId), description: `Asistente de corrección N° ${p.correctionNumber}` }, user.email),
        (r) => ({ runId: r.runId, seleccionados: r.selected, conDiferencia: r.calculated, sinDiferencia: r.noDifference, errores: r.errors }));
      return { result, state: await this.state(id, user) };
    });
  }

  /** Etapa 4: comparación original / recalculada / diferencia por concepto y rubro, por colaborador. */
  async comparison(id: string) {
    const p = await this.correction(id);
    const run = await this.lastRun(id);
    const selection = await this.prisma.payrollCorrectionEmployee.findMany({ where: { processId: id } });
    const employeeIds = [...new Set([...selection.map((s) => s.employeeId), ...(run ? (await this.prisma.payrollRunItem.findMany({ where: { payrollRunId: run.id }, select: { employeeId: true } })).map((i) => i.employeeId) : [])])];
    const [employees, items, own] = await Promise.all([
      this.prisma.employee.findMany({ where: { id: { in: employeeIds } }, select: { id: true, rut: true, firstName: true, lastName: true } }),
      run ? this.prisma.payrollRunItem.findMany({ where: { payrollRunId: run.id } }) : Promise.resolve([]),
      this.prisma.payrollResult.findMany({ where: { processId: id, isCurrent: true }, include: { details: true } }),
    ]);
    const rows: Array<{ differenceNet: string } & Record<string, unknown>> = [];
    for (const e of employees.sort((a, b) => name(a).localeCompare(name(b), 'es'))) {
      const item = items.find((i) => i.employeeId === e.id);
      const mine = own.find((r) => r.employeeId === e.id);
      let original: Array<{ conceptCode: string; conceptName: string; conceptType: 'EARNING' | 'DEDUCTION'; employerCost: boolean; informative: boolean; amount: Prisma.Decimal }> = [];
      let originalNet: string | null = null;
      let priorError: string | null = null;
      try {
        const prior = await this.corrections.prior(p.regularProcessId!, p.correctionNumber!, e.id);
        original = prior.results.flatMap((r) => (r as unknown as { details: typeof original }).details);
        originalNet = prior.totals.netAmount.toString();
      } catch (err) {
        priorError = (err as Error).message;
      }
      const cmp = compareConcepts(original, mine?.details ?? []);
      const status = !item ? 'SIN_CALCULO' : item.errorCode === 'SIN_DIFERENCIA' ? 'SIN_DIFERENCIA' : item.status === 'CALCULATED' ? 'CON_DIFERENCIA' : 'ERROR';
      rows.push({
        employeeId: e.id, rut: e.rut, name: name(e), status, message: status === 'ERROR' ? item?.errorMessage : priorError,
        originalNet, differenceNet: mine?.netAmount.toString() ?? '0',
        recalculatedNet: originalNet !== null ? new Prisma.Decimal(originalNet).plus(mine?.netAmount ?? 0).toString() : null,
        resultId: mine?.id ?? null, resultStatus: mine?.status ?? null,
        lines: cmp.lines.map((l) => ({ conceptCode: l.conceptCode, conceptName: l.conceptName, bucket: l.bucket, original: l.original.toString(), recalculated: l.recalculated.toString(), difference: l.difference.toString() })),
        totals: Object.fromEntries(Object.entries(cmp.totals).map(([k, t]) => [k, Object.fromEntries(Object.entries(t).map(([kk, v]) => [kk, v.toString()]))])),
      });
    }
    const sum = (f: 'differenceNet') => rows.reduce((s, r) => s.plus(r[f]), new Prisma.Decimal(0)).toString();
    return { runId: run?.id ?? null, runNumber: run?.runNumber ?? null, calculatedAt: run?.createdAt ?? null, rows, totalDifferenceNet: sum('differenceNet') };
  }

  private async requesters(p: { id: string; createdBy: string | null }) {
    const runs = await this.prisma.payrollRun.findMany({ where: { processId: p.id }, select: { createdBy: true } });
    return [...new Set([p.createdBy, ...runs.map((r) => r.createdBy)].filter((x): x is string => !!x))];
  }

  async decide(id: string, dto: { decision: 'APROBAR' | 'RECHAZAR'; comment?: string }, user: AuthenticatedUser) {
    return this.tracked(id, dto.decision === 'APROBAR' ? 'APROBAR' : 'RECHAZAR', user, dto.comment, async () => {
      const p = await this.correction(id);
      if (p.status !== 'CALCULATED') throw new ConflictException('Solo se aprueba o rechaza una corrección calculada');
      const window = await this.windowReasons(p);
      if (window.length) throw new BadRequestException(`Aprobación no habilitada: ${window.join('; ')}`);
      const facts = await this.stepsOf(p);
      if (facts.stale) throw new ConflictException('El cálculo no refleja la selección vigente: vuelva a calcular antes de aprobar');
      const run = (await this.lastRun(id))!;
      const circuit = await this.circuitFor(p.legalEntityId);
      if (!circuit || circuitErrors(circuit.levels).length) throw new ConflictException('No hay un circuito de aprobación válido (mínimo 2 niveles) para este empleador');
      const decisions = (await this.prisma.payrollCorrectionApproval.findMany({ where: { runId: run.id } })) as unknown as Decision[];
      const next = nextApproval(circuit.levels, decisions, actorOf(user), await this.requesters(p));
      if (!next.canDecide || !next.next) throw new ForbiddenException(next.reasons.join('; ') || 'No hay decisiones pendientes');
      const idReasons = await this.identityReasons(user, p, decisions, 'approve');
      if (idReasons.length) throw new ForbiddenException(`Segregación de funciones: ${idReasons.join('; ')}`);
      if (dto.decision === 'RECHAZAR' && (dto.comment ?? '').trim().length < MIN_REASON) throw new BadRequestException(`El rechazo requiere un motivo (mínimo ${MIN_REASON} caracteres)`);
      const level = next.next;
      const approvesAll = dto.decision === 'APROBAR' && level.level === Math.max(...circuit.levels.map((l) => l.level));
      await this.audited(id, dto.decision === 'APROBAR' ? 'APROBAR' : 'RECHAZAR', user, dto.comment, () => this.prisma.$transaction(async (tx) => {
        await tx.payrollCorrectionApproval.create({ data: { processId: id, runId: run.id, circuitId: circuit.id, level: level.level, levelLabel: level.label, decision: dto.decision === 'APROBAR' ? 'APROBADA' : 'RECHAZADA', userId: user.userId, userEmail: user.email, comment: dto.comment?.trim() || null } });
        if (approvesAll) {
          await tx.payrollProcess.update({ where: { id }, data: { status: 'APPROVED' } });
          await tx.payrollProcessEvent.create({ data: { processId: id, fromStatus: 'CALCULATED', toStatus: 'APPROVED', createdBy: user.email, reason: `Circuito de aprobación completo (${circuit.levels.length} niveles) sobre la ejecución N° ${run.runNumber}` } });
        }
      }), () => ({ runId: run.id, nivel: level.level, etiqueta: level.label, circuitoCompleto: approvesAll }));
      return this.state(id, user);
    });
  }

  async close(id: string, reason: string | undefined, user: AuthenticatedUser) {
    return this.tracked(id, 'CERRAR', user, reason, async () => {
      this.require(user, P.close, 'Cierre de la corrección');
      const p = await this.correction(id);
      if (p.status !== 'APPROVED') throw new ConflictException('Solo se cierra una corrección aprobada por su circuito');
      const window = await this.windowReasons(p);
      if (window.length) throw new BadRequestException(`Cierre no habilitado: ${window.join('; ')}`);
      const idReasons = await this.identityReasons(user, p, [], 'close');
      if (idReasons.length) throw new ForbiddenException(`Segregación de funciones: ${idReasons.join('; ')}`);
      await this.audited(id, 'CERRAR', user, reason, () => this.corrections.close(id, user.email, reason), (r) => ({ saldosPorCobrar: r?.receivables.length ?? 0, retroactivasAplicadas: r?.retroApplications.length ?? 0 }));
      return this.state(id, user);
    });
  }

  async cancel(id: string, reason: string, user: AuthenticatedUser) {
    return this.tracked(id, 'ANULAR', user, reason, async () => {
      this.require(user, P.request, 'Anular corrección');
      if (!reasonValid(reason)) throw new BadRequestException(`La anulación requiere un motivo (mínimo ${MIN_REASON} caracteres)`);
      await this.correction(id);
      await this.audited(id, 'ANULAR', user, reason, () => this.processes.transition(id, { to: 'CANCELLED', reason } as never, user.email));
      // Las novedades de una corrección masiva anulada no deben reaparecer en una corrección posterior.
      const mass = await this.prisma.massCorrectionLine.findMany({ where: { correctionProcessId: id, inputId: { not: null } }, select: { inputId: true } });
      if (mass.length) await this.prisma.payrollInput.updateMany({ where: { id: { in: mass.map((m) => m.inputId!) }, status: 'APPROVED' }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
      return this.state(id, user);
    });
  }

  /** Estado completo del asistente: etapa pendiente, avance, colaboradores, cálculo, circuito y bitácora. */
  async state(id: string, user: AuthenticatedUser) {
    const p = await this.correction(id);
    const view = await this.processes.findOne(id);
    const [steps, run, selection, circuit, log, window] = await Promise.all([
      this.stepsOf(p), this.lastRun(id),
      this.prisma.payrollCorrectionEmployee.findMany({ where: { processId: id }, orderBy: { addedAt: 'asc' } }),
      this.circuitFor(p.legalEntityId),
      this.prisma.payrollCorrectionLog.findMany({ where: { processId: id }, orderBy: { createdAt: 'desc' }, take: 100 }),
      this.windowReasons(p),
    ]);
    const employees = await this.prisma.employee.findMany({ where: { id: { in: selection.map((s) => s.employeeId) } }, select: { id: true, rut: true, firstName: true, lastName: true } });
    const decisions = run ? await this.prisma.payrollCorrectionApproval.findMany({ where: { runId: run.id }, orderBy: { level: 'asc' } }) : [];
    const history = await this.prisma.payrollCorrectionApproval.findMany({ where: { processId: id }, orderBy: { createdAt: 'asc' } });
    const actor = actorOf(user);
    const approval = circuit ? nextApproval(circuit.levels, decisions as unknown as Decision[], actor, await this.requesters(p)) : null;
    const editable = ['DRAFT', 'CALCULATED'].includes(p.status);
    const canRequest = hasPermission(actor, P.request);
    const calcReasons = [...(view.gates.correction.allowed ? [] : view.gates.correction.reasons), ...(canRequest ? [] : [`Requiere el permiso ${P.request}`]), ...(reasonValid(p.description) ? [] : ['Complete el motivo']), ...(selection.length ? [] : ['Seleccione colaboradores'])];
    const idApprove = p.status === 'CALCULATED' && approval?.next ? await this.identityReasons(user, p, decisions as unknown as Array<{ userId: string }>, 'approve') : [];
    const idClose = p.status === 'APPROVED' ? await this.identityReasons(user, p, [], 'close') : [];
    const approveReasons = [...idApprove, ...(p.status === 'CALCULATED' ? [] : ['La corrección no está calculada']), ...(steps.stale && p.status === 'CALCULATED' ? ['El cálculo no refleja la selección vigente: recalcule'] : []), ...window, ...(approval?.reasons ?? ['No hay circuito de aprobación configurado'])];
    const closeReasons = [...idClose, ...(p.status === 'APPROVED' ? [] : ['La corrección aún no está aprobada por el circuito']), ...window, ...(hasPermission(actor, P.close) ? [] : [`Requiere el permiso ${P.close}`])];
    const items = run ? await this.prisma.payrollRunItem.findMany({ where: { payrollRunId: run.id }, select: { employeeId: true, status: true, errorCode: true } }) : [];
    return {
      process: view, regular: p.regularProcess, reason: p.description, reasonValid: reasonValid(p.description), minReason: MIN_REASON,
      ...steps,
      selection: selection.map((s) => { const e = employees.find((x) => x.id === s.employeeId); return { employeeId: s.employeeId, rut: e?.rut ?? null, name: e ? name(e) : s.employeeId, addedBy: s.addedBy, addedAt: s.addedAt }; }),
      lastRun: run && { id: run.id, runNumber: run.runNumber, status: run.status, createdBy: run.createdBy, createdAt: run.createdAt, finishedAt: run.finishedAt, selected: run.selectedCount, calculated: run.calculatedCount, inconsistent: run.inconsistentCount,
        noDifference: items.filter((i) => i.errorCode === 'SIN_DIFERENCIA').length, errors: items.filter((i) => i.status !== 'CALCULATED').length },
      circuit, decisions, approvalHistory: history,
      approval: approval && { nextLevel: approval.next, rejected: !!approval.rejected, complete: approval.complete },
      can: {
        edit: editable && canRequest, calculate: editable && calcReasons.length === 0, approve: approveReasons.length === 0, close: closeReasons.length === 0,
        cancel: editable && canRequest,
      },
      reasons: { calculate: calcReasons, approve: approveReasons, close: closeReasons },
      log,
    };
  }
}
