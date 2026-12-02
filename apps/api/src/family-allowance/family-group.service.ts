import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { checkRut } from '../common/validators/rut.util.js';
import { openFile, saveFile, validateFile } from '../medical-leaves/private-storage.js';
import { causanteError, type CausanteRule } from './rules.js';
import type { ConditionDto, DocumentDto, ExtinguishDto, FamilyMemberDto, RecognitionDto, UpdateFamilyMemberDto, UpdateRecognitionDto } from './dto.js';
import { todayCivil } from '../common/time/time.js';

const day = (s?: string | null) => (s ? new Date(`${s}T00:00:00.000Z`) : null);
const dk = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
type Tx = Prisma.TransactionClient;
/** Usuario que opera (rol y permisos para antecedentes sensibles). */
export interface Actor { email: string; role?: string | null; permissions?: string[] }
export const SENSITIVE_PERMISSION = 'family_allowance.sensitive';
export const canSeeSensitive = (u: Actor) => u.role === 'ADMIN' || (u.permissions ?? []).includes(SENSITIVE_PERMISSION);

/**
 * Gestión de Personas → Grupo Familiar (ASF-02): registro familiar (gp_grupo_familiar),
 * reconocimiento legal de cargas (gp_carga_reconocimiento), condiciones y acreditaciones
 * (gp_carga_condicion) y documentos de respaldo (gp_carga_documento). Historial append-only;
 * los antecedentes sensibles (invalidez y documentos marcados) se muestran solo con permiso y
 * cada consulta queda registrada.
 */
@Injectable()
export class FamilyGroupService {
  constructor(private prisma: PrismaService) {}

  private log(tx: Tx | PrismaService, memberId: string, entity: string, entityId: string | null, action: string, user: string, before?: unknown, after?: unknown, reason?: string | null) {
    return tx.familyMemberChange.create({ data: { familyMemberId: memberId, entity, entityId, action, before: (before ?? undefined) as Prisma.InputJsonValue | undefined, after: (after ?? undefined) as Prisma.InputJsonValue | undefined, reason: reason ?? null, changedBy: user } });
  }

  async catalogs(on?: string) {
    const at = day(on ?? todayCivil())!;
    const rows = await this.prisma.familyAllowanceCatalog.findMany({ where: { validFrom: { lte: at }, OR: [{ validTo: null }, { validTo: { gte: at } }] }, orderBy: [{ catalogType: 'asc' }, { code: 'asc' }, { version: 'desc' }] });
    const latest = new Map<string, (typeof rows)[number]>();
    for (const r of rows) if (!latest.has(`${r.catalogType}|${r.code}`)) latest.set(`${r.catalogType}|${r.code}`, r);
    const out: Record<string, Array<{ code: string; name: string; siagfCode: string | null; validated: boolean; version: number; attributes: unknown; legalBasis: string | null }>> = {};
    for (const r of latest.values()) (out[r.catalogType] ??= []).push({ code: r.code, name: r.name, siagfCode: r.siagfCode, validated: r.validated, version: r.version, attributes: r.attributes, legalBasis: r.legalBasis });
    return out;
  }

  private async assertCatalog(type: string, code: string, on: Date) {
    const c = await this.prisma.familyAllowanceCatalog.findFirst({ where: { catalogType: type, code, validFrom: { lte: on }, OR: [{ validTo: null }, { validTo: { gte: on } }] } });
    if (!c) throw new BadRequestException(`Código ${code} no existe en el catálogo ${type} vigente`);
  }

  async searchEmployees(q: string) {
    const term = (q ?? '').trim();
    if (term.length < 2) return [];
    const rut = checkRut(term);
    const emps = await this.prisma.employee.findMany({
      where: rut.valid ? { rut: rut.normalized } : { OR: [{ rut: { contains: term.replace(/\./g, ''), mode: 'insensitive' } }, { firstName: { contains: term, mode: 'insensitive' } }, { lastName: { contains: term, mode: 'insensitive' } }, { secondLastName: { contains: term, mode: 'insensitive' } }] },
      select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true, status: true },
      take: 30, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });
    const counts = await this.prisma.familyMember.groupBy({ by: ['employeeId'], where: { employeeId: { in: emps.map((e) => e.id) } }, _count: { _all: true } });
    const byId = new Map(counts.map((c) => [c.employeeId, c._count._all]));
    return emps.map((e) => ({ ...e, name: [e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' '), members: byId.get(e.id) ?? 0 }));
  }

  /** Grupo familiar completo con reconocimientos, condiciones y documentos (sensibles enmascarados sin permiso). */
  async list(employeeId: string, actor: Actor) {
    const sensitive = canSeeSensitive(actor);
    const members = await this.prisma.familyMember.findMany({
      where: { employeeId }, orderBy: [{ registryStatus: 'desc' }, { birthDate: 'asc' }],
      include: { recognitions: { orderBy: { rightFrom: 'desc' }, include: { ccaf: { select: { code: true, legalName: true } } } }, conditions: { where: { status: 'VIGENTE' }, orderBy: { validFrom: 'desc' } }, documents: { orderBy: { uploadedAt: 'desc' } } },
    });
    const tramo = await this.prisma.familyChargeCondition.findMany({ where: { employeeId, kind: 'TRAMO', status: 'VIGENTE' }, orderBy: { validFrom: 'desc' } });
    const shown = members.map((m) => ({
      ...m,
      conditions: m.conditions.map((c) => (c.sensitive && !sensitive ? { ...c, notes: null, source: null, documentId: null, masked: true } : c)),
      documents: m.documents.map((d) => (d.sensitive && !sensitive ? { ...d, originalName: 'Documento reservado', storageKey: '', masked: true } : { ...d, storageKey: '' })),
    }));
    if (sensitive) {
      const touched = members.filter((m) => m.conditions.some((c) => c.sensitive) || m.documents.some((d) => d.sensitive));
      for (const m of touched) await this.log(this.prisma, m.id, 'INTEGRANTE', m.id, 'CONSULTA_SENSIBLE', actor.email, null, null, 'Consulta de antecedentes sensibles');
    }
    return { members: shown, tramo, canSeeSensitive: sensitive };
  }

  history(id: string) {
    return this.prisma.familyMemberChange.findMany({ where: { familyMemberId: id }, orderBy: { changedAt: 'asc' } });
  }

  private normRun(run?: string | null) {
    if (!run?.trim()) return null;
    const c = checkRut(run);
    if (!c.valid) throw new BadRequestException(c.reason === 'DV' ? `RUN ${run}: dígito verificador inválido (corresponde ${c.expectedDv})` : `RUN ${run}: formato inválido`);
    return c.normalized;
  }

  async create(employeeId: string, dto: FamilyMemberDto, user: string) {
    const emp = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, rut: true } });
    if (!emp) throw new NotFoundException('Colaborador no encontrado');
    const run = this.normRun(dto.run);
    if (run && run === emp.rut) throw new BadRequestException('El RUN del integrante es el del propio colaborador');
    await this.assertCatalog('PARENTESCO', dto.relationshipCode, day(dto.bondFrom)!);
    const data = {
      employeeId, run, firstNames: dto.firstNames.trim(), paternalLastName: dto.paternalLastName.trim(), maternalLastName: dto.maternalLastName?.trim() || null,
      birthDate: day(dto.birthDate), sex: dto.sex || null, relationshipCode: dto.relationshipCode, bondFrom: day(dto.bondFrom)!, bondTo: day(dto.bondTo),
      observations: dto.observations ?? null, createdBy: user, updatedBy: user,
    };
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (run && (await tx.familyMember.findFirst({ where: { employeeId, run } }))) throw new ConflictException(`El RUN ${run} ya está registrado en el grupo familiar del colaborador`);
        const m = await tx.familyMember.create({ data });
        await this.log(tx, m.id, 'INTEGRANTE', m.id, 'ALTA', user, null, snapshot(m));
        return m;
      });
    } catch (e) { if (e instanceof ConflictException || e instanceof BadRequestException) throw e; rethrowAsHttpError(e); }
  }

  async update(id: string, dto: UpdateFamilyMemberDto, user: string) {
    const m = await this.prisma.familyMember.findUnique({ where: { id } });
    if (!m) throw new NotFoundException('Integrante no encontrado');
    if (m.registryStatus === 'EXTINGUIDO') throw new ConflictException('Un integrante extinguido no se modifica (se conserva su historial)');
    if (!dto.reason?.trim()) throw new BadRequestException('Indique el motivo de la modificación');
    if (dto.relationshipCode) await this.assertCatalog('PARENTESCO', dto.relationshipCode, m.bondFrom);
    const { reason, ...rest } = dto;
    const next = {
      run: rest.run !== undefined ? this.normRun(rest.run) : m.run, firstNames: rest.firstNames ?? m.firstNames, paternalLastName: rest.paternalLastName ?? m.paternalLastName,
      maternalLastName: rest.maternalLastName ?? m.maternalLastName, birthDate: rest.birthDate !== undefined ? day(rest.birthDate) : m.birthDate, sex: rest.sex ?? m.sex,
      relationshipCode: rest.relationshipCode ?? m.relationshipCode, bondFrom: rest.bondFrom ? day(rest.bondFrom)! : m.bondFrom, observations: rest.observations ?? m.observations,
    };
    try {
      return await this.prisma.$transaction(async (tx) => {
        const u = await tx.familyMember.update({ where: { id }, data: { ...next, updatedBy: user } });
        await this.log(tx, id, 'INTEGRANTE', id, 'MODIFICACION', user, snapshot(m), snapshot(u), reason.trim());
        return u;
      });
    } catch (e) { rethrowAsHttpError(e); }
  }

  /** Extinción del vínculo: cierra el registro y los reconocimientos que sigan vigentes después de la fecha. */
  async extinguish(id: string, dto: ExtinguishDto, user: string) {
    const m = await this.prisma.familyMember.findUnique({ where: { id }, include: { recognitions: true } });
    if (!m) throw new NotFoundException('Integrante no encontrado');
    if (m.registryStatus === 'EXTINGUIDO') throw new ConflictException('El integrante ya está extinguido');
    const date = day(dto.date)!;
    if (date < m.bondFrom) throw new BadRequestException('La extinción no puede ser anterior al inicio del vínculo');
    return this.prisma.$transaction(async (tx) => {
      for (const r of m.recognitions.filter((x) => ['VIGENTE', 'EN_TRAMITE', 'SUSPENDIDA'].includes(x.status) && (!x.rightTo || x.rightTo > date))) {
        const u = await tx.familyChargeRecognition.update({ where: { id: r.id }, data: { status: 'EXTINGUIDA', rightTo: date < r.rightFrom ? r.rightFrom : date, updatedBy: user } });
        await this.log(tx, id, 'RECONOCIMIENTO', r.id, 'EXTINCION', user, snapshot(r), snapshot(u), dto.reason);
      }
      const u = await tx.familyMember.update({ where: { id }, data: { registryStatus: 'EXTINGUIDO', bondTo: date, extinctionReason: dto.reason, updatedBy: user } });
      await this.log(tx, id, 'INTEGRANTE', id, 'EXTINCION', user, snapshot(m), snapshot(u), dto.reason);
      return u;
    });
  }

  // ---------------------------------------------------------------- reconocimiento legal
  async addRecognition(memberId: string, dto: RecognitionDto, user: string) {
    const m = await this.prisma.familyMember.findUnique({ where: { id: memberId } });
    if (!m) throw new NotFoundException('Integrante no encontrado');
    if (m.registryStatus === 'EXTINGUIDO') throw new ConflictException('El integrante está extinguido');
    const from = day(dto.rightFrom)!;
    // Condición legal de causante (código SIAGF) ≠ parentesco: se valida la relación, la valorización y la edad.
    const rule = await this.prisma.familyAllowanceCatalog.findFirst({ where: { catalogType: 'TIPO_CAUSANTE', code: dto.causanteTypeCode }, orderBy: { version: 'desc' } });
    const err = causanteError({ relationshipCode: m.relationshipCode, causanteTypeCode: dto.causanteTypeCode, valuationType: dto.valuationType ?? 'SIMPLE', benefitType: dto.benefitType ?? 'ASIGNACION_FAMILIAR', rightFrom: dto.rightFrom, birthDate: dk(m.birthDate) },
      rule ? { code: rule.code, name: rule.name, validFrom: dk(rule.validFrom)!, validTo: dk(rule.validTo), attributes: rule.attributes as CausanteRule['attributes'] } : null);
    if (err) throw new BadRequestException(err);
    await this.assertCatalog('TIPO_BENEFICIO', dto.benefitType ?? 'ASIGNACION_FAMILIAR', from);
    await this.assertCatalog('TIPO_VALORIZACION', dto.valuationType ?? 'SIMPLE', from);
    if (dto.administeringEntityType === 'CCAF' && !dto.ccafId) throw new BadRequestException('Indique la Caja de Compensación administradora');
    if (dto.paymentAuthorized && !dto.paymentFrom) throw new BadRequestException('Un pago autorizado requiere la fecha de inicio del pago');
    if (dto.paymentAuthorized && (dto.status ?? 'EN_TRAMITE') !== 'VIGENTE') throw new BadRequestException('Solo un reconocimiento VIGENTE puede tener pago autorizado');
    if (dto.documentId) await this.assertDocument(dto.documentId, m.employeeId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const r = await tx.familyChargeRecognition.create({ data: {
          familyMemberId: memberId, administeringEntityType: dto.administeringEntityType, ccafId: dto.ccafId ?? null, administeringEntityName: dto.administeringEntityName ?? null,
          causanteTypeCode: dto.causanteTypeCode, benefitType: dto.benefitType ?? 'ASIGNACION_FAMILIAR', valuationType: dto.valuationType ?? 'SIMPLE',
          resolutionFolio: dto.resolutionFolio ?? null, resolutionDate: day(dto.resolutionDate), rightFrom: from, rightTo: day(dto.rightTo), status: dto.status ?? 'EN_TRAMITE',
          paymentAuthorized: dto.paymentAuthorized ?? false, paymentFrom: day(dto.paymentFrom), documentId: dto.documentId ?? null, notes: dto.notes ?? null, createdBy: user, updatedBy: user,
        } });
        await this.log(tx, memberId, 'RECONOCIMIENTO', r.id, 'ALTA', user, null, snapshot(r));
        return r;
      });
    } catch (e) {
      if ((e as Error).message?.includes('no_overlap')) throw new ConflictException('El causante ya tiene un reconocimiento del mismo beneficio que se traslapa con esas fechas');
      rethrowAsHttpError(e);
    }
  }

  async updateRecognition(id: string, dto: UpdateRecognitionDto, user: string) {
    const r = await this.prisma.familyChargeRecognition.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Reconocimiento no encontrado');
    if (r.status === 'EXTINGUIDA' || r.status === 'RECHAZADA') throw new ConflictException('Un reconocimiento extinguido o rechazado no se modifica: registre uno nuevo');
    const { reason, ...c } = dto;
    const status = c.status ?? r.status, paymentAuthorized = c.paymentAuthorized ?? r.paymentAuthorized, paymentFrom = c.paymentFrom !== undefined ? day(c.paymentFrom) : r.paymentFrom;
    if (paymentAuthorized && status !== 'VIGENTE') throw new BadRequestException('Solo un reconocimiento VIGENTE puede tener pago autorizado');
    if (paymentAuthorized && !paymentFrom) throw new BadRequestException('Un pago autorizado requiere la fecha de inicio del pago');
    if (c.valuationType) await this.assertCatalog('TIPO_VALORIZACION', c.valuationType, r.rightFrom);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const u = await tx.familyChargeRecognition.update({ where: { id }, data: {
          status, paymentAuthorized, paymentFrom, rightTo: c.rightTo !== undefined ? day(c.rightTo) : r.rightTo, resolutionFolio: c.resolutionFolio ?? r.resolutionFolio,
          resolutionDate: c.resolutionDate !== undefined ? day(c.resolutionDate) : r.resolutionDate, valuationType: c.valuationType ?? r.valuationType,
          documentId: c.documentId ?? r.documentId, notes: c.notes ?? r.notes, updatedBy: user,
        } });
        await this.log(tx, r.familyMemberId, 'RECONOCIMIENTO', id, 'MODIFICACION', user, snapshot(r), snapshot(u), reason);
        return u;
      });
    } catch (e) { rethrowAsHttpError(e); }
  }

  // ---------------------------------------------------------------- condiciones
  async addCondition(employeeId: string, dto: ConditionDto, user: string) {
    if (dto.kind !== 'TRAMO' && !dto.familyMemberId) throw new BadRequestException('La acreditación corresponde a un integrante');
    if (dto.kind === 'TRAMO' && !dto.tramo) throw new BadRequestException('Indique el tramo (A, B, C o D)');
    if (dto.familyMemberId) {
      const m = await this.prisma.familyMember.findUnique({ where: { id: dto.familyMemberId } });
      if (!m || m.employeeId !== employeeId) throw new BadRequestException('El integrante no pertenece al colaborador');
    }
    if (dto.documentId) await this.assertDocument(dto.documentId, employeeId);
    const sensitive = dto.kind === 'INVALIDEZ';
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.familyChargeCondition.create({ data: {
        employeeId, familyMemberId: dto.familyMemberId ?? null, kind: dto.kind, validFrom: day(dto.validFrom)!, validTo: day(dto.validTo), tramo: dto.kind === 'TRAMO' ? dto.tramo! : null,
        averageIncome: dto.averageIncome !== undefined ? new Prisma.Decimal(Math.round(dto.averageIncome)) : null, source: dto.source ?? null, documentId: dto.documentId ?? null,
        sensitive, notes: dto.notes ?? null, createdBy: user,
      } });
      if (c.familyMemberId) await this.log(tx, c.familyMemberId, 'CONDICION', c.id, 'ALTA', user, null, sensitive ? { kind: c.kind, validFrom: dk(c.validFrom), validTo: dk(c.validTo), reservado: true } : snapshot(c));
      return c;
    });
  }

  async annulCondition(id: string, reason: string, user: string) {
    const c = await this.prisma.familyChargeCondition.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Condición no encontrada');
    if (c.status === 'ANULADA') throw new ConflictException('La condición ya está anulada');
    return this.prisma.$transaction(async (tx) => {
      const u = await tx.familyChargeCondition.update({ where: { id }, data: { status: 'ANULADA', notes: `${c.notes ? `${c.notes}\n` : ''}Anulada: ${reason}` } });
      if (c.familyMemberId) await this.log(tx, c.familyMemberId, 'CONDICION', id, 'ANULACION', user, { kind: c.kind }, { status: 'ANULADA' }, reason);
      return u;
    });
  }

  // ---------------------------------------------------------------- documentos
  private async assertDocument(id: string, employeeId: string) {
    const d = await this.prisma.familyDocument.findUnique({ where: { id } });
    if (!d || d.employeeId !== employeeId) throw new BadRequestException('Documento de respaldo inexistente o de otro colaborador');
  }

  async uploadDocument(employeeId: string, file: { originalname: string; size: number; buffer: Buffer } | undefined, dto: DocumentDto, user: string) {
    const { mime, sha256 } = validateFile(file);
    const key = saveFile('grupo-familiar', file!.buffer);
    const sensitive = dto.documentType === 'CERTIFICADO_INVALIDEZ';
    return this.prisma.$transaction(async (tx) => {
      const d = await tx.familyDocument.create({ data: { employeeId, familyMemberId: dto.familyMemberId ?? null, documentType: dto.documentType, originalName: file!.originalname.slice(0, 255), mimeType: mime, sizeBytes: file!.size, sha256, storageKey: key, sensitive, uploadedBy: user } });
      if (d.familyMemberId) await this.log(tx, d.familyMemberId, 'DOCUMENTO', d.id, 'ALTA', user, null, { documentType: d.documentType, sha256, reservado: sensitive });
      return { ...d, storageKey: '' };
    });
  }

  async openDocument(id: string, actor: Actor) {
    const d = await this.prisma.familyDocument.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Documento no encontrado');
    if (d.sensitive && !canSeeSensitive(actor)) throw new ForbiddenException('Documento reservado: requiere el permiso family_allowance.sensitive');
    if (d.familyMemberId) await this.log(this.prisma, d.familyMemberId, 'DOCUMENTO', d.id, 'CONSULTA', actor.email, null, null, d.sensitive ? 'Consulta de documento sensible' : null);
    return { stream: openFile(d.storageKey), doc: d };
  }
}

function snapshot(m: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) if (!['createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'id', 'employeeId', 'familyMemberId'].includes(k)) out[k] = v instanceof Date ? dk(v) : v instanceof Prisma.Decimal ? v.toString() : v;
  return out as never;
}
