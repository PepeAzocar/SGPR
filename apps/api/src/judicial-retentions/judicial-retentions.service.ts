import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { DocumentManagementService, type Upload } from '../document-management/document-management.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { validateFile } from '../medical-leaves/private-storage.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { currentApplications, judicialFindings } from './rj-findings.js';
import { activationIssues, canTransition, computeRetentions, isDuplicate, ledgerStatus, segregationIssue, termsIssues, type BaseCode, type Modality, type OrderState, type OrderType, type ResolutionKind } from './rj-rules.js';

type U = AuthenticatedUser;
type Tx = Prisma.TransactionClient;
const D = (v: string | number | Prisma.Decimal) => new Prisma.Decimal(v);
const date = (d: string) => new Date(`${d}T00:00:00.000Z`);
const ref = (u: U) => ({ userId: u.userId, email: u.email, employeeId: u.employeeId });
const OPEN = ['RECIBIDA', 'OBSERVADA', 'VALIDADA', 'VIGENTE', 'PENDIENTE_ACLARACION', 'SUSPENDIDA'];

export interface ResolutionDto { kind: ResolutionKind; resolutionNumber: string; resolutionDate: string; notificationDate: string; legalEffectDate: string; firstPayrollPeriod: string; validTo?: string; modality?: Modality; value?: string; baseCode?: BaseCode; installments?: number; conditions?: string }
export interface OrderDto { legalEntityId: string; employeeId: string; contractId?: string; type: OrderType; court: string; rit?: string; ruc?: string; appliesToFees?: boolean; replacesOrderId?: string; resolution: ResolutionDto }
export interface PayeeDto { holderName: string; holderRut: string; bankId: string; accountType: string; accountNumber: string; evidence: string }
export interface SimulationDto { orderId: string; period: string; totalHaberes: string; imponible: string; tributable: string; legalDeductions: string }

/** Gestión de Retenciones Judiciales: registro jurídico, doble control, control de nómina, pagos y auditoría. */
@Injectable()
export class JudicialRetentionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityService,
    private readonly scope: EmployerScopeService,
    private readonly documents: DocumentManagementService,
    private readonly outbox: IntegrationOutboxService,
    private readonly parameters: LegalParameterResolverService,
  ) {}

  private require(u: U, code: string) { if (!hasEffectivePermission(u, code)) throw new ForbiddenException(`Requiere el permiso ${code}`); }
  private event(db: Tx | PrismaService, e: { orderId?: string | null; employeeId?: string | null; entity: string; entityId: string; action: string; from?: string | null; to?: string | null; detail?: Prisma.InputJsonValue }, u: U) {
    return db.rjEvent.create({ data: { orderId: e.orderId ?? null, employeeId: e.employeeId ?? null, entity: e.entity, entityId: e.entityId, action: e.action, fromStatus: e.from ?? null, toStatus: e.to ?? null, detail: e.detail, performedBy: u.email } });
  }
  private async order(id: string) {
    const o = await this.prisma.rjOrder.findUnique({ where: { id }, include: { resolutions: { orderBy: { version: 'asc' } }, payees: { orderBy: { createdAt: 'desc' } } } });
    if (!o) throw new NotFoundException('Obligación no encontrada');
    await this.scope.assert([o.legalEntityId]);
    return o;
  }
  private async resolution(id: string) {
    const r = await this.prisma.rjResolution.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Resolución no encontrada');
    return { r, o: await this.order(r.orderId) };
  }
  private notify(tx: Tx, o: { id: string; employeeId: string }, r: { id: string; legalEffectDate: Date; validTo: Date | null }, u: U) {
    return this.outbox.record(tx, { aggregateId: o.employeeId, sourceType: 'JUDICIAL_RETENTION', sourceTable: 'rj_resolucion', sourceId: r.id, operation: 'UPDATE', effectiveFrom: r.legalEffectDate, effectiveTo: r.validTo, version: r.id, payload: { obligacion: o.id }, recordedBy: u.email });
  }
  private checkDates(d: ResolutionDto) {
    if (d.notificationDate < d.resolutionDate) throw new BadRequestException('La notificación no puede ser anterior a la resolución');
    if (d.validTo && d.validTo < d.legalEffectDate) throw new BadRequestException('La vigencia termina antes de producir efectos');
    const issues = termsIssues({ kind: d.kind, modality: d.modality ?? null, value: d.value ?? null, baseCode: d.baseCode ?? null });
    if (issues.length) throw new BadRequestException(issues.join(' · '));
  }
  private resolutionData(d: ResolutionDto, version: number, u: U) {
    return {
      version, kind: d.kind, resolutionNumber: d.resolutionNumber, resolutionDate: date(d.resolutionDate), notificationDate: date(d.notificationDate), legalEffectDate: date(d.legalEffectDate), firstPayrollPeriod: d.firstPayrollPeriod,
      validTo: d.validTo ? date(d.validTo) : null, modality: d.modality ?? null, value: d.value ?? null, baseCode: d.baseCode ?? null, installments: d.installments ?? null, conditions: d.conditions ?? null, registeredBy: u.email, registeredByUserId: u.userId,
    };
  }

  // ── Expedientes y resoluciones ──────────────────────────────────────────
  async list(q: { employeeId?: string; status?: string }) {
    const scoped = await this.scope.where('legalEntityId');
    const rows = await this.prisma.rjOrder.findMany({ where: { ...scoped, ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.status ? { status: q.status } : {}) }, orderBy: { number: 'desc' }, take: 300, include: { resolutions: { orderBy: { version: 'desc' }, take: 1 } } });
    const employees = await this.prisma.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.employeeId))] } }, select: { id: true, rut: true, firstName: true, lastName: true } });
    const byId = new Map(employees.map((e) => [e.id, e]));
    return rows.map((r) => ({ ...r, employee: byId.get(r.employeeId) ?? null }));
  }

  async get(id: string, u: U) {
    const o = await this.order(id);
    await this.event(this.prisma, { orderId: o.id, employeeId: o.employeeId, entity: 'OBLIGACION', entityId: o.id, action: 'CONSULTA' }, u);
    const [events, applications, payments, reviews] = await Promise.all([
      this.prisma.rjEvent.findMany({ where: { orderId: id }, orderBy: { performedAt: 'desc' }, take: 200 }),
      currentApplications(this.prisma, { orderId: id }),
      this.prisma.rjPayment.findMany({ where: { orderId: id }, orderBy: { number: 'desc' } }),
      this.prisma.rjLegalReview.findMany({ where: { orderId: id }, orderBy: { createdAt: 'desc' } }),
    ]);
    return { ...o, payees: o.payees.map((p) => ({ ...p, accountNumber: `•••• ${p.accountNumber.slice(-4)}` })), events, applications, payments, reviews };
  }

  async create(d: OrderDto, u: U) {
    this.require(u, 'judicial.manage');
    await this.scope.assert([d.legalEntityId]);
    await this.identity.assertNotOwnEmployees(ref(u), [d.employeeId], 'no puede registrar retenciones judiciales propias');
    if (!d.rit && !d.ruc) throw new BadRequestException('Identifique la causa con RIT o RUC');
    if (d.resolution.kind !== 'INICIAL') throw new BadRequestException('La primera resolución de una obligación es INICIAL');
    this.checkDates(d.resolution);
    if (d.contractId && !(await this.prisma.contract.findFirst({ where: { id: d.contractId, employeeId: d.employeeId, legalEntityId: d.legalEntityId }, select: { id: true } }))) throw new BadRequestException('El contrato no corresponde al colaborador y empresa indicados');
    const siblings = await this.prisma.rjOrder.findMany({ where: { employeeId: d.employeeId, status: { in: OPEN } } });
    const dup = siblings.find((s) => s.id !== d.replacesOrderId && isDuplicate({ rit: d.rit ?? null, ruc: d.ruc ?? null, type: d.type }, s));
    if (dup) throw new ConflictException(`Ya existe la obligación RJ-${dup.number} para esta causa: registre una nueva resolución en ella`);
    if (d.replacesOrderId && !siblings.some((s) => s.id === d.replacesOrderId)) throw new BadRequestException('La obligación sustituida no está abierta para este colaborador');
    return this.prisma.$transaction(async (tx) => {
      const o = await tx.rjOrder.create({ data: { legalEntityId: d.legalEntityId, employeeId: d.employeeId, contractId: d.contractId ?? null, type: d.type, court: d.court, rit: d.rit ?? null, ruc: d.ruc ?? null, appliesToFees: !!d.appliesToFees, replacesOrderId: d.replacesOrderId ?? null, createdBy: u.email, createdByUserId: u.userId, resolutions: { create: this.resolutionData(d.resolution, 1, u) } }, include: { resolutions: true } });
      await this.event(tx, { orderId: o.id, employeeId: o.employeeId, entity: 'OBLIGACION', entityId: o.id, action: 'REGISTRO', to: 'RECIBIDA', detail: { tipo: o.type } }, u);
      if (siblings.length) await tx.rjLegalReview.create({ data: { employeeId: d.employeeId, orderId: o.id, kind: 'PRELACION', detail: `Órdenes concurrentes: ${siblings.map((s) => `RJ-${s.number}`).join(', ')}. Revisar prelación.`, createdBy: u.email } });
      return o;
    });
  }

  async addResolution(orderId: string, d: ResolutionDto, u: U) {
    this.require(u, 'judicial.manage');
    const o = await this.order(orderId);
    if (['SUSTITUIDA', 'FINALIZADA'].includes(o.status)) throw new ConflictException('La obligación está cerrada; los antecedentes se conservan sin cambios');
    if (d.kind === 'INICIAL') throw new BadRequestException('Ya existe la resolución inicial');
    if (o.resolutions.some((r) => r.status === 'REGISTRADA')) throw new ConflictException('Hay una resolución pendiente de aprobación');
    this.checkDates(d);
    const version = Math.max(...o.resolutions.map((r) => r.version)) + 1;
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.rjResolution.create({ data: { ...this.resolutionData(d, version, u), orderId } });
      await this.event(tx, { orderId, employeeId: o.employeeId, entity: 'RESOLUCION', entityId: r.id, action: `REGISTRO_${d.kind}`.slice(0, 30), detail: { version } }, u);
      return r;
    });
  }

  /** La resolución se guarda en Gestión Documental y Expediente Digital (versión y SHA-256). */
  async attachDocument(resolutionId: string, file: Upload | undefined, u: U) {
    this.require(u, 'judicial.manage');
    const { r, o } = await this.resolution(resolutionId);
    if (r.status !== 'REGISTRADA') throw new ConflictException('La resolución ya fue decidida');
    const { mime } = validateFile(file);
    const category = await this.prisma.documentCategory.findFirst({ where: { code: 'RETENCION_JUDICIAL_RESOLUCION' } });
    if (!category) throw new ConflictException('Falta la categoría documental de retenciones judiciales');
    return this.prisma.$transaction(async (tx) => {
      const version = { buffer: file!.buffer, mimeType: mime, originalName: file!.originalname, origin: 'CARGA' };
      let documentId = r.documentId, number: number;
      if (documentId) { await this.documents.addVersion(tx, documentId, version, 'Nueva versión del documento judicial', u.email); const d = await tx.employeeDocument.findUniqueOrThrow({ where: { id: documentId } }); number = d.currentVersionNumber; }
      else { const { document } = await this.documents.createWithVersion(tx, { employeeId: o.employeeId, legalEntityId: o.legalEntityId, categoryId: category.id, title: `Resolución judicial RJ-${o.number} v${r.version}`, sourceType: 'MANUAL', sourceId: r.id, contractId: o.contractId, isOfficial: false, responsibleEmail: u.email } as never, version, u.email); documentId = document.id; number = 1; }
      const v = await tx.employeeDocumentVersion.findUniqueOrThrow({ where: { documentId_versionNumber: { documentId: documentId, versionNumber: number } } });
      const updated = await tx.rjResolution.update({ where: { id: r.id }, data: { documentId, documentVersion: number, documentSha256: v.sha256, documentVerifiedBy: null, documentVerifiedByUserId: null, documentVerifiedAt: null } });
      await this.event(tx, { orderId: o.id, employeeId: o.employeeId, entity: 'RESOLUCION', entityId: r.id, action: 'DOCUMENTO_ADJUNTO', detail: { version: number, sha256: v.sha256 } }, u);
      return updated;
    });
  }

  /** Verificación del respaldo: integridad SHA-256 y persona distinta de quien registró. */
  async verifyDocument(resolutionId: string, u: U) {
    this.require(u, 'judicial.verify');
    const { r, o } = await this.resolution(resolutionId);
    if (!r.documentId) throw new ConflictException('La resolución no tiene documento adjunto');
    if (r.status !== 'REGISTRADA') throw new ConflictException('La resolución ya fue decidida');
    if (r.registeredByUserId === u.userId) throw new ForbiddenException('Segregación de funciones: verifica una persona distinta de quien registró');
    const integrity = await this.documents.integrity(r.documentId, u) as unknown as { versions?: Array<{ version: number; ok: boolean }> } | Array<{ version: number; ok: boolean }>;
    const list = Array.isArray(integrity) ? integrity : integrity.versions ?? [];
    if (!list.find((v) => v.version === r.documentVersion)?.ok) throw new ConflictException('El documento no supera la verificación de integridad SHA-256');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.rjResolution.update({ where: { id: r.id }, data: { documentVerifiedBy: u.email, documentVerifiedByUserId: u.userId, documentVerifiedAt: new Date() } });
      if (o.status === 'RECIBIDA') await tx.rjOrder.update({ where: { id: o.id }, data: { status: 'VALIDADA' } });
      await this.event(tx, { orderId: o.id, employeeId: o.employeeId, entity: 'RESOLUCION', entityId: r.id, action: 'DOCUMENTO_VERIFICADO', from: o.status, to: o.status === 'RECIBIDA' ? 'VALIDADA' : o.status }, u);
      return updated;
    });
  }

  /** Aprobación: la resolución rige solo con respaldo verificado y un aprobador distinto del registrador. */
  async approve(resolutionId: string, u: U) {
    this.require(u, 'judicial.approve');
    const { r, o } = await this.resolution(resolutionId);
    await this.identity.assertNotOwnEmployees(ref(u), [o.employeeId], 'no puede aprobar retenciones judiciales propias');
    if (r.status !== 'REGISTRADA') throw new ConflictException('La resolución ya fue decidida');
    const issues = activationIssues(r, u.userId);
    if (issues.length) throw new ConflictException(issues.join(' · '));
    const to: OrderState = r.kind === 'SUSPENSION' ? 'SUSPENDIDA' : r.kind === 'CESE' ? 'FINALIZADA' : 'VIGENTE';
    if (o.status !== to && !canTransition(o.status as OrderState, to)) throw new ConflictException(`No se puede pasar de ${o.status} a ${to}`);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.rjResolution.update({ where: { id: r.id }, data: { status: 'APROBADA', approvedBy: u.email, approvedByUserId: u.userId, approvedAt: new Date() } });
      await tx.rjOrder.update({ where: { id: o.id }, data: { status: to } });
      await this.event(tx, { orderId: o.id, employeeId: o.employeeId, entity: 'RESOLUCION', entityId: r.id, action: 'APROBACION', from: o.status, to, detail: { version: r.version, sha256: r.documentSha256 } }, u);
      await this.notify(tx, o, r, u);
      if (o.replacesOrderId) await this.closeReplaced(tx, o.replacesOrderId, r, u);
      return updated;
    });
  }

  private async closeReplaced(tx: Tx, oldId: string, r: Prisma.RjResolutionGetPayload<object>, u: U) {
    const old = await tx.rjOrder.findUniqueOrThrow({ where: { id: oldId }, include: { resolutions: true } });
    if (['SUSTITUIDA', 'FINALIZADA'].includes(old.status)) return;
    const { id: _i, orderId: _o, version: _v, kind: _k, modality: _m, value: _val, baseCode: _b, installments: _in, createdAt: _c, validTo: _t, status: _s, approvedBy: _ab, approvedByUserId: _au, approvedAt: _aa, ...same } = r;
    const version = Math.max(...old.resolutions.map((x) => x.version)) + 1;
    // Documento y doble control de la resolución sustituta: el cese hereda ese respaldo.
    const cese = await tx.rjResolution.create({ data: { ...same, orderId: oldId, version, kind: 'CESE', status: 'REGISTRADA', conditions: 'Cese por sustitución' } });
    const approved = await tx.rjResolution.update({ where: { id: cese.id }, data: { status: 'APROBADA', approvedBy: u.email, approvedByUserId: u.userId, approvedAt: new Date() } });
    await tx.rjOrder.update({ where: { id: oldId }, data: { status: 'SUSTITUIDA' } });
    await this.event(tx, { orderId: oldId, employeeId: old.employeeId, entity: 'OBLIGACION', entityId: oldId, action: 'SUSTITUCION', from: old.status, to: 'SUSTITUIDA' }, u);
    await this.notify(tx, old, approved, u);
  }

  async reject(resolutionId: string, reason: string, u: U) {
    this.require(u, 'judicial.approve');
    const { r, o } = await this.resolution(resolutionId);
    if (r.status !== 'REGISTRADA') throw new ConflictException('La resolución ya fue decidida');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.rjResolution.update({ where: { id: r.id }, data: { status: 'RECHAZADA', approvedBy: u.email, approvedByUserId: u.userId, approvedAt: new Date() } });
      await this.event(tx, { orderId: o.id, employeeId: o.employeeId, entity: 'RESOLUCION', entityId: r.id, action: 'RECHAZO', detail: { reason } }, u);
      return updated;
    });
  }

  /** Observación o aclaración. Vigencia, suspensión y cese nacen solo de resoluciones aprobadas. */
  async changeState(orderId: string, to: OrderState, reason: string, u: U) {
    this.require(u, 'judicial.manage');
    if (!['OBSERVADA', 'PENDIENTE_ACLARACION', 'RECIBIDA'].includes(to)) throw new BadRequestException('Este estado solo se alcanza aprobando una resolución');
    const o = await this.order(orderId);
    if (!canTransition(o.status as OrderState, to)) throw new ConflictException(`No se puede pasar de ${o.status} a ${to}`);
    return this.prisma.$transaction(async (tx) => {
      await this.event(tx, { orderId, employeeId: o.employeeId, entity: 'OBLIGACION', entityId: orderId, action: 'CAMBIO_ESTADO', from: o.status, to, detail: { reason } }, u);
      return tx.rjOrder.update({ where: { id: orderId }, data: { status: to } });
    });
  }

  // ── Destinatarios ───────────────────────────────────────────────────────
  async addPayee(orderId: string, d: PayeeDto, u: U) {
    this.require(u, 'judicial.manage');
    const o = await this.order(orderId);
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.rjPayee.create({ data: { ...d, orderId, registeredBy: u.email, registeredByUserId: u.userId } });
      await this.event(tx, { orderId, employeeId: o.employeeId, entity: 'DESTINATARIO', entityId: p.id, action: 'REGISTRO_CUENTA' }, u);
      return { ...p, accountNumber: `•••• ${p.accountNumber.slice(-4)}` };
    });
  }

  async verifyPayee(id: string, u: U) {
    this.require(u, 'judicial.verify');
    const p = await this.prisma.rjPayee.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Destinatario no encontrado');
    const o = await this.order(p.orderId);
    if (p.status !== 'PENDIENTE') throw new ConflictException('La cuenta ya fue resuelta');
    if (p.registeredByUserId === u.userId) throw new ForbiddenException('Segregación de funciones: verifica la cuenta una persona distinta de quien la registró');
    return this.prisma.$transaction(async (tx) => {
      await tx.rjPayee.updateMany({ where: { orderId: p.orderId, status: 'VERIFICADA' }, data: { status: 'REEMPLAZADA' } });
      await tx.rjPayee.update({ where: { id }, data: { status: 'VERIFICADA', verifiedBy: u.email, verifiedByUserId: u.userId, verifiedAt: new Date() } });
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'DESTINATARIO', entityId: id, action: 'VERIFICACION_CUENTA' }, u);
      return { ok: true };
    });
  }

  // ── Control, simulación y conciliación ──────────────────────────────────
  async simulate(d: SimulationDto) {
    const o = await this.order(d.orderId);
    const approved = o.resolutions.filter((r) => r.status !== 'RECHAZADA' && r.modality && r.firstPayrollPeriod <= d.period).sort((a, b) => b.version - a.version)[0];
    if (!approved) throw new ConflictException('No hay una versión con términos aplicables a ese período');
    const on = date(`${d.period}-28`);
    const utm = approved.modality === 'UTM' ? await this.parameters.resolveNumber('UTM', on).then((p) => p.value).catch(() => null) : null;
    const seizure = o.type === 'EMBARGO' ? await Promise.all([this.parameters.resolveNumber('UF', on), this.parameters.resolveNumber('RJ_INEMBARGABLE_UF', on)]).then(([a, b]) => a.value.times(b.value)).catch(() => null) : null;
    const outcome = computeRetentions({ period: d.period, utm, seizureExemptAmount: seizure, bases: { totalHaberes: D(d.totalHaberes), imponible: D(d.imponible), tributable: D(d.tributable), legalDeductions: D(d.legalDeductions) }, orders: [{ orderId: o.id, number: o.number, type: o.type as OrderType, modality: approved.modality as Modality, value: D(approved.value!.toString()), baseCode: approved.baseCode as BaseCode | null, resolutionId: approved.id, version: approved.version, resolutionDate: approved.resolutionDate.toISOString().slice(0, 10), payeeId: null, installments: approved.installments, firstPeriod: approved.firstPayrollPeriod }] });
    return { version: approved.version, status: approved.status, simulated: true, blocks: outcome.blocks, legalReview: outcome.legalReview, results: outcome.results.map((r) => ({ ordered: r.ordered.toFixed(0), applied: r.applied.toFixed(0), shortfall: r.shortfall.toFixed(0), formula: r.formula })) };
  }

  /** Por obligación y período: ordenado, descontado, contabilizado, transferido, conciliado y saldo. */
  async ledger(q: { legalEntityId?: string; period?: string }) {
    const scoped = await this.scope.where('legalEntityId');
    const orders = await this.prisma.rjOrder.findMany({ where: { ...scoped, ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}) }, select: { id: true, number: true, type: true, employeeId: true, status: true } });
    const ids = orders.map((o) => o.id);
    const period = q.period ? { periodKey: q.period } : {};
    const [apps, accruals, payments] = await Promise.all([currentApplications(this.prisma, { orderId: { in: ids }, ...period }), this.prisma.rjAccrual.findMany({ where: { orderId: { in: ids }, ...period } }), this.prisma.rjPayment.findMany({ where: { orderId: { in: ids }, status: { not: 'ANULADO' }, ...period } })]);
    const keys = new Set([...apps, ...accruals, ...payments].map((x) => `${x.orderId}|${x.periodKey}`));
    const sum = <T extends { amount?: Prisma.Decimal; applied?: Prisma.Decimal }>(xs: T[]) => xs.reduce((s, x) => s.plus((x.amount ?? x.applied)!), D(0));
    return [...keys].sort().reverse().map((k) => {
      const [orderId, periodKey] = k.split('|');
      const same = <T extends { orderId: string; periodKey: string }>(xs: T[]) => xs.filter((x) => x.orderId === orderId && x.periodKey === periodKey);
      const a = same(apps);
      const ordered = a.find((x) => x.resultType === 'REGULAR')?.ordered ?? D(0);
      const applied = sum(a.filter((x) => x.resultStatus === 'FINAL')), calculated = sum(a), accounted = sum(same(accruals));
      const pay = same(payments), transferred = sum(pay.filter((p) => ['TRANSFERIDO', 'CONCILIADO'].includes(p.status))), conciliated = sum(pay.filter((p) => p.status === 'CONCILIADO'));
      const l = ledgerStatus({ ordered, applied, accounted, transferred, conciliated });
      const o = orders.find((x) => x.id === orderId)!;
      const f = (v: Prisma.Decimal) => v.toFixed(0);
      return { orderId, number: o.number, type: o.type, employeeId: o.employeeId, periodKey, ordered: f(ordered), calculated: f(calculated), applied: f(applied), accounted: f(accounted), transferred: f(transferred), conciliated: f(conciliated), pending: f(l.pending), difference: f(l.difference), status: l.status };
    });
  }

  private async finalApplied(orderId: string, periodKey: string) {
    const rows = (await currentApplications(this.prisma, { orderId, periodKey })).filter((a) => a.resultStatus === 'FINAL');
    return rows.reduce((s, a) => s.plus(a.applied), D(0));
  }

  async accrue(d: { orderId: string; periodKey: string; debitAccount: string; creditAccount: string; evidence: string }, u: U) {
    this.require(u, 'judicial.payment.prepare');
    const o = await this.order(d.orderId);
    const [applied, prior] = await Promise.all([this.finalApplied(d.orderId, d.periodKey), this.prisma.rjAccrual.aggregate({ where: { orderId: d.orderId, periodKey: d.periodKey }, _sum: { amount: true } })]);
    const amount = applied.minus(prior._sum.amount ?? 0);
    if (amount.isZero()) throw new ConflictException('No hay diferencia por contabilizar: se contabiliza solo lo descontado en liquidaciones definitivas');
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.rjAccrual.create({ data: { ...d, amount, createdBy: u.email, createdByUserId: u.userId } });
      await this.event(tx, { orderId: d.orderId, employeeId: o.employeeId, entity: 'CONTABILIZACION', entityId: a.id, action: 'REGISTRO', detail: { monto: amount.toFixed(0), periodo: d.periodKey } }, u);
      return a;
    });
  }

  // ── Pagos: preparación → revisión → autorización → registro → conciliación ──
  async preparePayment(d: { orderId: string; periodKey: string; amount: string }, u: U) {
    this.require(u, 'judicial.payment.prepare');
    const o = await this.order(d.orderId);
    const payee = o.payees.find((p) => p.status === 'VERIFICADA');
    if (!payee) throw new ConflictException('El destinatario no tiene una cuenta verificada');
    const [applied, others] = await Promise.all([this.finalApplied(d.orderId, d.periodKey), this.prisma.rjPayment.aggregate({ where: { orderId: d.orderId, periodKey: d.periodKey, status: { not: 'ANULADO' } }, _sum: { amount: true } })]);
    if (D(d.amount).plus(others._sum.amount ?? 0).greaterThan(applied)) throw new ConflictException(`El pago supera lo descontado en liquidaciones definitivas (${applied.toFixed(0)})`);
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.rjPayment.create({ data: { orderId: d.orderId, periodKey: d.periodKey, amount: d.amount, payeeId: payee.id, preparedBy: u.email, preparedByUserId: u.userId } });
      await this.event(tx, { orderId: d.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: p.id, action: 'PREPARACION', to: 'PREPARADO', detail: { monto: d.amount } }, u);
      return p;
    });
  }

  private async payment(id: string, expected: string) {
    const p = await this.prisma.rjPayment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Pago no encontrado');
    const o = await this.order(p.orderId);
    if (p.status !== expected) throw new ConflictException(`El pago debe estar ${expected}`);
    return { p, o };
  }
  private async advance(id: string, from: string, to: string, data: Prisma.RjPaymentUpdateInput, action: string, u: U, prior: Array<string | null>) {
    const { p, o } = await this.payment(id, from);
    const issue = segregationIssue(prior.length ? prior : [], u.userId) ?? segregationIssue(this.actors(p, from), u.userId);
    if (issue) throw new ForbiddenException(issue);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.rjPayment.update({ where: { id }, data: { ...data, status: to } });
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: id, action, from, to }, u);
      return r;
    });
  }
  private actors(p: Prisma.RjPaymentGetPayload<object>, from: string) { return from === 'TRANSFERIDO' ? [p.registeredByUserId] : from === 'AUTORIZADO' ? [p.authorizedByUserId] : [p.preparedByUserId, p.reviewedByUserId]; }

  review(id: string, u: U) { this.require(u, 'judicial.payment.review'); return this.advance(id, 'PREPARADO', 'REVISADO', { reviewedBy: u.email, reviewedByUserId: u.userId }, 'REVISION', u, []); }
  authorize(id: string, u: U) { this.require(u, 'judicial.payment.authorize'); return this.advance(id, 'REVISADO', 'AUTORIZADO', { authorizedBy: u.email, authorizedByUserId: u.userId }, 'AUTORIZACION', u, []); }

  /** Registra una transferencia ya ejecutada por Tesorería: GPR no envía dinero ni archivos al banco. */
  async register(id: string, d: { bankReference: string; transferDate: string }, file: Upload | undefined, u: U) {
    this.require(u, 'judicial.payment.register');
    const { p, o } = await this.payment(id, 'AUTORIZADO');
    const payee = await this.prisma.rjPayee.findUniqueOrThrow({ where: { id: p.payeeId } });
    if (payee.status !== 'VERIFICADA') throw new ConflictException('La cuenta cambió después de autorizar: prepare un nuevo pago');
    const { mime } = validateFile(file);
    const category = await this.prisma.documentCategory.findFirst({ where: { code: 'RETENCION_JUDICIAL_COMPROBANTE' } });
    if (!category) throw new ConflictException('Falta la categoría documental del comprobante');
    return this.prisma.$transaction(async (tx) => {
      const { document } = await this.documents.createWithVersion(tx, { employeeId: o.employeeId, legalEntityId: o.legalEntityId, categoryId: category.id, title: `Comprobante pago RJ-${o.number} ${p.periodKey}`, sourceType: 'MANUAL', sourceId: p.id, isOfficial: false, responsibleEmail: u.email } as never, { buffer: file!.buffer, mimeType: mime, originalName: file!.originalname, origin: 'CARGA' }, u.email);
      const r = await tx.rjPayment.update({ where: { id }, data: { status: 'TRANSFERIDO', bankReference: d.bankReference, transferDate: date(d.transferDate), receiptDocumentId: document.id, registeredBy: u.email, registeredByUserId: u.userId } });
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: id, action: 'REGISTRO_TRANSFERENCIA', from: 'AUTORIZADO', to: 'TRANSFERIDO', detail: { referencia: d.bankReference } }, u);
      return r;
    });
  }

  conciliate(id: string, evidence: string, u: U) { this.require(u, 'judicial.payment.register'); return this.advance(id, 'TRANSFERIDO', 'CONCILIADO', { conciliatedBy: u.email, conciliatedByUserId: u.userId, conciliatedAt: new Date(), conciliationEvidence: evidence }, 'CONCILIACION', u, []); }

  async cancelPayment(id: string, reason: string, u: U) {
    this.require(u, 'judicial.payment.prepare');
    const p = await this.prisma.rjPayment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Pago no encontrado');
    const o = await this.order(p.orderId);
    if (['TRANSFERIDO', 'CONCILIADO', 'ANULADO'].includes(p.status)) throw new ConflictException('Un pago registrado no se anula');
    return this.prisma.$transaction(async (tx) => {
      await this.event(tx, { orderId: p.orderId, employeeId: o.employeeId, entity: 'PAGO', entityId: id, action: 'ANULACION', from: p.status, to: 'ANULADO', detail: { reason } }, u);
      return tx.rjPayment.update({ where: { id }, data: { status: 'ANULADO', cancelReason: reason } });
    });
  }

  async payments(status?: string) {
    const scoped = await this.scope.where('legalEntityId');
    const ids = (await this.prisma.rjOrder.findMany({ where: scoped, select: { id: true } })).map((o) => o.id);
    return this.prisma.rjPayment.findMany({ where: { orderId: { in: ids }, ...(status ? { status } : {}) }, orderBy: { number: 'desc' }, take: 300 });
  }

  // ── Revisión jurídica y auditoría ───────────────────────────────────────
  async addReview(d: { employeeId: string; orderId?: string; kind: string; detail: string }, u: U) {
    this.require(u, 'judicial.manage');
    if (d.orderId) await this.order(d.orderId);
    const r = await this.prisma.rjLegalReview.create({ data: { ...d, orderId: d.orderId ?? null, createdBy: u.email } });
    await this.event(this.prisma, { orderId: d.orderId, employeeId: d.employeeId, entity: 'REVISION', entityId: r.id, action: 'DERIVACION', detail: { tipo: d.kind } }, u);
    return r;
  }
  reviews(status?: string) { return this.prisma.rjLegalReview.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 300 }); }
  async resolveReview(id: string, resolution: string, u: U) {
    this.require(u, 'judicial.legal.review');
    const r = await this.prisma.rjLegalReview.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Revisión no encontrada');
    if (r.status !== 'ABIERTA') throw new ConflictException('La revisión ya fue resuelta');
    await this.event(this.prisma, { orderId: r.orderId, employeeId: r.employeeId, entity: 'REVISION', entityId: id, action: 'RESOLUCION' }, u);
    return this.prisma.rjLegalReview.update({ where: { id }, data: { status: 'RESUELTA', resolution, resolvedBy: u.email, resolvedAt: new Date() } });
  }

  async runAudit(legalEntityId: string | undefined, u: U) {
    this.require(u, 'judicial.audit');
    if (legalEntityId) await this.scope.assert([legalEntityId]);
    const findings = await judicialFindings(this.prisma, legalEntityId ?? null);
    const body = JSON.stringify(findings);
    return this.prisma.rjAuditRun.create({ data: { ranBy: u.email, legalEntityId: legalEntityId ?? null, findingsCount: findings.length, findings: JSON.parse(body) as Prisma.InputJsonValue, sha256: createHash('sha256').update(body).digest('hex') } });
  }
  auditRuns() { return this.prisma.rjAuditRun.findMany({ orderBy: { ranAt: 'desc' }, take: 30 }); }
  events() { return this.prisma.rjEvent.findMany({ orderBy: { performedAt: 'desc' }, take: 300 }); }
}
