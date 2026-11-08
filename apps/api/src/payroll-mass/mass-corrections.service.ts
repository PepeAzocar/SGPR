import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { readSheet } from '../common/utils/xlsx-reader.js';
import { TargetGroupsService } from '../target-groups/target-groups.service.js';
import { PayrollGateService } from '../payroll-calendar/payroll-gate.service.js';
import { RegularPayrollService } from '../payroll-run/regular-payroll.service.js';
import { CorrectionPayrollService } from '../payroll-run/correction-payroll.service.js';
import { CorrectionWizardService } from '../payroll-run/correction-wizard.service.js';
import { diffTotals, zeroTotals } from '../payroll-run/correction-diff.js';
import { massAmount, parseImport, sum, treatmentErrors, type ImportRow, type MassMode } from './mass-rules.js';

const PERM = 'payroll.mass.request';
const ENTITY = 'MassCorrection';
const OPEN = ['DRAFT', 'CALCULATED', 'APPROVED'] as const;
type Num = string | number | Prisma.Decimal;
const D = (v: Num) => new Prisma.Decimal(v);
type Criteria = { laborRegimeIds?: string[]; establishmentIds?: string[]; departmentIds?: string[]; costCenterIds?: string[]; cargoIds?: string[]; staffCategoryIds?: string[]; targetGroupVersionId?: string; employeeIds?: string[] };
export interface MassDto { legalEntityId: string; payrollPeriodId: string; conceptId: string; mode: MassMode; value?: string; baseConceptCode?: string; reason: string; criteria: Criteria; rows?: Array<{ rut: string; amount: string; row: number }> }
type Mass = Prisma.MassCorrectionGetPayload<{ include: { lines: true } }>;
type Line = Mass['lines'][number];
type Evaluated = { employeeId: string; contractId: string | null; laborRegimeId: string | null; amount: Prisma.Decimal | null; included: boolean; exclusionReason: string | null; importRow: number | null };
const ref = (u: AuthenticatedUser) => ({ userId: u.userId, email: u.email, employeeId: u.employeeId });

/**
 * Incorporación masiva de conceptos a nóminas ya cerradas. Cada régimen genera una corrección independiente, que usa
 * el motor, las diferencias y el circuito de aprobación existentes. Simular no persiste liquidaciones ni novedades.
 */
@Injectable()
export class MassCorrectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityService,
    private readonly scope: EmployerScopeService,
    private readonly groups: TargetGroupsService,
    private readonly gate: PayrollGateService,
    private readonly regular: RegularPayrollService,
    private readonly corrections: CorrectionPayrollService,
    private readonly wizard: CorrectionWizardService,
  ) {}

  private require(u: AuthenticatedUser) { if (!hasEffectivePermission(u, PERM)) throw new ForbiddenException(`Requiere el permiso ${PERM}`); }

  private bounds(p: { year: number; month: number }) { return { start: new Date(Date.UTC(p.year, p.month - 1, 1)), end: new Date(Date.UTC(p.year, p.month, 0)) }; }

  /** Lee la planilla sin aplicar nada: devuelve fila, RUT, monto y error. */
  async prevalidate(dto: { base64: string; fileName: string }, u: AuthenticatedUser) {
    this.require(u);
    const buf = Buffer.from(dto.base64, 'base64');
    let cells;
    if (/\.csv$/i.test(dto.fileName)) cells = buf.toString('utf8').split(/\r?\n/).map((l) => l.split(/[;,]/).map((c) => c.trim() || null));
    else { try { cells = readSheet(buf).rows; } catch (err) { throw new BadRequestException((err as Error).message); } }
    const parsed = parseImport(cells);
    if (parsed.error) throw new BadRequestException(parsed.error);
    const ruts = parsed.rows.flatMap((r) => r.rut ?? []);
    const known = new Set((await this.prisma.employee.findMany({ where: { rut: { in: ruts } }, select: { rut: true } })).map((e) => e.rut));
    const rows: ImportRow[] = parsed.rows.map((r) => (!r.error && !known.has(r.rut!) ? { ...r, amount: null, error: 'Colaborador no existe' } : r));
    return { rows, valid: rows.filter((r) => !r.error).length, invalid: rows.filter((r) => r.error).length };
  }

  private async population(m: { legalEntityId: string; payrollPeriodId: string; criteria: Criteria }) {
    const period = await this.prisma.payrollPeriod.findUniqueOrThrow({ where: { id: m.payrollPeriodId } });
    const { start, end } = this.bounds(period);
    const c = m.criteria;
    const contracts = await this.prisma.contract.findMany({
      where: { legalEntityId: m.legalEntityId, startDate: { lte: end }, OR: [{ endDate: null }, { endDate: { gte: start } }],
        ...(c.laborRegimeIds?.length ? { laborRegimeId: { in: c.laborRegimeIds } } : {}), ...(c.costCenterIds?.length ? { costCenterId: { in: c.costCenterIds } } : {}), ...(c.staffCategoryIds?.length ? { staffCategoryId: { in: c.staffCategoryIds } } : {}), ...(c.employeeIds?.length ? { employeeId: { in: c.employeeIds } } : {}),
        position: { ...(c.establishmentIds?.length ? { establishmentId: { in: c.establishmentIds } } : {}), ...(c.departmentIds?.length ? { departmentId: { in: c.departmentIds } } : {}), ...(c.cargoIds?.length ? { cargoId: { in: c.cargoIds } } : {}) } },
      orderBy: { startDate: 'asc' }, select: { id: true, employeeId: true, laborRegimeId: true },
    });
    let inGroup: Set<string> | null = null;
    if (c.targetGroupVersionId) {
      const p = await this.groups.preview({ versionId: c.targetGroupVersionId, on: end.toISOString().slice(0, 10), from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10), legalEntityId: m.legalEntityId, payrollPeriodId: m.payrollPeriodId });
      inGroup = new Set(p.contracts.filter((x) => x.verdict === 'CUMPLE').map((x) => x.contractId));
    }
    const first = new Map<string, (typeof contracts)[number]>();
    for (const x of contracts) if ((!inGroup || inGroup.has(x.id)) && !first.has(x.employeeId)) first.set(x.employeeId, x);
    return { period, byEmployee: first };
  }

  /** Decide inclusión y motivo por colaborador con los antecedentes de hoy. */
  private async evaluate(m: { legalEntityId: string; payrollPeriodId: string; conceptId: string; mode: string; value: Prisma.Decimal | null; baseConceptCode: string | null; criteria: Criteria }, seeds: Array<{ employeeId: string; contractId: string | null; laborRegimeId: string | null; own: Prisma.Decimal | null; importRow: number | null; preset?: string | null }>, u: AuthenticatedUser): Promise<Evaluated[]> {
    const concept = await this.prisma.payrollConcept.findUniqueOrThrow({ where: { id: m.conceptId }, include: { laborRegimes: true } });
    const regulars = new Map<string, { id: string; status: string; open: number | null; windowOk: string | null }>();
    const regularOf = async (regime: string) => {
      if (regulars.has(regime)) return regulars.get(regime)!;
      const r = await this.gate.findRegular(m.legalEntityId, m.payrollPeriodId, regime);
      let info = { id: '', status: 'NONE', open: null as number | null, windowOk: 'No existe la nómina regular' as string | null };
      if (r) {
        const open = await this.prisma.payrollProcess.findFirst({ where: { regularProcessId: r.id, type: 'CORRECTION', status: { in: [...OPEN] } }, select: { correctionNumber: true } });
        const { gates } = await this.gate.gatesOf(r);
        info = { id: r.id, status: r.status, open: open?.correctionNumber ?? null, windowOk: gates.correction.allowed ? null : gates.correction.reasons.join('; ') };
      }
      regulars.set(regime, info);
      return info;
    };
    const me = await this.identity.resolve(ref(u));
    const out: Evaluated[] = [];
    for (const s of seeds) {
      const fail = (reason: string): Evaluated => ({ employeeId: s.employeeId, contractId: s.contractId, laborRegimeId: s.laborRegimeId, amount: null, included: false, exclusionReason: reason, importRow: s.importRow });
      if (s.preset) { out.push(fail(s.preset)); continue; }
      if (me.employeeIds.has(s.employeeId)) { out.push(fail('Quien solicita no puede incluirse')); continue; }
      const regime = s.laborRegimeId!;
      if (concept.laborRegimes.length && !concept.laborRegimes.some((r) => r.laborRegimeId === regime && r.isActive)) { out.push(fail('Concepto no habilitado para el régimen')); continue; }
      const reg = await regularOf(regime);
      if (reg.status !== 'CLOSED') { out.push(fail('La nómina regular del período no está cerrada')); continue; }
      if (reg.windowOk) { out.push(fail(reg.windowOk)); continue; }
      if (reg.open !== null) { out.push(fail(`Corrección N° ${reg.open} abierta: ciérrela o anúlela antes`)); continue; }
      const prior = await this.prisma.payrollResult.findFirst({ where: { processId: reg.id, employeeId: s.employeeId, isCurrent: true }, include: { details: true } });
      if (!prior) { out.push(fail('Sin liquidación en la nómina regular')); continue; }
      const dup = await this.prisma.payrollInput.findFirst({ where: { employeeId: s.employeeId, payrollPeriodId: m.payrollPeriodId, conceptId: m.conceptId, status: 'APPROVED' }, select: { id: true } });
      if (dup) { out.push(fail('Ya tiene una novedad aprobada de este concepto en el período')); continue; }
      const base = m.mode === 'PORCENTAJE' ? sum(prior.details.filter((d) => d.conceptCode === (m.baseConceptCode ?? 'SUELDO_BASE')).map((d) => d.amount)) : null;
      const r = massAmount(m.mode as MassMode, m.value, base, s.own);
      if (!r.amount || r.amount.lessThanOrEqualTo(0)) { out.push(fail(r.reason ?? 'Monto no positivo')); continue; }
      out.push({ employeeId: s.employeeId, contractId: s.contractId, laborRegimeId: regime, amount: r.amount, included: true, exclusionReason: null, importRow: s.importRow });
    }
    return out;
  }

  async create(dto: MassDto, u: AuthenticatedUser) {
    this.require(u);
    await this.scope.assert([dto.legalEntityId]);
    if ((dto.reason ?? '').trim().length < 10) throw new BadRequestException('El motivo es obligatorio (mínimo 10 caracteres)');
    const concept = await this.prisma.payrollConcept.findUnique({ where: { id: dto.conceptId } });
    const errs = concept ? treatmentErrors(concept, concept.type, 'Concepto') : ['Concepto no encontrado'];
    if (errs.length) throw new BadRequestException(errs.join('; '));
    if (dto.mode === 'DIFERENCIADO' && !dto.rows?.length) throw new BadRequestException('El modo diferenciado requiere la planilla prevalidada');
    if (dto.mode !== 'DIFERENCIADO' && !dto.value) throw new BadRequestException('Indique el monto o porcentaje');
    const value = dto.value ? D(dto.value) : null;
    const pop = await this.population({ legalEntityId: dto.legalEntityId, payrollPeriodId: dto.payrollPeriodId, criteria: dto.criteria ?? {} });
    let seeds: Array<{ employeeId: string; contractId: string | null; laborRegimeId: string | null; own: Prisma.Decimal | null; importRow: number | null; preset?: string | null }>;
    if (dto.mode === 'DIFERENCIADO') {
      const emps = await this.prisma.employee.findMany({ where: { rut: { in: dto.rows!.map((r) => r.rut) } }, select: { id: true, rut: true } });
      seeds = dto.rows!.flatMap((r) => { const e = emps.find((x) => x.rut === r.rut); if (!e) return []; const c = pop.byEmployee.get(e.id); return [{ employeeId: e.id, contractId: c?.id ?? null, laborRegimeId: c?.laborRegimeId ?? null, own: D(r.amount), importRow: r.row, preset: c ? null : 'No cumple los criterios o sin contrato en el período' }]; });
    } else seeds = [...pop.byEmployee.entries()].map(([employeeId, c]) => ({ employeeId, contractId: c.id, laborRegimeId: c.laborRegimeId, own: null, importRow: null }));
    if (!seeds.length) throw new BadRequestException('Ningún colaborador cumple los criterios');
    const lines = await this.evaluate({ ...dto, value, baseConceptCode: dto.baseConceptCode ?? null }, seeds, u);
    const massId = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      await tx.massCorrection.create({ data: { id: massId, legalEntityId: dto.legalEntityId, payrollPeriodId: dto.payrollPeriodId, conceptId: dto.conceptId, mode: dto.mode, value, baseConceptCode: dto.baseConceptCode ?? null, reason: dto.reason.trim(), criteria: (dto.criteria ?? {}) as Prisma.InputJsonValue, createdBy: u.email } });
      await tx.massCorrectionLine.createMany({ data: lines.map((l) => ({ id: randomUUID(), massId, ...l })) });
      await recordMaintainerAudit(tx, { entity: ENTITY, entityId: massId, action: 'CREAR', after: { modo: dto.mode, incluidos: lines.filter((l) => l.included).length, excluidos: lines.filter((l) => !l.included).length }, reason: dto.reason, performedBy: u.email });
    });
    return this.state(massId);
  }

  private async load(id: string): Promise<Mass> {
    const m = await this.prisma.massCorrection.findUnique({ where: { id }, include: { lines: true } });
    if (!m) throw new NotFoundException('Corrección masiva no encontrada');
    await this.scope.assert([m.legalEntityId]);
    return m;
  }

  async list() {
    const rows = await this.prisma.massCorrection.findMany({ where: await this.scope.where('legalEntityId'), orderBy: { number: 'desc' }, take: 200, include: { lines: { select: { included: true } } } });
    return rows.map(({ lines, simulation: _s, ...r }) => ({ ...r, value: r.value?.toString() ?? null, included: lines.filter((l) => l.included).length, excluded: lines.filter((l) => !l.included).length }));
  }

  async state(id: string) {
    const m = await this.load(id);
    const [employees, processes, concept] = await Promise.all([
      this.prisma.employee.findMany({ where: { id: { in: m.lines.map((l) => l.employeeId) } }, select: { id: true, rut: true, firstName: true, lastName: true } }),
      this.prisma.payrollProcess.findMany({ where: { id: { in: m.lines.flatMap((l) => l.correctionProcessId ?? []) } }, select: { id: true, status: true, correctionNumber: true } }),
      this.prisma.payrollConcept.findUnique({ where: { id: m.conceptId }, select: { code: true, name: true } }),
    ]);
    return { ...m, value: m.value?.toString() ?? null, concept, processes, lines: m.lines.map((l) => { const e = employees.find((x) => x.id === l.employeeId); return { ...l, amount: l.amount?.toString() ?? null, rut: e?.rut ?? null, name: e ? `${e.firstName} ${e.lastName}`.trim() : l.employeeId }; }).sort((a, b) => Number(b.included) - Number(a.included) || a.name.localeCompare(b.name, 'es')) };
  }

  private hashOf(lines: Array<{ employeeId: string; amount: Prisma.Decimal | null; included: boolean }>) {
    return createHash('sha256').update(JSON.stringify(lines.map((l) => [l.employeeId, l.amount?.toString() ?? null, l.included]).sort())).digest('hex');
  }

  private seedsOf(lines: Line[]) { return lines.map((l) => ({ employeeId: l.employeeId, contractId: l.contractId, laborRegimeId: l.laborRegimeId, own: l.amount, importRow: l.importRow, preset: l.contractId ? null : l.exclusionReason })); }

  /** Cálculo real del motor en memoria: muestra el efecto en haberes, previsión, impuesto y líquido sin persistir. */
  async simulate(id: string, u: AuthenticatedUser) {
    this.require(u);
    const m = await this.load(id);
    if (m.status === 'CONFIRMADA' || m.status === 'ANULADA') throw new ConflictException('La corrección masiva ya no se simula');
    const fresh = await this.evaluate({ ...m, criteria: m.criteria as Criteria }, this.seedsOf(m.lines), u);
    const concept = await this.prisma.payrollConcept.findUniqueOrThrow({ where: { id: m.conceptId } });
    const asOf = new Date();
    const rows: Array<Record<string, unknown>> = [];
    for (const regime of [...new Set(fresh.filter((f) => f.included).map((f) => f.laborRegimeId!))]) {
      const reg = (await this.gate.findRegular(m.legalEntityId, m.payrollPeriodId, regime))!;
      const group = fresh.filter((f) => f.included && f.laborRegimeId === regime);
      const last = await this.prisma.payrollProcess.findFirst({ where: { regularProcessId: reg.id, type: 'CORRECTION' }, orderBy: { correctionNumber: 'desc' }, select: { correctionNumber: true } });
      const loaded = await this.regular.loadProcess(reg.id);
      const extraInputs = Object.fromEntries(group.map((g) => [g.contractId!, [{ conceptId: m.conceptId, amount: g.amount!.toString() }]]));
      const outcomes = await this.regular.calculateScope(loaded, { employeeIds: group.map((g) => g.employeeId) }, asOf, undefined, { extraInputs });
      for (const g of group) {
        const o = outcomes.find((x) => x.employeeId === g.employeeId);
        if (!o || o.outcome.kind !== 'CALCULATED') { g.included = false; g.amount = null; g.exclusionReason = `No calculable: ${o && 'message' in o.outcome ? o.outcome.message : 'sin resultado'}`.slice(0, 300); continue; }
        const prior = await this.corrections.prior(reg.id, (last?.correctionNumber ?? 0) + 1, g.employeeId);
        const d = diffTotals(o.outcome.totals ?? zeroTotals(), prior.totals);
        const tax = (o.outcome.lines.filter((l) => l.conceptCode === 'IMPUESTO_UNICO').reduce((s, l) => s.plus(l.amount), D(0))).minus(prior.lines.filter((l) => l.conceptCode === 'IMPUESTO_UNICO').reduce((s, l) => s.plus(l.amount), D(0)));
        rows.push({ employeeId: g.employeeId, amount: g.amount!.toString(), haberes: d.totalEarnings.toString(), imponible: d.totalPensionable.toString(), tributable: d.totalTaxable.toString(), impuesto: tax.toString(), descuentos: d.totalDeductions.toString(), liquido: d.netAmount.toString() });
      }
    }
    const total = (k: string) => sum(rows.map((r) => String(r[k]))).toString();
    const simulation = { conceptType: concept.type, tratamiento: { imponible: concept.pensionTaxable, salud: concept.healthTaxable, afc: concept.afcTaxable, tributable: concept.incomeTaxable }, filas: rows, totales: { incluidos: rows.length, excluidos: fresh.filter((f) => !f.included).length, monto: total('amount'), imponible: total('imponible'), tributable: total('tributable'), impuesto: total('impuesto'), liquido: total('liquido') } };
    await this.prisma.$transaction(async (tx) => {
      for (const f of fresh) await tx.massCorrectionLine.update({ where: { massId_employeeId: { massId: id, employeeId: f.employeeId } }, data: { amount: f.amount, included: f.included, exclusionReason: f.exclusionReason } });
      await tx.massCorrection.update({ where: { id }, data: { status: 'SIMULADA', simulation: simulation as unknown as Prisma.InputJsonValue, simulationHash: this.hashOf(fresh), simulatedAt: asOf } });
      await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: 'SIMULAR', after: simulation.totales, performedBy: u.email });
    });
    return this.state(id);
  }

  /** Crea una corrección independiente por régimen con lo simulado. Si los antecedentes cambiaron, exige simular otra vez. */
  async confirm(id: string, u: AuthenticatedUser) {
    this.require(u);
    const m = await this.load(id);
    if (m.status !== 'SIMULADA') throw new ConflictException('Debe simular antes de confirmar');
    const fresh = await this.evaluate({ ...m, criteria: m.criteria as Criteria }, this.seedsOf(m.lines), u);
    const included = m.lines.filter((l) => l.included);
    // Las exclusiones por cálculo vienen de la simulación y se conservan al comparar.
    const check = fresh.map((f) => { const prev = m.lines.find((l) => l.employeeId === f.employeeId); return prev && !prev.included ? { ...f, included: false, amount: null } : f; });
    if (this.hashOf(check) !== m.simulationHash) throw new ConflictException('Los antecedentes cambiaron desde la simulación: vuelva a simular');
    if (!included.length) throw new BadRequestException('No hay colaboradores incluidos');
    await this.identity.assertNotOwnEmployees(ref(u), included.map((l) => l.employeeId), 'no puede incluirse a sí mismo en una corrección');
    const created: Array<{ regime: string; correctionId: string; number: number | null; result: unknown }> = [];
    for (const regime of [...new Set(included.map((l) => l.laborRegimeId!))]) {
      const group = included.filter((l) => l.laborRegimeId === regime);
      const c = await this.wizard.create({ payrollPeriodId: m.payrollPeriodId, legalEntityId: m.legalEntityId, laborRegimeId: regime, reason: `Corrección masiva N° ${m.number}: ${m.reason}`.slice(0, 300) }, u);
      if (c.existing) throw new ConflictException(`Ya hay una corrección N° ${c.correctionNumber} abierta para el régimen: no se mezcla con esta`);
      const period = await this.prisma.payrollPeriod.findUniqueOrThrow({ where: { id: m.payrollPeriodId } });
      await this.prisma.$transaction(async (tx) => {
        for (const l of group) {
          const inputId = randomUUID();
          await tx.payrollInput.create({ data: { id: inputId, payrollPeriodId: m.payrollPeriodId, employeeId: l.employeeId, contractId: l.contractId!, conceptId: m.conceptId, amount: l.amount, effectiveFrom: this.bounds(period).start, source: 'MASIVA', status: 'APPROVED', createdBy: u.email, approvedBy: u.email, approvedAt: new Date(), externalReference: `MASIVA:${m.id}`, notes: `Corrección masiva N° ${m.number}; aprobación por el circuito de la corrección` } });
          await tx.massCorrectionLine.update({ where: { id: l.id }, data: { inputId, correctionProcessId: c.id } });
        }
      });
      await this.wizard.addEmployees(c.id, { employeeIds: group.map((l) => l.employeeId) }, u);
      const r = await this.wizard.calculate(c.id, u);
      created.push({ regime, correctionId: c.id, number: c.correctionNumber ?? null, result: r.result });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.massCorrection.update({ where: { id }, data: { status: 'CONFIRMADA', confirmedBy: u.email, confirmedAt: new Date() } });
      await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: 'CONFIRMAR', after: created.map((c) => ({ correccion: c.correctionId, numero: c.number })), performedBy: u.email });
    });
    return { created: created.map((c) => ({ correctionId: c.correctionId, number: c.number })), state: await this.state(id) };
  }

  async cancel(id: string, reason: string, u: AuthenticatedUser) {
    this.require(u);
    const m = await this.load(id);
    if (m.status === 'CONFIRMADA') throw new ConflictException('Ya generó correcciones: anule cada corrección en su asistente');
    if (m.status === 'ANULADA') throw new ConflictException('Ya está anulada');
    await this.prisma.$transaction(async (tx) => {
      await tx.massCorrection.update({ where: { id }, data: { status: 'ANULADA' } });
      await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: 'ANULAR', reason, performedBy: u.email });
    });
    return this.state(id);
  }
}
