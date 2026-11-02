import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { workbook } from '../common/utils/xlsx.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { referenceNames } from '../payroll-data/reference-names.js';
import { MedicalLeavesService } from './medical-leaves.service.js';
import { APPROVE, canDo, MedicalLeaveEconomicsService } from './medical-leave-economics.service.js';
import { applicable, type CatalogVersion, cents, classifyContributions, type ContributionSource, dueDate, pesos, type RecoveryTerm, termFor } from './economic-rules.js';
import type { ContributionTypeVersionDto, CreateContributionTypeDto, DeactivateContributionTypeDto, EconomicControlQuery, RecoveryTermDto } from './dto/medical-leave.dto.js';

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const DAY = (s: string) => new Date(`${s}T00:00:00Z`);
const prevDay = (d: Date) => new Date(d.getTime() - 86_400_000);
const DIMS = { 'CTR.ESTAMENTO': 'StaffCategory', 'CTR.AREA': 'Department', 'CTR.CENTRO_COSTO': 'CostCenter', 'CTR.POSICION': 'Position' } as const;

/** Medidas monetarias del control (todas se suman en centavos; ninguna se guarda). */
export const MEASURES = ['projected', 'projectedRecoverable', 'recognized', 'recovered', 'pendingProjected', 'pendingRecognized', 'projectionDifference', 'rejected', 'adjusted', 'refundPending',
  'componentsRecognized', 'componentsRecovered', 'contributionsProjected', 'contributionsAccrued', 'contributionsPaid'] as const;
type Measure = (typeof MEASURES)[number];
const MEASURE_LABEL: Record<Measure | 'days' | 'leaves', string> = {
  projected: 'Subsidio proyectado', projectedRecoverable: 'Proyectado por recuperar', recognized: 'Reconocido (principal)', recovered: 'Recuperado (principal)',
  pendingProjected: 'Saldo proyectado pendiente', pendingRecognized: 'Saldo reconocido pendiente', projectionDifference: 'Diferencia proyectado − reconocido', rejected: 'Rechazado',
  adjusted: 'Ajustes', refundPending: 'Devolución pendiente', componentsRecognized: 'Cotizaciones, reajustes e intereses reconocidos', componentsRecovered: 'Cotizaciones, reajustes e intereses recuperados',
  contributionsProjected: 'Aporte empresarial proyectado', contributionsAccrued: 'Aporte empresarial devengado', contributionsPaid: 'Aporte empresarial pagado', days: 'Días', leaves: 'Licencias',
};
const GROUP_LABEL: Record<string, string> = { leave: 'Licencia', payer: 'Entidad pagadora', period: 'Período', costCenter: 'Centro de costo', staffCategory: 'Estamento', area: 'Unidad organizacional', legalEntity: 'Empresa', employee: 'Trabajador' };
type Dim = { id: string | null; name: string; origin: 'CLASE_DATOS' | 'CONTRATO' | 'SIN_DATO' };

/**
 * LM-8 — Control Económico y Reembolsos. Consolida, sin recalcular, el motor de licencias
 * (valorizaciones versionadas), los movimientos económicos (reconocimientos, recuperaciones,
 * reversos), los reintegros institucionales, los aportes pagados por Nómina y el catálogo
 * versionado de aportes. Las vinculaciones (estamento, unidad, centro de costo, posición) se leen
 * de las Clases de Datos a la fecha de inicio de la licencia, respetando su historia.
 */
@Injectable()
export class EconomicControlService {
  constructor(private readonly prisma: PrismaService, private readonly leaves: MedicalLeavesService, private readonly economics: MedicalLeaveEconomicsService, private readonly reader: DataClassReader) {}

  // ── Antecedentes comunes ─────────────────────────────────────────────
  private include = {
    valuations: { where: { status: 'VIGENTE' } }, economicEntries: true, differences: { where: { status: 'EN_REVISION' }, select: { id: true } },
    employee: { select: { rut: true, firstName: true, lastName: true } }, legalEntity: { select: { name: true } },
    contract: { select: { contractNumber: true, staffCategoryId: true, costCenterId: true, positionId: true, position: { select: { departmentId: true } } } },
  } satisfies Prisma.MedicalLeaveInclude;
  private async load(where: Prisma.MedicalLeaveWhereInput) {
    return this.prisma.medicalLeave.findMany({ where, include: this.include, orderBy: [{ startDate: 'asc' }, { leaveNumber: 'asc' }] });
  }

  /** Estamento, unidad, centro de costo y posición vigentes al inicio (Clases de Datos; si faltan, el contrato). */
  private async dimensions(list: Awaited<ReturnType<EconomicControlService['load']>>) {
    const raw = new Map<string, Record<string, { id: string | null; origin: Dim['origin'] }>>();
    const refs: { entity: string; id: string }[] = [];
    for (const l of list) {
      const values = l.contractId ? await this.reader.contractValues(l.contractId, dayOfDate(l.startDate)) : {};
      const fallback: Record<string, string | null | undefined> = { 'CTR.ESTAMENTO': l.contract?.staffCategoryId, 'CTR.AREA': l.contract?.position?.departmentId, 'CTR.CENTRO_COSTO': l.contract?.costCenterId, 'CTR.POSICION': l.contract?.positionId };
      const out: Record<string, { id: string | null; origin: Dim['origin'] }> = {};
      for (const [code, entity] of Object.entries(DIMS)) {
        const v = values[code]?.value;
        const id = v?.kind === 'ref' ? v.value : fallback[code] ?? null;
        out[code] = { id, origin: v?.kind === 'ref' ? 'CLASE_DATOS' : id ? 'CONTRATO' : 'SIN_DATO' };
        if (id) refs.push({ entity, id });
      }
      raw.set(l.id, out);
    }
    const names = await referenceNames(this.prisma, refs);
    const res = new Map<string, Record<'staffCategory' | 'area' | 'costCenter' | 'position', Dim>>();
    for (const [leaveId, d] of raw) {
      const dim = (code: keyof typeof DIMS): Dim => ({ id: d[code].id, origin: d[code].origin, name: d[code].id ? names.get(`${DIMS[code]}|${d[code].id}`) ?? d[code].id! : 'Sin dato' });
      res.set(leaveId, { staffCategory: dim('CTR.ESTAMENTO'), area: dim('CTR.AREA'), costCenter: dim('CTR.CENTRO_COSTO'), position: dim('CTR.POSICION') });
    }
    return res;
  }

  private async catalogVersions(): Promise<CatalogVersion[]> {
    const rows = await this.prisma.medicalLeaveContributionTypeVersion.findMany({ include: { type: { select: { isActive: true } } } });
    return rows.map((v) => ({ typeCode: v.typeCode, economicCategory: v.economicCategory, dimension: v.dimension, payrollConceptCodes: (v.payrollConceptCodes as string[]) ?? [], staffCategoryIds: (v.staffCategoryIds as string[]) ?? [],
      effectiveFrom: dayOfDate(v.effectiveFrom), effectiveTo: v.effectiveTo ? dayOfDate(v.effectiveTo) : null, status: v.status, typeActive: v.type.isActive }));
  }

  private async recoveryTerms(): Promise<RecoveryTerm[]> {
    return (await this.prisma.medicalLeaveRecoveryTerm.findMany()).map((t) => ({ payerType: t.payerType, issuedFrom: dayOfDate(t.issuedFrom), issuedTo: t.issuedTo ? dayOfDate(t.issuedTo) : null, dueBase: t.dueBase,
      monthOffset: t.monthOffset, dueDay: t.dueDay, daysAfter: t.daysAfter, source: t.source, validated: t.validated }));
  }

  /** Una fila por licencia con todas las medidas económicas (derivadas, nunca guardadas). */
  private async compute(list: Awaited<ReturnType<EconomicControlService['load']>>, asOf: string) {
    const [payroll, dims, versions, terms] = await Promise.all([this.economics.payrollContributions(list.map((l) => l.id)), this.dimensions(list), this.catalogVersions(), this.recoveryTerms()]);
    return list.map((l) => {
      const v = l.valuations[0] ?? null, fromPayroll = payroll.get(l.id) ?? [];
      const b = this.economics.balances(l, v, [...l.economicEntries, ...fromPayroll]);
      const comps = Object.values(b.components);
      const sumC = (f: (c: (typeof comps)[number]) => number) => comps.reduce((a, c) => a + cents(f(c)), 0);
      const d = dims.get(l.id)!;
      const principal = l.economicEntries.filter((e) => e.component === 'PRINCIPAL');
      const reversed = new Set(principal.map((e) => e.reversesId).filter(Boolean));
      const firstRecognition = principal.filter((e) => e.type === 'RECONOCIMIENTO' && !e.reversesId && !reversed.has(e.id)).map((e) => dayOfDate(e.entryDate)).sort()[0] ?? null;
      // Aportes: cada importe (Nómina o comprobante) se clasifica una sola vez según el catálogo vigente al inicio.
      const sources: ContributionSource[] = [
        ...l.economicEntries.filter((e) => e.type === 'COSTO_EMPLEADOR').map((e) => ({ key: e.reversesId ?? e.id, state: 'PAGADO' as const, category: e.category ?? 'OTRO', amount: num(e.amount), typeCode: e.contributionTypeCode })),
        ...fromPayroll.filter((e) => e.type === 'COSTO_EMPLEADOR' || e.type === 'DEVENGO_NOMINA').map((e) => ({ key: `${e.payrollResultId}:${e.conceptCode}`, state: e.type === 'COSTO_EMPLEADOR' ? 'PAGADO' as const : 'DEVENGADO' as const,
          category: e.category ?? 'OTRO', amount: num(e.amount), conceptCode: e.conceptCode, otherShare: b.otherShare })),
      ];
      const contributions = classifyContributions(sources, applicable(versions, dayOfDate(l.startDate), d.staffCategory.id));
      const term = termFor(terms, dayOfDate(l.issueDate), l.payerType);
      const base = term ? (term.dueBase === 'RECONOCIMIENTO' ? firstRecognition : dayOfDate(l.endDate)) : null;
      const due = term && base ? dueDate(term, base) : null;
      const pendingRecognized = (b.recoverable && b.recognized !== null ? cents(b.pending) : 0) + sumC((c) => c.pending);
      const pendingProjected = b.recoverable && b.recognized === null ? cents(b.pending) : 0;
      const m: Record<Measure, number> = {
        projected: cents(b.projected), projectedRecoverable: cents(b.projectedRecoverable), recognized: cents(b.recognized), recovered: cents(b.recovered), pendingProjected, pendingRecognized,
        projectionDifference: b.recoverable && b.recognized !== null ? cents(b.projectedRecoverable) - cents(b.recognized) : 0, rejected: cents(b.rejected),
        adjusted: principal.filter((e) => e.type === 'AJUSTE').reduce((a, e) => a + cents(e.amount), 0), refundPending: cents(b.refundPending) + sumC((c) => c.excess),
        componentsRecognized: sumC((c) => c.recognized), componentsRecovered: sumC((c) => c.recovered),
        contributionsProjected: cents(b.contributions.totalProjected), contributionsAccrued: cents(b.contributions.totalAccrued), contributionsPaid: cents(b.contributions.totalPaid),
      };
      return {
        leaveId: l.id, leaveNumber: l.leaveNumber, legalEntityId: l.legalEntityId, legalEntity: l.legalEntity.name, employeeId: l.employeeId, rut: l.employee.rut, worker: `${l.employee.firstName} ${l.employee.lastName}`,
        contractId: l.contractId, contractNumber: l.contract?.contractNumber ?? null, staffCategory: d.staffCategory, area: d.area, costCenter: d.costCenter, position: d.position,
        payerType: l.payerType, payerName: l.payerName, period: dayOfDate(l.startDate).slice(0, 7), issueDate: dayOfDate(l.issueDate), startDate: dayOfDate(l.startDate), endDate: dayOfDate(l.endDate), days: l.days,
        authorizedDays: l.adminStatus === 'AUTORIZADA' ? l.days : null, adminStatus: l.adminStatus, financialStatus: l.financialStatus, reimbursementRight: b.reimbursementRight,
        dailySubsidy: v?.dailyBase === null || v?.dailyBase === undefined ? null : num(v.dailyBase), valuationVersion: v?.version ?? null, valuationDate: v?.createdAt ?? null, valuationMethod: v?.method ?? null,
        differencesInReview: l.differences.length, components: b.components, contributionsByType: contributions,
        due: term ? { date: due, base: term.dueBase, source: term.source, validated: term.validated, overdue: !!due && due < asOf && pendingRecognized > 0 } : null,
        measures: Object.fromEntries(MEASURES.map((k) => [k, pesos(m[k])])) as Record<Measure, number>, cents: m,
      };
    });
  }

  private async rows(q: EconomicControlQuery, user: AuthenticatedUser) {
    const scope = await this.leaves.scope(user);
    const list = await this.load({
      annulledAt: null, ...(scope ? { legalEntityId: { in: scope } } : {}), ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}), ...(q.employeeId ? { employeeId: q.employeeId } : {}),
      ...(q.payerType ? { payerType: q.payerType } : {}), ...(q.payerName ? { payerName: { contains: q.payerName, mode: 'insensitive' } } : {}), ...(q.financialStatus ? { financialStatus: q.financialStatus } : {}),
      ...(q.from || q.to ? { startDate: { ...(q.from ? { gte: DAY(q.from) } : {}), ...(q.to ? { lte: DAY(q.to) } : {}) } } : {}),
    });
    const all = await this.compute(list, q.asOf ?? dayOfDate(new Date()));
    return all.filter((r) => (!q.staffCategoryId || r.staffCategory.id === q.staffCategoryId) && (!q.departmentId || r.area.id === q.departmentId) && (!q.costCenterId || r.costCenter.id === q.costCenterId));
  }

  private totals(rows: { cents: Record<Measure, number>; days: number }[]) {
    const c = Object.fromEntries(MEASURES.map((k) => [k, rows.reduce((a, r) => a + r.cents[k], 0)])) as Record<Measure, number>;
    return { measures: Object.fromEntries(MEASURES.map((k) => [k, pesos(c[k])])) as Record<Measure, number>, cents: c, days: rows.reduce((a, r) => a + r.days, 0), leaves: rows.length };
  }

  /** Ingresos de las entidades: recibido, asignado, sin asignar, sin identificar y pendientes de conciliación. */
  private async reimbursementSummary(q: EconomicControlQuery, user: AuthenticatedUser) {
    const scope = await this.leaves.scope(user);
    const hs = await this.prisma.institutionalReimbursement.findMany({
      where: { annulledAt: null, ...(scope ? { legalEntityId: { in: scope } } : {}), ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}), ...(q.payerType && q.payerType !== 'EMPLEADOR' ? { institutionType: q.payerType } : {}),
        ...(q.from || q.to ? { receiptDate: { ...(q.from ? { gte: DAY(q.from) } : {}), ...(q.to ? { lte: DAY(q.to) } : {}) } } : {}) },
      include: { allocations: { select: { amount: true } }, differences: { select: { kind: true, status: true, amount: true } } },
    });
    let received = 0, allocated = 0, open = 0, openAmount = 0, unidentified = 0, review = 0;
    for (const h of hs) {
      const a = h.allocations.reduce((s, e) => s + cents(e.amount), 0), u = cents(h.amount) - a;
      received += cents(h.amount); allocated += a;
      if (!h.closedAt) { open += 1; openAmount += u; }
      unidentified += h.differences.filter((d) => d.kind === 'SIN_IDENTIFICAR' && ['EN_REVISION', 'JUSTIFICADA'].includes(d.status)).reduce((s, d) => s + cents(d.amount), 0);
      review += h.differences.filter((d) => d.status === 'EN_REVISION').length;
    }
    return { count: hs.length, received: pesos(received), allocated: pesos(allocated), unallocated: pesos(received - allocated), pendingReconciliation: { count: open, unallocated: pesos(openAmount) }, unidentified: pesos(unidentified), differencesInReview: review };
  }

  // ── Pantalla 1: panel económico general ──────────────────────────────
  async dashboard(q: EconomicControlQuery, user: AuthenticatedUser) {
    const rows = await this.rows(q, user);
    const t = this.totals(rows);
    const types = new Map<string, { paid: number; accrued: number }>();
    let unclassifiedPaid = 0;
    for (const r of rows) {
      for (const x of r.contributionsByType.types) { const a = types.get(x.code) ?? { paid: 0, accrued: 0 }; a.paid += cents(x.paid); a.accrued += cents(x.accrued); types.set(x.code, a); }
      unclassifiedPaid += cents(r.contributionsByType.unclassified.paid);
    }
    const names = new Map((await this.prisma.medicalLeaveContributionType.findMany({ select: { code: true, name: true } })).map((x) => [x.code, x.name]));
    const statuses: Record<string, number> = {};
    for (const r of rows) statuses[r.financialStatus] = (statuses[r.financialStatus] ?? 0) + 1;
    return {
      asOf: q.asOf ?? dayOfDate(new Date()), indicators: t.measures, leaves: t.leaves, days: t.days, statuses, overdue: rows.filter((r) => r.due?.overdue).length,
      contributionsByType: [...types.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([code, v]) => ({ code, name: names.get(code) ?? code, paid: pesos(v.paid), accruedUnpaid: pesos(v.accrued) })),
      contributionsUnclassified: pesos(unclassifiedPaid), reimbursements: await this.reimbursementSummary(q, user),
      rows: rows.map(({ cents: _c, ...r }) => r),
    };
  }

  // ── Recuperaciones proyectadas (historial de versiones del motor) ───
  async projections(q: EconomicControlQuery, user: AuthenticatedUser) {
    const rows = await this.rows(q, user);
    const byId = new Map(rows.map((r) => [r.leaveId, r]));
    const versions = await this.prisma.medicalLeaveValuation.findMany({ where: { leaveId: { in: [...byId.keys()] } }, orderBy: [{ leaveId: 'asc' }, { version: 'asc' }] });
    return versions.map((v) => {
      const r = byId.get(v.leaveId)!;
      return { valuationId: v.id, leaveId: v.leaveId, leaveNumber: r.leaveNumber, rut: r.rut, worker: r.worker, contractNumber: r.contractNumber, staffCategory: r.staffCategory.name, area: r.area.name, costCenter: r.costCenter.name,
        payerType: r.payerType, payerName: r.payerName, period: r.period, startDate: r.startDate, endDate: r.endDate, days: r.days, authorizedDays: r.authorizedDays, dailySubsidy: v.dailyBase === null ? null : num(v.dailyBase),
        projectedSubsidy: num(v.amount), projectedRecovery: num(v.recoverableAmount), version: v.version, ruleset: v.ruleset, method: v.method, status: v.status, createdAt: v.createdAt, createdBy: v.createdBy, reason: v.reason };
    });
  }

  // ── Pantalla 3: detalle económico por licencia ───────────────────────
  async leaveDetail(id: string, user: AuthenticatedUser) {
    const l = await this.prisma.medicalLeave.findUnique({ where: { id }, include: this.include });
    if (!l) throw new NotFoundException('Licencia médica no encontrada');
    await this.leaves.assertScope(user, l.legalEntityId);
    const [row] = await this.compute([l], dayOfDate(new Date()));
    const [valuations, entries, differences, account] = await Promise.all([
      this.prisma.medicalLeaveValuation.findMany({ where: { leaveId: id }, orderBy: { version: 'asc' }, select: { id: true, version: true, status: true, ruleset: true, method: true, source: true, amount: true, recoverableAmount: true, dailyBase: true, totalDays: true, carenciaDays: true, subsidizedDays: true, carenciaContribution: true, topeContribution: true, reason: true, createdAt: true, createdBy: true } }),
      this.prisma.medicalLeaveEconomicEntry.findMany({ where: { leaveId: id }, orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }], include: { reimbursement: { select: { id: true, reference: true, operationNumber: true, bankName: true, receiptDate: true, closedAt: true } } } }),
      this.prisma.institutionalReimbursementDifference.findMany({ where: { leaveId: id }, orderBy: { createdAt: 'asc' } }),
      this.economics.account(id, user),
    ]);
    const reimbursements = new Map<string, unknown>();
    for (const e of entries) if (e.reimbursement) reimbursements.set(e.reimbursement.id, { ...e.reimbursement, receiptDate: dayOfDate(e.reimbursement.receiptDate), reconciliation: e.reimbursement.closedAt ? 'CERRADA' : 'ABIERTA' });
    const docs = canDo(user, 'medical_leaves.documents.view')
      ? await this.prisma.medicalLeaveDocument.findMany({ where: { leaveId: id }, orderBy: { uploadedAt: 'asc' }, select: { id: true, documentType: true, originalName: true, status: true, uploadedAt: true, uploadedBy: true } }) : null;
    const audit = canDo(user, 'medical_leaves.audit') ? await this.prisma.medicalLeaveAudit.findMany({ where: { leaveId: id }, orderBy: { performedAt: 'asc' } }) : null;
    const { cents: _c, ...summary } = row;
    return {
      summary, account,
      valuations: valuations.map((v) => ({ ...v, amount: num(v.amount), recoverableAmount: v.recoverableAmount === null ? null : num(v.recoverableAmount), dailyBase: v.dailyBase === null ? null : num(v.dailyBase), carenciaContribution: num(v.carenciaContribution), topeContribution: num(v.topeContribution) })),
      resolutions: { adminStatus: l.adminStatus, resolutionNumber: l.resolutionNumber, resolutionDate: l.resolutionDate ? dayOfDate(l.resolutionDate) : null, resolutionNotes: l.resolutionNotes,
        entries: entries.filter((e) => ['RECONOCIMIENTO', 'RECHAZO', 'AJUSTE'].includes(e.type)).map((e) => ({ id: e.id, type: e.type, component: e.component, date: dayOfDate(e.entryDate), amount: num(e.amount), reference: e.reference, notes: e.notes, reversesId: e.reversesId })) },
      recoveries: entries.filter((e) => ['RECUPERACION', 'REGULARIZACION'].includes(e.type)).map((e) => ({ id: e.id, type: e.type, component: e.component, date: dayOfDate(e.entryDate), amount: num(e.amount), informedAmount: e.informedAmount === null ? null : num(e.informedAmount), reference: e.reference, reimbursementId: e.reimbursementId, reversesId: e.reversesId })),
      contributions: entries.filter((e) => e.type === 'COSTO_EMPLEADOR').map((e) => ({ id: e.id, category: e.category, contributionTypeCode: e.contributionTypeCode, date: dayOfDate(e.entryDate), amount: num(e.amount), payrollResultId: e.payrollResultId, basis: e.basis, reversesId: e.reversesId })),
      differences: differences.map((d) => ({ ...d, amount: num(d.amount), informedAmount: d.informedAmount === null ? null : num(d.informedAmount) })),
      reimbursements: [...reimbursements.values()], documents: docs ?? { restricted: true }, audit: audit ?? { restricted: true },
    };
  }

  /** Cierre del caso económico (aprobación): sin diferencias en revisión ni devoluciones pendientes. */
  async closeLeave(id: string, reason: string, user: AuthenticatedUser) {
    const l = await this.prisma.medicalLeave.findUnique({ where: { id }, include: this.include });
    if (!l) throw new NotFoundException('Licencia médica no encontrada');
    await this.leaves.assertScope(user, l.legalEntityId);
    if (l.annulledAt) throw new BadRequestException('Una licencia anulada no se cierra económicamente');
    if (l.financialStatus === 'CERRADA') throw new BadRequestException('El caso ya está cerrado');
    if (!l.valuations[0]) throw new BadRequestException('Valorice la licencia antes de cerrar el caso');
    const [row] = await this.compute([l], dayOfDate(new Date()));
    if (row.differencesInReview) throw new ConflictException('Hay diferencias en revisión: resuélvalas antes de cerrar el caso');
    if (row.measures.refundPending > 0) throw new ConflictException(`Hay una devolución pendiente (${row.measures.refundPending}): regularícela antes de cerrar el caso`);
    return this.prisma.$transaction(async (tx) => {
      await this.economics.lockLeaves(tx, [id]);
      await tx.medicalLeave.update({ where: { id }, data: { financialStatus: 'CERRADA' } });
      await this.leaves.audit(tx, id, 'FINANCIAL_STATUS', user, { from: l.financialStatus, to: 'CERRADA', reason: reason.trim(), pendingRecognized: row.measures.pendingRecognized, pendingProjected: row.measures.pendingProjected });
      return { leaveId: id, financialStatus: 'CERRADA', pendingRecognized: row.measures.pendingRecognized };
    });
  }

  async reopenLeave(id: string, reason: string, user: AuthenticatedUser) {
    const l = await this.prisma.medicalLeave.findUnique({ where: { id }, select: { legalEntityId: true, financialStatus: true } });
    if (!l) throw new NotFoundException('Licencia médica no encontrada');
    await this.leaves.assertScope(user, l.legalEntityId);
    if (l.financialStatus !== 'CERRADA') throw new BadRequestException('El caso no está cerrado');
    return this.prisma.$transaction(async (tx) => {
      await tx.medicalLeave.update({ where: { id }, data: { financialStatus: 'PENDIENTE_VALORIZACION' } });
      await this.leaves.audit(tx, id, 'CASE_REOPEN', user, { reason: reason.trim() });
      await this.economics.syncStatus(tx, id, user, `Reapertura: ${reason.trim()}`);
      return tx.medicalLeave.findUniqueOrThrow({ where: { id }, select: { id: true, financialStatus: true } });
    });
  }

  // ── Pantalla 5: reportes y exportación ───────────────────────────────
  async report(q: EconomicControlQuery, user: AuthenticatedUser) {
    const rows = await this.rows(q, user);
    const groupBy = q.groupBy ?? 'payer';
    const key = (r: (typeof rows)[number]): [string, string] => {
      switch (groupBy) {
        case 'leave': return [r.leaveId, `${r.leaveNumber} · ${r.rut ?? ''} ${r.worker}`];
        case 'period': return [r.period, r.period];
        case 'costCenter': return [r.costCenter.id ?? '-', r.costCenter.name];
        case 'staffCategory': return [r.staffCategory.id ?? '-', r.staffCategory.name];
        case 'area': return [r.area.id ?? '-', r.area.name];
        case 'legalEntity': return [r.legalEntityId, r.legalEntity];
        case 'employee': return [r.employeeId, `${r.rut ?? ''} · ${r.worker}`];
        default: return [`${r.payerType ?? '-'}|${(r.payerName ?? '').toUpperCase()}`, r.payerName ?? r.payerType ?? 'Sin determinar'];
      }
    };
    const groups = new Map<string, { key: string; label: string; rows: typeof rows }>();
    for (const r of rows) { const [k, label] = key(r); const g = groups.get(k) ?? { key: k, label, rows: [] }; g.rows.push(r); groups.set(k, g); }
    const out = [...groups.values()].map((g) => ({ key: g.key, label: g.label, ...this.totals(g.rows) })).sort((a, b) => a.label.localeCompare(b.label));
    const total = this.totals(rows);
    // Conciliación: total = Σ grupos = Σ licencias, en centavos y por medida.
    const reconciled = MEASURES.every((k) => out.reduce((a, g) => a + g.cents[k], 0) === total.cents[k]) && out.reduce((a, g) => a + g.leaves, 0) === total.leaves;
    return { groupBy, reconciled, total: { measures: total.measures, days: total.days, leaves: total.leaves }, groups: out.map(({ cents: _c, ...g }) => g), detail: rows.map(({ cents: _c, contributionsByType: _t, ...r }) => r) };
  }

  async export(q: EconomicControlQuery, user: AuthenticatedUser, format: 'xlsx' | 'csv') {
    const r = await this.report(q, user);
    const head = [GROUP_LABEL[r.groupBy] ?? r.groupBy, ...MEASURES.map((m) => MEASURE_LABEL[m]), MEASURE_LABEL.days, MEASURE_LABEL.leaves];
    const body = [...r.groups.map((g) => [g.label, ...MEASURES.map((m) => g.measures[m]), g.days, g.leaves]), ['TOTAL', ...MEASURES.map((m) => r.total.measures[m]), r.total.days, r.total.leaves]];
    const dHead = ['N.º licencia', 'RUT', 'Trabajador', 'Empresa', 'Contrato', 'Estamento', 'Unidad', 'Centro de costo', 'Entidad pagadora', 'Período', 'Inicio', 'Término', 'Días', 'Estado administrativo', 'Estado económico', 'Versión cálculo', 'Subsidio diario', ...MEASURES.map((m) => MEASURE_LABEL[m])];
    const dBody = r.detail.map((x) => [x.leaveNumber, x.rut, x.worker, x.legalEntity, x.contractNumber, x.staffCategory.name, x.area.name, x.costCenter.name, x.payerName ?? x.payerType, x.period, x.startDate, x.endDate, x.days, x.adminStatus, x.financialStatus, x.valuationVersion, x.dailySubsidy, ...MEASURES.map((m) => x.measures[m])]);
    if (format === 'csv') {
      const esc = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      return { body: Buffer.from('﻿' + [head, ...body].map((row) => row.map(esc).join(';')).join('\r\n'), 'utf8'), type: 'text/csv; charset=utf-8', name: `control_economico_${r.groupBy}.csv` };
    }
    const params = [['Parámetro', 'Valor'], ['Agrupación', GROUP_LABEL[r.groupBy] ?? r.groupBy], ['Desde', q.from ?? ''], ['Hasta', q.to ?? ''], ['Empresa', q.legalEntityId ?? 'Todas'], ['Total = Σ grupos = Σ licencias', r.reconciled ? 'SÍ' : 'NO']];
    return { body: workbook([{ name: 'Reporte', rows: [head, ...body] }, { name: 'Detalle por licencia', rows: [dHead, ...dBody] }, { name: 'Parámetros', rows: params }]), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: `control_economico_${r.groupBy}.xlsx` };
  }

  // ── Pantalla 4: catálogo de aportes empresariales ────────────────────
  async catalog() {
    const types = await this.prisma.medicalLeaveContributionType.findMany({ orderBy: { code: 'asc' }, include: { versions: { orderBy: { version: 'asc' } }, _count: { select: { entries: true } } } });
    return types.map(({ _count, ...t }) => ({ ...t, entries: _count.entries, versions: t.versions.map((v) => ({ ...v, effectiveFrom: dayOfDate(v.effectiveFrom), effectiveTo: v.effectiveTo ? dayOfDate(v.effectiveTo) : null })) }));
  }

  /** Fin del último período de Nómina cerrado: una regla no se aplica retroactivamente sin proceso autorizado. */
  private async assertNotRetroactive(on: Date, authorization: string | undefined, user: AuthenticatedUser) {
    const last = await this.prisma.payrollProcess.findFirst({ where: { status: 'CLOSED' }, orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }], select: { payrollPeriod: { select: { year: true, month: true } } } });
    if (!last) return null;
    const end = new Date(Date.UTC(last.payrollPeriod.year, last.payrollPeriod.month, 0));
    if (on > end) return null;
    if (!authorization?.trim()) throw new ConflictException(`La fecha ${dayOfDate(on)} afecta períodos de Nómina cerrados (hasta ${dayOfDate(end)}): requiere un proceso formal autorizado (retroactiveAuthorization)`);
    if (!canDo(user, APPROVE)) throw new ForbiddenException('Afectar períodos cerrados requiere el permiso de aprobación de ajustes');
    return dayOfDate(end);
  }

  private versionData(d: ContributionTypeVersionDto) {
    if (d.effectiveTo && d.effectiveTo < d.effectiveFrom) throw new BadRequestException('La vigencia hasta no puede ser anterior a la vigencia desde');
    if (d.dimension && !(d.payrollConceptCodes ?? []).length) throw new BadRequestException('Una dimensión de complemento requiere el concepto de Nómina que la paga');
    return { description: d.description.trim(), basisType: d.basisType, basisReference: d.basisReference.trim(), staffCategoryIds: d.staffCategoryIds ?? [], conditions: d.conditions?.trim() || null, formula: d.formula?.trim() || null,
      economicCategory: d.economicCategory, dimension: d.dimension ?? null, payrollConceptCodes: [...new Set(d.payrollConceptCodes ?? [])], recoverable: d.recoverable, recoverableBasis: d.recoverableBasis.trim(),
      payrollTreatment: d.payrollTreatment?.trim() || null, effectiveFrom: d.effectiveFrom, effectiveTo: d.effectiveTo ?? null, validated: d.validated ?? false, reason: d.reason?.trim() || null, retroactiveAuthorization: d.retroactiveAuthorization?.trim() || null };
  }

  async createType(dto: CreateContributionTypeDto, user: AuthenticatedUser) {
    if (await this.prisma.medicalLeaveContributionType.findUnique({ where: { code: dto.code } })) throw new ConflictException(`Ya existe el tipo de aporte ${dto.code}`);
    const retro = await this.assertNotRetroactive(dto.effectiveFrom, dto.retroactiveAuthorization, user);
    const data = this.versionData(dto);
    return this.prisma.$transaction(async (tx) => {
      await tx.medicalLeaveContributionType.create({ data: { code: dto.code, name: dto.name.trim(), createdBy: user?.email ?? null } });
      const v = await tx.medicalLeaveContributionTypeVersion.create({ data: { ...data, typeCode: dto.code, version: 1, createdBy: user?.email ?? null } });
      await this.leaves.audit(tx, null, 'CONTRIBUTION_CATALOG', user, { operation: 'CREATE', code: dto.code, version: 1, after: data, retroactiveUntil: retro });
      return v;
    });
  }

  /** Modificación = versión nueva: la vigente queda REEMPLAZADA y rige hasta el día previo (su historia se conserva). */
  async newVersion(code: string, dto: ContributionTypeVersionDto, user: AuthenticatedUser) {
    const t = await this.prisma.medicalLeaveContributionType.findUnique({ where: { code }, include: { versions: { where: { status: 'VIGENTE' }, orderBy: { version: 'desc' }, take: 1 } } });
    if (!t) throw new NotFoundException('Tipo de aporte no encontrado');
    if (!t.isActive) throw new BadRequestException('El tipo de aporte está inactivo');
    const cur = t.versions[0];
    if (cur && dto.effectiveFrom <= cur.effectiveFrom) throw new BadRequestException(`La nueva versión debe regir después del ${dayOfDate(cur.effectiveFrom)} (inicio de la versión ${cur.version})`);
    if (cur?.effectiveTo && cur.effectiveTo >= dto.effectiveFrom) throw new ConflictException('La nueva vigencia se superpone con la versión vigente');
    const retro = await this.assertNotRetroactive(dto.effectiveFrom, dto.retroactiveAuthorization, user);
    if (!dto.reason?.trim()) throw new BadRequestException('Indique el motivo de la nueva versión');
    const data = this.versionData(dto);
    return this.prisma.$transaction(async (tx) => {
      const last = await tx.medicalLeaveContributionTypeVersion.findFirst({ where: { typeCode: code }, orderBy: { version: 'desc' }, select: { version: true } });
      if (cur) await tx.medicalLeaveContributionTypeVersion.update({ where: { id: cur.id }, data: { status: 'REEMPLAZADA', ...(cur.effectiveTo ? {} : { effectiveTo: prevDay(dto.effectiveFrom) }) } });
      const v = await tx.medicalLeaveContributionTypeVersion.create({ data: { ...data, typeCode: code, version: (last?.version ?? 0) + 1, createdBy: user?.email ?? null } });
      await this.leaves.audit(tx, null, 'CONTRIBUTION_CATALOG', user, { operation: 'NEW_VERSION', code, version: v.version, replaces: cur?.version ?? null, after: data, retroactiveUntil: retro });
      return v;
    });
  }

  /** Desactivación: cierra la vigencia de la versión vigente (que sigue rigiendo su período) y bloquea nuevos registros. */
  async deactivate(code: string, dto: DeactivateContributionTypeDto, user: AuthenticatedUser) {
    const t = await this.prisma.medicalLeaveContributionType.findUnique({ where: { code }, include: { versions: { where: { status: 'VIGENTE' }, orderBy: { version: 'desc' }, take: 1 } } });
    if (!t) throw new NotFoundException('Tipo de aporte no encontrado');
    if (!t.isActive) throw new BadRequestException('El tipo de aporte ya está inactivo');
    const cur = t.versions[0];
    if (cur && dto.effectiveTo < cur.effectiveFrom) throw new BadRequestException('La vigencia hasta no puede ser anterior al inicio de la versión vigente');
    if (cur?.effectiveTo && cur.effectiveTo < dto.effectiveTo) throw new BadRequestException('La versión vigente ya termina antes de esa fecha');
    const retro = await this.assertNotRetroactive(dto.effectiveTo, dto.retroactiveAuthorization, user);
    return this.prisma.$transaction(async (tx) => {
      if (cur && !cur.effectiveTo) await tx.medicalLeaveContributionTypeVersion.update({ where: { id: cur.id }, data: { effectiveTo: dto.effectiveTo } });
      const r = await tx.medicalLeaveContributionType.update({ where: { code }, data: { isActive: false, updatedAt: new Date() } });
      await this.leaves.audit(tx, null, 'CONTRIBUTION_CATALOG', user, { operation: 'DEACTIVATE', code, effectiveTo: dayOfDate(dto.effectiveTo), reason: dto.reason.trim(), retroactiveUntil: retro });
      return r;
    });
  }

  // ── Plazos de cobro parametrizables ──────────────────────────────────
  async terms() {
    return (await this.prisma.medicalLeaveRecoveryTerm.findMany({ orderBy: [{ issuedFrom: 'desc' }] })).map((t) => ({ ...t, issuedFrom: dayOfDate(t.issuedFrom), issuedTo: t.issuedTo ? dayOfDate(t.issuedTo) : null }));
  }

  async createTerm(dto: RecoveryTermDto, user: AuthenticatedUser) {
    if ((dto.dueDay === undefined) === (dto.daysAfter === undefined)) throw new BadRequestException('Indique un día fijo del mes (dueDay) o días corridos (daysAfter), no ambos');
    if (dto.issuedTo && dto.issuedTo < dto.issuedFrom) throw new BadRequestException('La vigencia hasta no puede ser anterior a la vigencia desde');
    const t = await this.prisma.medicalLeaveRecoveryTerm.create({ data: { payerType: dto.payerType ?? null, issuedFrom: dto.issuedFrom, issuedTo: dto.issuedTo ?? null, dueBase: dto.dueBase, monthOffset: dto.monthOffset ?? 0,
      dueDay: dto.dueDay ?? null, daysAfter: dto.daysAfter ?? null, source: dto.source.trim(), notes: dto.notes?.trim() || null, createdBy: user?.email ?? null } });
    await this.leaves.audit(this.prisma, null, 'RECOVERY_TERM', user, { id: t.id, payerType: t.payerType, issuedFrom: dayOfDate(t.issuedFrom), source: t.source });
    return t;
  }
}
