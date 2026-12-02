import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { CompanyLogoService } from '../legal-entities/company-logo.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { readStoredFile, saveFile, sha256Of, validateFile } from '../medical-leaves/private-storage.js';
import { buildPdf, htmlToText } from '../common/pdf/simple-pdf.js';
import { GeneratedDocumentsService } from '../contract-documents/generated-documents.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { documentNumber, effectiveStatus, safeFileName } from './rules.js';
import type { CategoryDto, GenerateFromTemplateDto, HistoryQuery, ListDocumentsQuery, UpdateDocumentDto, UploadDocumentDto } from './dto.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
export type Upload = { originalname: string; size: number; buffer: Buffer; mimetype: string };

/** Datos para crear un documento con su primera versión (uso interno: carga, plantillas, fuentes, firma). */
/** DOC-01: objeto documental. COLABORADOR usa el expediente; los demás son documentos institucionales de una empresa. */
export type SubjectType = 'COLABORADOR' | 'POSICION' | 'CARGO' | 'EMPRESA' | 'UNIDAD' | 'OTRO';
export interface SubjectRef { type: SubjectType; legalEntityId?: string | null; employeeId?: string | null; positionId?: string | null; cargoId?: string | null; departmentId?: string | null; otherTable?: string | null; otherId?: string | null; label?: string | null }
export interface NewDocument {
  /** Documento de colaborador (expediente). Para documentos institucionales usar `subject`. */
  employeeId?: string | null;
  subject?: SubjectRef;
  legalEntityId: string;
  laborRegimeId?: string | null;
  categoryId: string;
  title: string;
  description?: string | null;
  sourceType: string;
  sourceId?: string | null;
  contractId?: string | null;
  payrollResultId?: string | null;
  periodKey?: string | null;
  processType?: string | null;
  correctionNumber?: number | null;
  templateVersionId?: string | null;
  status?: string;
  isOfficial: boolean;
  isSimulation?: boolean;
  simulationOfId?: string | null;
  validFrom?: string | Date | null;
  validTo?: string | Date | null;
  responsibleEmail?: string | null;
}
/** Identificación documental que se estampa en los PDF generados por GPR (se conoce al asignar número/versión). */
export interface DocumentIdent { number: string; versionNumber: number; isSimulation: boolean }
/**
 * Contenido de una versión: un archivo ya existente (buffer) o un PDF que GPR genera y que debe llevar
 * la identificación documental (render, invocado con el número y la versión ya asignados).
 */
/**
 * Naturaleza de una versión. Un comprobante de firma simulada es la versión que una solicitud SIMULADA
 * registró como resultado (signedVersionId; solo ocurrió antes de separar los artefactos de firma). No se
 * distingue por el origen: en una copia de simulación todas las versiones tienen origen SIMULACION,
 * incluida la v1, que es la copia del documento.
 */
export function versionNature(v: { origin: string; signedRequests?: Array<{ number: string; isSimulation: boolean }> }) {
  const sim = v.signedRequests?.find((r) => r.isSimulation);
  if (sim) return { isDocumentVersion: false, nature: 'COMPROBANTE_FIRMA_SIMULADA', notice: `Comprobante de firma SIMULADA (${sim.number}): no es el contrato ni un documento firmado; sin validez jurídica` };
  if (v.origin === 'FIRMADO_PROVEEDOR') return { isDocumentVersion: true, nature: 'DOCUMENTO_FIRMADO', notice: null };
  return { isDocumentVersion: true, nature: 'DOCUMENTO', notice: null };
}

/** Filtro Prisma: versiones que NO son comprobantes de una firma simulada. */
export const DOCUMENTAL_VERSION = { signedRequests: { none: { isSimulation: true } } } as const;

export interface NewVersion { buffer?: Buffer; render?: (ident: DocumentIdent) => Buffer; mimeType: string; originalName: string; origin: string; changeReason?: string | null }

/** Encabezado de identificación de los PDF definitivos generados por GPR. */
export function identHeader(ident: DocumentIdent, sourceRef?: string | null): string {
  return `${ident.isSimulation ? 'SIMULACION · ' : ''}Documento ${ident.number} · version ${ident.versionNumber}${sourceRef ? ` · origen ${sourceRef}` : ''} · verificable en GPR (SHA-256 registrado de esta version)`;
}

const day = (v: string | Date | null | undefined) => (v ? new Date(typeof v === 'string' ? `${v.slice(0, 10)}T00:00:00Z` : v) : null);
const today = () => dayOfDate(new Date());

/**
 * GPR-GD — Gestión Documental: Expediente Digital del Colaborador. Reutiliza el almacenamiento
 * privado de GPR (fuera de directorios públicos), el motor de plantillas de contratos, RBAC
 * (@Permissions) y el alcance por empresa (UserLegalEntityScope). Es independiente de GPR-FE.
 */
@Injectable()
export class DocumentManagementService {
  constructor(private readonly prisma: PrismaService, private readonly contractDocuments: GeneratedDocumentsService, @Optional() private readonly logos?: CompanyLogoService) {}

  // ── Alcance por empresa ───────────────────────────────────────────────────────────────────
  /** Empresas permitidas (null = todas: administradores y usuarios sin restricción). */
  async scope(user: AuthenticatedUser | null): Promise<string[] | null> {
    if (!user || user.role === 'ADMIN') return null;
    const rows = await this.prisma.userLegalEntityScope.findMany({ where: { userId: user.userId }, select: { legalEntityId: true } });
    return rows.length ? rows.map((r) => r.legalEntityId) : null;
  }
  async assertScope(user: AuthenticatedUser | null, legalEntityId: string) {
    const s = await this.scope(user);
    if (s && !s.includes(legalEntityId)) throw new ForbiddenException('No tiene acceso a los documentos de esta empresa');
  }

  // ── Trazabilidad ──────────────────────────────────────────────────────────────────────────
  audit(db: Db, data: { documentId?: string | null; versionId?: string | null; employeeId?: string | null; legalEntityId?: string | null; action: string; user?: AuthenticatedUser | null; by?: string | null; detail?: unknown }) {
    return db.employeeDocumentAudit.create({
      data: {
        documentId: data.documentId ?? null, versionId: data.versionId ?? null, employeeId: data.employeeId ?? null, legalEntityId: data.legalEntityId ?? null,
        action: data.action, performedBy: data.by ?? data.user?.email ?? null, detail: (data.detail ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  }

  /** Motivo y usuario de la modificación: el trigger gd_documento_control los exige y los registra. */
  async withReason(tx: Tx, reason: string, by: string | null | undefined) {
    await tx.$executeRaw`select set_config('gpr.gd_motivo', ${reason}, true), set_config('gpr.gd_usuario', ${by ?? ''}, true)`;
  }

  // ── Expediente ────────────────────────────────────────────────────────────────────────────
  async ensureFile(db: Db, employeeId: string, by?: string | null) {
    const found = await db.employeeDocumentFile.findUnique({ where: { employeeId } });
    if (found) return found;
    return db.employeeDocumentFile.create({ data: { employeeId, createdBy: by ?? null } });
  }

  async employeeFile(employeeId: string, user: AuthenticatedUser | null, includeSimulations = false) {
    const employee = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true } });
    if (!employee) throw new NotFoundException('Colaborador no encontrado');
    const scope = await this.scope(user);
    const file = await this.prisma.employeeDocumentFile.findUnique({ where: { employeeId } });
    const documents = await this.prisma.employeeDocument.findMany({
      where: { employeeId, ...(scope ? { legalEntityId: { in: scope } } : {}), ...(includeSimulations ? {} : { isSimulation: false }) },
      include: this.docInclude(),
      orderBy: [{ category: { name: 'asc' } }, { createdAt: 'desc' }],
    });
    const consents = await this.prisma.electronicDocumentConsent.findMany({ where: { employeeId, ...(scope ? { legalEntityId: { in: scope } } : {}) }, orderBy: { grantedAt: 'desc' }, include: { legalEntity: { select: { name: true } } } });
    await this.audit(this.prisma, { employeeId, action: 'CONSULTA_EXPEDIENTE', user, detail: { documentos: documents.length } });
    return { employee, fileId: file?.id ?? null, createdAt: file?.createdAt ?? null, documents: documents.map((d) => this.present(d)), consents };
  }

  // ── Categorías ────────────────────────────────────────────────────────────────────────────
  categories(includeInactive = false) {
    return this.prisma.documentCategory.findMany({
      where: includeInactive ? {} : { active: true },
      include: { legalEntity: { select: { code: true, name: true } }, laborRegime: { select: { code: true, name: true } } },
      orderBy: [{ documentKind: 'asc' }, { code: 'asc' }],
    });
  }

  async createCategory(dto: CategoryDto, user: AuthenticatedUser) {
    if (dto.legalEntityId) await this.assertScope(user, dto.legalEntityId);
    try {
      return await this.prisma.documentCategory.create({ data: { ...dto, code: dto.code.toUpperCase(), documentKind: dto.documentKind.toUpperCase(), createdBy: user.email, updatedBy: user.email } });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Ya existe una categoría con ese código para la misma empresa y régimen');
      throw e;
    }
  }

  async updateCategory(id: string, dto: Partial<CategoryDto>, user: AuthenticatedUser) {
    const cat = await this.prisma.documentCategory.findUnique({ where: { id } });
    if (!cat) throw new NotFoundException('Categoría no encontrada');
    if (cat.legalEntityId) await this.assertScope(user, cat.legalEntityId);
    if ((dto.code && dto.code.toUpperCase() !== cat.code) || (dto.documentKind && dto.documentKind.toUpperCase() !== cat.documentKind)) {
      const used = await this.prisma.employeeDocument.count({ where: { categoryId: id } });
      if (used) throw new ConflictException('La categoría ya tiene documentos: su código y clase no se modifican (cree una nueva y desactive esta)');
    }
    const { legalEntityId: _le, laborRegimeId: _lr, ...rest } = dto;
    return this.prisma.documentCategory.update({ where: { id }, data: { ...rest, ...(dto.code ? { code: dto.code.toUpperCase() } : {}), ...(dto.documentKind ? { documentKind: dto.documentKind.toUpperCase() } : {}), updatedBy: user.email } });
  }

  // ── Documentos: creación y versiones ──────────────────────────────────────────────────────
  private async nextNumber(tx: Tx, prefix: 'GD' | 'GDS') {
    await tx.$executeRaw`select pg_advisory_xact_lock(hashtext('gd_documento_numero'))`;
    const year = new Date().getUTCFullYear();
    const base = `${prefix}-${year}-`;
    const last = await tx.employeeDocument.findFirst({ where: { number: { startsWith: base } }, orderBy: { number: 'desc' }, select: { number: true } });
    return documentNumber(prefix, year, (last ? Number(last.number.slice(base.length)) || 0 : 0) + 1);
  }

  /** Crea el documento con su versión 1 (archivo en almacenamiento privado + SHA-256). */
  /**
   * DOC-01: objeto documental (idempotente). La base valida que el objeto exista (llave foránea por tipo) y que
   * pertenezca a la empresa indicada; aquí se valida además el alcance de quien opera.
   */
  async ensureSubject(db: Db, ref: SubjectRef, by?: string | null) {
    const key = ref.type === 'COLABORADOR' ? { subjectType: ref.type, employeeId: ref.employeeId ?? undefined }
      : { subjectType: ref.type, legalEntityId: ref.legalEntityId ?? undefined, positionId: ref.positionId ?? null, cargoId: ref.cargoId ?? null, departmentId: ref.departmentId ?? null, otherTable: ref.otherTable ?? null, otherId: ref.otherId ?? null };
    if (ref.type === 'COLABORADOR' ? !ref.employeeId : !ref.legalEntityId) throw new BadRequestException('Objeto documental incompleto');
    const found = await db.documentSubject.findFirst({ where: key });
    if (found) return found;
    const id = `gdo_${createHash('md5').update([ref.type, ref.legalEntityId ?? '', ref.employeeId ?? ref.positionId ?? ref.cargoId ?? ref.departmentId ?? `${ref.otherTable}:${ref.otherId}`].join('|')).digest('hex')}`;
    return db.documentSubject.create({ data: { id, subjectType: ref.type, legalEntityId: ref.type === 'COLABORADOR' ? null : ref.legalEntityId!, employeeId: ref.employeeId ?? null, positionId: ref.positionId ?? null, cargoId: ref.cargoId ?? null, departmentId: ref.departmentId ?? null, otherTable: ref.otherTable ?? null, otherId: ref.otherId ?? null, label: ref.label?.slice(0, 250) ?? null, createdBy: by ?? null } });
  }

  async subjectRef(subjectId: string): Promise<SubjectRef> {
    const o = await this.prisma.documentSubject.findUniqueOrThrow({ where: { id: subjectId } });
    return { type: o.subjectType as SubjectType, legalEntityId: o.legalEntityId, employeeId: o.employeeId, positionId: o.positionId, cargoId: o.cargoId, departmentId: o.departmentId, otherTable: o.otherTable, otherId: o.otherId, label: o.label };
  }

  async createWithVersion(tx: Tx, data: NewDocument, version: NewVersion, by: string | null) {
    const subject = await this.ensureSubject(tx, data.subject ?? { type: 'COLABORADOR', employeeId: data.employeeId }, by);
    const file = subject.subjectType === 'COLABORADOR' ? await this.ensureFile(tx, subject.employeeId!, by) : null;
    const number = await this.nextNumber(tx, data.isSimulation ? 'GDS' : 'GD');
    const doc = await tx.employeeDocument.create({
      data: {
        number, fileId: file?.id ?? null, employeeId: subject.subjectType === 'COLABORADOR' ? subject.employeeId : null, subjectId: subject.id, legalEntityId: data.legalEntityId, laborRegimeId: data.laborRegimeId ?? null,
        categoryId: data.categoryId, title: data.title, description: data.description ?? null, sourceType: data.sourceType, sourceId: data.sourceId ?? null,
        contractId: data.contractId ?? null, payrollResultId: data.payrollResultId ?? null, periodKey: data.periodKey ?? null, processType: data.processType ?? null,
        correctionNumber: data.correctionNumber ?? null, templateVersionId: data.templateVersionId ?? null, status: data.status ?? 'VIGENTE',
        isOfficial: data.isOfficial, isSimulation: !!data.isSimulation, simulationOfId: data.simulationOfId ?? null,
        validFrom: day(data.validFrom), validTo: day(data.validTo), responsibleEmail: data.responsibleEmail ?? null, currentVersionNumber: 1, createdBy: by, updatedBy: by,
      },
    });
    const v = await this.insertVersion(tx, doc.id, 1, version, by, data.isSimulation ? 'gd-simulacion' : 'gd', { number: doc.number, versionNumber: 1, isSimulation: doc.isSimulation });
    await this.audit(tx, { documentId: doc.id, versionId: v.id, employeeId: doc.employeeId, legalEntityId: doc.legalEntityId, action: 'CREACION', by, detail: { numero: doc.number, origen: doc.sourceType, sourceId: doc.sourceId, sha256: v.sha256, simulacion: doc.isSimulation } });
    return { document: doc, version: v };
  }

  private async insertVersion(tx: Tx, documentId: string, versionNumber: number, v: NewVersion, by: string | null, area: string, ident: DocumentIdent) {
    const buffer = v.render ? v.render(ident) : v.buffer;
    if (!buffer) throw new BadRequestException('Versión sin contenido');
    const storageKey = saveFile(area, buffer);
    return tx.employeeDocumentVersion.create({
      data: { documentId, versionNumber, storageKey, sha256: sha256Of(buffer), mimeType: v.mimeType, sizeBytes: buffer.length, originalName: v.originalName, origin: v.origin, changeReason: v.changeReason ?? null, createdBy: by },
    });
  }

  /** Nueva versión (la anterior se conserva intacta). Prohibida mientras haya una firma en curso. */
  async addVersion(tx: Tx, documentId: string, version: NewVersion, reason: string, by: string | null, fromSignature = false) {
    const doc = await tx.employeeDocument.findUnique({ where: { id: documentId } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    if (doc.status === 'ANULADO') throw new ConflictException('El documento está anulado');
    const active = await tx.signatureRequest.count({ where: { documentId, status: { in: ['BORRADOR', 'PENDIENTE_APROBACION', 'APROBADA', 'EN_FIRMA'] } } });
    if (active && !fromSignature) throw new ConflictException('El documento tiene una solicitud de firma en curso: no admite nuevas versiones hasta que concluya o se anule');
    const n = doc.currentVersionNumber + 1;
    const v = await this.insertVersion(tx, documentId, n, version, by, doc.isSimulation ? 'gd-simulacion' : 'gd', { number: doc.number, versionNumber: n, isSimulation: doc.isSimulation });
    await this.withReason(tx, `Nueva versión ${n}: ${reason}`, by);
    await tx.employeeDocument.update({ where: { id: documentId }, data: { currentVersionNumber: n, updatedBy: by } });
    await this.audit(tx, { documentId, versionId: v.id, employeeId: doc.employeeId, legalEntityId: doc.legalEntityId, action: 'NUEVA_VERSION', by, detail: { version: n, sha256: v.sha256, origen: version.origin, motivo: reason } });
    return v;
  }

  async upload(employeeId: string, dto: UploadDocumentDto, file: Upload | undefined, user: AuthenticatedUser) {
    await this.assertScope(user, dto.legalEntityId);
    const { mime } = validateFile(file);
    const category = await this.prisma.documentCategory.findUnique({ where: { id: dto.categoryId } });
    if (!category?.active) throw new BadRequestException('Categoría documental inexistente o inactiva');
    if (!category.allowUpload) throw new BadRequestException(`La categoría ${category.name} no admite carga manual (sus documentos provienen de GPR)`);
    this.assertCategoryScope(category, dto.legalEntityId, dto.laborRegimeId ?? null);
    const employee = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true } });
    if (!employee) throw new NotFoundException('Colaborador no encontrado');
    const { document } = await this.prisma.$transaction((tx) => this.createWithVersion(tx, {
      employeeId, legalEntityId: dto.legalEntityId, laborRegimeId: dto.laborRegimeId ?? null, categoryId: category.id, title: dto.title, description: dto.description,
      sourceType: 'MANUAL', status: dto.status ?? 'VIGENTE', isOfficial: category.isOfficial, validFrom: dto.validFrom, validTo: dto.validTo, responsibleEmail: dto.responsibleEmail ?? user.email,
    }, { buffer: file!.buffer, mimeType: mime, originalName: file!.originalname, origin: 'CARGA' }, user.email));
    return this.get(document.id, user, false);
  }

  async newVersion(id: string, reason: string, file: Upload | undefined, user: AuthenticatedUser) {
    const doc = await this.load(id, user);
    if (doc.sourceType !== 'MANUAL' && doc.sourceType !== 'PLANTILLA') throw new BadRequestException('Los documentos sincronizados desde GPR se versionan desde su origen');
    const { mime } = validateFile(file);
    await this.prisma.$transaction((tx) => this.addVersion(tx, id, { buffer: file!.buffer, mimeType: mime, originalName: file!.originalname, origin: 'CARGA', changeReason: reason }, reason, user.email));
    return this.get(id, user, false);
  }

  async generateFromTemplate(employeeId: string, dto: GenerateFromTemplateDto, user: AuthenticatedUser) {
    const contract = await this.prisma.contract.findUnique({ where: { id: dto.contractId }, select: { id: true, employeeId: true, legalEntityId: true, laborRegimeId: true } });
    if (!contract || contract.employeeId !== employeeId) throw new BadRequestException('El contrato no pertenece al colaborador');
    await this.assertScope(user, contract.legalEntityId);
    const category = await this.prisma.documentCategory.findUnique({ where: { id: dto.categoryId } });
    if (!category?.active) throw new BadRequestException('Categoría documental inexistente o inactiva');
    this.assertCategoryScope(category, contract.legalEntityId, contract.laborRegimeId);
    const documentDate = new Date(`${today()}T00:00:00Z`);
    const effectiveDate = day(dto.effectiveDate) ?? documentDate;
    // Mismo motor que los contratos (plantilla publicada vigente + cláusulas de la matriz), sin persistir en GeneratedDocument.
    const rendered = await this.contractDocuments.preview({ matrixId: dto.matrixId, employeeId, contractId: contract.id, documentDate, effectiveDate });
    if (rendered.missingTokens.length) throw new BadRequestException(`Faltan datos para la plantilla: ${rendered.missingTokens.join(', ')}`);
    const matrix = await this.prisma.contractMatrix.findUniqueOrThrow({ where: { id: dto.matrixId }, include: { template: { select: { code: true } } } });
    const version = await this.prisma.contractTemplateVersion.findFirstOrThrow({
      where: { templateId: matrix.templateId, status: 'PUBLISHED', AND: [{ OR: [{ validFrom: null }, { validFrom: { lte: documentDate } }] }, { OR: [{ validTo: null }, { validTo: { gte: documentDate } }] }] },
      orderBy: { versionNumber: 'desc' },
    });
    const logo = (await this.logos?.raw(contract.legalEntityId)) ?? null;
    const render = (ident: DocumentIdent) => buildPdf({ logo, title: dto.title, header: identHeader(ident, `plantilla ${matrix.template.code} v${version.versionNumber}`), lines: htmlToText(rendered.content).split('\n'), footer: `Matriz ${matrix.code} · plantilla ${matrix.template.code} v${version.versionNumber}` });
    const { document } = await this.prisma.$transaction((tx) => this.createWithVersion(tx, {
      employeeId, legalEntityId: contract.legalEntityId, laborRegimeId: contract.laborRegimeId, categoryId: category.id, title: dto.title, sourceType: 'PLANTILLA',
      contractId: contract.id, templateVersionId: version.id, status: 'BORRADOR', isOfficial: category.isOfficial, validFrom: dto.validFrom, validTo: dto.validTo, responsibleEmail: dto.responsibleEmail ?? user.email,
    }, { render, mimeType: 'application/pdf', originalName: `${safeFileName(dto.title)}.pdf`, origin: 'GENERADO' }, user.email));
    return this.get(document.id, user, false);
  }

  /** Plantillas reutilizables: matrices ACTIVAS del módulo de contratos (plantilla + cláusulas). */
  templates() {
    return this.prisma.contractMatrix.findMany({
      where: { status: 'ACTIVE' }, orderBy: [{ documentType: 'asc' }, { code: 'asc' }],
      select: { id: true, code: true, name: true, documentType: true, validFrom: true, validTo: true, template: { select: { code: true, name: true, versions: { where: { status: 'PUBLISHED' }, select: { versionNumber: true }, orderBy: { versionNumber: 'desc' }, take: 1 } } } },
    });
  }

  private assertCategoryScope(category: { legalEntityId: string | null; laborRegimeId: string | null; name: string }, legalEntityId: string, laborRegimeId: string | null) {
    if (category.legalEntityId && category.legalEntityId !== legalEntityId) throw new BadRequestException(`La categoría ${category.name} es de otra empresa`);
    if (category.laborRegimeId && category.laborRegimeId !== laborRegimeId) throw new BadRequestException(`La categoría ${category.name} es de otro régimen jurídico`);
  }

  // ── Consulta, modificación, anulación, descarga ────────────────────────────────────────────
  private docInclude() {
    return {
      category: { select: { id: true, code: true, name: true, documentKind: true, isOfficial: true, signaturePolicy: true, deliveryRequired: true, sensitive: true } },
      legalEntity: { select: { id: true, code: true, name: true } },
      laborRegime: { select: { code: true, name: true } },
      employee: { select: { id: true, rut: true, firstName: true, lastName: true } },
      versions: { orderBy: { versionNumber: 'desc' as const }, select: { id: true, versionNumber: true, sha256: true, mimeType: true, sizeBytes: true, originalName: true, origin: true, changeReason: true, createdBy: true, createdAt: true, signedRequests: { select: { number: true, isSimulation: true } } } },
      deliveries: { orderBy: { createdAt: 'desc' as const }, select: { id: true, versionId: true, status: true, channel: true, issuedAt: true, deliveredAt: true, receivedAt: true, isSimulation: true } },
      signatureRequests: { orderBy: { requestedAt: 'desc' as const }, select: { id: true, number: true, status: true, versionId: true, isSimulation: true, signatureOptional: true, completedAt: true } },
    } satisfies Prisma.EmployeeDocumentInclude;
  }

  private present<T extends { status: string; validTo: Date | null; isSimulation: boolean; currentVersionNumber?: number; versions?: Array<{ versionNumber: number; origin: string; signedRequests?: Array<{ number: string; isSimulation: boolean }> }> }>(d: T) {
    const versions = d.versions?.map((v) => ({ ...v, ...versionNature(v) }));
    const documental = versions?.filter((v) => v.isDocumentVersion).map((v) => v.versionNumber);
    return {
      ...d, effectiveStatus: effectiveStatus(d, today()), ...(d.isSimulation ? { simulationNotice: 'SIMULACIÓN: sin validez jurídica; no es un documento oficial ni firmado' } : {}),
      ...(versions ? { versions, documentVersionNumber: documental?.length ? Math.max(...documental) : d.currentVersionNumber } : {}),
    };
  }

  /**
   * Última versión DOCUMENTAL (excluye comprobantes de firma simulada registrados como versión antes de
   * separar los artefactos de firma). null si el documento no tiene versiones documentales.
   */
  async documentalVersionNumber(documentId: string): Promise<number | null> {
    const v = await this.prisma.employeeDocumentVersion.findFirst({ where: { documentId, ...DOCUMENTAL_VERSION }, orderBy: { versionNumber: 'desc' }, select: { versionNumber: true } });
    return v?.versionNumber ?? null;
  }

  private async load(id: string, user: AuthenticatedUser | null) {
    const doc = await this.prisma.employeeDocument.findUnique({ where: { id } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.assertScope(user, doc.legalEntityId);
    return doc;
  }

  async get(id: string, user: AuthenticatedUser | null, audit = true) {
    await this.load(id, user);
    const doc = await this.prisma.employeeDocument.findUniqueOrThrow({ where: { id }, include: this.docInclude() });
    if (audit) await this.audit(this.prisma, { documentId: id, employeeId: doc.employeeId, legalEntityId: doc.legalEntityId, action: 'CONSULTA', user });
    return this.present(doc);
  }

  async list(q: ListDocumentsQuery, user: AuthenticatedUser | null) {
    const scope = await this.scope(user);
    const page = q.page ?? 1, pageSize = q.pageSize ?? 50;
    const term = q.q?.trim();
    const where: Prisma.EmployeeDocumentWhereInput = {
      ...(scope ? { legalEntityId: { in: scope } } : {}),
      ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}),
      ...(q.employeeId ? { employeeId: q.employeeId } : {}),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.documentKind ? { category: { documentKind: q.documentKind } } : {}),
      ...(q.status && q.status !== 'VENCIDO' ? { status: q.status } : {}),
      ...(q.status === 'VENCIDO' ? { status: 'VIGENTE', validTo: { lt: new Date(`${today()}T00:00:00Z`) } } : {}),
      isSimulation: q.simulations === 'true',
      ...(term ? { OR: [
        { number: { contains: term, mode: 'insensitive' } }, { title: { contains: term, mode: 'insensitive' } },
        { employee: { rut: { contains: term.replace(/\./g, ''), mode: 'insensitive' } } },
        { employee: { firstName: { contains: term, mode: 'insensitive' } } }, { employee: { lastName: { contains: term, mode: 'insensitive' } } },
      ] } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.employeeDocument.count({ where }),
      this.prisma.employeeDocument.findMany({ where, include: this.docInclude(), orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
    ]);
    return { total, page, pageSize, items: rows.map((d) => this.present(d)) };
  }

  async update(id: string, dto: UpdateDocumentDto, user: AuthenticatedUser) {
    const doc = await this.load(id, user);
    if (doc.status === 'ANULADO') throw new ConflictException('El documento está anulado');
    if (dto.status === 'VIGENTE' && doc.status !== 'BORRADOR') throw new BadRequestException('Solo un borrador pasa a vigente');
    const data: Prisma.EmployeeDocumentUpdateInput = { updatedBy: user.email };
    if (dto.title !== undefined) data.title = dto.title;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.validFrom !== undefined) data.validFrom = day(dto.validFrom);
    if (dto.validTo !== undefined) data.validTo = day(dto.validTo);
    if (dto.responsibleEmail !== undefined) data.responsibleEmail = dto.responsibleEmail;
    if (dto.status) data.status = dto.status;
    if (doc.isOfficial && doc.sourceType !== 'MANUAL' && doc.sourceType !== 'PLANTILLA' && (dto.title !== undefined || dto.description !== undefined)) {
      throw new BadRequestException('Un documento oficial sincronizado desde GPR no cambia su título ni descripción');
    }
    await this.prisma.$transaction(async (tx) => {
      await this.withReason(tx, dto.reason, user.email);
      await tx.employeeDocument.update({ where: { id }, data });
    });
    return this.get(id, user, false);
  }

  /** Anulación lógica con motivo (nunca eliminación física). Bloqueada con una firma en curso. */
  async annul(id: string, reason: string, user: AuthenticatedUser | null, by?: string) {
    const doc = await this.load(id, user);
    if (doc.status === 'ANULADO') throw new ConflictException('El documento ya está anulado');
    const who = by ?? user?.email ?? null;
    await this.prisma.$transaction(async (tx) => {
      const active = await tx.signatureRequest.count({ where: { documentId: id, status: { in: ['PENDIENTE_APROBACION', 'APROBADA', 'EN_FIRMA'] } } });
      if (active) throw new ConflictException('El documento tiene una solicitud de firma en curso: anule primero la solicitud');
      await this.withReason(tx, reason, who);
      await tx.employeeDocument.update({ where: { id }, data: { status: 'ANULADO', annulledAt: new Date(), annulledBy: who, annulReason: reason, updatedBy: who } });
      await tx.documentDelivery.updateMany({ where: { documentId: id, status: { in: ['EMITIDO', 'ENTREGADO'] } }, data: { status: 'ANULADO', annulledAt: new Date(), annulledBy: who, annulReason: `Documento anulado: ${reason}` } });
    });
    return this.get(id, user, false);
  }

  /** Descarga con verificación de integridad: si el archivo no coincide con su SHA-256, no se entrega. */
  async download(id: string, versionNumber: number | undefined, user: AuthenticatedUser | null) {
    const doc = await this.load(id, user);
    // Sin versión explícita se entrega el documento (última versión documental), nunca un comprobante simulado.
    const n = versionNumber ?? (await this.documentalVersionNumber(id)) ?? doc.currentVersionNumber;
    const v = await this.prisma.employeeDocumentVersion.findUnique({ where: { documentId_versionNumber: { documentId: id, versionNumber: n } } });
    if (!v) throw new NotFoundException(`El documento no tiene la versión ${n}`);
    const buffer = readStoredFile(v.storageKey);
    const actual = sha256Of(buffer);
    if (actual !== v.sha256) {
      await this.audit(this.prisma, { documentId: id, versionId: v.id, employeeId: doc.employeeId, legalEntityId: doc.legalEntityId, action: 'INTEGRIDAD_FALLIDA', user, detail: { esperado: v.sha256, actual } });
      throw new ConflictException('Integridad comprometida: el archivo almacenado no coincide con su huella SHA-256 registrada. No se entrega.');
    }
    await this.audit(this.prisma, { documentId: id, versionId: v.id, employeeId: doc.employeeId, legalEntityId: doc.legalEntityId, action: 'DESCARGA', user, detail: { version: n, sha256: v.sha256 } });
    const isReceipt = (await this.prisma.signatureRequest.count({ where: { signedVersionId: v.id, isSimulation: true } })) > 0;
    const prefix = isReceipt ? 'COMPROBANTE_SIMULACION_SIN_VALIDEZ_' : doc.isSimulation ? 'SIMULACION_' : '';
    return { buffer, mimeType: v.mimeType, fileName: `${prefix}${doc.number}_v${n}_${safeFileName(v.originalName)}`, sha256: v.sha256, simulation: doc.isSimulation };
  }

  /** Verifica todas las versiones de un documento contra su SHA-256 registrado. */
  async integrity(id: string, user: AuthenticatedUser | null) {
    const doc = await this.load(id, user);
    const versions = await this.prisma.employeeDocumentVersion.findMany({ where: { documentId: id }, orderBy: { versionNumber: 'asc' } });
    const result = versions.map((v) => {
      try {
        const actual = sha256Of(readStoredFile(v.storageKey));
        return { version: v.versionNumber, sha256: v.sha256, ok: actual === v.sha256, actual };
      } catch {
        return { version: v.versionNumber, sha256: v.sha256, ok: false, actual: null, error: 'archivo no disponible' };
      }
    });
    const ok = result.every((r) => r.ok);
    await this.audit(this.prisma, { documentId: id, employeeId: doc.employeeId, legalEntityId: doc.legalEntityId, action: ok ? 'VERIFICACION_INTEGRIDAD' : 'INTEGRIDAD_FALLIDA', user, detail: { versiones: result.length, ok } });
    return { documentId: id, number: doc.number, ok, versions: result };
  }

  /** Copia aislada para simular firma/entrega con el proveedor MOCK (nunca es oficial). */
  async simulationCopy(id: string, user: AuthenticatedUser) {
    const doc = await this.load(id, user);
    if (doc.isSimulation) throw new BadRequestException('El documento ya es una simulación');
    const v = await this.prisma.employeeDocumentVersion.findUniqueOrThrow({ where: { documentId_versionNumber: { documentId: id, versionNumber: doc.currentVersionNumber } } });
    const original = readStoredFile(v.storageKey);
    if (sha256Of(original) !== v.sha256) throw new ConflictException('Integridad comprometida en el documento de origen');
    const subject = doc.employeeId ? undefined : await this.subjectRef(doc.subjectId);
    const { document } = await this.prisma.$transaction((tx) => this.createWithVersion(tx, {
      employeeId: doc.employeeId, subject, legalEntityId: doc.legalEntityId, laborRegimeId: doc.laborRegimeId, categoryId: doc.categoryId,
      title: `[SIMULACIÓN] ${doc.title}`, description: `Copia de simulación de ${doc.number} v${v.versionNumber} (sin validez jurídica)`,
      sourceType: doc.sourceType, sourceId: doc.sourceId, periodKey: doc.periodKey, processType: doc.processType, correctionNumber: doc.correctionNumber,
      isOfficial: false, isSimulation: true, simulationOfId: doc.id, responsibleEmail: user.email,
    }, { buffer: original, mimeType: v.mimeType, originalName: v.originalName, origin: 'SIMULACION', changeReason: `Copia de ${doc.number} v${v.versionNumber}` }, user.email));
    return this.get(document.id, user, false);
  }

  // ── Pendientes e historial ────────────────────────────────────────────────────────────────
  async pending(user: AuthenticatedUser | null) {
    const scope = await this.scope(user);
    const base: Prisma.EmployeeDocumentWhereInput = { isSimulation: false, status: { not: 'ANULADO' }, ...(scope ? { legalEntityId: { in: scope } } : {}) };
    const t = new Date(`${today()}T00:00:00Z`);
    const [drafts, expired, undelivered, unsigned] = await Promise.all([
      this.prisma.employeeDocument.findMany({ where: { ...base, status: 'BORRADOR' }, include: this.docInclude(), take: 200 }),
      this.prisma.employeeDocument.findMany({ where: { ...base, status: 'VIGENTE', validTo: { lt: t } }, include: this.docInclude(), take: 200 }),
      this.prisma.employeeDocument.findMany({ where: { ...base, status: 'VIGENTE', category: { deliveryRequired: true }, NOT: { deliveries: { some: { status: 'RECIBIDO' } } } }, include: this.docInclude(), take: 200 }),
      this.prisma.employeeDocument.findMany({ where: { ...base, status: 'VIGENTE', category: { signaturePolicy: 'OBLIGATORIA' }, NOT: { signatureRequests: { some: { status: 'COMPLETADA', isSimulation: false } } } }, include: this.docInclude(), take: 200 }),
    ]);
    const tag = (rows: typeof drafts, reason: string) => rows.map((d) => ({ ...this.present(d), pendingReason: reason }));
    return {
      borradores: tag(drafts, 'Borrador sin publicar'),
      vencidos: tag(expired, 'Vigencia terminada'),
      sinRecepcion: tag(undelivered, 'Entrega sin acuse de recepción'),
      sinFirma: tag(unsigned, 'Firma obligatoria no completada'),
    };
  }

  async history(q: HistoryQuery, user: AuthenticatedUser | null) {
    const scope = await this.scope(user);
    return this.prisma.employeeDocumentAudit.findMany({
      where: {
        ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.documentId ? { documentId: q.documentId } : {}), ...(q.action ? { action: q.action } : {}),
        ...(scope ? { legalEntityId: { in: scope } } : {}),
      },
      orderBy: { performedAt: 'desc' }, take: q.limit ?? 200,
    });
  }
}
