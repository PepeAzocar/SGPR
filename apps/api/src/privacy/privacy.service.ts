import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { privacyFindings } from './privacy-findings.js';
import { canMove, dueDate, extend, incidentCloseIssues, incidentDuties, responseIssues, type DsrKind, type DsrState } from './privacy-rules.js';

type U = AuthenticatedUser;
type Tx = Prisma.TransactionClient;
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const day = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (d: string) => new Date(`${d}T23:59:59.000Z`);
const ref = (u: U) => ({ userId: u.userId, email: u.email, employeeId: u.employeeId });
/** Claves que nunca forman parte de una copia de datos (credenciales, internos o datos de terceros). */
const SECRET_KEYS = /password|hash|token|secret|mfa|photo|createdBy|updatedBy/i;

export interface Actor { userId: string; email: string; employeeId?: string | null }

/** DP-01: gobernanza de protección de datos por empresa. Detecta y documenta; no decide por el responsable. */
@Injectable()
export class PrivacyService {
  constructor(private readonly prisma: PrismaService, private readonly scope: EmployerScopeService, private readonly identity: IdentityService) {}

  private require(u: U, code: string) { if (!hasEffectivePermission(u, code)) throw new ForbiddenException(`Requiere el permiso ${code}`); }
  private async entities() { return this.scope.current(); }

  // ── Empresa, inventario y políticas ────────────────────────────────────
  async overview(legalEntityId?: string) {
    if (legalEntityId) await this.scope.assert([legalEntityId]);
    const where = legalEntityId ? { OR: [{ legalEntityId }, { legalEntityId: null }] } : {};
    const [companies, treatments, classes, policies, entities] = await Promise.all([
      this.prisma.dpCompany.findMany({ where: legalEntityId ? { legalEntityId } : await this.scope.where('legalEntityId') }),
      this.prisma.dpTreatment.findMany({ where, orderBy: [{ code: 'asc' }, { version: 'desc' }] }),
      this.prisma.dpDataClass.findMany({ orderBy: { classCode: 'asc' } }),
      this.prisma.dpPolicy.findMany({ where: legalEntityId ? { legalEntityId } : await this.scope.where('legalEntityId'), orderBy: [{ kind: 'asc' }, { version: 'desc' }], select: { id: true, legalEntityId: true, kind: true, version: true, title: true, sha256: true, status: true, publishedAt: true, publishedBy: true } }),
      this.prisma.legalEntity.findMany({ where: (await this.entities()) ? { id: { in: (await this.entities())! } } : {}, select: { id: true, name: true } }),
    ]);
    return { companies, treatments, classes, policies, entities };
  }
  async saveCompany(d: { legalEntityId: string; regime: 'PRIVADO' | 'PUBLICO'; controllerName: string; legalRepresentative?: string; dpoName?: string; contactChannel: string; processorName?: string; processorContractRef?: string }, u: U) {
    this.require(u, 'privacy.manage'); await this.scope.assert([d.legalEntityId]);
    const data = { regime: d.regime, controllerName: d.controllerName, legalRepresentative: d.legalRepresentative ?? null, dpoName: d.dpoName ?? null, contactChannel: d.contactChannel, processorName: d.processorName ?? null, processorContractRef: d.processorContractRef ?? null, updatedBy: u.email, updatedAt: new Date() };
    return this.prisma.dpCompany.upsert({ where: { legalEntityId: d.legalEntityId }, create: { legalEntityId: d.legalEntityId, ...data }, update: data });
  }
  /** Copia el inventario común a la empresa para adaptarlo; queda por validar. */
  async adoptTreatments(legalEntityId: string, u: U) {
    this.require(u, 'privacy.manage'); await this.scope.assert([legalEntityId]);
    const common = await this.prisma.dpTreatment.findMany({ where: { legalEntityId: null, status: { not: 'RETIRADO' } } });
    const own = await this.prisma.dpTreatment.findMany({ where: { legalEntityId }, select: { code: true } });
    const fresh = common.filter((c) => !own.some((o) => o.code === c.code));
    for (const c of fresh) { const { id: _i, createdAt: _c, validatedBy: _v, validatedByUserId: _vu, validatedAt: _va, evidence: _e, status: _s, ...rest } = c; await this.prisma.dpTreatment.create({ data: { ...rest, legalEntityId, createdBy: u.email } }); }
    return { adopted: fresh.length };
  }
  async newTreatmentVersion(id: string, d: Partial<{ name: string; purpose: string; legalBasis: string; legalReference: string; dataCategories: string; sensitivity: string; dataSubjects: string; recipients: string; transfers: string; retentionYears: number | null; retentionBasis: string }>, u: U) {
    this.require(u, 'privacy.manage');
    const t = await this.prisma.dpTreatment.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Tratamiento no encontrado');
    if (t.legalEntityId) await this.scope.assert([t.legalEntityId]);
    const last = await this.prisma.dpTreatment.findFirst({ where: { code: t.code, legalEntityId: t.legalEntityId }, orderBy: { version: 'desc' } });
    const { id: _i, createdAt: _c, validatedBy: _v, validatedByUserId: _vu, validatedAt: _va, evidence: _e, status: _s, version: _ver, ...rest } = t;
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.dpTreatment.create({ data: { ...rest, ...d, version: last!.version + 1, createdBy: u.email } });
      await tx.dpTreatment.updateMany({ where: { code: t.code, legalEntityId: t.legalEntityId, status: 'VIGENTE', id: { not: created.id } }, data: { status: 'RETIRADO' } });
      return created;
    });
  }
  /** Validación jurídica del tratamiento: deja evidencia y la persona que validó. */
  async validateTreatment(id: string, evidence: string, u: U) {
    this.require(u, 'privacy.manage');
    const t = await this.prisma.dpTreatment.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Tratamiento no encontrado');
    if (t.legalEntityId) await this.scope.assert([t.legalEntityId]);
    if (t.status !== 'POR_VALIDAR') throw new ConflictException('El tratamiento ya fue resuelto');
    if (t.createdBy === u.email) throw new ForbiddenException('Segregación de funciones: valida una persona distinta de quien registró la versión');
    return this.prisma.dpTreatment.update({ where: { id }, data: { status: 'VIGENTE', validatedBy: u.email, validatedByUserId: u.userId, validatedAt: new Date(), evidence } });
  }
  async mapClass(classCode: string, d: { treatmentCode: string; confidentiality: 'INTERNA' | 'CONFIDENCIAL' | 'SENSIBLE'; permission: string; retentionNote: string }, u: U) {
    this.require(u, 'privacy.manage');
    if (!(await this.prisma.payrollDataClass.findUnique({ where: { code: classCode } }))) throw new NotFoundException('Clase de Datos no encontrada');
    return this.prisma.dpDataClass.upsert({ where: { classCode }, create: { classCode, ...d }, update: d });
  }
  async savePolicy(d: { legalEntityId: string; kind: string; title: string; content: string }, u: U) {
    this.require(u, 'privacy.manage'); await this.scope.assert([d.legalEntityId]);
    const last = await this.prisma.dpPolicy.findFirst({ where: { legalEntityId: d.legalEntityId, kind: d.kind }, orderBy: { version: 'desc' } });
    return this.prisma.dpPolicy.create({ data: { ...d, version: (last?.version ?? 0) + 1, sha256: sha(d.content), createdBy: u.email } });
  }
  async publishPolicy(id: string, u: U) {
    this.require(u, 'privacy.manage');
    const p = await this.prisma.dpPolicy.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Política no encontrada');
    await this.scope.assert([p.legalEntityId]);
    if (p.status !== 'BORRADOR') throw new ConflictException('Solo se publica un borrador');
    if (p.createdBy === u.email) throw new ForbiddenException('Segregación de funciones: publica una persona distinta de quien redactó');
    return this.prisma.$transaction(async (tx) => {
      await tx.dpPolicy.updateMany({ where: { legalEntityId: p.legalEntityId, kind: p.kind, status: 'PUBLICADA' }, data: { status: 'RETIRADA' } });
      return tx.dpPolicy.update({ where: { id }, data: { status: 'PUBLICADA', publishedBy: u.email, publishedAt: new Date() } });
    });
  }
  policy(id: string) { return this.prisma.dpPolicy.findUnique({ where: { id } }); }

  // ── Derechos de los titulares ──────────────────────────────────────────
  private event(db: Tx | PrismaService, requestId: string, action: string, by: string, e: { from?: string | null; to?: string | null; detail?: Prisma.InputJsonValue } = {}) {
    return db.dpRequestEvent.create({ data: { requestId, action, fromStatus: e.from ?? null, toStatus: e.to ?? null, detail: e.detail, performedBy: by } });
  }
  /** Registro de una solicitud (desde el Portal, con sesión verificada, o por un operador). */
  async createRequest(d: { legalEntityId: string; employeeId: string; kind: DsrKind; description: string; channel: 'PORTAL' | 'PRESENCIAL' | 'CORREO'; identityMethod: string; decisionRefId?: string }, by: Actor) {
    if (d.description.trim().length < 10) throw new BadRequestException('Describa la solicitud');
    if (d.kind === 'REVISION_DECISION') {
      const dec = d.decisionRefId ? await this.prisma.dpAutomatedDecision.findFirst({ where: { id: d.decisionRefId, employeeId: d.employeeId } }) : null;
      if (!dec) throw new BadRequestException('Indique la decisión automatizada a revisar');
    }
    const due = dueDate(d.kind, day(new Date()));
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.dpRequest.create({ data: { legalEntityId: d.legalEntityId, employeeId: d.employeeId, kind: d.kind, description: d.description, channel: d.channel, identityMethod: d.identityMethod, dueAt: asDate(due), decisionRefId: d.decisionRefId ?? null, createdBy: by.email } });
      if (d.kind === 'REVISION_DECISION') await tx.dpAutomatedDecision.update({ where: { id: d.decisionRefId! }, data: { reviewRequestedAt: new Date(), reviewRequestId: r.id } });
      await this.event(tx, r.id, 'RECEPCION', by.email, { to: 'RECIBIDA', detail: { canal: d.channel, vence: due } });
      return r;
    });
  }
  async createRequestByOperator(d: { legalEntityId: string; employeeId: string; kind: DsrKind; description: string; channel: 'PRESENCIAL' | 'CORREO'; identityMethod: string }, u: U) {
    this.require(u, 'privacy.dsr.manage'); await this.scope.assert([d.legalEntityId]);
    if (!(await this.prisma.contract.findFirst({ where: { employeeId: d.employeeId, legalEntityId: d.legalEntityId }, select: { id: true } }))) throw new BadRequestException('La persona no tiene relación registrada con esa empresa');
    return this.createRequest(d, ref(u) as Actor);
  }
  async requests(q: { status?: string; legalEntityId?: string }) {
    const rows = await this.prisma.dpRequest.findMany({ where: { ...await this.scope.where('legalEntityId'), ...(q.status ? { status: q.status } : {}), ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}) }, orderBy: { number: 'desc' }, take: 300, select: { id: true, number: true, legalEntityId: true, employeeId: true, kind: true, channel: true, status: true, receivedAt: true, dueAt: true, extendedAt: true, decidedAt: true, requiresCorrection: true } });
    const people = await this.prisma.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.employeeId))] } }, select: { id: true, firstName: true, lastName: true } });
    return rows.map((r) => ({ ...r, person: people.find((p) => p.id === r.employeeId) ? `${people.find((p) => p.id === r.employeeId)!.firstName} ${people.find((p) => p.id === r.employeeId)!.lastName}` : null }));
  }
  async request(id: string) {
    const r = await this.prisma.dpRequest.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Solicitud no encontrada');
    await this.scope.assert([r.legalEntityId]);
    const events = await this.prisma.dpRequestEvent.findMany({ where: { requestId: id }, orderBy: { performedAt: 'asc' } });
    const { copy: _c, ...rest } = r;
    return { ...rest, hasCopy: !!r.copy, events };
  }
  async analyze(id: string, u: U) {
    this.require(u, 'privacy.dsr.manage');
    const r = await this.request(id);
    if (!canMove(r.status as DsrState, 'EN_ANALISIS')) throw new ConflictException(`No se puede analizar en estado ${r.status}`);
    return this.prisma.$transaction(async (tx) => { await this.event(tx, id, 'ANALISIS', u.email, { from: r.status, to: 'EN_ANALISIS' }); return tx.dpRequest.update({ where: { id }, data: { status: 'EN_ANALISIS' } }); });
  }
  async extendRequest(id: string, reason: string, u: U) {
    this.require(u, 'privacy.dsr.manage');
    const r = await this.request(id);
    const e = extend(day(r.dueAt), !!r.extendedAt);
    if (!e.ok) throw new ConflictException(e.issue);
    return this.prisma.$transaction(async (tx) => { await this.event(tx, id, 'PRORROGA', u.email, { detail: { reason, vence: e.due } }); return tx.dpRequest.update({ where: { id }, data: { dueAt: asDate(e.due), extendedAt: new Date(), extensionReason: reason } }); });
  }
  /** Propuesta de respuesta. Una rectificación con efecto remuneracional se deriva a corrección de Nómina. */
  async propose(id: string, d: { decision: 'ACOGIDA' | 'ACOGIDA_PARCIAL' | 'RECHAZADA'; response: string; grounds?: string; requiresCorrection?: boolean; correctionRef?: string }, u: U) {
    this.require(u, 'privacy.dsr.manage');
    const r = await this.request(id);
    if (r.status !== 'EN_ANALISIS') throw new ConflictException('La solicitud debe estar en análisis');
    const issues = responseIssues(d.decision, d.response, d.grounds ?? null);
    if (issues.length) throw new BadRequestException(issues.join(' · '));
    if (r.kind === 'RECTIFICACION' && d.requiresCorrection && !d.correctionRef) throw new BadRequestException('Indique la nómina de corrección o el procedimiento que aplicará la rectificación; las liquidaciones definitivas no se alteran');
    const copy = d.decision !== 'RECHAZADA' && (r.kind === 'ACCESO' || r.kind === 'PORTABILIDAD') ? await this.personalCopy(r.employeeId, r.legalEntityId) : null;
    return this.prisma.$transaction(async (tx) => {
      await this.event(tx, id, 'PROPUESTA', u.email, { from: 'EN_ANALISIS', to: 'PROPUESTA', detail: { decision: d.decision } });
      return tx.dpRequest.update({ where: { id }, data: { status: 'PROPUESTA', proposedByUserId: u.userId, response: `${d.decision}\n${d.response}`, grounds: d.grounds ?? null, requiresCorrection: !!d.requiresCorrection, correctionRef: d.correctionRef ?? null, ...(copy ? { copy: copy as Prisma.InputJsonValue } : {}) } });
    });
  }
  /** Decisión final por otra persona; queda la respuesta íntegra y su fecha. */
  async decide(id: string, approve: boolean, u: U) {
    this.require(u, 'privacy.dsr.approve');
    const r = await this.request(id);
    if (r.status !== 'PROPUESTA') throw new ConflictException('No hay propuesta que decidir');
    if (r.proposedByUserId === u.userId) throw new ForbiddenException('Segregación de funciones: decide una persona distinta de quien propuso');
    await this.identity.assertNotOwnEmployees(ref(u), [r.employeeId], 'no puede resolver su propia solicitud');
    if (!approve) return this.prisma.$transaction(async (tx) => { await this.event(tx, id, 'PROPUESTA_DEVUELTA', u.email, { from: 'PROPUESTA', to: 'EN_ANALISIS' }); return tx.dpRequest.update({ where: { id }, data: { status: 'EN_ANALISIS' } }); });
    const decision = (r.response ?? '').split('\n')[0] as DsrState;
    return this.prisma.$transaction(async (tx) => {
      await this.event(tx, id, 'DECISION', u.email, { from: 'PROPUESTA', to: decision, detail: { sha256: sha(r.response ?? '') } });
      if (r.kind === 'REVISION_DECISION' && r.decisionRefId) await tx.dpAutomatedDecision.update({ where: { id: r.decisionRefId }, data: { reviewedBy: u.email, reviewedAt: new Date(), reviewOutcome: (r.response ?? '').slice(0, 2000) } });
      return tx.dpRequest.update({ where: { id }, data: { status: decision, decidedBy: u.email, decidedByUserId: u.userId, decidedAt: new Date() } });
    });
  }
  async close(id: string, u: U) {
    this.require(u, 'privacy.dsr.manage');
    const r = await this.request(id);
    if (!canMove(r.status as DsrState, 'CERRADA')) throw new ConflictException('Solo se cierra una solicitud resuelta');
    return this.prisma.$transaction(async (tx) => { await this.event(tx, id, 'CIERRE', u.email, { from: r.status, to: 'CERRADA' }); return tx.dpRequest.update({ where: { id }, data: { status: 'CERRADA' } }); });
  }

  /** Copia de los datos del titular: propios y por categoría; excluye credenciales y datos de terceros. */
  async personalCopy(employeeId: string, legalEntityId: string) {
    const strip = (o: Record<string, unknown> | null) => (o ? Object.fromEntries(Object.entries(o).filter(([k]) => !SECRET_KEYS.test(k))) : null);
    const [employee, contracts, results, leaves, unions, orders, bank, family, docs] = await Promise.all([
      this.prisma.employee.findUnique({ where: { id: employeeId } }),
      this.prisma.contract.findMany({ where: { employeeId, legalEntityId }, select: { contractNumber: true, startDate: true, endDate: true, weeklyHours: true, baseSalary: true } }),
      this.prisma.payrollResult.findMany({ where: { employeeId, status: 'FINAL', isCurrent: true }, select: { payrollPeriod: { select: { year: true, month: true } }, totalEarnings: true, totalDeductions: true, netAmount: true } }),
      this.prisma.medicalLeave.findMany({ where: { employeeId }, select: { startDate: true, endDate: true, leaveTypeCode: true } }),
      this.prisma.unionAffiliation.findMany({ where: { employeeId }, select: { effectiveFrom: true, effectiveTo: true, status: true } }),
      this.prisma.rjOrder.findMany({ where: { employeeId, legalEntityId }, select: { number: true, type: true, court: true, rit: true, ruc: true, status: true } }),
      this.prisma.employeeBankAccount.findMany({ where: { employeeId }, select: { accountNumber: true, isPrimary: true, status: true, bank: { select: { name: true } } } }),
      this.prisma.familyMember?.count ? this.prisma.familyMember.count({ where: { employeeId } }).catch(() => null) : Promise.resolve(null),
      this.prisma.employeeDocument.findMany({ where: { employeeId, legalEntityId, isSimulation: false }, select: { number: true, title: true, createdAt: true, status: true } }),
    ]);
    return {
      formato: 'gpr.copia-datos.v1', generadoEl: new Date().toISOString(), empresa: legalEntityId,
      aviso: 'Copia de los datos personales del titular registrados en GPR. No incluye credenciales, datos de terceros ni el contenido de documentos, que se solicitan por separado.',
      identificacion: strip(employee as unknown as Record<string, unknown>), contratos: contracts, liquidaciones: results.map((r) => ({ periodo: `${r.payrollPeriod.year}-${String(r.payrollPeriod.month).padStart(2, '0')}`, haberes: r.totalEarnings.toString(), descuentos: r.totalDeductions.toString(), liquido: r.netAmount.toString() })),
      licenciasMedicas: leaves, afiliacionSindical: unions, obligacionesJudiciales: orders, cuentasBancarias: bank.map((b) => ({ banco: b.bank.name, cuenta: `•••• ${b.accountNumber.slice(-4)}`, principal: b.isPrimary, estado: b.status })),
      cargasFamiliaresRegistradas: family, documentos: docs,
    };
  }

  // ── Incidentes, evaluaciones y medidas ─────────────────────────────────
  async incidents() { return this.prisma.dpIncident.findMany({ where: await this.scope.where('legalEntityId'), orderBy: { number: 'desc' }, take: 200 }); }
  async createIncident(d: { legalEntityId: string; title: string; description: string; detectedAt: string; categories: string; titularesCount?: number; sensitive: boolean; minors: boolean; financial: boolean; riskReasonable: boolean }, u: U) {
    this.require(u, 'privacy.incident.manage'); await this.scope.assert([d.legalEntityId]);
    return this.prisma.$transaction(async (tx) => {
      const i = await tx.dpIncident.create({ data: { ...d, detectedAt: new Date(d.detectedAt), titularesCount: d.titularesCount ?? null, createdBy: u.email } });
      await tx.dpIncidentEvent.create({ data: { incidentId: i.id, action: 'REGISTRO', detail: incidentDuties(d), performedBy: u.email } });
      return { ...i, duties: incidentDuties(d) };
    });
  }
  private async incident(id: string) { const i = await this.prisma.dpIncident.findUnique({ where: { id } }); if (!i) throw new NotFoundException('Incidente no encontrado'); await this.scope.assert([i.legalEntityId]); return i; }
  async updateIncident(id: string, d: { reportedAgencyAt?: string; agencyReference?: string; notifiedTitularesAt?: string; notificationEvidence?: string; measures?: string; riskReasonable?: boolean }, u: U) {
    this.require(u, 'privacy.incident.manage');
    const i = await this.incident(id);
    if (i.status === 'CERRADO') throw new ConflictException('El incidente está cerrado');
    return this.prisma.$transaction(async (tx) => {
      await tx.dpIncidentEvent.create({ data: { incidentId: id, action: 'ACTUALIZACION', detail: { campos: Object.keys(d) }, performedBy: u.email } });
      return tx.dpIncident.update({ where: { id }, data: { ...d, reportedAgencyAt: d.reportedAgencyAt ? new Date(d.reportedAgencyAt) : undefined, notifiedTitularesAt: d.notifiedTitularesAt ? new Date(d.notifiedTitularesAt) : undefined, status: 'EVALUADO' } });
    });
  }
  async closeIncident(id: string, u: U) {
    this.require(u, 'privacy.incident.manage');
    const i = await this.incident(id);
    const issues = incidentCloseIssues(i);
    if (issues.length) throw new ConflictException(issues.join(' · '));
    return this.prisma.$transaction(async (tx) => { await tx.dpIncidentEvent.create({ data: { incidentId: id, action: 'CIERRE', performedBy: u.email } }); return tx.dpIncident.update({ where: { id }, data: { status: 'CERRADO', closedBy: u.email, closedAt: new Date() } }); });
  }
  async assessments() { return this.prisma.dpImpactAssessment.findMany({ where: await this.scope.where('legalEntityId'), orderBy: { createdAt: 'desc' } }); }
  async createAssessment(d: { legalEntityId: string; treatmentId: string; description: string; risks: string; measures: string; residualRisk: 'BAJO' | 'MEDIO' | 'ALTO' }, u: U) {
    this.require(u, 'privacy.manage'); await this.scope.assert([d.legalEntityId]);
    if (!(await this.prisma.dpTreatment.findUnique({ where: { id: d.treatmentId } }))) throw new NotFoundException('Tratamiento no encontrado');
    return this.prisma.dpImpactAssessment.create({ data: { ...d, status: 'EN_REVISION', preparedBy: u.email, preparedByUserId: u.userId } });
  }
  async approveAssessment(id: string, u: U) {
    this.require(u, 'privacy.manage');
    const a = await this.prisma.dpImpactAssessment.findUnique({ where: { id } });
    if (!a) throw new NotFoundException('Evaluación no encontrada');
    await this.scope.assert([a.legalEntityId]);
    if (a.status !== 'EN_REVISION') throw new ConflictException('La evaluación no está en revisión');
    if (a.preparedByUserId === u.userId) throw new ForbiddenException('Segregación de funciones: aprueba una persona distinta de quien preparó');
    if (a.residualRisk === 'ALTO') throw new ConflictException('Riesgo residual alto: requiere medidas adicionales antes de aprobar');
    return this.prisma.dpImpactAssessment.update({ where: { id }, data: { status: 'APROBADA', approvedBy: u.email, approvedByUserId: u.userId, approvedAt: new Date() } });
  }
  measures() { return this.prisma.dpMeasure.findMany({ orderBy: [{ status: 'asc' }, { dueOn: 'asc' }] }); }
  async saveMeasure(d: { id?: string; legalEntityId?: string; source: string; title: string; owner: string; dueOn?: string; status?: 'PENDIENTE' | 'EN_CURSO' | 'CUMPLIDA'; evidence?: string }, u: U) {
    this.require(u, 'privacy.manage');
    if (d.status === 'CUMPLIDA' && !d.evidence) throw new BadRequestException('Una medida cumplida requiere evidencia');
    const data = { legalEntityId: d.legalEntityId ?? null, source: d.source, title: d.title, owner: d.owner, dueOn: d.dueOn ? new Date(`${d.dueOn}T00:00:00Z`) : null, status: d.status ?? 'PENDIENTE', evidence: d.evidence ?? null, updatedBy: u.email };
    return d.id ? this.prisma.dpMeasure.update({ where: { id: d.id }, data }) : this.prisma.dpMeasure.create({ data });
  }

  // ── Accesos, decisiones y auditoría ────────────────────────────────────
  async accessLog(q: { userId?: string; employeeId?: string; category?: string }) {
    return this.prisma.dpAccess.findMany({ where: { ...(q.userId ? { userId: q.userId } : {}), ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.category ? { category: q.category } : {}) }, orderBy: { createdAt: 'desc' }, take: 500 });
  }
  async decisions(employeeId?: string) { return this.prisma.dpAutomatedDecision.findMany({ where: employeeId ? { employeeId } : {}, orderBy: { createdAt: 'desc' }, take: 300 }); }
  async runAudit(legalEntityId: string | undefined, u: U) {
    this.require(u, 'privacy.audit');
    if (legalEntityId) await this.scope.assert([legalEntityId]);
    const findings = await privacyFindings(this.prisma, legalEntityId ?? null);
    const body = JSON.stringify(findings);
    return this.prisma.dpAuditRun.create({ data: { ranBy: u.email, legalEntityId: legalEntityId ?? null, findingsCount: findings.length, findings: JSON.parse(body) as Prisma.InputJsonValue, sha256: sha(body) } });
  }
  auditRuns() { return this.prisma.dpAuditRun.findMany({ orderBy: { ranAt: 'desc' }, take: 30 }); }

  // ── Portal del colaborador ─────────────────────────────────────────────
  async myPrivacy(employeeId: string, legalEntityIds: string[]) {
    const [policies, requests, decisions, companies] = await Promise.all([
      this.prisma.dpPolicy.findMany({ where: { legalEntityId: { in: legalEntityIds }, status: 'PUBLICADA' }, select: { id: true, legalEntityId: true, kind: true, version: true, title: true, publishedAt: true, sha256: true } }),
      this.prisma.dpRequest.findMany({ where: { employeeId }, orderBy: { number: 'desc' }, select: { id: true, number: true, kind: true, status: true, receivedAt: true, dueAt: true, decidedAt: true, response: true, grounds: true, copy: true, legalEntityId: true } }),
      this.prisma.dpAutomatedDecision.findMany({ where: { employeeId }, orderBy: { createdAt: 'desc' }, take: 50 }),
      this.prisma.dpCompany.findMany({ where: { legalEntityId: { in: legalEntityIds } }, select: { legalEntityId: true, controllerName: true, contactChannel: true, dpoName: true } }),
    ]);
    const decided = (s: string) => ['ACOGIDA', 'ACOGIDA_PARCIAL', 'RECHAZADA', 'CERRADA'].includes(s);
    return { policies, companies, decisions, requests: requests.map((r) => ({ ...r, response: decided(r.status) ? r.response?.split('\n').slice(1).join('\n') ?? null : null, grounds: decided(r.status) ? r.grounds : null, hasCopy: decided(r.status) && !!r.copy, copy: undefined })) };
  }
  async myCopy(employeeId: string, requestId: string) {
    const r = await this.prisma.dpRequest.findFirst({ where: { id: requestId, employeeId } });
    if (!r || !r.copy || !['ACOGIDA', 'ACOGIDA_PARCIAL', 'CERRADA'].includes(r.status)) throw new NotFoundException('No hay copia disponible para esta solicitud');
    return r.copy;
  }
}
