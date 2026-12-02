import { IdentityService } from '../common/identity/identity.service.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { readStoredFile, saveFile, sha256Of } from '../medical-leaves/private-storage.js';
import { formatRut } from '../common/validators/rut.util.js';
import { DocumentManagementService } from '../document-management/document-management.service.js';
import { DocumentDeliveryService } from '../document-management/document-delivery.service.js';
import { documentNumber, safeFileName } from '../document-management/rules.js';
import { SignatureProviderRegistry } from './providers/provider-registry.js';
import { MOCK_SIGNATURE_LEGEND } from './providers/mock.provider.js';
import { InvalidWebhookError, ProviderUnavailableError, type ProviderContext, type SignatureSnapshot } from './providers/signature-provider.js';
import { ACTIVE_STATUSES, FINAL_STATUSES, GENESIS_HASH, canTransition, chainHash, isComplete, resolveCircuit, signersToEnable, verifyChain } from './rules.js';
import type { CreateRequestDto, ListRequestsQuery } from './dto.js';

type Tx = Prisma.TransactionClient;
const json = (v: unknown) => JSON.parse(JSON.stringify(v ?? null));
const fullName = (e: { firstName: string; lastName: string; secondLastName?: string | null }) => [e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' ');

/**
 * GPR-FE — servicio de firma electrónica desacoplado de proveedores e integrado con GPR-GD.
 *  - Cada solicitud se asocia a UNA versión inalterable del documento (id + SHA-256).
 *  - El estado de la firma es independiente del estado del documento y de su entrega.
 *  - Segregación: quien solicita no aprueba; la configuración y la simulación tienen permisos propios.
 *  - Las simulaciones (proveedor MOCK) solo operan sobre copias de simulación y nunca cuentan como
 *    documentos firmados.
 *  - Cada evento queda en una cadena SHA-256 verificable (fe_evento).
 */
@Injectable()
export class ElectronicSignatureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gd: DocumentManagementService,
    private readonly delivery: DocumentDeliveryService,
    private readonly registry: SignatureProviderRegistry,
    private readonly identity: IdentityService,
  ) {}

  // ── Eventos encadenados ───────────────────────────────────────────────────────────────────
  private async event(tx: Tx, requestId: string, eventType: string, source: 'INTERNO' | 'PROVEEDOR' | 'SIMULACION', actor: string | null, detail: unknown = null, participantId: string | null = null) {
    await tx.$queryRaw`select id from "fe_solicitud" where id = ${requestId} for update`;
    const last = await tx.signatureEvent.findFirst({ where: { requestId }, orderBy: { seq: 'desc' }, select: { seq: true, hash: true } });
    const e = { requestId, seq: (last?.seq ?? 0) + 1, eventType, occurredAt: new Date(), actor, source, participantId, detail: json(detail) };
    const prevHash = last?.hash ?? GENESIS_HASH;
    return tx.signatureEvent.create({ data: { ...e, detail: e.detail as Prisma.InputJsonValue, prevHash, hash: chainHash(prevHash, e) } });
  }

  private async nextNumber(tx: Tx, simulation: boolean) {
    await tx.$executeRaw`select pg_advisory_xact_lock(hashtext('fe_solicitud_numero'))`;
    const prefix = simulation ? 'FES' : 'FE';
    const year = new Date().getUTCFullYear();
    const base = `${prefix}-${year}-`;
    const last = await tx.signatureRequest.findFirst({ where: { number: { startsWith: base } }, orderBy: { number: 'desc' }, select: { number: true } });
    return documentNumber(prefix, year, (last ? Number(last.number.slice(base.length)) || 0 : 0) + 1);
  }

  private async loadRequest(id: string, user: AuthenticatedUser | null) {
    const r = await this.prisma.signatureRequest.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Solicitud de firma no encontrada');
    await this.gd.assertScope(user, r.legalEntityId);
    return r;
  }

  private assertTransition(from: string, to: string) {
    if (!canTransition(from, to)) throw new ConflictException(`La solicitud no puede pasar de ${from} a ${to}`);
  }

  // ── Creación ──────────────────────────────────────────────────────────────────────────────
  async create(dto: CreateRequestDto, user: AuthenticatedUser) {
    if (dto.idempotencyKey) {
      const prev = await this.prisma.signatureRequest.findUnique({ where: { idempotencyKey: dto.idempotencyKey } });
      if (prev) { await this.gd.assertScope(user, prev.legalEntityId); return this.get(prev.id, user); }
    }
    const doc = await this.prisma.employeeDocument.findUnique({ where: { id: dto.documentId }, include: { category: true, employee: true, legalEntity: true } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.gd.assertScope(user, doc.legalEntityId);
    if (doc.status !== 'VIGENTE') throw new BadRequestException('Solo se firman documentos vigentes (un borrador debe publicarse primero; un anulado no se firma)');
    if (doc.category.signaturePolicy === 'NO_REQUIERE') throw new BadRequestException(`La categoría ${doc.category.name} no contempla firma`);
    // Se firma la última versión DOCUMENTAL: un comprobante de firma simulada (versiones SIMULACION
    // anteriores a la separación de artefactos) nunca es el documento a firmar.
    const versionNumber = dto.versionNumber ?? (await this.gd.documentalVersionNumber(doc.id)) ?? doc.currentVersionNumber;
    const version = await this.prisma.employeeDocumentVersion.findUnique({ where: { documentId_versionNumber: { documentId: doc.id, versionNumber } } });
    if (!version) throw new NotFoundException(`El documento no tiene la versión ${versionNumber}`);
    if (await this.prisma.signatureRequest.count({ where: { signedVersionId: version.id, isSimulation: true } })) throw new BadRequestException(`La versión ${versionNumber} es un comprobante de firma simulada, no el documento: no se solicita firma sobre ella`);
    if (sha256Of(readStoredFile(version.storageKey)) !== version.sha256) throw new ConflictException('Integridad comprometida: la versión no coincide con su SHA-256; no se solicita firma');

    const circuits = await this.prisma.signatureCircuit.findMany({ where: { active: true }, include: { steps: { orderBy: { stepOrder: 'asc' } } } });
    const circuit = dto.circuitId
      ? circuits.find((c) => c.id === dto.circuitId) ?? null
      : resolveCircuit(circuits, { categoryId: doc.categoryId, documentKind: doc.category.documentKind, legalEntityId: doc.legalEntityId, laborRegimeId: doc.laborRegimeId });
    if (!circuit) throw new BadRequestException('No hay un circuito de firma activo para este documento (configure uno por empresa, categoría o régimen)');
    if (circuit.legalEntityId && circuit.legalEntityId !== doc.legalEntityId) throw new BadRequestException('El circuito pertenece a otra empresa');

    // Firmantes: colaborador y representante legal desde GPR; los demás deben informarse.
    const consent = doc.employeeId ? await this.prisma.electronicDocumentConsent.findFirst({ where: { employeeId: doc.employeeId, legalEntityId: doc.legalEntityId, status: 'OTORGADO' } }) : null;
    const given = new Map((dto.participants ?? []).map((p) => [p.role, p]));
    const participants = circuit.steps.map((s) => {
      const p = given.get(s.role);
      if (s.role === 'COLABORADOR') {
        if (!doc.employee) throw new BadRequestException('El circuito exige la firma del colaborador, pero el documento no pertenece al expediente de un colaborador');
        return { stepOrder: s.stepOrder, role: s.role, action: s.action, required: s.required, employeeId: doc.employeeId, fullName: fullName(doc.employee), rut: doc.employee.rut, email: consent?.email ?? doc.employee.email ?? null, identity: json({ tipo: 'COLABORADOR', nombre: fullName(doc.employee), rut: doc.employee.rut, fuente: 'Ficha del colaborador' }) };
      }
      if (s.role === 'REPRESENTANTE_LEGAL' && !p) {
        if (!doc.legalEntity.legalRepresentativeName) throw new BadRequestException('La empresa no tiene representante legal registrado: indíquelo como firmante');
        return { stepOrder: s.stepOrder, role: s.role, action: s.action, required: s.required, employeeId: null, fullName: doc.legalEntity.legalRepresentativeName, rut: doc.legalEntity.legalRepresentativeRut, email: null, identity: json({ tipo: 'REPRESENTANTE_LEGAL', nombre: doc.legalEntity.legalRepresentativeName, rut: doc.legalEntity.legalRepresentativeRut, fuente: 'Mantenedor de Empresas' }) };
      }
      if (!p) throw new BadRequestException(`Falta el firmante con rol ${s.role}`);
      return { stepOrder: s.stepOrder, role: s.role, action: s.action, required: s.required, employeeId: null, fullName: p.fullName, rut: p.rut ?? null, email: p.email ?? null, identity: json({ tipo: s.role, nombre: p.fullName, rut: p.rut ?? null, fuente: 'Informado por el solicitante' }) };
    });

    const signatureOptional = circuit.signatureOptional || doc.category.signaturePolicy === 'OPCIONAL';
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const number = await this.nextNumber(tx, doc.isSimulation);
        const r = await tx.signatureRequest.create({
          data: {
            number, documentId: doc.id, versionId: version.id, versionSha256: version.sha256, legalEntityId: doc.legalEntityId, employeeId: doc.employeeId, subjectId: doc.subjectId,
            requestedByIdentity: json(await this.identity.describe({ userId: user.userId, email: user.email })),
            circuitId: circuit.id, mode: circuit.mode, status: circuit.requiresApproval ? 'PENDIENTE_APROBACION' : 'APROBADA', isSimulation: doc.isSimulation,
            signatureOptional, idempotencyKey: dto.idempotencyKey ?? null, requestedBy: user.email,
            participants: { create: participants },
          },
        });
        await this.event(tx, r.id, 'SOLICITUD_CREADA', 'INTERNO', user.email, { documento: doc.number, version: version.versionNumber, sha256: version.sha256, circuito: circuit.code, modo: circuit.mode, firmaOpcional: signatureOptional, simulacion: doc.isSimulation, firmantes: participants.map((p) => ({ rol: p.role, orden: p.stepOrder, nombre: p.fullName })) });
        await this.gd.audit(tx, { documentId: doc.id, versionId: version.id, employeeId: doc.employeeId, legalEntityId: doc.legalEntityId, action: 'SOLICITUD_FIRMA', user, detail: { solicitud: number } });
        return r;
      });
      return this.get(created.id, user);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('La versión ya tiene una solicitud de firma activa (no se duplican solicitudes)');
      throw e;
    }
  }

  // ── Aprobación (segregación de funciones) ────────────────────────────────────────────────
  async approve(id: string, note: string | undefined, user: AuthenticatedUser) {
    const r = await this.loadRequest(id, user);
    if (r.requestedBy === user.email) throw new ForbiddenException('Segregación de funciones: quien solicita la firma no puede aprobarla');
    await this.identity.assertNotSelf(user, { email: r.requestedBy }, 'la misma persona (otra cuenta) solicitó la firma y no puede aprobarla');
    this.assertTransition(r.status, 'APROBADA');
    await this.prisma.$transaction(async (tx) => {
      await tx.signatureRequest.update({ where: { id }, data: { status: 'APROBADA', approvedBy: user.email, approvedAt: new Date(), approvalNote: note ?? null } });
      await this.event(tx, id, 'APROBADA', 'INTERNO', user.email, { nota: note ?? null });
    });
    return this.get(id, user);
  }

  async rejectApproval(id: string, reason: string, user: AuthenticatedUser) {
    const r = await this.loadRequest(id, user);
    if (r.requestedBy === user.email) throw new ForbiddenException('Segregación de funciones: quien solicita la firma no puede resolver su aprobación');
    await this.identity.assertNotSelf(user, { email: r.requestedBy }, 'la misma persona (otra cuenta) solicitó la firma y no puede resolver su aprobación');
    if (r.status !== 'PENDIENTE_APROBACION') throw new ConflictException('Solo se rechaza una solicitud pendiente de aprobación');
    await this.prisma.$transaction(async (tx) => {
      await tx.signatureRequest.update({ where: { id }, data: { status: 'RECHAZADA', approvedBy: user.email, approvedAt: new Date(), approvalNote: reason } });
      await tx.signatureParticipant.updateMany({ where: { requestId: id, status: { in: ['PENDIENTE', 'HABILITADO'] } }, data: { status: 'ANULADO' } });
      await this.event(tx, id, 'APROBACION_RECHAZADA', 'INTERNO', user.email, { motivo: reason });
    });
    return this.get(id, user);
  }

  // ── Envío al proveedor ───────────────────────────────────────────────────────────────────
  private async providerFor(r: { legalEntityId: string; isSimulation: boolean }) {
    const environment = r.isSimulation ? 'SIMULACION' : 'PRODUCCION';
    const config = await this.prisma.signatureProviderConfig.findFirst({ where: { legalEntityId: r.legalEntityId, environment, enabled: true } });
    if (!config) {
      throw new ConflictException(r.isSimulation
        ? 'La empresa no tiene habilitado el proveedor de simulación (MOCK)'
        : 'La empresa no tiene un proveedor de firma real habilitado: las integraciones reales están desactivadas hasta la contratación y validación del proveedor');
    }
    const provider = this.registry.get(config.providerCode);
    if (!provider.implemented) throw new ConflictException(`${provider.name}: integración no habilitada`);
    if (provider.simulation !== r.isSimulation) throw new ConflictException('Un documento oficial no puede firmarse con el proveedor de simulación, ni una simulación con uno real');
    const ctx: ProviderContext = { providerCode: config.providerCode, signatureMode: config.signatureMode as 'FES' | 'FEA', environment: config.environment as ProviderContext['environment'], settings: (config.settings as Record<string, unknown>) ?? null, credentials: this.registry.credentials(config.credentialRef, provider.requiredCredentials) };
    return { config, provider, ctx };
  }

  async send(id: string, user: AuthenticatedUser) {
    const r = await this.loadRequest(id, user);
    if (!['APROBADA', 'ERROR'].includes(r.status)) throw new ConflictException(r.status === 'PENDIENTE_APROBACION' ? 'La solicitud requiere aprobación previa' : `Una solicitud ${r.status} no se envía`);
    const { config, provider, ctx } = await this.providerFor(r);
    const version = await this.prisma.employeeDocumentVersion.findUniqueOrThrow({ where: { id: r.versionId } });
    const content = readStoredFile(version.storageKey);
    if (sha256Of(content) !== r.versionSha256) {
      await this.prisma.$transaction(async (tx) => {
        await tx.signatureRequest.update({ where: { id }, data: { status: 'ERROR', errorMessage: 'Integridad comprometida de la versión a firmar' } });
        await this.event(tx, id, 'ERROR_INTEGRIDAD', 'INTERNO', user.email, { esperado: r.versionSha256 });
      });
      throw new ConflictException('Integridad comprometida: la versión no coincide con su SHA-256; la solicitud queda en ERROR');
    }
    const circuit = r.circuitId ? await this.prisma.signatureCircuit.findUnique({ where: { id: r.circuitId } }) : null;
    const participants = await this.prisma.signatureParticipant.findMany({ where: { requestId: id }, orderBy: { stepOrder: 'asc' } });
    const expiresAt = new Date(Date.now() + (circuit?.expiresInDays ?? 15) * 86_400_000);
    let externalId: string;
    try {
      ({ externalId } = await provider.requestSignature(ctx, {
        requestNumber: r.number, idempotencyKey: r.idempotencyKey ?? r.id,
        document: { fileName: safeFileName(version.originalName), mimeType: version.mimeType, sha256: version.sha256, content },
        signers: participants.map((p) => ({ participantId: p.id, stepOrder: p.stepOrder, role: p.role, action: p.action, fullName: p.fullName, rut: p.rut, email: p.email })),
        flow: r.mode as 'SECUENCIAL' | 'PARALELO', expiresAt,
      }));
    } catch (e) {
      // Tratamiento de fallos: queda registrado y la solicitud puede reintentarse (no se pierde ni se duplica).
      await this.prisma.$transaction(async (tx) => {
        await tx.signatureRequest.update({ where: { id }, data: { status: 'ERROR', errorMessage: String((e as Error).message).slice(0, 500), providerConfigId: config.id, providerCode: config.providerCode } });
        await this.event(tx, id, 'ERROR_PROVEEDOR', 'INTERNO', user.email, { proveedor: config.providerCode, error: (e as Error).message, reintentable: !(e instanceof ProviderUnavailableError) });
      });
      throw new ConflictException(`El proveedor no aceptó la solicitud: ${(e as Error).message}`);
    }
    const enable = signersToEnable(r.mode, participants);
    await this.prisma.$transaction(async (tx) => {
      await tx.signatureRequest.update({ where: { id }, data: { status: 'EN_FIRMA', sentAt: new Date(), expiresAt, externalId, providerConfigId: config.id, providerCode: config.providerCode, signatureMode: config.signatureMode, errorMessage: null } });
      await tx.signatureParticipant.updateMany({ where: { id: { in: enable } }, data: { status: 'HABILITADO', enabledAt: new Date() } });
      await this.event(tx, id, 'ENVIADA_A_FIRMA', provider.simulation ? 'SIMULACION' : 'PROVEEDOR', user.email, { proveedor: config.providerCode, modalidad: config.signatureMode, externalId, vence: expiresAt.toISOString(), habilitados: enable });
    });
    return this.get(id, user);
  }

  // ── Eventos de firma (proveedor real vía webhook, o simulación) ──────────────────────────
  async applyEvent(id: string, ev: { type: 'FIRMADO' | 'RECHAZADO' | 'VENCIDO' | 'ANULADO'; participantId?: string | null; reason?: string | null; evidence?: Record<string, unknown> }, source: 'PROVEEDOR' | 'SIMULACION' | 'INTERNO', actor: string | null) {
    const r = await this.prisma.signatureRequest.findUniqueOrThrow({ where: { id } });
    if (source === 'SIMULACION' && !r.isSimulation) throw new ForbiddenException('Las acciones de simulación no se aplican a solicitudes oficiales');
    if (ev.type === 'ANULADO') return this.cancelInternal(r.id, ev.reason ?? 'Anulada por el proveedor', actor, source);
    if (ev.type === 'VENCIDO') {
      this.assertTransition(r.status, 'VENCIDA');
      await this.prisma.$transaction(async (tx) => {
        await tx.signatureRequest.update({ where: { id }, data: { status: 'VENCIDA' } });
        await tx.signatureParticipant.updateMany({ where: { requestId: id, status: { in: ['PENDIENTE', 'HABILITADO'] } }, data: { status: 'VENCIDO' } });
        await this.event(tx, id, 'VENCIDA', source, actor, { vencimiento: r.expiresAt?.toISOString() ?? null });
      });
      return;
    }
    if (r.status !== 'EN_FIRMA') throw new ConflictException(`La solicitud está ${r.status}: no admite firmas ni rechazos`);
    const participant = ev.participantId
      ? await this.prisma.signatureParticipant.findFirst({ where: { id: ev.participantId, requestId: id } })
      : await this.prisma.signatureParticipant.findFirst({ where: { requestId: id, status: 'HABILITADO' }, orderBy: { stepOrder: 'asc' } });
    if (!participant) throw new NotFoundException('Firmante no encontrado en la solicitud');
    if (participant.status !== 'HABILITADO') throw new ConflictException(`El firmante ${participant.fullName} no está habilitado (${participant.status}): ${r.mode === 'SECUENCIAL' ? 'en un circuito secuencial firma cuando le corresponde' : 'ya actuó'}`);

    if (ev.type === 'RECHAZADO') {
      await this.prisma.$transaction(async (tx) => {
        await tx.signatureParticipant.update({ where: { id: participant.id }, data: { status: 'RECHAZADO', actedAt: new Date(), rejectionReason: ev.reason ?? null, evidence: json(ev.evidence) as Prisma.InputJsonValue } });
        await tx.signatureParticipant.updateMany({ where: { requestId: id, status: { in: ['PENDIENTE', 'HABILITADO'] } }, data: { status: 'ANULADO' } });
        await tx.signatureRequest.update({ where: { id }, data: { status: 'RECHAZADA' } });
        await this.event(tx, id, 'FIRMA_RECHAZADA', source, actor, { firmante: participant.fullName, rol: participant.role, motivo: ev.reason ?? null, firmaOpcional: r.signatureOptional }, participant.id);
      });
      return;
    }

    // FIRMADO: la evidencia queda ligada al SHA-256 de la versión firmada.
    await this.prisma.$transaction(async (tx) => {
      await tx.signatureParticipant.update({ where: { id: participant.id }, data: { status: 'FIRMADO', actedAt: new Date(), evidence: json({ ...ev.evidence, versionSha256: r.versionSha256 }) as Prisma.InputJsonValue } });
      await this.event(tx, id, 'FIRMA_REGISTRADA', source, actor, { firmante: participant.fullName, rol: participant.role, versionSha256: r.versionSha256, ...(ev.evidence ?? {}) }, participant.id);
      const all = await tx.signatureParticipant.findMany({ where: { requestId: id } });
      const enable = signersToEnable(r.mode, all);
      if (enable.length) {
        await tx.signatureParticipant.updateMany({ where: { id: { in: enable } }, data: { status: 'HABILITADO', enabledAt: new Date() } });
        await this.event(tx, id, 'FIRMANTES_HABILITADOS', 'INTERNO', null, { habilitados: enable });
      }
    });
    const all = await this.prisma.signatureParticipant.findMany({ where: { requestId: id } });
    if (isComplete(all)) await this.complete(id, source, actor);
  }

  /** Cierre: recupera el documento firmado del proveedor. Simulación → comprobante marcado en la copia de simulación. */
  private async complete(id: string, source: 'PROVEEDOR' | 'SIMULACION' | 'INTERNO', actor: string | null) {
    const r = await this.prisma.signatureRequest.findUniqueOrThrow({ where: { id }, include: { document: true, version: true, participants: { orderBy: { stepOrder: 'asc' } } } });
    const { provider, ctx } = await this.providerFor(r);
    const snapshot = this.snapshot(r);
    const signed = await provider.retrieveSignedDocument(ctx, r.externalId ?? r.number, snapshot);
    const evidence = await provider.getEvidence(ctx, r.externalId ?? r.number, snapshot);
    const by = actor ?? 'firma-electronica';
    await this.prisma.$transaction(async (tx) => {
      if (r.isSimulation) {
        // SIMULACIÓN: el comprobante del MOCK es evidencia de la solicitud (artefacto), NO una versión del
        // documento. El documento contractual y sus versiones quedan intactos.
        const storageKey = saveFile('fe-simulacion', signed.content);
        const sha = sha256Of(signed.content);
        const a = await tx.signatureArtifact.create({ data: { requestId: id, kind: 'COMPROBANTE_SIMULACION', storageKey, sha256: sha, mimeType: signed.mimeType, sizeBytes: signed.content.length, fileName: signed.fileName, isSimulation: true, createdBy: by } });
        await tx.signatureRequest.update({ where: { id }, data: { status: 'COMPLETADA', completedAt: new Date(), signedArtifactKey: storageKey, signedArtifactSha256: sha } });
        await this.event(tx, id, 'SOLICITUD_COMPLETADA', source, actor, { comprobanteSimulacion: { artefacto: a.id, sha256: sha, archivo: signed.fileName }, documentoSinCambios: true, versionOrigen: r.version.versionNumber, versionOrigenSha256: r.versionSha256, evidenciaProveedor: evidence, simulacion: true, validezJuridica: 'NINGUNA' });
        await this.gd.audit(tx, { documentId: r.documentId, versionId: r.versionId, employeeId: r.employeeId, legalEntityId: r.legalEntityId, action: 'COMPROBANTE_SIMULACION', by, detail: { solicitud: r.number, sha256Comprobante: sha, nota: 'Comprobante MOCK sin validez jurídica; no se agrega como versión del documento' } });
        return;
      }
      // Proveedor real: el documento firmado es el resultado documental (nueva versión) y queda además
      // referenciado como artefacto de la solicitud.
      const v = await this.gd.addVersion(tx, r.documentId, { buffer: signed.content, mimeType: signed.mimeType, originalName: signed.fileName, origin: 'FIRMADO_PROVEEDOR', changeReason: `Resultado de la solicitud ${r.number}` }, `Documento firmado (${r.number})`, by, true);
      await tx.signatureArtifact.create({ data: { requestId: id, kind: 'DOCUMENTO_FIRMADO', versionId: v.id, storageKey: v.storageKey, sha256: v.sha256, mimeType: v.mimeType, sizeBytes: v.sizeBytes, fileName: signed.fileName, isSimulation: false, createdBy: by } });
      await tx.signatureRequest.update({ where: { id }, data: { status: 'COMPLETADA', completedAt: new Date(), signedVersionId: v.id, signedArtifactKey: v.storageKey, signedArtifactSha256: v.sha256 } });
      await this.event(tx, id, 'SOLICITUD_COMPLETADA', source, actor, { versionFirmada: v.versionNumber, sha256Firmado: v.sha256, versionOrigenSha256: r.versionSha256, evidenciaProveedor: evidence, simulacion: false });
    });
  }

  private snapshot(r: { number: string; versionSha256: string; document: { number: string; title: string }; version: { versionNumber: number }; participants: Array<{ fullName: string; rut: string | null; role: string; status: string; actedAt: Date | null }> }): SignatureSnapshot {
    return {
      requestNumber: r.number, documentNumber: r.document.number, documentTitle: r.document.title, versionNumber: r.version.versionNumber, versionSha256: r.versionSha256,
      signers: r.participants.map((p) => ({ fullName: p.fullName, rut: p.rut ? formatRut(p.rut) : null, role: p.role, status: p.status, actedAt: p.actedAt?.toISOString() ?? null })),
    };
  }

  // ── Anulación y vencimiento ──────────────────────────────────────────────────────────────
  async cancel(id: string, reason: string, user: AuthenticatedUser) {
    const r = await this.loadRequest(id, user);
    if (r.status === 'EN_FIRMA' && r.providerCode) {
      const { provider, ctx } = await this.providerFor(r);
      try { await provider.cancel(ctx, r.externalId ?? r.number, reason); } catch (e) {
        await this.prisma.$transaction((tx) => this.event(tx, id, 'ERROR_PROVEEDOR', 'INTERNO', user.email, { operacion: 'cancelar', error: (e as Error).message }));
        throw new ConflictException(`El proveedor no confirmó la anulación: ${(e as Error).message}`);
      }
    }
    await this.cancelInternal(id, reason, user.email, 'INTERNO');
    return this.get(id, user);
  }

  private async cancelInternal(id: string, reason: string, actor: string | null, source: 'PROVEEDOR' | 'SIMULACION' | 'INTERNO') {
    const r = await this.prisma.signatureRequest.findUniqueOrThrow({ where: { id } });
    this.assertTransition(r.status, 'ANULADA');
    await this.prisma.$transaction(async (tx) => {
      await tx.signatureRequest.update({ where: { id }, data: { status: 'ANULADA', cancelledAt: new Date(), cancelledBy: actor, cancelReason: reason } });
      await tx.signatureParticipant.updateMany({ where: { requestId: id, status: { in: ['PENDIENTE', 'HABILITADO'] } }, data: { status: 'ANULADO' } });
      await this.event(tx, id, 'ANULADA', source, actor, { motivo: reason });
    });
  }

  /** Vence las solicitudes en firma cuyo plazo terminó (se invoca al listar y desde la API). */
  async expireOverdue(actor = 'vencimiento-automatico') {
    const due = await this.prisma.signatureRequest.findMany({ where: { status: 'EN_FIRMA', expiresAt: { lt: new Date() } }, select: { id: true } });
    for (const d of due) await this.applyEvent(d.id, { type: 'VENCIDO' }, 'INTERNO', actor);
    return { vencidas: due.length };
  }

  // ── Webhooks de proveedores (validación, duplicados, fallos) ─────────────────────────────
  async webhook(providerCode: string, headers: Record<string, string | string[] | undefined>, rawBody: Buffer | undefined) {
    const provider = this.registry.get(providerCode);
    const body = rawBody ?? Buffer.alloc(0);
    const payloadSha256 = sha256Of(body);
    let externalId: string | null = null;
    try { externalId = String(JSON.parse(body.toString('utf8')).externalId ?? '') || null; } catch { /* cuerpo inválido */ }
    const request = externalId ? await this.prisma.signatureRequest.findFirst({ where: { externalId, providerCode } }) : null;
    const config = request?.providerConfigId ? await this.prisma.signatureProviderConfig.findUnique({ where: { id: request.providerConfigId } }) : null;
    const reject = async (status: 'RECHAZADO' | 'ERROR', error: string) => {
      await this.prisma.signatureInboundEvent.create({ data: { providerCode, externalEventId: `${status.toLowerCase()}:${payloadSha256}:${Date.now()}`, requestId: request?.id ?? null, signatureValid: false, payloadSha256, status, error: error.slice(0, 500) } });
      return { accepted: false, status, error };
    };
    if (!request || !config) return reject('RECHAZADO', 'Evento de una solicitud desconocida para este proveedor');
    let ev;
    try { ev = provider.parseWebhook({ secret: this.registry.webhookSecret(config.webhookSecretRef) }, { headers, rawBody: body }); } catch (e) {
      return reject('RECHAZADO', e instanceof InvalidWebhookError ? e.message : `Evento no procesable: ${(e as Error).message}`);
    }
    const dup = await this.prisma.signatureInboundEvent.findUnique({ where: { providerCode_externalEventId: { providerCode, externalEventId: ev.externalEventId } } });
    if (dup) return { accepted: true, status: 'DUPLICADO', duplicateOf: dup.id };
    try {
      await this.prisma.signatureInboundEvent.create({ data: { providerCode, externalEventId: ev.externalEventId, requestId: request.id, signatureValid: true, payloadSha256, status: 'PROCESADO' } });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') return { accepted: true, status: 'DUPLICADO' };
      throw e;
    }
    try {
      await this.applyEvent(request.id, { type: ev.type, participantId: ev.participantId, reason: (ev.detail.reason as string) ?? null, evidence: { metodo: 'webhook', externalEventId: ev.externalEventId, occurredAt: ev.occurredAt } }, provider.simulation ? 'SIMULACION' : 'PROVEEDOR', `proveedor:${providerCode}`);
    } catch (e) {
      await this.prisma.$transaction((tx) => this.event(tx, request.id, 'ERROR_EVENTO_PROVEEDOR', 'PROVEEDOR', `proveedor:${providerCode}`, { externalEventId: ev.externalEventId, error: (e as Error).message }));
      return { accepted: false, status: 'ERROR', error: (e as Error).message };
    }
    return { accepted: true, status: 'PROCESADO' };
  }

  // ── Simulación (MOCK): firma, rechazo, vencimiento, anulación, entrega y recepción ────────
  async simulate(id: string, action: string, participantId: string | undefined, reason: string | undefined, user: AuthenticatedUser) {
    const r = await this.loadRequest(id, user);
    if (!r.isSimulation) throw new ForbiddenException('La simulación solo opera sobre solicitudes de simulación (copias sin validez)');
    const types: Record<string, 'FIRMADO' | 'RECHAZADO' | 'VENCIDO' | 'ANULADO'> = { FIRMAR: 'FIRMADO', RECHAZAR: 'RECHAZADO', VENCER: 'VENCIDO', ANULAR: 'ANULADO' };
    const type = types[action];
    if (!type) throw new BadRequestException(`Acción de simulación desconocida: ${action}`);
    const defaultReason: Record<string, string> = { RECHAZADO: 'Rechazo simulado', ANULADO: 'Anulación simulada' };
    await this.applyEvent(id, { type, participantId: participantId ?? null, reason: reason ?? defaultReason[type] ?? null, evidence: { metodo: 'SIMULACION', operador: user.email } }, 'SIMULACION', user.email);
    return this.get(id, user);
  }

  async simulateDelivery(documentId: string, dto: { action: string; deliveryId?: string; channel?: string; evidence?: string }, user: AuthenticatedUser) {
    const doc = await this.prisma.employeeDocument.findUnique({ where: { id: documentId } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    if (!doc.isSimulation) throw new ForbiddenException('La entrega simulada solo opera sobre copias de simulación');
    const opts = { simulation: true };
    if (dto.action === 'EMITIR') return this.delivery.issue(documentId, undefined, user, opts);
    if (!dto.deliveryId) throw new BadRequestException('Indique la entrega');
    if (dto.action === 'ENTREGAR') return this.delivery.deliver(dto.deliveryId, dto.channel ?? 'PRESENCIAL', user, opts);
    if (dto.action === 'RECIBIR') return this.delivery.receive(dto.deliveryId, dto.evidence ?? 'Acuse simulado', user, opts);
    return this.delivery.annul(dto.deliveryId, dto.evidence ?? 'Anulación simulada de la entrega', user, opts);
  }

  // ── Consulta, verificación y evidencias ──────────────────────────────────────────────────
  private include() {
    return {
      document: { select: { id: true, number: true, title: true, status: true, isSimulation: true, isOfficial: true, category: { select: { code: true, name: true, documentKind: true } } } },
      version: { select: { versionNumber: true, sha256: true } },
      signedVersion: { select: { versionNumber: true, sha256: true, origin: true } },
      artifacts: { select: { id: true, kind: true, sha256: true, fileName: true, mimeType: true, sizeBytes: true, isSimulation: true, versionId: true, createdAt: true }, orderBy: { createdAt: 'asc' as const } },
      employee: { select: { id: true, rut: true, firstName: true, lastName: true } },
      legalEntity: { select: { code: true, name: true } },
      circuit: { select: { code: true, name: true, mode: true } },
      participants: { orderBy: [{ stepOrder: 'asc' as const }, { role: 'asc' as const }] },
    } satisfies Prisma.SignatureRequestInclude;
  }

  private present<T extends { isSimulation: boolean; status: string }>(r: T) {
    return {
      ...r,
      ...(r.isSimulation ? { simulationNotice: MOCK_SIGNATURE_LEGEND } : {}),
      // Solo una solicitud oficial COMPLETADA acredita un documento firmado en GPR.
      countsAsSigned: !r.isSimulation && r.status === 'COMPLETADA',
      // Resultado documental: solo existe con proveedor real. En simulación, el resultado es un comprobante.
      documentalResult: r.isSimulation ? 'NINGUNO (simulación: solo comprobante sin validez jurídica)' : r.status === 'COMPLETADA' ? 'DOCUMENTO_FIRMADO' : 'PENDIENTE',
    };
  }

  async get(id: string, user: AuthenticatedUser | null) {
    await this.loadRequest(id, user);
    return this.present(await this.prisma.signatureRequest.findUniqueOrThrow({ where: { id }, include: this.include() }));
  }

  async list(q: ListRequestsQuery, user: AuthenticatedUser | null) {
    await this.expireOverdue();
    const scope = await this.gd.scope(user);
    const views: Record<string, string[]> = {
      en_firma: ['PENDIENTE_APROBACION', 'APROBADA', 'EN_FIRMA'],
      completadas: ['COMPLETADA'],
      rechazos: ['RECHAZADA', 'VENCIDA', 'ANULADA', 'ERROR'],
    };
    const statuses = q.status ? [q.status] : q.view && views[q.view] ? views[q.view] : undefined;
    const rows = await this.prisma.signatureRequest.findMany({
      where: {
        ...(scope ? { legalEntityId: { in: scope } } : {}), ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}),
        ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.documentId ? { documentId: q.documentId } : {}),
        ...(statuses ? { status: { in: statuses } } : {}),
        isSimulation: q.simulations === 'true',
      },
      include: this.include(), orderBy: { requestedAt: 'desc' }, take: 300,
    });
    return rows.map((r) => this.present(r));
  }

  /** Verificación técnica: cadena de eventos, integridad de la versión firmada y del resultado. */
  async verify(id: string, user: AuthenticatedUser | null) {
    const r = await this.loadRequest(id, user);
    const events = await this.prisma.signatureEvent.findMany({ where: { requestId: id }, orderBy: { seq: 'asc' } });
    const chain = verifyChain(events.map((e) => ({ ...e, detail: e.detail })));
    const version = await this.prisma.employeeDocumentVersion.findUniqueOrThrow({ where: { id: r.versionId } });
    const versionOk = version.sha256 === r.versionSha256 && sha256Of(readStoredFile(version.storageKey)) === r.versionSha256;
    let signedOk: boolean | null = null;
    if (r.signedVersionId) {
      // Resultado registrado como versión (proveedor real, o simulaciones anteriores a la separación de artefactos).
      const sv = await this.prisma.employeeDocumentVersion.findUniqueOrThrow({ where: { id: r.signedVersionId } });
      signedOk = sv.sha256 === r.signedArtifactSha256 && sha256Of(readStoredFile(sv.storageKey)) === sv.sha256;
    } else if (r.signedArtifactKey) {
      const a = await this.prisma.signatureArtifact.findFirst({ where: { requestId: id, storageKey: r.signedArtifactKey } });
      try { signedOk = !!a && a.sha256 === r.signedArtifactSha256 && sha256Of(readStoredFile(a.storageKey)) === a.sha256; } catch { signedOk = false; }
    }
    const ok = chain.ok && versionOk && signedOk !== false;
    return {
      requestId: id, number: r.number, status: r.status, simulation: r.isSimulation, ok,
      checks: { cadenaEventos: chain, versionFirmadaInalterada: versionOk, documentoResultanteIntegro: signedOk },
      validezJuridica: r.isSimulation ? 'NINGUNA (simulación)' : r.status === 'COMPLETADA' ? `Según el proveedor ${r.providerCode} y la modalidad ${r.signatureMode}` : 'No firmado',
    };
  }

  /** Descarga de un artefacto de la solicitud (comprobante simulado o documento firmado), con verificación SHA-256. */
  async artifact(id: string, artifactId: string, user: AuthenticatedUser | null) {
    const r = await this.loadRequest(id, user);
    const a = await this.prisma.signatureArtifact.findFirst({ where: { id: artifactId, requestId: id } });
    if (!a) throw new NotFoundException('Artefacto no encontrado');
    const buffer = readStoredFile(a.storageKey);
    if (sha256Of(buffer) !== a.sha256) throw new ConflictException('Integridad comprometida: el artefacto no coincide con su SHA-256 registrado. No se entrega.');
    await this.prisma.$transaction((tx) => this.event(tx, id, 'ARTEFACTO_DESCARGADO', 'INTERNO', user?.email ?? null, { artefacto: a.id, tipo: a.kind, sha256: a.sha256 }));
    return { buffer, mimeType: a.mimeType, fileName: `${a.isSimulation ? 'SIMULACION_SIN_VALIDEZ_' : ''}${r.number}_${safeFileName(a.fileName)}`, sha256: a.sha256, simulation: a.isSimulation };
  }

  async evidence(id: string, user: AuthenticatedUser | null) {
    const request = await this.get(id, user);
    const events = await this.prisma.signatureEvent.findMany({ where: { requestId: id }, orderBy: { seq: 'asc' } });
    return { request, events, verification: await this.verify(id, user) };
  }

  /** Estado agregado de firma de un documento (oficial): las simulaciones nunca cuentan. */
  async documentSignatureStatus(documentId: string) {
    const official = await this.prisma.signatureRequest.findFirst({ where: { documentId, isSimulation: false, status: 'COMPLETADA' }, orderBy: { completedAt: 'desc' } });
    return { signed: !!official, requestNumber: official?.number ?? null };
  }

  static readonly ACTIVE = ACTIVE_STATUSES;
  static readonly FINAL = FINAL_STATUSES;
}
