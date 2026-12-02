import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { DocumentManagementService, type Upload } from '../document-management/document-management.service.js';
import { validateFile } from '../medical-leaves/private-storage.js';
import { PayslipPdfService } from '../payroll-results/payslip-pdf.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { blindIndex, lastFour, maskAccount, maskName, maskRun, openJson, sealJson } from './rj-crypto.js';
import { currentApplications } from './rj-findings.js';
import { accountIssues, afterPayment, committed, conciliation, distribute, dueDate, inForce, reviewIssue, type PayModality } from './rj-payment-rules.js';
import { renderCertificate } from './rj-certificate.js';
import { todayCivil } from '../common/time/time.js';

type U = AuthenticatedUser;
type Tx = Prisma.TransactionClient;
const D = (v: string | number | Prisma.Decimal) => new Prisma.Decimal(v);
const date = (d: string) => new Date(`${d}T00:00:00.000Z`);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const today = () => todayCivil();
const ref = (u: U) => ({ userId: u.userId, email: u.email, employeeId: u.employeeId });

export interface BeneficiaryDto { orderId: string; resolutionId: string; relation: string; alimentaryName: string; alimentaryRun: string; receiverName: string; receiverRun: string; sharePct?: string; validFrom: string; validTo?: string; replacesId?: string }
export interface AccountDto { beneficiaryId: string; resolutionId: string; modality: PayModality; productType?: string; bankId?: string; accountNumber?: string; holderName: string; holderRun: string; equivalentInstrument?: string; authorizedOn: string; validFrom: string; validTo?: string }
export interface BeneficiaryData { alimentaryName: string; alimentaryRun: string; receiverName: string; receiverRun: string }
export interface AccountData { accountNumber: string | null; holderName: string; holderRun: string }

/** RJ-02: destinatarios, medios de pago, circuito de pago y certificado. GPR nunca ejecuta transferencias. */
@Injectable()
export class JudicialPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityService,
    private readonly scope: EmployerScopeService,
    private readonly documents: DocumentManagementService,
    private readonly pdf: PayslipPdfService,
  ) {}

  private require(u: U, code: string) { if (!hasEffectivePermission(u, code)) throw new ForbiddenException(`Requiere el permiso ${code}`); }
  private distinct(chain: Array<string | null | undefined>, u: U) { const i = reviewIssue(chain, u.userId); if (i) throw new ForbiddenException(i); }
  private event(db: Tx | PrismaService, e: { orderId: string; employeeId?: string | null; entity: string; entityId: string; action: string; from?: string | null; to?: string | null; detail?: Prisma.InputJsonValue }, u: U) {
    return db.rjEvent.create({ data: { orderId: e.orderId, employeeId: e.employeeId ?? null, entity: e.entity, entityId: e.entityId, action: e.action, fromStatus: e.from ?? null, toStatus: e.to ?? null, detail: e.detail, performedBy: u.email } });
  }
  private async order(id: string) {
    const o = await this.prisma.rjOrder.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Obligación no encontrada');
    await this.scope.assert([o.legalEntityId]);
    return o;
  }
  private async approvedResolution(orderId: string, resolutionId: string) {
    const r = await this.prisma.rjResolution.findFirst({ where: { id: resolutionId, orderId } });
    return r?.status === 'APROBADA' ? r : null;
  }
  private async scopedOrderIds() {
    return (await this.prisma.rjOrder.findMany({ where: await this.scope.where('legalEntityId'), select: { id: true } })).map((o) => o.id);
  }
  private async incident(db: Tx | PrismaService, orderId: string, periodKey: string | null, kind: string, detail: string, u: U) {
    const open = await db.rjIncident.findFirst({ where: { orderId, periodKey, kind, status: 'ABIERTA' } });
    return open ?? db.rjIncident.create({ data: { orderId, periodKey, kind, detail, createdBy: u.email } });
  }
  private async category(code: string) {
    const c = await this.prisma.documentCategory.findFirst({ where: { code } });
    if (!c) throw new ConflictException('Falta la categoría documental de retenciones judiciales');
    return c;
  }
  private async store(tx: Tx, o: { employeeId: string; legalEntityId: string }, title: string, sourceId: string, categoryId: string, file: Upload, mime: string, u: U, existingId?: string | null) {
    if (existingId) {
      await this.documents.addVersion(tx, existingId, { buffer: file.buffer, mimeType: mime, originalName: file.originalname, origin: 'CARGA' }, 'Nueva versión del respaldo', u.email);
      const doc = await tx.employeeDocument.findUniqueOrThrow({ where: { id: existingId } });
      const version = await tx.employeeDocumentVersion.findUniqueOrThrow({ where: { documentId_versionNumber: { documentId: existingId, versionNumber: doc.currentVersionNumber } } });
      return { documentId: existingId, documentVersion: doc.currentVersionNumber, documentSha256: version.sha256 };
    }
    const { document } = await this.documents.createWithVersion(tx, { employeeId: o.employeeId, legalEntityId: o.legalEntityId, categoryId, title, sourceType: 'MANUAL', sourceId, isOfficial: false, responsibleEmail: u.email } as never, { buffer: file.buffer, mimeType: mime, originalName: file.originalname, origin: 'CARGA' }, u.email);
    const v = await tx.employeeDocumentVersion.findUniqueOrThrow({ where: { documentId_versionNumber: { documentId: document.id, versionNumber: 1 } } });
    return { documentId: document.id, documentVersion: 1, documentSha256: v.sha256 };
  }
  private async assertIntegrity(documentId: string | null, version: number | null, u: U) {
    if (!documentId) throw new ConflictException('Falta el documento de respaldo');
    const r = await this.documents.integrity(documentId, u);
    if (!r.versions.find((v) => v.version === version)?.ok) throw new ConflictException('El documento no supera la verificación de integridad SHA-256');
  }

  // ── Destinatarios ───────────────────────────────────────────────────────
  private publicBeneficiary(b: Prisma.RjBeneficiaryGetPayload<object>) { const { dataEnc: _d, personHash: _h, ...rest } = b; return rest; }
  private publicAccount(a: Prisma.RjAccountGetPayload<object>) { const { dataEnc: _d, accountHash: _h, accountLast4, ...rest } = a; return { ...rest, accountMask: maskAccount(accountLast4) }; }

  async overview(orderId?: string) {
    const ids = orderId ? (await this.order(orderId), [orderId]) : await this.scopedOrderIds();
    const [orders, beneficiaries, accounts, banks] = await Promise.all([
      this.prisma.rjOrder.findMany({ where: { id: { in: ids } }, select: { id: true, number: true, type: true, status: true, resolutions: { where: { status: 'APROBADA' }, select: { id: true, version: true, resolutionNumber: true } } } }),
      this.prisma.rjBeneficiary.findMany({ where: { orderId: { in: ids } }, orderBy: { number: 'desc' } }),
      this.prisma.rjAccount.findMany({ where: { orderId: { in: ids } }, orderBy: { number: 'desc' } }),
      this.prisma.bank.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    return { orders, beneficiaries: beneficiaries.map((b) => this.publicBeneficiary(b)), accounts: accounts.map((a) => this.publicAccount(a)), banks };
  }

  async addBeneficiary(d: BeneficiaryDto, u: U) {
    this.require(u, 'judicial.manage');
    const o = await this.order(d.orderId);
    await this.identity.assertNotOwnEmployees(ref(u), [o.employeeId], 'no puede registrar destinatarios de una retención propia');
    if (!(await this.approvedResolution(d.orderId, d.resolutionId))) throw new ConflictException('El destinatario debe nacer de una resolución aprobada de la obligación');
    if (d.validTo && d.validTo < d.validFrom) throw new BadRequestException('La vigencia termina antes de comenzar');
    const personHash = blindIndex(`${d.alimentaryRun}|${d.receiverRun}`);
    const same = await this.prisma.rjBeneficiary.findFirst({ where: { orderId: d.orderId, personHash, status: { in: ['REGISTRADO', 'REVISADO', 'ACTIVO'] }, id: { not: d.replacesId ?? '' } } });
    if (same) throw new ConflictException(`El destinatario ya está registrado en esta obligación (D-${same.number})`);
    if (d.replacesId && !(await this.prisma.rjBeneficiary.findFirst({ where: { id: d.replacesId, orderId: d.orderId, status: 'ACTIVO' } }))) throw new BadRequestException('Solo se sustituye un destinatario activo de la misma obligación');
    const data: BeneficiaryData = { alimentaryName: d.alimentaryName, alimentaryRun: d.alimentaryRun, receiverName: d.receiverName, receiverRun: d.receiverRun };
    return this.prisma.$transaction(async (tx) => {
      const b = await tx.rjBeneficiary.create({ data: { orderId: d.orderId, resolutionId: d.resolutionId, relation: d.relation, dataEnc: sealJson(data), personHash, maskedName: maskName(d.receiverName), maskedRun: maskRun(d.receiverRun), sharePct: d.sharePct ?? null, validFrom: date(d.validFrom), validTo: d.validTo ? date(d.validTo) : null, replacesId: d.replacesId ?? null, registeredBy: u.email, registeredByUserId: u.userId } });
      await this.event(tx, { orderId: d.orderId, employeeId: o.employeeId, entity: 'BENEFICIARIO', entityId: b.id, action: d.replacesId ? 'SUSTITUCION_REGISTRADA' : 'REGISTRO', to: b.status }, u);
      return this.publicBeneficiary(b);
    });
  }

  async attachBeneficiaryDocument(id: string, file: Upload | undefined, u: U) {
    this.require(u, 'judicial.manage');
    const b = await this.prisma.rjBeneficiary.findUnique({ where: { id } });
    if (!b) throw new NotFoundException('Destinatario no encontrado');
    if (b.status !== 'REGISTRADO') throw new ConflictException('El respaldo solo se adjunta antes de la revisión');
    const o = await this.order(b.orderId);
    const { mime } = validateFile(file);
    const category = await this.category('RETENCION_JUDICIAL_DESTINATARIO');
    return this.prisma.$transaction(async (tx) => {
      const doc = await this.store(tx, o, `Habilitante destinatario D-${b.number} RJ-${o.number}`, b.id, category.id, file!, mime, u, b.documentId);
      await tx.rjBeneficiary.update({ where: { id }, data: doc });
      await this.event(tx, { orderId: b.orderId, employeeId: o.employeeId, entity: 'BENEFICIARIO', entityId: id, action: 'DOCUMENTO_ADJUNTO', detail: { sha256: doc.documentSha256 } }, u);
      return { ok: true };
    });
  }

  async reviewBeneficiary(id: string, u: U) {
    this.require(u, 'judicial.verify');
    const b = await this.prisma.rjBeneficiary.findUnique({ where: { id } });
    if (!b) throw new NotFoundException('Destinatario no encontrado');
    const o = await this.order(b.orderId);
    if (b.status !== 'REGISTRADO') throw new ConflictException('El destinatario ya fue revisado');
    this.distinct([b.registeredByUserId], u);
    await this.assertIntegrity(b.documentId, b.documentVersion, u);
    await this.prisma.$transaction(async (tx) => {
      await tx.rjBeneficiary.update({ where: { id }, data: { status: 'REVISADO', reviewedBy: u.email, reviewedByUserId: u.userId, reviewedAt: new Date() } });
      await this.event(tx, { orderId: b.orderId, employeeId: o.employeeId, entity: 'BENEFICIARIO', entityId: id, action: 'REVISION', from: b.status, to: 'REVISADO' }, u);
    });
    return { ok: true };
  }

  async approveBeneficiary(id: string, u: U) {
    this.require(u, 'judicial.approve');
    const b = await this.prisma.rjBeneficiary.findUnique({ where: { id } });
    if (!b) throw new NotFoundException('Destinatario no encontrado');
    const o = await this.order(b.orderId);
    if (b.status !== 'REVISADO') throw new ConflictException('El destinatario debe estar revisado');
    this.distinct([b.registeredByUserId, b.reviewedByUserId], u);
    await this.identity.assertNotOwnEmployees(ref(u), [o.employeeId], 'no puede aprobar destinatarios de una retención propia');
    await this.prisma.$transaction(async (tx) => {
      if (b.replacesId) {
        await tx.rjBeneficiary.update({ where: { id: b.replacesId }, data: { status: 'SUSTITUIDO' } });
        await tx.rjAccount.updateMany({ where: { beneficiaryId: b.replacesId, status: 'ACTIVA' }, data: { status: 'INACTIVA' } });
      }
      await tx.rjBeneficiary.update({ where: { id }, data: { status: 'ACTIVO', approvedBy: u.email, approvedByUserId: u.userId, approvedAt: new Date() } });
      await this.event(tx, { orderId: b.orderId, employeeId: o.employeeId, entity: 'BENEFICIARIO', entityId: id, action: 'APROBACION', from: b.status, to: 'ACTIVO' }, u);
    });
    return { ok: true };
  }

  async rejectRecord(entity: 'beneficiary' | 'account', id: string, reason: string, u: U) {
    this.require(u, 'judicial.approve');
    const row = entity === 'beneficiary' ? await this.prisma.rjBeneficiary.findUnique({ where: { id } }) : await this.prisma.rjAccount.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Registro no encontrado');
    const o = await this.order(row.orderId);
    if (!['REGISTRADO', 'REVISADO', 'REGISTRADA', 'REVISADA'].includes(row.status)) throw new ConflictException('El registro ya fue resuelto');
    await this.prisma.$transaction(async (tx) => {
      if (entity === 'beneficiary') await tx.rjBeneficiary.update({ where: { id }, data: { status: 'RECHAZADO' } });
      else await tx.rjAccount.update({ where: { id }, data: { status: 'RECHAZADA' } });
      await this.event(tx, { orderId: row.orderId, employeeId: o.employeeId, entity: entity === 'beneficiary' ? 'BENEFICIARIO' : 'CUENTA', entityId: id, action: 'RECHAZO', from: row.status, detail: { reason } }, u);
    });
    return { ok: true };
  }

  // ── Cuentas y medios de pago ────────────────────────────────────────────
  async addAccount(d: AccountDto, u: U) {
    this.require(u, 'judicial.manage');
    const b = await this.prisma.rjBeneficiary.findUnique({ where: { id: d.beneficiaryId } });
    if (!b) throw new NotFoundException('Destinatario no encontrado');
    if (!['REGISTRADO', 'REVISADO', 'ACTIVO'].includes(b.status)) throw new ConflictException('El destinatario no está vigente');
    const o = await this.order(b.orderId);
    await this.identity.assertNotOwnEmployees(ref(u), [o.employeeId], 'no puede registrar cuentas de una retención propia');
    const approved = !!(await this.approvedResolution(b.orderId, d.resolutionId));
    const issues = accountIssues({ orderType: o.type, modality: d.modality, productType: d.productType ?? null, bankId: d.bankId ?? null, accountNumber: d.accountNumber ?? null, resolutionId: d.resolutionId, resolutionApproved: approved, equivalentInstrument: d.equivalentInstrument ?? null });
    if (issues.length) throw new ConflictException(issues.join(' · '));
    const accountHash = blindIndex(d.accountNumber ?? `${d.modality}:${d.equivalentInstrument ?? d.resolutionId}`);
    if (await this.prisma.rjAccount.findFirst({ where: { beneficiaryId: d.beneficiaryId, accountHash, status: { in: ['REGISTRADA', 'REVISADA', 'ACTIVA'] } } })) throw new ConflictException('El medio de pago ya está registrado para este destinatario');
    const active = await this.prisma.rjAccount.findFirst({ where: { beneficiaryId: d.beneficiaryId, status: 'ACTIVA' } });
    const data: AccountData = { accountNumber: d.accountNumber ?? null, holderName: d.holderName, holderRun: d.holderRun };
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.rjAccount.create({ data: { orderId: b.orderId, beneficiaryId: b.id, resolutionId: d.resolutionId, modality: d.modality, productType: d.productType ?? null, bankId: d.bankId ?? null, dataEnc: sealJson(data), accountHash, accountLast4: d.accountNumber ? lastFour(d.accountNumber) : null, maskedHolder: maskName(d.holderName), equivalentInstrument: d.equivalentInstrument ?? null, authorizedOn: date(d.authorizedOn), validFrom: date(d.validFrom), validTo: d.validTo ? date(d.validTo) : null, replacesId: active?.id ?? null, registeredBy: u.email, registeredByUserId: u.userId } });
      await this.event(tx, { orderId: b.orderId, employeeId: o.employeeId, entity: 'CUENTA', entityId: a.id, action: active ? 'MODIFICACION_REGISTRADA' : 'REGISTRO', to: a.status }, u);
      return this.publicAccount(a);
    });
  }

  async attachAccountDocument(id: string, file: Upload | undefined, u: U) {
    this.require(u, 'judicial.manage');
    const a = await this.prisma.rjAccount.findUnique({ where: { id } });
    if (!a) throw new NotFoundException('Cuenta no encontrada');
    if (a.status !== 'REGISTRADA') throw new ConflictException('El respaldo solo se adjunta antes de la revisión');
    const o = await this.order(a.orderId);
    const { mime } = validateFile(file);
    const category = await this.category('RETENCION_JUDICIAL_DESTINATARIO');
    return this.prisma.$transaction(async (tx) => {
      const doc = await this.store(tx, o, `Respaldo medio de pago C-${a.number} RJ-${o.number}`, a.id, category.id, file!, mime, u, a.documentId);
      await tx.rjAccount.update({ where: { id }, data: doc });
      await this.event(tx, { orderId: a.orderId, employeeId: o.employeeId, entity: 'CUENTA', entityId: id, action: 'DOCUMENTO_ADJUNTO', detail: { sha256: doc.documentSha256 } }, u);
      return { ok: true };
    });
  }

  async reviewAccount(id: string, u: U) {
    this.require(u, 'judicial.verify');
    const a = await this.prisma.rjAccount.findUnique({ where: { id } });
    if (!a) throw new NotFoundException('Cuenta no encontrada');
    const o = await this.order(a.orderId);
    if (a.status !== 'REGISTRADA') throw new ConflictException('La cuenta ya fue revisada');
    this.distinct([a.registeredByUserId], u);
    await this.assertIntegrity(a.documentId, a.documentVersion, u);
    await this.prisma.$transaction(async (tx) => {
      await tx.rjAccount.update({ where: { id }, data: { status: 'REVISADA', reviewedBy: u.email, reviewedByUserId: u.userId, reviewedAt: new Date() } });
      await this.event(tx, { orderId: a.orderId, employeeId: o.employeeId, entity: 'CUENTA', entityId: id, action: 'REVISION', from: a.status, to: 'REVISADA' }, u);
    });
    return { ok: true };
  }

  async approveAccount(id: string, u: U) {
    this.require(u, 'judicial.approve');
    const a = await this.prisma.rjAccount.findUnique({ where: { id } });
    if (!a) throw new NotFoundException('Cuenta no encontrada');
    const o = await this.order(a.orderId);
    if (a.status !== 'REVISADA') throw new ConflictException('La cuenta debe estar revisada');
    this.distinct([a.registeredByUserId, a.reviewedByUserId], u);
    const b = await this.prisma.rjBeneficiary.findUniqueOrThrow({ where: { id: a.beneficiaryId } });
    if (b.status !== 'ACTIVO') throw new ConflictException('Primero debe aprobarse el destinatario');
    await this.prisma.$transaction(async (tx) => {
      await tx.rjAccount.updateMany({ where: { beneficiaryId: a.beneficiaryId, status: 'ACTIVA' }, data: { status: 'REEMPLAZADA' } });
      await tx.rjAccount.update({ where: { id }, data: { status: 'ACTIVA', approvedBy: u.email, approvedByUserId: u.userId, approvedAt: new Date() } });
      await tx.rjIncident.updateMany({ where: { orderId: a.orderId, kind: 'SIN_MEDIO_DE_PAGO', status: 'ABIERTA' }, data: { status: 'RESUELTA', resolvedBy: u.email, resolvedAt: new Date(), resolution: `Medio de pago C-${a.number} aprobado` } });
      await this.event(tx, { orderId: a.orderId, employeeId: o.employeeId, entity: 'CUENTA', entityId: id, action: 'APROBACION', from: a.status, to: 'ACTIVA' }, u);
    });
    return { ok: true };
  }

  /** Datos completos solo con permiso explícito; se registra quién consultó, nunca el valor. */
  async reveal(entity: 'beneficiary' | 'account', id: string, u: U) {
    this.require(u, 'judicial.sensitive');
    const row = entity === 'beneficiary' ? await this.prisma.rjBeneficiary.findUnique({ where: { id } }) : await this.prisma.rjAccount.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Registro no encontrado');
    const o = await this.order(row.orderId);
    await this.event(this.prisma, { orderId: row.orderId, employeeId: o.employeeId, entity: entity === 'beneficiary' ? 'BENEFICIARIO' : 'CUENTA', entityId: id, action: 'CONSULTA_DATO_SENSIBLE' }, u);
    return openJson<BeneficiaryData | AccountData>(row.dataEnc);
  }

  // ── Obligación por pagar e instrucciones ────────────────────────────────
  private async finalApplied(orderId: string, periodKey: string) {
    return (await currentApplications(this.prisma, { orderId, periodKey })).filter((a) => a.resultStatus === 'FINAL').reduce((s, a) => s.plus(a.applied), D(0));
  }

  /** Genera la obligación por destinatario. Sin medio autorizado, la retención sigue vigente y se abre incidencia. */
  async generate(d: { orderId: string; periodKey: string }, u: U) {
    this.require(u, 'judicial.payment.prepare');
    const o = await this.order(d.orderId);
    const applied = await this.finalApplied(d.orderId, d.periodKey);
    if (applied.lessThanOrEqualTo(0)) throw new ConflictException('No hay retención en una nómina definitiva de ese período');
    const on = `${d.periodKey}-01`;
    const beneficiaries = (await this.prisma.rjBeneficiary.findMany({ where: { orderId: d.orderId, status: 'ACTIVO' }, orderBy: { number: 'asc' } })).filter((b) => dayOf(b.validFrom) <= `${d.periodKey}-31` && (!b.validTo || dayOf(b.validTo) >= on));
    const split = distribute(applied, beneficiaries.map((b) => ({ id: b.id, pct: b.sharePct })));
    if (split.issue) { await this.incident(this.prisma, d.orderId, d.periodKey, 'SIN_DESTINATARIO', split.issue, u); return { created: 0, incidents: [split.issue] }; }
    const [prior, accounts, resolutions] = await Promise.all([
      this.prisma.rjPayment.findMany({ where: { orderId: d.orderId, periodKey: d.periodKey } }),
      this.prisma.rjAccount.findMany({ where: { orderId: d.orderId, status: 'ACTIVA' } }),
      this.prisma.rjResolution.findMany({ where: { orderId: d.orderId, status: 'APROBADA' }, orderBy: { version: 'desc' } }),
    ]);
    const incidents: string[] = [];
    let created = 0;
    // Tope global: una sustitución de destinatario nunca reabre lo ya instruido a su antecesor.
    let remaining = applied.minus(prior.reduce((s, p) => s.plus(committed(p)), D(0)));
    await this.prisma.$transaction(async (tx) => {
      for (const al of split.allocations) {
        const own = al.amount.minus(prior.filter((p) => p.beneficiaryId === al.id).reduce((s, p) => s.plus(committed(p)), D(0)));
        const residual = Prisma.Decimal.min(own, remaining);
        if (residual.lessThanOrEqualTo(0)) continue;
        remaining = remaining.minus(residual);
        const b = beneficiaries.find((x) => x.id === al.id)!;
        const resolution = resolutions.find((r) => r.id === b.resolutionId) ?? resolutions[0];
        const p = await tx.rjPayment.create({ data: { orderId: d.orderId, periodKey: d.periodKey, beneficiaryId: al.id, amount: residual, status: 'PENDIENTE', resolutionId: resolution?.id ?? null, dueDate: dueDate(d.periodKey, resolutions.find((r) => r.paymentDueDay)?.paymentDueDay) ? date(dueDate(d.periodKey, resolutions.find((r) => r.paymentDueDay)?.paymentDueDay)!) : null, generatedBy: u.email } });
        created++;
        await this.event(tx, { orderId: d.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: p.id, action: 'OBLIGACION_POR_PAGAR', to: 'PENDIENTE', detail: { monto: residual.toFixed(0), periodo: d.periodKey } }, u);
        if (!accounts.some((a) => a.beneficiaryId === al.id)) { const m = `Destinatario D-${b.number} sin medio de pago autorizado: la transferencia queda bloqueada; la retención sigue vigente`; incidents.push(m); await this.incident(tx, d.orderId, d.periodKey, 'SIN_MEDIO_DE_PAGO', m, u); }
      }
    });
    return { created, incidents };
  }

  private async payment(id: string, expected: string[]) {
    const p = await this.prisma.rjPayment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Pago no encontrado');
    const o = await this.order(p.orderId);
    if (!expected.includes(p.status)) throw new ConflictException(`El pago debe estar en estado ${expected.join(' o ')}`);
    return { p, o };
  }
  private async assertPayable(p: Prisma.RjPaymentGetPayload<object>, accountId: string) {
    const a = await this.prisma.rjAccount.findUnique({ where: { id: accountId } });
    if (!a || a.beneficiaryId !== p.beneficiaryId) throw new ConflictException('El medio de pago no corresponde al destinatario');
    if (a.status !== 'ACTIVA') throw new ConflictException('El medio de pago no está activo y verificado: el pago queda bloqueado');
    if (!a.documentId) throw new ConflictException('El medio de pago no tiene respaldo documental');
    if (!inForce(dayOf(a.validFrom), a.validTo ? dayOf(a.validTo) : null, today())) throw new ConflictException('El medio de pago está fuera de vigencia');
    const b = await this.prisma.rjBeneficiary.findUnique({ where: { id: p.beneficiaryId! } });
    if (b?.status !== 'ACTIVO') throw new ConflictException('El destinatario no está autorizado');
    if (p.resolutionId && !(await this.approvedResolution(p.orderId, p.resolutionId))) throw new ConflictException('La resolución no está aprobada');
    return a;
  }
  private async move(id: string, from: string[], to: string, data: Prisma.RjPaymentUpdateInput, action: string, u: U, chain: (p: Prisma.RjPaymentGetPayload<object>) => Array<string | null>) {
    const { p, o } = await this.payment(id, from);
    this.distinct(chain(p), u);
    if (p.accountId) await this.assertPayable(p, p.accountId);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.rjPayment.update({ where: { id }, data: { ...data, status: to } });
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: id, action, from: p.status, to }, u);
      return r;
    });
  }

  async prepare(id: string, u: U) {
    this.require(u, 'judicial.payment.prepare');
    const { p, o } = await this.payment(id, ['PENDIENTE']);
    const active = await this.prisma.rjAccount.findFirst({ where: { beneficiaryId: p.beneficiaryId!, status: 'ACTIVA' } });
    if (!active) { await this.incident(this.prisma, p.orderId, p.periodKey, 'SIN_MEDIO_DE_PAGO', 'Intento de preparar un pago sin medio autorizado y verificado', u); throw new ConflictException('No hay un medio de pago activo y verificado: el pago queda bloqueado'); }
    const a = await this.assertPayable(p, active.id);
    const bank = a.bankId ? await this.prisma.bank.findUnique({ where: { id: a.bankId } }) : null;
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.rjPayment.update({ where: { id }, data: { status: 'PREPARADA', accountId: a.id, accountMask: maskAccount(a.accountLast4), bankName: bank?.name ?? a.modality, preparedBy: u.email, preparedByUserId: u.userId } });
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: id, action: 'PREPARACION', from: 'PENDIENTE', to: 'PREPARADA' }, u);
      return r;
    });
  }
  review(id: string, u: U) { this.require(u, 'judicial.payment.review'); return this.move(id, ['PREPARADA'], 'REVISADA', { reviewedBy: u.email, reviewedByUserId: u.userId }, 'REVISION', u, (p) => [p.preparedByUserId]); }
  authorize(id: string, u: U) { this.require(u, 'judicial.payment.authorize'); return this.move(id, ['REVISADA'], 'AUTORIZADA', { authorizedBy: u.email, authorizedByUserId: u.userId }, 'AUTORIZACION', u, (p) => [p.preparedByUserId, p.reviewedByUserId]); }

  /** Registra que Tesorería envió la orden al banco fuera de GPR. */
  async send(id: string, u: U) {
    this.require(u, 'judicial.payment.register');
    const { p, o } = await this.payment(id, ['AUTORIZADA']);
    this.distinct([p.authorizedByUserId], u);
    await this.assertPayable(p, p.accountId!);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.rjPayment.update({ where: { id }, data: { status: 'ENVIADA', sentBy: u.email, sentByUserId: u.userId, sentAt: new Date() } });
      await tx.rjPaymentMovement.create({ data: { paymentId: id, kind: 'ENVIO', amount: p.amount, movementDate: date(today()), bankName: p.bankName, accountMask: p.accountMask, performedBy: u.email, performedByUserId: u.userId } });
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: id, action: 'ENVIO', from: 'AUTORIZADA', to: 'ENVIADA' }, u);
      return r;
    });
  }

  /** Transferencia o consignación ya efectuada, con comprobante. Admite pagos parciales. */
  async registerPayment(id: string, d: { amount: string; paidOn: string; operationId: string }, file: Upload | undefined, u: U) {
    this.require(u, 'judicial.payment.register');
    const { p, o } = await this.payment(id, ['ENVIADA', 'PARCIAL']);
    this.distinct([p.authorizedByUserId], u);
    const next = afterPayment(p.amount, p.paidAmount, D(d.amount));
    if (next.issue) throw new ConflictException(next.issue);
    await this.assertPayable(p, p.accountId!);
    if (await this.prisma.rjPaymentMovement.findFirst({ where: { kind: 'PAGO', operationId: d.operationId } })) throw new ConflictException('Esa operación bancaria ya fue registrada: posible pago duplicado');
    const { mime } = validateFile(file);
    const category = await this.prisma.documentCategory.findFirst({ where: { code: 'RETENCION_JUDICIAL_COMPROBANTE' } });
    if (!category) throw new ConflictException('Falta la categoría documental del comprobante');
    return this.prisma.$transaction(async (tx) => {
      const doc = await this.store(tx, o, `Comprobante pago ${p.number} RJ-${o.number} ${p.periodKey}`, `${p.id}:${d.operationId}`, category.id, file!, mime, u);
      await tx.rjPaymentMovement.create({ data: { paymentId: id, kind: 'PAGO', amount: d.amount, movementDate: date(d.paidOn), bankName: p.bankName, accountMask: p.accountMask, operationId: d.operationId, documentId: doc.documentId, documentSha256: doc.documentSha256, performedBy: u.email, performedByUserId: u.userId } });
      const r = await tx.rjPayment.update({ where: { id }, data: { status: next.status, paidAmount: next.paid, bankReference: d.operationId, transferDate: date(d.paidOn), receiptDocumentId: doc.documentId, registeredBy: u.email, registeredByUserId: u.userId } });
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: id, action: 'PAGO_REGISTRADO', from: p.status, to: next.status, detail: { monto: d.amount, operacion: d.operationId } }, u);
      return r;
    });
  }

  async reject(id: string, d: { reason: string; operationId?: string }, u: U) {
    this.require(u, 'judicial.payment.register');
    const { p, o } = await this.payment(id, ['ENVIADA', 'PARCIAL']);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.rjPayment.update({ where: { id }, data: { status: 'RECHAZADA', rejectReason: d.reason } });
      await tx.rjPaymentMovement.create({ data: { paymentId: id, kind: 'RECHAZO', amount: p.amount.minus(p.paidAmount), movementDate: date(today()), bankName: p.bankName, accountMask: p.accountMask, operationId: d.operationId ?? null, evidence: d.reason, performedBy: u.email, performedByUserId: u.userId } });
      await this.incident(tx, p.orderId, p.periodKey, 'TRANSFERENCIA_RECHAZADA', `Pago ${p.number} rechazado por el banco; el saldo sigue pendiente`, u);
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: id, action: 'RECHAZO', from: p.status, to: 'RECHAZADA' }, u);
      return r;
    });
  }

  /** Concilia una operación contra la cartola. Una diferencia queda registrada y no concilia. */
  async conciliate(id: string, d: { operationId: string; bankAmount: string; evidence: string }, u: U) {
    this.require(u, 'judicial.payment.register');
    const { p, o } = await this.payment(id, ['PAGADA', 'PARCIAL']);
    const moves = await this.prisma.rjPaymentMovement.findMany({ where: { paymentId: id } });
    const pago = moves.find((m) => m.kind === 'PAGO' && m.operationId === d.operationId);
    if (!pago) throw new NotFoundException('Esa operación no corresponde a este pago');
    if (moves.some((m) => m.kind === 'CONCILIACION' && m.operationId === d.operationId)) throw new ConflictException('La operación ya fue conciliada');
    this.distinct([pago.performedByUserId], u);
    if (!pago.documentId) throw new ConflictException('La operación no tiene comprobante bancario');
    const result = conciliation(p.amount, p.conciliatedAmount, pago.amount, D(d.bankAmount));
    return this.prisma.$transaction(async (tx) => {
      await tx.rjPaymentMovement.create({ data: { paymentId: id, kind: result.ok ? 'CONCILIACION' : 'CONCILIACION_FALLIDA', amount: d.bankAmount, movementDate: date(today()), bankName: p.bankName, accountMask: p.accountMask, operationId: d.operationId, evidence: d.evidence, performedBy: u.email, performedByUserId: u.userId } });
      if (!result.ok) await this.incident(tx, p.orderId, p.periodKey, 'CONCILIACION_INCORRECTA', `Pago ${p.number}: ${result.issue}`, u);
      else await tx.rjPayment.update({ where: { id }, data: { conciliatedAmount: result.conciliated, status: result.status ?? p.status, conciliatedBy: u.email, conciliatedByUserId: u.userId, conciliatedAt: new Date(), conciliationEvidence: d.evidence } });
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: id, action: result.ok ? 'CONCILIACION' : 'CONCILIACION_FALLIDA', from: p.status, to: result.ok ? result.status ?? p.status : p.status }, u);
      return { conciliated: result.ok, issue: result.issue, status: result.ok ? result.status ?? p.status : p.status };
    });
  }

  /** Cierre y acreditación: solo sobre un pago íntegramente conciliado y con otra persona. */
  async close(id: string, u: U) {
    this.require(u, 'judicial.payment.authorize');
    const { p, o } = await this.payment(id, ['CONCILIADA']);
    if (p.closedAt) throw new ConflictException('El pago ya fue acreditado');
    this.distinct([p.conciliatedByUserId], u);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.rjPayment.update({ where: { id }, data: { closedBy: u.email, closedByUserId: u.userId, closedAt: new Date() } });
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: id, action: 'CIERRE_ACREDITACION', from: 'CONCILIADA', to: 'CONCILIADA' }, u);
      return r;
    });
  }

  async cancel(id: string, reason: string, u: U) {
    this.require(u, 'judicial.payment.prepare');
    const { p, o } = await this.payment(id, ['PENDIENTE', 'PREPARADA', 'REVISADA', 'AUTORIZADA']);
    return this.prisma.$transaction(async (tx) => {
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: id, action: 'ANULACION', from: p.status, to: 'ANULADA', detail: { reason } }, u);
      return tx.rjPayment.update({ where: { id }, data: { status: 'ANULADA', cancelReason: reason } });
    });
  }

  async payments(status?: string) {
    const ids = await this.scopedOrderIds();
    const rows = await this.prisma.rjPayment.findMany({ where: { orderId: { in: ids }, ...(status ? { status } : {}) }, orderBy: { number: 'desc' }, take: 300 });
    const [orders, moves] = await Promise.all([this.prisma.rjOrder.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.orderId))] } }, select: { id: true, number: true } }), this.prisma.rjPaymentMovement.findMany({ where: { paymentId: { in: rows.map((r) => r.id) } }, orderBy: { createdAt: 'asc' } })]);
    const num = new Map(orders.map((o) => [o.id, o.number]));
    return rows.map((r) => ({ ...r, orderNumber: num.get(r.orderId), balance: r.amount.minus(r.paidAmount).toFixed(0), movements: moves.filter((m) => m.paymentId === r.id) }));
  }
  async incidents(status = 'ABIERTA') { const ids = await this.scopedOrderIds(); return this.prisma.rjIncident.findMany({ where: { orderId: { in: ids }, status }, orderBy: { createdAt: 'desc' }, take: 300 }); }
  async resolveIncident(id: string, resolution: string, u: U) {
    this.require(u, 'judicial.manage');
    const i = await this.prisma.rjIncident.findUnique({ where: { id } });
    if (!i) throw new NotFoundException('Incidencia no encontrada');
    await this.order(i.orderId);
    return this.prisma.rjIncident.update({ where: { id }, data: { status: 'RESUELTA', resolution, resolvedBy: u.email, resolvedAt: new Date() } });
  }

  // ── Certificado de Cumplimiento ─────────────────────────────────────────
  async certificate(d: { employeeId: string; orderId?: string; periodKey?: string }, u: U) {
    this.require(u, 'judicial.audit');
    const orders = await this.prisma.rjOrder.findMany({ where: { employeeId: d.employeeId, ...(d.orderId ? { id: d.orderId } : {}), ...await this.scope.where('legalEntityId') }, include: { resolutions: { where: { status: 'APROBADA' }, orderBy: { version: 'asc' } } }, orderBy: { number: 'asc' } });
    if (!orders.length) throw new NotFoundException('No hay obligaciones para esos criterios');
    const employee = await this.prisma.employee.findUniqueOrThrow({ where: { id: d.employeeId }, select: { firstName: true, lastName: true, rut: true } });
    const entity = await this.prisma.legalEntity.findUnique({ where: { id: orders[0].legalEntityId }, select: { name: true } });
    const period = d.periodKey ? { periodKey: d.periodKey } : {};
    const sections = [];
    const docIds: string[] = [];
    for (const o of orders) {
      const [apps, accruals, pays] = await Promise.all([currentApplications(this.prisma, { orderId: o.id, ...period }), this.prisma.rjAccrual.findMany({ where: { orderId: o.id, ...period } }), this.prisma.rjPayment.findMany({ where: { orderId: o.id, ...period }, orderBy: { number: 'asc' } })]);
      const moves = await this.prisma.rjPaymentMovement.findMany({ where: { paymentId: { in: pays.map((p) => p.id) } }, orderBy: { createdAt: 'asc' } });
      docIds.push(...o.resolutions.flatMap((r) => (r.documentId ? [r.documentId] : [])), ...moves.flatMap((m) => (m.documentId ? [m.documentId] : [])));
      sections.push({ order: o, apps, accruals, pays, moves });
    }
    const numbers = new Map((await this.prisma.employeeDocument.findMany({ where: { id: { in: docIds } }, select: { id: true, number: true } })).map((x) => [x.id, x.number]));
    const html = renderCertificate({ employerName: entity?.name ?? '', employee: `${employee.firstName} ${employee.lastName}`, run: employee.rut ?? '', periodLabel: d.periodKey ?? 'Todos los períodos', issuedBy: u.email, issuedAt: new Date().toISOString().slice(0, 16).replace('T', ' '), sections, docNumber: (id) => (id ? numbers.get(id) ?? id : '—') });
    const buffer = await this.pdf.renderHtml(html, { legalEntityId: orders[0].legalEntityId });
    const category = await this.category('RETENCION_JUDICIAL_CERTIFICADO');
    const sourceId = `CERT:${d.employeeId}:${d.orderId ?? 'TODAS'}:${d.periodKey ?? 'TODOS'}`;
    const originalName = `Certificado_Retenciones_${d.periodKey ?? 'historico'}.pdf`;
    const o = orders[0];
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.employeeDocument.findFirst({ where: { sourceType: 'MANUAL', sourceId, status: { not: 'ANULADO' } } });
      const version = { buffer, mimeType: 'application/pdf', originalName, origin: 'GENERADO' };
      let id: string;
      if (existing) { await this.documents.addVersion(tx, existing.id, version, 'Nueva emisión del certificado', u.email); id = existing.id; }
      else id = (await this.documents.createWithVersion(tx, { employeeId: d.employeeId, legalEntityId: o.legalEntityId, categoryId: category.id, title: `Certificado de Cumplimiento de Retenciones Judiciales ${d.periodKey ?? ''}`.trim(), sourceType: 'MANUAL', sourceId, isOfficial: false, responsibleEmail: u.email } as never, version, u.email)).document.id;
      const doc = await tx.employeeDocument.findUniqueOrThrow({ where: { id } });
      const v = await tx.employeeDocumentVersion.findUniqueOrThrow({ where: { documentId_versionNumber: { documentId: id, versionNumber: doc.currentVersionNumber } } });
      for (const x of orders) await this.event(tx, { orderId: x.id, employeeId: d.employeeId, entity: 'CERTIFICADO', entityId: id, action: 'EMISION', detail: { version: v.versionNumber, sha256: v.sha256 } }, u);
      return { documentId: id, number: doc.number, version: v.versionNumber, sha256: v.sha256 };
    });
    return result;
  }

  async downloadCertificate(documentId: string, u: U) {
    this.require(u, 'judicial.audit');
    const f = await this.documents.download(documentId, undefined, u);
    return f;
  }
}
