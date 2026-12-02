import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { DocumentManagementService } from './document-management.service.js';
import { deliveryChannelAllowed, nextDeliveryStatus } from './rules.js';
import type { ConsentDto, RevokeConsentDto } from './dto.js';

/**
 * GPR-GD — entrega de documentos (emisión → entrega → recepción) y consentimiento para la
 * documentación laboral electrónica. El estado de la entrega es independiente del estado del
 * documento y de su firma: una liquidación se emite, entrega y recibe aunque no se firme, y el pago
 * no depende de ninguna de estas etapas.
 */
@Injectable()
export class DocumentDeliveryService {
  constructor(private readonly prisma: PrismaService, private readonly gd: DocumentManagementService) {}

  private async loadDelivery(id: string, user: AuthenticatedUser | null) {
    const d = await this.prisma.documentDelivery.findUnique({ where: { id }, include: { document: { select: { isSimulation: true, status: true } } } });
    if (!d) throw new NotFoundException('Entrega no encontrada');
    await this.gd.assertScope(user, d.legalEntityId);
    return d;
  }

  async list(documentId: string, user: AuthenticatedUser | null) {
    const doc = await this.prisma.employeeDocument.findUnique({ where: { id: documentId } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.gd.assertScope(user, doc.legalEntityId);
    return this.prisma.documentDelivery.findMany({ where: { documentId }, orderBy: { createdAt: 'desc' }, include: { version: { select: { versionNumber: true, sha256: true } }, consent: { select: { status: true, grantedAt: true } } } });
  }

  /** Emisión de una versión (por defecto la vigente). Una entrega activa por versión. */
  async issue(documentId: string, versionId: string | undefined, user: AuthenticatedUser | null, opts: { simulation?: boolean } = {}) {
    const doc = await this.prisma.employeeDocument.findUnique({ where: { id: documentId } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.gd.assertScope(user, doc.legalEntityId);
    if (doc.status !== 'VIGENTE') throw new BadRequestException('Solo se emiten documentos vigentes');
    if (!!opts.simulation !== doc.isSimulation) throw new BadRequestException(doc.isSimulation ? 'Las entregas de documentos de simulación se operan desde la simulación' : 'Un documento oficial no admite entregas simuladas');
    const version = versionId
      ? await this.prisma.employeeDocumentVersion.findFirst({ where: { id: versionId, documentId } })
      : await this.prisma.employeeDocumentVersion.findUnique({ where: { documentId_versionNumber: { documentId, versionNumber: doc.currentVersionNumber } } });
    if (!version) throw new NotFoundException('Versión no encontrada');
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (!doc.employeeId) throw new BadRequestException('La entrega con acuse de recibo aplica a documentos del expediente de un colaborador');
        const d = await tx.documentDelivery.create({ data: { documentId, versionId: version.id, employeeId: doc.employeeId, legalEntityId: doc.legalEntityId, status: 'EMITIDO', issuedBy: user?.email ?? null, isSimulation: doc.isSimulation } });
        await this.gd.audit(tx, { documentId, versionId: version.id, employeeId: doc.employeeId, legalEntityId: doc.legalEntityId, action: 'EMISION', user, detail: { entrega: d.id, simulacion: doc.isSimulation } });
        return d;
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('La versión ya tiene una entrega activa');
      throw e;
    }
  }

  /** Entrega por un canal: el electrónico exige consentimiento vigente del colaborador. */
  async deliver(id: string, channel: string, user: AuthenticatedUser | null, opts: { simulation?: boolean } = {}) {
    const d = await this.loadDelivery(id, user);
    this.assertMode(d.isSimulation, opts.simulation);
    const consent = await this.prisma.electronicDocumentConsent.findFirst({ where: { employeeId: d.employeeId, legalEntityId: d.legalEntityId, status: { not: 'REVOCADO' } } });
    const allowed = deliveryChannelAllowed(channel, consent);
    if (!allowed.ok) throw new BadRequestException(`${allowed.reason}${consent?.alternativeChannel ? ` (canal alternativo informado: ${consent.alternativeChannel})` : ''}`);
    const status = this.transition(d.status, 'ENTREGAR');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.documentDelivery.update({ where: { id }, data: { status, channel, consentId: channel === 'ELECTRONICO' ? consent!.id : null, deliveredAt: new Date(), deliveredBy: user?.email ?? null } });
      await this.gd.audit(tx, { documentId: d.documentId, versionId: d.versionId, employeeId: d.employeeId, legalEntityId: d.legalEntityId, action: 'ENTREGA', user, detail: { canal: channel, simulacion: d.isSimulation } });
      return updated;
    });
  }

  /** Acuse de recepción con su evidencia. */
  async receive(id: string, evidence: string, user: AuthenticatedUser | null, opts: { simulation?: boolean } = {}) {
    const d = await this.loadDelivery(id, user);
    this.assertMode(d.isSimulation, opts.simulation);
    const status = this.transition(d.status, 'RECIBIR');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.documentDelivery.update({ where: { id }, data: { status, receivedAt: new Date(), receiptEvidence: evidence, ...(d.deliveredAt ? {} : { deliveredAt: new Date(), deliveredBy: user?.email ?? null }) } });
      await this.gd.audit(tx, { documentId: d.documentId, versionId: d.versionId, employeeId: d.employeeId, legalEntityId: d.legalEntityId, action: 'RECEPCION', user, detail: { evidencia: evidence, simulacion: d.isSimulation } });
      return updated;
    });
  }

  async annul(id: string, reason: string, user: AuthenticatedUser | null, opts: { simulation?: boolean } = {}) {
    const d = await this.loadDelivery(id, user);
    this.assertMode(d.isSimulation, opts.simulation);
    const status = this.transition(d.status, 'ANULAR');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.documentDelivery.update({ where: { id }, data: { status, annulledAt: new Date(), annulledBy: user?.email ?? null, annulReason: reason } });
      await this.gd.audit(tx, { documentId: d.documentId, versionId: d.versionId, employeeId: d.employeeId, legalEntityId: d.legalEntityId, action: 'ANULACION_ENTREGA', user, detail: { motivo: reason } });
      return updated;
    });
  }

  private assertMode(isSimulation: boolean, simulation?: boolean) {
    if (isSimulation !== !!simulation) throw new BadRequestException(isSimulation ? 'Las entregas simuladas se operan solo desde la simulación' : 'Una entrega oficial no se opera desde la simulación');
  }

  private transition(current: string, action: 'ENTREGAR' | 'RECIBIR' | 'ANULAR') {
    try { return nextDeliveryStatus(current, action); } catch (e) { throw new ConflictException((e as Error).message); }
  }

  // ── Consentimiento para documentación laboral electrónica ─────────────────────────────────
  async consents(employeeId: string, user: AuthenticatedUser | null) {
    const scope = await this.gd.scope(user);
    return this.prisma.electronicDocumentConsent.findMany({ where: { employeeId, ...(scope ? { legalEntityId: { in: scope } } : {}) }, orderBy: { grantedAt: 'desc' }, include: { legalEntity: { select: { name: true } } } });
  }

  async registerConsent(employeeId: string, dto: ConsentDto, user: AuthenticatedUser) {
    await this.gd.assertScope(user, dto.legalEntityId);
    if (dto.status === 'RECHAZADO' && !dto.alternativeChannel) throw new BadRequestException('Si el colaborador no consiente, indique el canal alternativo de entrega');
    if (dto.status === 'OTORGADO' && !dto.email) throw new BadRequestException('El consentimiento electrónico requiere el correo de recepción');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const c = await tx.electronicDocumentConsent.create({ data: { employeeId, legalEntityId: dto.legalEntityId, status: dto.status, email: dto.email ?? null, alternativeChannel: dto.alternativeChannel ?? null, evidence: dto.evidence, recordedBy: user.email } });
        await this.gd.audit(tx, { employeeId, legalEntityId: dto.legalEntityId, action: 'CONSENTIMIENTO', user, detail: { estado: dto.status, canalAlternativo: dto.alternativeChannel ?? null, evidencia: dto.evidence } });
        return c;
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Ya existe un consentimiento vigente para el colaborador y la empresa: revóquelo antes de registrar otro');
      throw e;
    }
  }

  async revokeConsent(id: string, dto: RevokeConsentDto, user: AuthenticatedUser) {
    const c = await this.prisma.electronicDocumentConsent.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Consentimiento no encontrado');
    await this.gd.assertScope(user, c.legalEntityId);
    if (c.status === 'REVOCADO') throw new ConflictException('El consentimiento ya fue revocado');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.electronicDocumentConsent.update({ where: { id }, data: { status: 'REVOCADO', revokedAt: new Date(), revokeReason: dto.reason, alternativeChannel: dto.alternativeChannel ?? c.alternativeChannel } });
      await this.gd.audit(tx, { employeeId: c.employeeId, legalEntityId: c.legalEntityId, action: 'REVOCACION_CONSENTIMIENTO', user, detail: { motivo: dto.reason } });
      return updated;
    });
  }
}
