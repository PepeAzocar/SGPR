import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { spanDays, summary } from './biennium-consolidation.js';
import { resolvePolicy, servicePeriods } from './biennium-policy.js';
import type { AddExperienceDocumentDto, CreateBienniumPolicyDto, CreateExperienceRecordDto, UpdateBienniumPolicyDto, UpdateExperienceRecordDto } from './dto/experience.dto.js';

type Tx = Prisma.TransactionClient;
const include = {
  institution: { select: { id: true, name: true } },
  documents: { orderBy: { createdAt: 'asc' as const } },
};
const BIE_ITEMS = ['BIE.BIENIOS', 'BIE.FECHA_RECONOCIMIENTO', 'BIE.DIAS_RECONOCIDOS'];
const trimOrNull = (v: string | undefined) => (v === undefined ? undefined : v.trim() || null);

/**
 * BIE-002 — Control de Bienios (Gestión de Personas). Antecedentes de experiencia acreditada
 * (registrado → certificado → aprobado), contratos de la empresa incorporados automáticamente
 * y consolidación sin duplicar días superpuestos. Solo los antecedentes APROBADOS cuentan.
 * Cada cambio relevante genera su evento de integración en la misma transacción: Nómina recibe
 * los bienios únicamente integrados en la Clase de Datos BIE, tras el test de consistencia.
 */
@Injectable()
export class BienniumsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: IntegrationOutboxService,
  ) {}

  private emit(tx: Tx, r: { id: string; employeeId: string; startDate: Date; endDate: Date; updatedAt: Date }, operation: 'CREATE' | 'UPDATE' | 'DELETE', user: string | null) {
    return this.outbox.record(tx, {
      aggregateType: 'EMPLOYEE', aggregateId: r.employeeId, sourceType: 'EXPERIENCE', sourceTable: 'EmployeeExperienceRecord', sourceId: r.id,
      operation, effectiveFrom: r.startDate, effectiveTo: r.endDate, version: r.updatedAt, recordedBy: user,
    });
  }

  /** Vista del colaborador: antecedentes, contratos de la empresa, consolidación e integración. */
  async overview(employeeId: string, asOf?: string) {
    if (!employeeId) throw new BadRequestException('Indique el colaborador');
    const employee = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, firstName: true, lastName: true } });
    if (!employee) throw new NotFoundException('Colaborador no encontrado');
    const on = asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? asOf : dayOfDate(new Date());
    const [records, sp, integrated] = await Promise.all([
      this.prisma.employeeExperienceRecord.findMany({ where: { employeeId }, include, orderBy: [{ startDate: 'asc' }] }),
      servicePeriods(this.prisma, employeeId),
      this.prisma.payrollDataRecord.findMany({
        where: { employeeId, supersededAt: null, dataItem: { code: { in: BIE_ITEMS } } },
        select: { validFrom: true, validTo: true, numericValue: true, dateValue: true, dataItem: { select: { code: true } } },
        orderBy: [{ validFrom: 'asc' }],
      }),
    ]);
    const policy = await resolvePolicy(this.prisma, sp.regimeId);
    return {
      employee, asOf: on, policy, records,
      contracts: sp.contracts.map((c) => ({ id: c.id, contractNumber: c.contractNumber, legalEntity: c.legalEntity.name, startDate: dayOfDate(c.startDate), endDate: c.endDate ? dayOfDate(c.endDate) : null })),
      periods: sp.periods,
      consolidation: summary(sp.periods, policy, on),
      integrated: integrated.map((r) => ({ itemCode: r.dataItem.code, validFrom: dayOfDate(r.validFrom), validTo: r.validTo ? dayOfDate(r.validTo) : null, value: r.dateValue ? dayOfDate(r.dateValue) : (r.numericValue?.toString() ?? null) })),
    };
  }

  private async load(id: string) {
    const r = await this.prisma.employeeExperienceRecord.findUnique({ where: { id }, include });
    if (!r) throw new NotFoundException('Antecedente no encontrado');
    if (r.deletedAt) throw new BadRequestException('El antecedente está eliminado');
    return r;
  }

  private async checkInstitution(id: string) {
    const i = await this.prisma.apsLaborInstitution.findUnique({ where: { id }, select: { id: true, active: true } });
    if (!i) throw new BadRequestException('Institución o empleador inexistente');
    if (!i.active) throw new BadRequestException('La institución o empleador está inactiva');
  }

  /** Duración en días calendario (inclusive); un antecedente acreditado es un período cerrado. */
  private days(start: Date, end: Date) {
    if (end < start) throw new BadRequestException('La fecha «Hasta» no puede ser anterior a «Desde»');
    if (dayOfDate(end) > dayOfDate(new Date())) throw new BadRequestException('Un antecedente acreditado no puede terminar en una fecha futura');
    return spanDays(dayOfDate(start), dayOfDate(end));
  }

  async create(dto: CreateExperienceRecordDto, user: string | null) {
    const e = await this.prisma.employee.findUnique({ where: { id: dto.employeeId }, select: { id: true } });
    if (!e) throw new BadRequestException('Colaborador inexistente');
    await this.checkInstitution(dto.institutionId);
    const days = this.days(dto.startDate, dto.endDate);
    // Un antecedente registrado aún no cuenta para los bienios: no genera evento hasta su aprobación.
    return this.prisma.employeeExperienceRecord.create({
      data: {
        employeeId: dto.employeeId, institutionId: dto.institutionId, positionName: trimOrNull(dto.positionName) ?? null,
        startDate: dto.startDate, endDate: dto.endDate, days, resolutionNumber: trimOrNull(dto.resolutionNumber) ?? null,
        notes: trimOrNull(dto.notes) ?? null, createdBy: user, updatedBy: user,
      },
      include,
    });
  }

  /** Edición: un antecedente certificado o aprobado vuelve a REGISTRADO (debe acreditarse de nuevo). */
  async update(id: string, dto: UpdateExperienceRecordDto, user: string | null) {
    const cur = await this.load(id);
    if (dto.institutionId) await this.checkInstitution(dto.institutionId);
    const start = dto.startDate ?? cur.startDate, end = dto.endDate ?? cur.endDate;
    const days = this.days(start, end);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.employeeExperienceRecord.update({
        where: { id },
        data: {
          institutionId: dto.institutionId ?? undefined, positionName: trimOrNull(dto.positionName), startDate: start, endDate: end, days,
          resolutionNumber: trimOrNull(dto.resolutionNumber), notes: trimOrNull(dto.notes),
          status: 'REGISTERED', certifiedAt: null, certifiedBy: null, approvedAt: null, approvedBy: null, updatedBy: user,
        },
        include,
      });
      // Solo afecta a Nómina si estaba aprobado: deja de contar hasta su nueva aprobación.
      if (cur.status === 'APPROVED') await this.emit(tx, r, 'UPDATE', user);
      return r;
    });
  }

  async addDocument(id: string, dto: AddExperienceDocumentDto, user: string | null) {
    await this.load(id);
    return this.prisma.employeeExperienceDocument.create({
      data: { recordId: id, documentType: dto.documentType, name: dto.name.trim(), number: trimOrNull(dto.number) ?? null, issueDate: dto.issueDate ?? null, reference: trimOrNull(dto.reference) ?? null, createdBy: user },
    });
  }

  /** Certificado: el antecedente cuenta con documentación de respaldo revisada. */
  async certify(id: string, user: string | null) {
    const cur = await this.load(id);
    if (cur.status !== 'REGISTERED') throw new ConflictException('Solo un antecedente registrado puede certificarse');
    if (!cur.documents.length) throw new BadRequestException('Adjunte al menos un documento de respaldo antes de certificar');
    return this.prisma.employeeExperienceRecord.update({ where: { id }, data: { status: 'CERTIFIED', certifiedAt: new Date(), certifiedBy: user, updatedBy: user }, include });
  }

  /** Aprobado: el antecedente se reconoce y entra en la consolidación de bienios. */
  async approve(id: string, resolutionNumber: string | undefined, user: string | null) {
    const cur = await this.load(id);
    if (cur.status !== 'CERTIFIED') throw new ConflictException('Solo un antecedente certificado puede aprobarse');
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.employeeExperienceRecord.update({
        where: { id },
        data: { status: 'APPROVED', approvedAt: new Date(), approvedBy: user, updatedBy: user, ...(resolutionNumber?.trim() ? { resolutionNumber: resolutionNumber.trim() } : {}) },
        include,
      });
      await this.emit(tx, r, 'UPDATE', user);
      return r;
    });
  }

  /** Eliminación lógica (conserva el registro, quién y el motivo). */
  async remove(id: string, reason: string, user: string | null) {
    const cur = await this.load(id);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.employeeExperienceRecord.update({ where: { id }, data: { deletedAt: new Date(), deletedBy: user, deleteReason: reason.trim(), updatedBy: user }, include });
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
