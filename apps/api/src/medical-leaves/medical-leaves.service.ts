import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { openFile, saveFile, validateFile } from './private-storage.js';
import type { CreateMedicalLeaveDto, ListMedicalLeavesQuery, MedicalLeaveBody, UpdateMedicalLeaveDto } from './dto/medical-leave.dto.js';

type Tx = Prisma.TransactionClient;
type Upload = { originalname: string; size: number; buffer: Buffer; mimetype: string };
const MS = 86_400_000;
const inclusiveDays = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / MS) + 1;
const listSelect = {
  id: true, legalEntityId: true, employeeId: true, contractId: true, leaveNumber: true, leaveTypeCode: true, modality: true, issueDate: true, startDate: true, endDate: true, days: true,
  adminStatus: true, financialStatus: true, payerType: true, payerName: true, processingInstitutionType: true, annulledAt: true, createdAt: true,
  employee: { select: { firstName: true, lastName: true, rut: true } }, legalEntity: { select: { name: true } }, leaveType: { select: { name: true } },
  healthInstitution: { select: { name: true } }, laborRegime: { select: { name: true } }, _count: { select: { documents: { where: { status: 'ACTIVE' } } } },
} satisfies Prisma.MedicalLeaveSelect;
/** Campos auditables (valores previos y nuevos en cada modificación). */
const AUDITED = ['contractId', 'laborRegimeId', 'leaveNumber', 'leaveTypeCode', 'modality', 'issueDate', 'startDate', 'endDate', 'days', 'professionalName', 'professionalProfession', 'professionalIdentification',
  'professionalRegistry', 'healthInstitutionId', 'processingInstitutionType', 'processingInstitutionName', 'payerType', 'payerName', 'resolutionNumber', 'resolutionDate', 'resolutionNotes', 'observations', 'overlapResolution'] as const;
const plain = (v: unknown) => (v instanceof Date ? dayOfDate(v) : v ?? null);

/**
 * LM-1 — Licencias médicas: registro, consulta, edición y anulación lógica con auditoría
 * append-only; documentos de respaldo en almacenamiento privado con acceso auditado;
 * segregación opcional por empresa (UserLegalEntityScope). No toca el módulo de Ausencias.
 */
@Injectable()
export class MedicalLeavesService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Alcance por empresa ─────────────────────────────────────────────────
  /** Empresas permitidas (null = todas: administradores y usuarios sin restricción). */
  async scope(user: AuthenticatedUser): Promise<string[] | null> {
    if (!user || user.role === 'ADMIN') return null;
    const rows = await this.prisma.userLegalEntityScope.findMany({ where: { userId: user.userId }, select: { legalEntityId: true } });
    return rows.length ? rows.map((r) => r.legalEntityId) : null;
  }
  private async assertScope(user: AuthenticatedUser, legalEntityId: string) {
    const s = await this.scope(user);
    if (s && !s.includes(legalEntityId)) throw new ForbiddenException('No tiene acceso a las licencias de esta empresa');
  }

  private audit(db: Tx | PrismaService, leaveId: string | null, action: string, user: AuthenticatedUser | null, detail?: unknown, documentId?: string) {
    return db.medicalLeaveAudit.create({ data: { leaveId, action, documentId: documentId ?? null, performedBy: user?.email ?? null, detail: (detail ?? undefined) as Prisma.InputJsonValue | undefined } });
  }

  catalogs() {
    return this.prisma.medicalLeaveType.findMany({ where: { isActive: true }, orderBy: { code: 'asc' } });
  }

  // ── Consulta ────────────────────────────────────────────────────────────
  async list(q: ListMedicalLeavesQuery, user: AuthenticatedUser) {
    const scope = await this.scope(user);
    const page = q.page ?? 1, pageSize = q.pageSize ?? 20;
    const term = q.q?.trim();
    const where: Prisma.MedicalLeaveWhereInput = {
      ...(q.includeAnnulled === 'true' ? {} : { annulledAt: null }),
      ...(scope ? { legalEntityId: { in: scope } } : {}),
      ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}),
      ...(q.employeeId ? { employeeId: q.employeeId } : {}),
      ...(q.healthInstitutionId ? { healthInstitutionId: q.healthInstitutionId } : {}),
      ...(q.payerType ? { payerType: q.payerType } : {}),
      ...(q.processingInstitutionType ? { processingInstitutionType: q.processingInstitutionType } : {}),
      ...(q.adminStatus ? { adminStatus: q.adminStatus } : {}),
      ...(q.financialStatus ? { financialStatus: q.financialStatus } : {}),
      // Período: licencias cuyo reposo se superpone con el rango.
      ...(q.from ? { endDate: { gte: new Date(`${q.from}T00:00:00Z`) } } : {}),
      ...(q.to ? { startDate: { lte: new Date(`${q.to}T00:00:00Z`) } } : {}),
      ...(term ? { OR: [
        { leaveNumber: { contains: term, mode: 'insensitive' } },
        { employee: { rut: { contains: term.replace(/\./g, ''), mode: 'insensitive' } } },
        { employee: { firstName: { contains: term, mode: 'insensitive' } } },
        { employee: { lastName: { contains: term, mode: 'insensitive' } } },
        { payerName: { contains: term, mode: 'insensitive' } },
        { healthInstitution: { name: { contains: term, mode: 'insensitive' } } },
      ] } : {}),
    };
    const [total, items] = await Promise.all([
      this.prisma.medicalLeave.count({ where }),
      this.prisma.medicalLeave.findMany({ where, select: listSelect, orderBy: [{ [q.sort ?? 'startDate']: q.dir ?? 'desc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
    ]);
    return { total, page, pageSize, items };
  }

  async get(id: string, user: AuthenticatedUser) {
    const r = await this.prisma.medicalLeave.findUnique({
      where: { id },
      include: {
        employee: { select: { firstName: true, lastName: true, rut: true } }, legalEntity: { select: { name: true } }, contract: { select: { contractNumber: true, startDate: true, endDate: true } },
        laborRegime: { select: { code: true, name: true } }, leaveType: true, healthInstitution: { select: { name: true, type: true } },
        documents: { select: { id: true, documentType: true, originalName: true, mimeType: true, sizeBytes: true, status: true, replacedById: true, notes: true, uploadedBy: true, uploadedAt: true }, orderBy: { uploadedAt: 'asc' } },
      },
    });
    if (!r) throw new NotFoundException('Licencia médica no encontrada');
    await this.assertScope(user, r.legalEntityId);
    return r;
  }

  async history(employeeId: string, user: AuthenticatedUser) {
    const scope = await this.scope(user);
    return this.prisma.medicalLeave.findMany({ where: { employeeId, ...(scope ? { legalEntityId: { in: scope } } : {}) }, select: listSelect, orderBy: { startDate: 'desc' } });
  }

  auditTrail(id: string) {
    return this.prisma.medicalLeaveAudit.findMany({ where: { leaveId: id }, orderBy: { performedAt: 'asc' } });
  }

  // ── Registro y modificación ─────────────────────────────────────────────
  /** Contrato del colaborador con el empleador vigente al inicio del reposo (si no se indica). */
  private async contractAt(employeeId: string, legalEntityId: string, start: Date, contractId?: string) {
    const c = contractId
      ? await this.prisma.contract.findUnique({ where: { id: contractId }, select: { id: true, employeeId: true, legalEntityId: true, laborRegimeId: true, startDate: true, endDate: true } })
      : await this.prisma.contract.findFirst({ where: { employeeId, legalEntityId, startDate: { lte: start }, OR: [{ endDate: null }, { endDate: { gte: start } }] }, select: { id: true, employeeId: true, legalEntityId: true, laborRegimeId: true, startDate: true, endDate: true }, orderBy: { startDate: 'desc' } });
    if (contractId && (!c || c.employeeId !== employeeId || c.legalEntityId !== legalEntityId)) throw new BadRequestException('El contrato no corresponde al colaborador y empresa indicados');
    if (!c || c.startDate > start || (c.endDate && c.endDate < start)) throw new BadRequestException('El colaborador no tiene contrato vigente en la empresa al inicio del reposo');
    return c;
  }

  /** Superposición con otras licencias vigentes del colaborador (requiere resolución administrativa). */
  private async overlaps(employeeId: string, start: Date, end: Date, exceptId?: string) {
    return this.prisma.medicalLeave.findMany({
      where: { employeeId, annulledAt: null, id: exceptId ? { not: exceptId } : undefined, startDate: { lte: end }, endDate: { gte: start } },
      select: { id: true, leaveNumber: true, startDate: true, endDate: true },
    });
  }

  private async validate(d: { employeeId: string; legalEntityId: string; leaveTypeCode: string; issueDate: Date; startDate: Date; endDate: Date; healthInstitutionId?: string | null; overlapResolution?: string | null; contractId?: string | null }, exceptId?: string) {
    if (d.endDate < d.startDate) throw new BadRequestException('El término del reposo no puede ser anterior a su inicio');
    const type = await this.prisma.medicalLeaveType.findUnique({ where: { code: d.leaveTypeCode } });
    if (!type?.isActive) throw new BadRequestException('Tipo de licencia inexistente o inactivo');
    if (d.healthInstitutionId && !(await this.prisma.healthInstitution.findUnique({ where: { id: d.healthInstitutionId }, select: { id: true } }))) throw new BadRequestException('Institución de salud inexistente');
    const contract = await this.contractAt(d.employeeId, d.legalEntityId, d.startDate, d.contractId ?? undefined);
    const overlapping = await this.overlaps(d.employeeId, d.startDate, d.endDate, exceptId);
    if (overlapping.length && !d.overlapResolution?.trim()) {
      throw new ConflictException(`El reposo se superpone con la(s) licencia(s) ${overlapping.map((o) => `${o.leaveNumber} [${dayOfDate(o.startDate)} a ${dayOfDate(o.endDate)}]`).join(', ')}: registre la resolución administrativa de la superposición`);
    }
    return { contract, days: inclusiveDays(d.startDate, d.endDate) };
  }

  private fields(d: MedicalLeaveBody) {
    const t = (v: string | undefined) => (v === undefined ? undefined : v.trim() || null);
    return {
      leaveNumber: d.leaveNumber?.trim(), leaveTypeCode: d.leaveTypeCode, modality: d.modality, issueDate: d.issueDate, startDate: d.startDate, endDate: d.endDate,
      professionalName: t(d.professionalName), professionalProfession: t(d.professionalProfession), professionalIdentification: t(d.professionalIdentification), professionalRegistry: t(d.professionalRegistry),
      healthInstitutionId: d.healthInstitutionId === undefined ? undefined : d.healthInstitutionId || null, processingInstitutionType: d.processingInstitutionType, processingInstitutionName: t(d.processingInstitutionName),
      payerType: d.payerType, payerName: t(d.payerName), resolutionNumber: t(d.resolutionNumber), resolutionDate: d.resolutionDate, resolutionNotes: t(d.resolutionNotes), observations: t(d.observations), overlapResolution: t(d.overlapResolution),
    };
  }

  async create(dto: CreateMedicalLeaveDto, user: AuthenticatedUser) {
    await this.assertScope(user, dto.legalEntityId);
    const [emp, le] = await Promise.all([
      this.prisma.employee.findUnique({ where: { id: dto.employeeId }, select: { id: true } }),
      this.prisma.legalEntity.findUnique({ where: { id: dto.legalEntityId }, select: { id: true } }),
    ]);
    if (!emp) throw new BadRequestException('Colaborador inexistente');
    if (!le) throw new BadRequestException('Empresa inexistente');
    const { contract, days } = await this.validate({ ...dto, contractId: dto.contractId });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const r = await tx.medicalLeave.create({
          data: { ...this.fields(dto), legalEntityId: dto.legalEntityId, employeeId: dto.employeeId, contractId: contract?.id ?? null, laborRegimeId: contract?.laborRegimeId ?? null, leaveNumber: dto.leaveNumber.trim(), leaveTypeCode: dto.leaveTypeCode, modality: dto.modality,
            issueDate: dto.issueDate, startDate: dto.startDate, endDate: dto.endDate, days, createdBy: user?.email ?? null, updatedBy: user?.email ?? null },
        });
        await this.audit(tx, r.id, 'CREATE', user, { next: Object.fromEntries(AUDITED.map((k) => [k, plain(r[k])])) });
        return r;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException(`Ya existe una licencia vigente con el número ${dto.leaveNumber}`);
      throw err;
    }
  }

  async update(id: string, dto: UpdateMedicalLeaveDto, user: AuthenticatedUser) {
    const cur = await this.prisma.medicalLeave.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Licencia médica no encontrada');
    await this.assertScope(user, cur.legalEntityId);
    if (cur.annulledAt) throw new BadRequestException('Una licencia anulada no se modifica');
    const f = this.fields(dto);
    const next = { ...cur, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) } as typeof cur;
    const { contract, days } = await this.validate({ ...next, contractId: dto.contractId ?? (next.startDate.getTime() === cur.startDate.getTime() ? cur.contractId : undefined) }, id);
    const changes = Object.fromEntries(AUDITED.map((k) => [k, { prev: plain(cur[k]), next: plain(k === 'days' ? days : k === 'contractId' ? contract?.id ?? null : k === 'laborRegimeId' ? contract?.laborRegimeId ?? null : next[k]) }]).filter(([, v]) => JSON.stringify((v as { prev: unknown }).prev) !== JSON.stringify((v as { next: unknown }).next)));
    if (!Object.keys(changes).length) return cur;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const r = await tx.medicalLeave.update({ where: { id }, data: { ...f, contractId: contract?.id ?? null, laborRegimeId: contract?.laborRegimeId ?? null, days, updatedBy: user?.email ?? null } });
        await this.audit(tx, id, 'UPDATE', user, { reason: dto.reason, changes });
        return r;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException(`Ya existe una licencia vigente con el número ${dto.leaveNumber}`);
      throw err;
    }
  }

  /** Anulación lógica: conserva el registro, sus documentos y su auditoría. */
  async annul(id: string, reason: string, user: AuthenticatedUser) {
    const cur = await this.prisma.medicalLeave.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Licencia médica no encontrada');
    await this.assertScope(user, cur.legalEntityId);
    if (cur.annulledAt) throw new BadRequestException('La licencia ya está anulada');
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.medicalLeave.update({ where: { id }, data: { adminStatus: 'ANULADA', annulledAt: new Date(), annulledBy: user?.email ?? null, annulReason: reason.trim(), updatedBy: user?.email ?? null } });
      await this.audit(tx, id, 'ANNUL', user, { reason: reason.trim(), prevStatus: cur.adminStatus });
      return r;
    });
  }

  // ── Documentos ──────────────────────────────────────────────────────────
  async upload(id: string, file: Upload | undefined, documentType: string, notes: string | undefined, user: AuthenticatedUser, replaces?: string) {
    const leave = await this.prisma.medicalLeave.findUnique({ where: { id }, select: { id: true, legalEntityId: true, annulledAt: true } });
    if (!leave) throw new NotFoundException('Licencia médica no encontrada');
    await this.assertScope(user, leave.legalEntityId);
    if (leave.annulledAt) throw new BadRequestException('No se incorporan documentos a una licencia anulada (sus documentos se conservan)');
    const old = replaces ? await this.prisma.medicalLeaveDocument.findUnique({ where: { id: replaces } }) : null;
    if (replaces && (!old || old.leaveId !== id || old.status !== 'ACTIVE')) throw new BadRequestException('El documento a reemplazar no está vigente en esta licencia');
    const { mime, sha256 } = validateFile(file);
    if (await this.prisma.medicalLeaveDocument.findFirst({ where: { leaveId: id, sha256, status: 'ACTIVE' }, select: { id: true } })) throw new ConflictException('El mismo archivo ya está incorporado a la licencia');
    const storageKey = saveFile('medical-leaves', file!.buffer);
    return this.prisma.$transaction(async (tx) => {
      const doc = await tx.medicalLeaveDocument.create({
        data: { leaveId: id, documentType: old?.documentType ?? documentType, originalName: file!.originalname.slice(0, 255), mimeType: mime, sizeBytes: file!.size, sha256, storageKey, notes: notes?.trim() || null, uploadedBy: user?.email ?? null },
        select: { id: true, documentType: true, originalName: true, mimeType: true, sizeBytes: true, status: true, uploadedAt: true },
      });
      if (old) await tx.medicalLeaveDocument.update({ where: { id: old.id }, data: { status: 'REPLACED', replacedById: doc.id } });
      await this.audit(tx, id, old ? 'DOC_REPLACE' : 'DOC_UPLOAD', user, { documentType: doc.documentType, sizeBytes: doc.sizeBytes, sha256, ...(old ? { replaced: old.id } : {}) }, doc.id);
      return doc;
    });
  }

  /** Visualización o descarga autorizada; cada acceso queda auditado. */
  async open(documentId: string, user: AuthenticatedUser, mode: 'VIEW' | 'DOWNLOAD') {
    const doc = await this.prisma.medicalLeaveDocument.findUnique({ where: { id: documentId }, include: { leave: { select: { id: true, legalEntityId: true } } } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.assertScope(user, doc.leave.legalEntityId);
    const stream = openFile(doc.storageKey);
    await this.audit(this.prisma, doc.leaveId, mode === 'VIEW' ? 'DOC_VIEW' : 'DOC_DOWNLOAD', user, { documentType: doc.documentType }, doc.id);
    return { stream, doc };
  }
}
