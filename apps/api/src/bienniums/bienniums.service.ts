import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { todayDay } from '../contracts/agreement-validity.js';
import { overlaps, spanDays, summary, type ServicePeriod } from './biennium-consolidation.js';
import { bienniumIssues, resolvePolicy, servicePeriods } from './biennium-policy.js';
import type { AddExperienceDocumentDto, ApproveExperienceRecordDto, CreateBienniumPolicyDto, CreateExperienceRecordDto, RejectExperienceRecordDto, UpdateBienniumPolicyDto, UpdateExperienceRecordDto } from './dto/experience.dto.js';

type Tx = Prisma.TransactionClient;
type ReviewAction = 'REGISTER' | 'CORRECT' | 'DOCUMENT' | 'CERTIFY' | 'APPROVE' | 'REJECT' | 'ANNUL';
const include = {
  institution: { select: { id: true, name: true } },
  documents: { orderBy: { createdAt: 'asc' as const } },
};
const BIE_ITEMS = ['BIE.BIENIOS', 'BIE.FECHA_RECONOCIMIENTO', 'BIE.DIAS_RECONOCIDOS'];
const trimOrNull = (v: string | undefined) => (v === undefined ? undefined : v.trim() || null);
type RecordRow = { id: string; employeeId: string; institutionId: string; positionName: string | null; startDate: Date; endDate: Date; days: number; status: string; resolutionNumber: string | null; notes: string | null; approvalDocumentId: string | null; approvalReason: string | null; deletedAt: Date | null; updatedAt: Date };
/** Estado del antecedente para la bitácora (sin datos personales del colaborador). */
const stateOf = (r: RecordRow) => ({
  institutionId: r.institutionId, positionName: r.positionName, startDate: dayOfDate(r.startDate), endDate: dayOfDate(r.endDate), days: r.days, status: r.status,
  resolutionNumber: r.resolutionNumber, notes: r.notes, approvalDocumentId: r.approvalDocumentId, approvalReason: r.approvalReason, deleted: !!r.deletedAt,
});

/**
 * BIE-002 / BIE-005 — Control de Bienios (Gestión de Personas). Antecedentes de experiencia
 * acreditada (registrado → certificado → aprobado o rechazado), contratos de la empresa
 * incorporados automáticamente y consolidación sin duplicar días superpuestos (las lagunas no
 * se cuentan; los traslapos se informan registro a registro). Solo los antecedentes
 * APROBADOS cuentan, y su aprobación exige el documento revisado, la decisión y su motivo:
 * el operador actúa como responsable de la acreditación administrativa (sin calidad de
 * ministro de fe). Cada acción queda en una bitácora append-only con el estado anterior y
 * los cambios relevantes generan su evento de integración en la misma transacción.
 */
@Injectable()
export class BienniumsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: IntegrationOutboxService,
    private readonly identity: IdentityService,
  ) {}

  /**
   * APS-01 (F1-03): segregación por PERSONA (RUN), no por cuenta. Quien certifica no registró el antecedente;
   * quien aprueba no lo registró ni lo certificó; nadie opera sobre su propia experiencia.
   */
  private async assertSegregation(cur: { employeeId: string; createdBy: string | null; certifiedBy: string | null }, user: string | null, step: 'CERTIFY' | 'APPROVE') {
    if (!user) throw new BadRequestException('Operación sin usuario identificado');
    await this.identity.assertNotOwnEmployees({ email: user }, [cur.employeeId], 'no puede certificar ni aprobar su propia experiencia');
    if (cur.createdBy) await this.identity.assertNotSelf({ email: user }, { email: cur.createdBy }, step === 'CERTIFY' ? 'quien registró el antecedente no lo certifica' : 'quien registró el antecedente no lo aprueba');
    if (step === 'APPROVE' && cur.certifiedBy) await this.identity.assertNotSelf({ email: user }, { email: cur.certifiedBy }, 'quien certificó el antecedente no lo aprueba');
  }

  private emit(tx: Tx, r: { id: string; employeeId: string; startDate: Date; endDate: Date; updatedAt: Date }, operation: 'CREATE' | 'UPDATE' | 'DELETE', user: string | null) {
    return this.outbox.record(tx, {
      aggregateType: 'EMPLOYEE', aggregateId: r.employeeId, sourceType: 'EXPERIENCE', sourceTable: 'EmployeeExperienceRecord', sourceId: r.id,
      operation, effectiveFrom: r.startDate, effectiveTo: r.endDate, version: r.updatedAt, recordedBy: user,
    });
  }

  private log(tx: Tx, recordId: string, action: ReviewAction, user: string | null, e: { decision?: 'APROBADO' | 'RECHAZADO'; reason?: string | null; documentId?: string | null; previous?: RecordRow | null; next?: RecordRow | null } = {}) {
    return tx.employeeExperienceReview.create({
      data: {
        recordId, action, decision: e.decision ?? null, reason: e.reason?.trim() || null, documentId: e.documentId ?? null, performedBy: user,
        previousState: e.previous ? stateOf(e.previous) : undefined, newState: e.next ? stateOf(e.next) : undefined,
      },
    });
  }

  /**
   * Vista del colaborador: antecedentes, contratos de la empresa, consolidación (solo lo
   * reconocido), lagunas, traslapos exactos (también con antecedentes pendientes, marcados
   * como no computados), incoherencias e integración.
   */
  async overview(employeeId: string, asOf?: string) {
    if (!employeeId) throw new BadRequestException('Indique el colaborador');
    const employee = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, firstName: true, lastName: true } });
    if (!employee) throw new NotFoundException('Colaborador no encontrado');
    const on = asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? asOf : todayDay(); // «hoy» operativo (America/Santiago), como el resto del sistema
    const [records, sp, integrated, issues] = await Promise.all([
      this.prisma.employeeExperienceRecord.findMany({ where: { employeeId }, include, orderBy: [{ startDate: 'asc' }] }),
      servicePeriods(this.prisma, employeeId),
      this.prisma.payrollDataRecord.findMany({
        where: { employeeId, supersededAt: null, dataItem: { code: { in: BIE_ITEMS } } },
        select: { validFrom: true, validTo: true, numericValue: true, dateValue: true, dataItem: { select: { code: true } } },
        orderBy: [{ validFrom: 'asc' }],
      }),
      bienniumIssues(this.prisma, employeeId),
    ]);
    const policy = await resolvePolicy(this.prisma, sp.regimeId);
    const counted = new Set(sp.periods.map((p) => p.ref));
    const pending: ServicePeriod[] = records.filter((r) => !r.deletedAt && (r.status === 'REGISTERED' || r.status === 'CERTIFIED'))
      .map((r) => ({ from: dayOfDate(r.startDate), to: dayOfDate(r.endDate), source: 'ANTECEDENTE', ref: r.id, label: `${r.institution.name} (pendiente de aprobación)` }));
    const conflicts = overlaps([...sp.periods, ...pending], on).map((o) => ({ ...o, counted: counted.has(o.a.ref) && counted.has(o.b.ref) }));
    return {
      employee, asOf: on, policy, records,
      contracts: sp.contracts.map((c) => ({ id: c.id, contractNumber: c.contractNumber, legalEntity: c.legalEntity.name, startDate: dayOfDate(c.startDate), endDate: c.endDate ? dayOfDate(c.endDate) : null })),
      periods: sp.periods,
      consolidation: summary(sp.periods, policy, on),
      conflicts, issues,
      integrated: integrated.map((r) => ({ itemCode: r.dataItem.code, validFrom: dayOfDate(r.validFrom), validTo: r.validTo ? dayOfDate(r.validTo) : null, value: r.dateValue ? dayOfDate(r.dateValue) : (r.numericValue?.toString() ?? null) })),
    };
  }

  /** Bitácora de revisión del antecedente (append-only). */
  async history(id: string) {
    const r = await this.prisma.employeeExperienceRecord.findUnique({ where: { id }, select: { id: true } });
    if (!r) throw new NotFoundException('Antecedente no encontrado');
    return this.prisma.employeeExperienceReview.findMany({ where: { recordId: id }, include: { document: { select: { id: true, documentType: true, name: true, number: true } } }, orderBy: { performedAt: 'asc' } });
  }

  private async load(id: string) {
    const r = await this.prisma.employeeExperienceRecord.findUnique({ where: { id }, include });
    if (!r) throw new NotFoundException('Antecedente no encontrado');
    if (r.deletedAt) throw new BadRequestException('El antecedente está anulado');
    return r;
  }

  private async checkInstitution(id: string) {
    const i = await this.prisma.apsLaborInstitution.findUnique({ where: { id }, select: { id: true, active: true } });
    if (!i) throw new BadRequestException('Institución o empleador inexistente');
    if (!i.active) throw new BadRequestException('La institución o empleador está inactiva');
  }

  /**
   * Coherencia cronológica del período ingresado: término no anterior al inicio, sin término
   * futuro (un antecedente acreditado es un período cerrado) y no anterior al nacimiento del
   * colaborador. Devuelve la duración en días calendario (inclusive).
   */
  private async days(employeeId: string, start: Date, end: Date) {
    if (end < start) throw new BadRequestException('La fecha «Hasta» no puede ser anterior a «Desde»');
    if (dayOfDate(end) > todayDay()) throw new BadRequestException('Un antecedente acreditado no puede terminar en una fecha futura');
    const e = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { birthDate: true } });
    if (e?.birthDate && dayOfDate(start) < dayOfDate(e.birthDate)) throw new BadRequestException('El período no puede comenzar antes del nacimiento del colaborador');
    return spanDays(dayOfDate(start), dayOfDate(end));
  }

  /** Traslapos del antecedente con los demás períodos del colaborador (informativo). */
  private async overlapsOf(employeeId: string, recordId: string) {
    const sp = await servicePeriods(this.prisma, employeeId);
    return overlaps(sp.periods, todayDay()).filter((o) => o.a.ref === recordId || o.b.ref === recordId);
  }

  async create(dto: CreateExperienceRecordDto, user: string | null) {
    const e = await this.prisma.employee.findUnique({ where: { id: dto.employeeId }, select: { id: true } });
    if (!e) throw new BadRequestException('Colaborador inexistente');
    await this.checkInstitution(dto.institutionId);
    const days = await this.days(dto.employeeId, dto.startDate, dto.endDate);
    // Un antecedente registrado aún no cuenta para los bienios: no genera evento hasta su aprobación.
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.employeeExperienceRecord.create({
        data: {
          employeeId: dto.employeeId, institutionId: dto.institutionId, positionName: trimOrNull(dto.positionName) ?? null,
          startDate: dto.startDate, endDate: dto.endDate, days, resolutionNumber: trimOrNull(dto.resolutionNumber) ?? null,
          notes: trimOrNull(dto.notes) ?? null, createdBy: user, updatedBy: user,
        },
        include,
      });
      await this.log(tx, r.id, 'REGISTER', user, { next: r });
      return r;
    });
  }

  /**
   * Corrección con motivo: conserva el estado anterior en la bitácora; el antecedente vuelve a
   * REGISTRADO (debe acreditarse de nuevo). Si estaba aprobado, deja de contar y BIE se
   * actualiza con vigencia e historial (registros anteriores reemplazados, no borrados).
   */
  async update(id: string, dto: UpdateExperienceRecordDto, user: string | null) {
    const cur = await this.load(id);
    if (dto.institutionId) await this.checkInstitution(dto.institutionId);
    const start = dto.startDate ?? cur.startDate, end = dto.endDate ?? cur.endDate;
    const days = await this.days(cur.employeeId, start, end);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.employeeExperienceRecord.update({
        where: { id },
        data: {
          institutionId: dto.institutionId ?? undefined, positionName: trimOrNull(dto.positionName), startDate: start, endDate: end, days,
          resolutionNumber: trimOrNull(dto.resolutionNumber), notes: trimOrNull(dto.notes),
          status: 'REGISTERED', certifiedAt: null, certifiedBy: null, approvedAt: null, approvedBy: null, approvalDocumentId: null, approvalReason: null, updatedBy: user,
        },
        include,
      });
      await this.log(tx, id, 'CORRECT', user, { reason: dto.reason, previous: cur, next: r });
      if (cur.status === 'APPROVED') await this.emit(tx, r, 'UPDATE', user);
      return r;
    });
  }

  async addDocument(id: string, dto: AddExperienceDocumentDto, user: string | null) {
    await this.load(id);
    return this.prisma.$transaction(async (tx) => {
      const d = await tx.employeeExperienceDocument.create({
        data: { recordId: id, documentType: dto.documentType, name: dto.name.trim(), number: trimOrNull(dto.number) ?? null, issueDate: dto.issueDate ?? null, reference: trimOrNull(dto.reference) ?? null, createdBy: user },
      });
      await this.log(tx, id, 'DOCUMENT', user, { documentId: d.id });
      return d;
    });
  }

  /** Certificado: el antecedente cuenta con documentación de respaldo. */
  async certify(id: string, reason: string | undefined, user: string | null) {
    const cur = await this.load(id);
    if (cur.status !== 'REGISTERED') throw new ConflictException('Solo un antecedente registrado puede certificarse');
    if (!cur.documents.length) throw new BadRequestException('Adjunte al menos un documento de respaldo antes de certificar');
    await this.assertSegregation(cur, user, 'CERTIFY');
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.employeeExperienceRecord.update({ where: { id }, data: { status: 'CERTIFIED', certifiedAt: new Date(), certifiedBy: user, updatedBy: user }, include });
      await this.log(tx, id, 'CERTIFY', user, { reason, previous: cur, next: r });
      return r;
    });
  }

  private documentOf(cur: { documents: Array<{ id: string }> }, documentId: string | undefined, required: boolean) {
    if (!documentId) { if (required) throw new BadRequestException('Indique el documento de respaldo revisado'); return null; }
    if (!cur.documents.some((d) => d.id === documentId)) throw new BadRequestException('El documento indicado no es un respaldo de este antecedente');
    return documentId;
  }

  /**
   * Aprobación administrativa: documento revisado, decisión y motivo. El antecedente se
   * reconoce y entra en la consolidación; los días traslapados con otros períodos se
   * informan y se cuentan una sola vez.
   */
  async approve(id: string, dto: ApproveExperienceRecordDto, user: string | null) {
    const cur = await this.load(id);
    if (cur.status !== 'CERTIFIED') throw new ConflictException('Solo un antecedente certificado puede aprobarse');
    const documentId = this.documentOf(cur, dto.documentId, true)!;
    await this.assertSegregation(cur, user, 'APPROVE');
    const r = await this.prisma.$transaction(async (tx) => {
      const r = await tx.employeeExperienceRecord.update({
        where: { id },
        data: {
          status: 'APPROVED', approvedAt: new Date(), approvedBy: user, updatedBy: user, approvalDocumentId: documentId, approvalReason: dto.reason.trim(),
          ...(dto.resolutionNumber?.trim() ? { resolutionNumber: dto.resolutionNumber.trim() } : {}),
        },
        include,
      });
      await this.log(tx, id, 'APPROVE', user, { decision: 'APROBADO', reason: dto.reason, documentId, previous: cur, next: r });
      await this.emit(tx, r, 'UPDATE', user);
      return r;
    });
    return { ...r, overlaps: await this.overlapsOf(r.employeeId, r.id) };
  }

  /** Rechazo administrativo con motivo: el antecedente no se reconoce (se conserva). */
  async reject(id: string, dto: RejectExperienceRecordDto, user: string | null) {
    const cur = await this.load(id);
    if (cur.status !== 'REGISTERED' && cur.status !== 'CERTIFIED') throw new ConflictException('Solo un antecedente pendiente (registrado o certificado) puede rechazarse; uno aprobado se corrige o se anula');
    const documentId = this.documentOf(cur, dto.documentId, false);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.employeeExperienceRecord.update({ where: { id }, data: { status: 'REJECTED', updatedBy: user }, include });
      await this.log(tx, id, 'REJECT', user, { decision: 'RECHAZADO', reason: dto.reason, documentId, previous: cur, next: r });
      return r;
    });
  }

  /** Anulación (eliminación lógica): conserva el registro, quién, cuándo y el motivo. */
  async remove(id: string, reason: string, user: string | null) {
    const cur = await this.load(id);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.employeeExperienceRecord.update({ where: { id }, data: { deletedAt: new Date(), deletedBy: user, deleteReason: reason.trim(), updatedBy: user }, include });
      await this.log(tx, id, 'ANNUL', user, { reason, previous: cur, next: r });
      if (cur.status === 'APPROVED') await this.emit(tx, r, 'DELETE', user);
      return r;
    });
  }

  // ── Políticas (máximo de bienios y días por bienio) ─────────────────────

  policies() {
    return this.prisma.bienniumPolicy.findMany({ include: { laborRegime: { select: { id: true, code: true, name: true } } }, orderBy: [{ laborRegimeId: { sort: 'asc', nulls: 'first' } }] });
  }

  /** Reconciliación de los colaboradores cuya política aplicable cambió. */
  private async reconcileAffected(tx: Tx, policyId: string, laborRegimeId: string | null, version: Date, user: string | null) {
    const ownPolicy = laborRegimeId ? [] : (await tx.bienniumPolicy.findMany({ where: { laborRegimeId: { not: null } }, select: { laborRegimeId: true } })).map((p) => p.laborRegimeId);
    const employees = await tx.employee.findMany({ where: { contracts: { some: {} } }, select: { id: true, contracts: { select: { laborRegimeId: true }, orderBy: { startDate: 'desc' }, take: 1 } } });
    const affected = employees.filter((e) => {
      const reg = e.contracts[0]?.laborRegimeId ?? null;
      return laborRegimeId ? reg === laborRegimeId : !ownPolicy.includes(reg);
    });
    await this.outbox.record(tx, affected.map((e) => ({
      aggregateType: 'EMPLOYEE' as const, aggregateId: e.id, sourceType: 'BIENNIUM_POLICY' as const, sourceTable: 'BienniumPolicy', sourceId: policyId,
      operation: 'RECONCILE' as const, version, recordedBy: user,
    })));
    return affected.length;
  }

  async createPolicy(dto: CreateBienniumPolicyDto, user: string | null) {
    const reg = await this.prisma.laborRegime.findUnique({ where: { id: dto.laborRegimeId }, select: { id: true } });
    if (!reg) throw new BadRequestException('Régimen inexistente');
    if (await this.prisma.bienniumPolicy.findUnique({ where: { laborRegimeId: dto.laborRegimeId } })) throw new ConflictException('El régimen ya tiene una política de bienios');
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.bienniumPolicy.create({ data: { laborRegimeId: dto.laborRegimeId, maxBienniums: dto.maxBienniums, daysPerBiennium: dto.daysPerBiennium, notes: trimOrNull(dto.notes) ?? null, updatedBy: user } });
      return { ...p, reconciled: await this.reconcileAffected(tx, p.id, p.laborRegimeId, p.updatedAt, user) };
    });
  }

  async updatePolicy(id: string, dto: UpdateBienniumPolicyDto, user: string | null) {
    const cur = await this.prisma.bienniumPolicy.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Política no encontrada');
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.bienniumPolicy.update({ where: { id }, data: { maxBienniums: dto.maxBienniums, daysPerBiennium: dto.daysPerBiennium, notes: trimOrNull(dto.notes), updatedBy: user } });
      const changed = p.maxBienniums !== cur.maxBienniums || p.daysPerBiennium !== cur.daysPerBiennium;
      return { ...p, reconciled: changed ? await this.reconcileAffected(tx, p.id, p.laborRegimeId, p.updatedAt, user) : 0 };
    });
  }
}
