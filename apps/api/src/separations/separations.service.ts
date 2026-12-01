import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { DocumentManagementService, type Upload } from '../document-management/document-management.service.js';
import { LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { validateFile } from '../medical-leaves/private-storage.js';
import { maskAccount } from '../judicial-retentions/rj-crypto.js';
import { PayslipPdfService } from '../payroll-results/payslip-pdf.service.js';
import { addDays, type Day } from '../portal/engine/days.js';
import { VacationService } from '../portal/services/vacation.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { declarationHtml, noticeHtml, settlementHtml } from './fin-documents.js';
import { separationFindings } from './fin-findings.js';
import { addBusinessDays, calculate, canMove, causeBlockedByLeave, chainIssue, CONTROLS, controlIssues, EXCLUDED_REGIMES, feriadoCalendarDays, installmentIssues, paymentAfter, previsionalState, type CalcInput, type CalcResult, type CaseState, type Deduction, type ExtraItem, type RuleRef } from './fin-rules.js';

type U = AuthenticatedUser;
type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
type Case = Prisma.FinCaseGetPayload<object>;
const D = (v: string | number | Prisma.Decimal) => new Prisma.Decimal(v);
const date = (d: string) => new Date(`${d}T00:00:00.000Z`);
const dayOf = (d: Date): Day => d.toISOString().slice(0, 10);
const ref = (u: U) => ({ userId: u.userId, email: u.email, employeeId: u.employeeId });
const DEFAULT_LEVELS = [{ level: 1, name: 'Jefe de Unidad', permission: 'finiquito.approve.l1' }, { level: 2, name: 'Director de Personas', permission: 'finiquito.approve.l2' }];
const FINANCE = { name: 'Finanzas', permission: 'finiquito.approve.finance' };
const FROZEN: CaseState[] = ['RATIFICADO', 'EN_PAGO', 'CONCILIADO', 'CERRADO', 'RECHAZADO'];

export interface CaseDto { legalEntityId: string; employeeId: string; contractId: string; establishment?: string; recognizedFrom?: string; proposedEnd: string; causeCode: string; grounds: string; legalNotes?: string }
export interface CalcDto { fixedMonthly?: string; variableLast3?: string[]; afcDecision?: 'IMPUTA' | 'NO_IMPUTA'; afcCertificateAmount?: string; extras?: ExtraItem[]; deductions?: Deduction[] }

/** FIN-01: expediente de desvinculación desde la solicitud hasta el cierre. GPR no ratifica ni transfiere. */
@Injectable()
export class SeparationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityService,
    private readonly scope: EmployerScopeService,
    private readonly documents: DocumentManagementService,
    private readonly contracts: ContractsService,
    private readonly vacations: VacationService,
    private readonly parameters: LegalParameterResolverService,
    private readonly pdf: PayslipPdfService,
  ) {}

  private require(u: U, code: string) { if (!hasEffectivePermission(u, code)) throw new ForbiddenException(`Requiere el permiso ${code}`); }
  private event(db: Db, c: Pick<Case, 'id' | 'cycle'>, action: string, u: U, e: { from?: string | null; to?: string | null; detail?: Prisma.InputJsonValue } = {}) {
    return db.finEvent.create({ data: { caseId: c.id, cycle: c.cycle, action, fromStatus: e.from ?? null, toStatus: e.to ?? null, detail: e.detail, performedBy: u.email } });
  }
  private async load(id: string): Promise<Case> {
    const c = await this.prisma.finCase.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Expediente no encontrado');
    await this.scope.assert([c.legalEntityId]);
    return c;
  }
  private async move(db: Db, c: Case, to: CaseState, action: string, u: U, detail?: Prisma.InputJsonValue) {
    if (!canMove(c.status as CaseState, to)) throw new ConflictException(`No se puede pasar de ${c.status} a ${to}`);
    await this.event(db, c, action, u, { from: c.status, to, detail });
    return db.finCase.update({ where: { id: c.id }, data: { status: to } });
  }
  private async category(code: string) {
    const c = await this.prisma.documentCategory.findFirst({ where: { code } });
    if (!c) throw new ConflictException('Falta la categoría documental de finiquitos');
    return c.id;
  }
  private async upload(tx: Tx, c: Case, title: string, sourceId: string, file: Upload, mime: string, u: U, categoryId: string) {
    const { document } = await this.documents.createWithVersion(tx, { employeeId: c.employeeId, legalEntityId: c.legalEntityId, categoryId, title, sourceType: 'MANUAL', sourceId, isOfficial: false, responsibleEmail: u.email } as never, { buffer: file.buffer, mimeType: mime, originalName: file.originalname, origin: 'CARGA' }, u.email);
    const v = await tx.employeeDocumentVersion.findUniqueOrThrow({ where: { documentId_versionNumber: { documentId: document.id, versionNumber: 1 } } });
    return { documentId: document.id, sha256: v.sha256 };
  }
  private async evidence(tx: Tx, c: Case, title: string, sourceId: string, file: Upload | undefined, u: U) {
    const { mime } = validateFile(file);
    return this.upload(tx, c, title, sourceId, file!, mime, u, await this.category('FINIQUITO_ANTECEDENTE'));
  }
  /** Documento generado: cada emisión es una versión nueva con SHA-256 en Gestión Documental. */
  private async generated(c: Case, kind: string, title: string, html: string, u: U) {
    const buffer = await this.pdf.renderHtml(html, { legalEntityId: c.legalEntityId });
    const categoryId = await this.category('FINIQUITO_DOCUMENTO');
    const sourceId = `FIN:${c.id}:${kind}`;
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.employeeDocument.findFirst({ where: { sourceType: 'MANUAL', sourceId } });
      const version = { buffer, mimeType: 'application/pdf', originalName: `${kind}_${c.number}.pdf`, origin: 'GENERADO' };
      let id: string;
      if (existing) { await this.documents.addVersion(tx, existing.id, version, `Nueva emisión, ciclo ${c.cycle}`, u.email); id = existing.id; }
      else id = (await this.documents.createWithVersion(tx, { employeeId: c.employeeId, legalEntityId: c.legalEntityId, categoryId, title, sourceType: 'MANUAL', sourceId, isOfficial: false, responsibleEmail: u.email } as never, version, u.email)).document.id;
      const doc = await tx.employeeDocument.findUniqueOrThrow({ where: { id } });
      const v = await tx.employeeDocumentVersion.findUniqueOrThrow({ where: { documentId_versionNumber: { documentId: id, versionNumber: doc.currentVersionNumber } } });
      await tx.finDocument.create({ data: { caseId: c.id, cycle: c.cycle, kind, documentId: id, version: v.versionNumber, sha256: v.sha256, createdBy: u.email } });
      await this.event(tx, c, `DOCUMENTO_${kind}`.slice(0, 40), u, { detail: { version: v.versionNumber, sha256: v.sha256 } });
      return { documentId: id, number: doc.number, version: v.versionNumber, sha256: v.sha256 };
    });
  }

  // ── Matriz normativa ───────────────────────────────────────────────────
  private async rules(regime: string, on: Day): Promise<Record<string, RuleRef>> {
    const rows = await this.prisma.finRule.findMany({ where: { regime, status: { not: 'DEROGADA' }, effectiveFrom: { lte: date(on) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: date(on) } }] }, orderBy: { version: 'asc' } });
    return Object.fromEntries(rows.map((r) => [r.code, { code: r.code, version: r.version, status: r.status, params: r.params as Record<string, unknown> }]));
  }
  async matrix() { const [rules, regimes] = await Promise.all([this.prisma.finRule.findMany({ orderBy: [{ regime: 'asc' }, { code: 'asc' }, { version: 'asc' }] }), this.prisma.finRegime.findMany()]); return { rules, regimes }; }
  async validateRule(id: string, evidence: string, u: U) {
    this.require(u, 'finiquito.legal.validate');
    const r = await this.prisma.finRule.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Regla no encontrada');
    if (r.status !== 'POR_VALIDAR') throw new ConflictException('La regla ya fue resuelta');
    return this.prisma.finRule.update({ where: { id }, data: { status: 'VALIDADA', validatedBy: u.email, validatedByUserId: u.userId, validatedAt: new Date(), evidence } });
  }
  /** Activa el definitivo de un régimen: exige toda su matriz validada y otra persona que la validó. */
  async activateRegime(regime: string, notes: string, u: U) {
    this.require(u, 'finiquito.legal.validate');
    const rows = await this.prisma.finRule.findMany({ where: { regime, status: { not: 'DEROGADA' } } });
    const pending = rows.filter((r) => r.status !== 'VALIDADA');
    if (!rows.length || pending.length) throw new ConflictException(`Quedan ${pending.length} reglas sin validar en ${regime}`);
    if (rows.some((r) => r.validatedByUserId === u.userId)) throw new ForbiddenException('Segregación de funciones: activa una persona distinta de quien validó las reglas');
    return this.prisma.finRegime.update({ where: { regime }, data: { active: true, activatedBy: u.email, activatedByUserId: u.userId, activatedAt: new Date(), notes } });
  }
  async config(legalEntityId: string) { await this.scope.assert([legalEntityId]); return (await this.prisma.finConfig.findUnique({ where: { legalEntityId } })) ?? { legalEntityId, levels: DEFAULT_LEVELS, financeRequired: true }; }
  async saveConfig(d: { legalEntityId: string; levels: Array<{ level: number; name: string; permission: string }>; financeRequired: boolean }, u: U) {
    this.require(u, 'finiquito.legal.validate'); await this.scope.assert([d.legalEntityId]);
    if (d.levels.length < 2) throw new BadRequestException('Se exigen al menos dos niveles de aprobación');
    const levels = d.levels as unknown as Prisma.InputJsonValue;
    return this.prisma.finConfig.upsert({ where: { legalEntityId: d.legalEntityId }, create: { ...d, levels, updatedBy: u.email }, update: { levels, financeRequired: d.financeRequired, updatedBy: u.email } });
  }

  // ── Expediente ─────────────────────────────────────────────────────────
  async list(q: Record<string, string | undefined>) {
    const rows = await this.prisma.finCase.findMany({ where: { ...await this.scope.where('legalEntityId'), ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.status ? { status: q.status } : {}), ...(q.regime ? { regime: q.regime } : {}), ...(q.cause ? { causeCode: q.cause } : {}), ...(q.costCenterId ? { costCenterId: q.costCenterId } : {}), ...(q.establishment ? { establishment: q.establishment } : {}), ...(q.from || q.to ? { proposedEnd: { ...(q.from ? { gte: date(q.from) } : {}), ...(q.to ? { lte: date(q.to) } : {}) } } : {}) }, orderBy: { number: 'desc' }, take: 500 });
    const people = await this.prisma.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.employeeId))] } }, select: { id: true, firstName: true, lastName: true, rut: true } });
    return rows.map((r) => ({ ...r, employee: people.find((p) => p.id === r.employeeId) ?? null }));
  }
  async get(id: string, u: U) {
    const c = await this.load(id);
    await this.event(this.prisma, c, 'CONSULTA', u);
    const w = { where: { caseId: id } };
    const [controls, events, approvals, tasks, calculations, pensions, retentions, ratifications, documents, payments] = await Promise.all([this.prisma.finControl.findMany(w), this.prisma.finEvent.findMany({ ...w, orderBy: { performedAt: 'desc' }, take: 200 }), this.prisma.finApproval.findMany(w), this.prisma.finTask.findMany(w), this.prisma.finCalculation.findMany({ ...w, orderBy: { number: 'desc' } }), this.prisma.finPension.findMany(w), this.prisma.finRetention.findMany(w), this.prisma.finRatification.findMany(w), this.prisma.finDocument.findMany(w), this.payments(id)]);
    return { ...c, controls, events, approvals, tasks, calculations, pensions, retentions, ratifications, documents, payments };
  }
  async create(d: CaseDto, u: U) {
    this.require(u, 'finiquito.manage'); await this.scope.assert([d.legalEntityId]);
    await this.identity.assertNotOwnEmployees(ref(u), [d.employeeId], 'no puede tramitar su propia desvinculación');
    const contract = await this.prisma.contract.findFirst({ where: { id: d.contractId, employeeId: d.employeeId, legalEntityId: d.legalEntityId }, include: { laborRegime: true } });
    if (!contract) throw new BadRequestException('El contrato no corresponde al colaborador y empresa indicados');
    const regime = contract.laborRegime.code;
    if (EXCLUDED_REGIMES.includes(regime)) throw new ConflictException('Los honorarios no ingresan al finiquito laboral sin fundamento jurídico específico');
    const rules = await this.rules(regime, d.proposedEnd);
    if (!rules[`CAUSAL:${d.causeCode}`]) throw new ConflictException(`La causal ${d.causeCode} no procede o no está cargada para el régimen ${regime}`);
    if (d.proposedEnd < dayOf(contract.startDate)) throw new BadRequestException('El término es anterior al ingreso');
    const c = await this.prisma.$transaction(async (tx) => {
      const row = await tx.finCase.create({ data: { legalEntityId: d.legalEntityId, employeeId: d.employeeId, contractId: d.contractId, regime, establishment: d.establishment ?? null, costCenterId: contract.costCenterId, snapshot: { contractNumber: contract.contractNumber, weeklyHours: contract.weeklyHours?.toString() ?? null, baseSalary: contract.baseSalary.toString(), endDate: contract.endDate ? dayOf(contract.endDate) : null }, hiredOn: contract.startDate, recognizedFrom: d.recognizedFrom ? date(d.recognizedFrom) : contract.startDate, proposedEnd: date(d.proposedEnd), causeCode: d.causeCode, grounds: d.grounds, legalNotes: d.legalNotes ?? null, requestedBy: u.email, requestedByUserId: u.userId } });
      await this.event(tx, row, 'SOLICITUD', u, { to: 'SOLICITADO' });
      return row;
    });
    await this.syncControls(c);
    return c;
  }
  private async syncControls(c: Case) {
    const end = c.proposedEnd;
    const [leaves, unions, orders, rules] = await Promise.all([this.prisma.medicalLeave.count({ where: { employeeId: c.employeeId, startDate: { lte: end }, endDate: { gte: end } } }), this.prisma.unionAffiliation.count({ where: { employeeId: c.employeeId, status: 'VIGENTE' } }), this.prisma.rjOrder.count({ where: { employeeId: c.employeeId, status: 'VIGENTE' } }), this.rules(c.regime, dayOf(end))]);
    const auto: Record<string, [string, string]> = {
      LICENCIA_MEDICA: leaves ? [causeBlockedByLeave(c.causeCode, true) ? 'BLOQUEA' : 'ALERTA', `${leaves} licencia(s) registrada(s) a la fecha de término`] : ['OK', 'Sin licencia registrada en GPR a la fecha de término'],
      RETENCIONES_JUDICIALES: orders ? ['ALERTA', `${orders} obligación(es) judicial(es) vigente(s)`] : ['OK', 'Sin obligaciones vigentes en GPR'],
      CAUSAL_REGIMEN: rules[`CAUSAL:${c.causeCode}`] ? ['OK', 'Causal cargada para el régimen'] : ['BLOQUEA', 'Causal no procedente para el régimen'],
      ...(unions ? { FUERO_SINDICAL: ['ALERTA', 'Afiliación sindical vigente: revisar si existe fuero'] as [string, string] } : {}),
    };
    for (const code of CONTROLS) {
      const a = auto[code];
      const existing = await this.prisma.finControl.findUnique({ where: { caseId_code: { caseId: c.id, code } } });
      if (!existing) await this.prisma.finControl.create({ data: { caseId: c.id, code, outcome: a?.[0] ?? 'SIN_REVISAR', detail: a?.[1] ?? null, automatic: !!a } });
      else if (a && !existing.reviewedBy) await this.prisma.finControl.update({ where: { id: existing.id }, data: { outcome: a[0], detail: a[1] } });
    }
  }
  async setControl(caseId: string, code: string, d: { outcome: string; detail: string }, file: Upload | undefined, u: U) {
    this.require(u, 'finiquito.manage');
    const c = await this.load(caseId);
    const row = await this.prisma.finControl.findUnique({ where: { caseId_code: { caseId, code } } });
    if (!row) throw new NotFoundException('Control no encontrado');
    if (row.outcome === 'BLOQUEA' && d.outcome !== 'BLOQUEA' && !file) throw new ConflictException('Levantar un bloqueo exige adjuntar el respaldo, por ejemplo la resolución de desafuero');
    return this.prisma.$transaction(async (tx) => {
      const doc = file ? await this.evidence(tx, c, `Control ${code} expediente ${c.number}`, `FIN:${c.id}:CTRL:${code}:${Date.now()}`, file, u) : null;
      await this.event(tx, c, 'CONTROL', u, { detail: { code, from: row.outcome, to: d.outcome, sha256: doc?.sha256 ?? null } });
      return tx.finControl.update({ where: { id: row.id }, data: { outcome: d.outcome, detail: d.detail, reviewedBy: u.email, reviewedAt: new Date(), ...(doc ? { documentId: doc.documentId } : {}) } });
    });
  }
  /** Cambiar causal, fecha o antecedentes abre un ciclo nuevo: las aprobaciones anteriores dejan de valer. */
  async change(id: string, d: Partial<Pick<CaseDto, 'causeCode' | 'proposedEnd' | 'recognizedFrom' | 'grounds'>> & { reason: string }, u: U) {
    this.require(u, 'finiquito.manage');
    const c = await this.load(id);
    if (FROZEN.includes(c.status as CaseState)) throw new ConflictException('El expediente ya no admite cambios');
    if (d.causeCode && !(await this.rules(c.regime, d.proposedEnd ?? dayOf(c.proposedEnd)))[`CAUSAL:${d.causeCode}`]) throw new ConflictException('Causal no procedente para el régimen');
    const reset = c.status !== 'SOLICITADO';
    const updated = await this.prisma.$transaction(async (tx) => {
      await this.event(tx, c, 'MODIFICACION', u, { detail: { reason: d.reason, before: { causa: c.causeCode, termino: dayOf(c.proposedEnd) }, after: { causa: d.causeCode ?? c.causeCode, termino: d.proposedEnd ?? dayOf(c.proposedEnd) } } });
      return tx.finCase.update({ where: { id }, data: { ...(d.causeCode ? { causeCode: d.causeCode } : {}), ...(d.proposedEnd ? { proposedEnd: date(d.proposedEnd) } : {}), ...(d.recognizedFrom ? { recognizedFrom: date(d.recognizedFrom) } : {}), ...(d.grounds ? { grounds: d.grounds } : {}), ...(reset ? { cycle: c.cycle + 1, status: 'EN_REVISION' } : {}) } });
    });
    await this.syncControls(updated);
    return updated;
  }
  async submit(id: string, u: U) { this.require(u, 'finiquito.manage'); return this.move(this.prisma, await this.load(id), 'EN_REVISION', 'ENVIO_A_REVISION', u); }
  async judicialize(id: string, reason: string, u: U) { this.require(u, 'finiquito.manage'); return this.move(this.prisma, await this.load(id), 'JUDICIALIZADO', 'JUDICIALIZACION', u, { reason }); }

  private async levels(c: Case, stage: string) {
    const cfg = await this.prisma.finConfig.findUnique({ where: { legalEntityId: c.legalEntityId } });
    const base = (cfg?.levels as typeof DEFAULT_LEVELS | undefined) ?? DEFAULT_LEVELS;
    return stage === 'CALCULO' && (cfg?.financeRequired ?? true) ? [...base, { level: base.length + 1, ...FINANCE }] : base;
  }
  private latestDefinitive(c: Case) { return this.prisma.finCalculation.findFirst({ where: { caseId: c.id, kind: 'DEFINITIVO', cycle: c.cycle }, orderBy: { number: 'desc' } }); }

  async decide(id: string, stage: 'SOLICITUD' | 'CALCULO', d: { decision: 'APROBAR' | 'RECHAZAR' | 'OBSERVAR'; comment?: string }, u: U) {
    const c = await this.load(id);
    if ((stage === 'SOLICITUD') !== (c.status === 'EN_REVISION') || (stage === 'CALCULO' && c.status !== 'EN_CALCULO')) throw new ConflictException(`El expediente no está en la etapa de aprobación de ${stage.toLowerCase()}`);
    const levels = await this.levels(c, stage);
    const prior = await this.prisma.finApproval.findMany({ where: { caseId: id, stage, cycle: c.cycle } });
    const next = levels.find((l) => !prior.some((p) => p.level === l.level));
    if (!next) throw new ConflictException('La etapa ya está completa');
    this.require(u, next.permission);
    await this.identity.assertNotOwnEmployees(ref(u), [c.employeeId], 'no puede decidir su propia desvinculación');
    const calc = stage === 'CALCULO' ? await this.latestDefinitive(c) : null;
    if (stage === 'CALCULO' && !calc) throw new ConflictException('No hay cálculo definitivo en este ciclo');
    const issue = chainIssue([...prior.map((p) => p.userId), stage === 'SOLICITUD' ? c.requestedByUserId : calc!.createdByUserId], u.userId);
    if (issue) throw new ForbiddenException(issue);
    const last = next.level === levels[levels.length - 1].level;
    if (d.decision === 'APROBAR' && stage === 'SOLICITUD') {
      const blocks = [...controlIssues(await this.prisma.finControl.findMany({ where: { caseId: id } }))];
      const rules = await this.rules(c.regime, dayOf(c.proposedEnd));
      if (rules[`CAUSAL:${c.causeCode}`]?.status !== 'VALIDADA') blocks.push('Causal pendiente de validación jurídica');
      if (!(await this.prisma.finRegime.findUnique({ where: { regime: c.regime } }))?.active) blocks.push(`El régimen ${c.regime} no está activado`);
      if (!c.grounds.trim() || c.grounds.trim().length < 20) blocks.push('Causal sin fundamento suficiente');
      if (last) { const bad = await this.prisma.finPension.count({ where: { caseId: id, state: 'DEUDA_ACREDITADA' } }); if (bad) blocks.push(`${bad} período(s) con cotizaciones declaradas e impagas acreditadas: riesgo de nulidad del despido`); }
      if (blocks.length) throw new ConflictException(blocks.join(' · '));
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.finApproval.create({ data: { caseId: id, stage, cycle: c.cycle, level: next.level, levelName: next.name, decision: d.decision, comment: d.comment ?? null, calculationId: calc?.id ?? null, userId: u.userId, userEmail: u.email } });
      await this.event(tx, c, `DECISION_${stage}`, u, { detail: { nivel: next.name, decision: d.decision, comentario: d.comment ?? null } });
      if (d.decision === 'RECHAZAR') return stage === 'SOLICITUD' ? this.move(tx, c, 'RECHAZADO', 'RECHAZO', u) : tx.finCase.update({ where: { id }, data: { cycle: c.cycle + 1 } });
      if (d.decision === 'OBSERVAR') { if (stage === 'SOLICITUD') { await this.move(tx, c, 'OBSERVADO', 'OBSERVACION', u); return tx.finCase.update({ where: { id }, data: { cycle: c.cycle + 1 } }); } return tx.finCase.update({ where: { id }, data: { cycle: c.cycle + 1 } }); }
      if (last) return this.move(tx, c, stage === 'SOLICITUD' ? 'APROBADO' : 'PENDIENTE_RATIFICACION', `APROBACION_${stage}`, u);
      return c;
    });
  }
  async backToReview(id: string, u: U) { this.require(u, 'finiquito.manage'); return this.move(this.prisma, await this.load(id), 'EN_REVISION', 'REINGRESO', u); }

  // ── Previsional ────────────────────────────────────────────────────────
  async addPension(caseId: string, d: { institution: string; periodKey: string; declared?: boolean; paid?: boolean; difference?: string }, file: Upload | undefined, u: U) {
    this.require(u, 'finiquito.manage');
    const c = await this.load(caseId);
    return this.prisma.$transaction(async (tx) => {
      const doc = file ? await this.evidence(tx, c, `Certificado ${d.institution} ${d.periodKey}`, `FIN:${c.id}:PREV:${d.institution}:${d.periodKey}`, file, u) : null;
      const state = previsionalState({ declared: d.declared ?? null, paid: d.paid ?? null, certificateId: doc?.documentId ?? null });
      await this.event(tx, c, 'PREVISIONAL', u, { detail: { institucion: d.institution, periodo: d.periodKey, estado: state } });
      return tx.finPension.create({ data: { caseId, institution: d.institution, periodKey: d.periodKey, declared: d.declared ?? null, paid: d.paid ?? null, difference: d.difference ?? null, certificateId: doc?.documentId ?? null, certificateSha256: doc?.sha256 ?? null, state, registeredBy: u.email } });
    });
  }

  // ── Avisos y trámites ──────────────────────────────────────────────────
  private async holidays(from: Day, to: Day) { return new Set((await this.vacations.holidays(from, to)).map((h) => h.date)); }
  private async people(c: Case) {
    const [employee, entity, contract] = await Promise.all([this.prisma.employee.findUniqueOrThrow({ where: { id: c.employeeId }, select: { firstName: true, lastName: true, rut: true } }), this.prisma.legalEntity.findUniqueOrThrow({ where: { id: c.legalEntityId }, select: { name: true } }), this.prisma.contract.findUniqueOrThrow({ where: { id: c.contractId }, select: { contractNumber: true } })]);
    return { employee: `${employee.firstName} ${employee.lastName}`, run: employee.rut ?? '', employer: entity.name, contract: contract.contractNumber };
  }
  /** Genera la carta y los plazos. Generar el documento no da por efectuado ningún trámite. */
  async generateNotice(id: string, d: { noticeGivenOn?: string; settlementMode: string }, u: U) {
    this.require(u, 'finiquito.manage');
    const c = await this.load(id);
    if (c.status !== 'APROBADO') throw new ConflictException('La carta se genera con el expediente aprobado');
    const end = dayOf(c.proposedEnd);
    const rules = await this.rules(c.regime, end);
    const cause = rules[`CAUSAL:${c.causeCode}`];
    const notice = String(cause?.params.notice ?? 'NINGUNO');
    const h = await this.holidays(end, addDays(end, 60));
    const after = (code: string) => { const p = rules[code]?.params as { days: number } | undefined; return p ? addBusinessDays(end, p.days, h) : null; };
    const due = notice === '30_DIAS' ? addDays(end, -30) : notice === 'NINGUNO' ? null : after(`PLAZO:${notice}`);
    const kinds = notice === 'NINGUNO' ? [] : ['AVISO_TRABAJADOR', 'CARTA_CERTIFICADA', 'COPIA_DT'];
    const tasks: Array<[string, Day | null]> = [...kinds.map((k) => [k, due] as [string, Day | null]), ['REGISTRO_TERMINO_DT', due ?? after('PLAZO:FINIQUITO')], ['OTORGAR_FINIQUITO', after('PLAZO:FINIQUITO')]];
    const cRule = await this.prisma.finRule.findFirst({ where: { code: `CAUSAL:${c.causeCode}`, regime: c.regime }, orderBy: { version: 'desc' } });
    const doc = await this.generated(c, 'CARTA_TERMINO', `Carta de término expediente ${c.number}`, noticeHtml({ ...await this.people(c), number: c.number, causeTitle: cRule?.title ?? c.causeCode, article: cRule?.article ?? '', grounds: c.grounds, endDate: end, settlementMode: d.settlementMode }), u);
    await this.prisma.$transaction(async (tx) => {
      for (const [kind, dueDate] of tasks) await tx.finTask.upsert({ where: { caseId_cycle_kind: { caseId: id, cycle: c.cycle, kind } }, create: { caseId: id, cycle: c.cycle, kind, dueDate: dueDate ? date(dueDate) : null }, update: { dueDate: dueDate ? date(dueDate) : null } });
      await tx.finCase.update({ where: { id }, data: { noticeGivenOn: d.noticeGivenOn ? date(d.noticeGivenOn) : null } });
      if (notice === 'NINGUNO') await this.move(tx, c, 'NOTIFICADO', 'SIN_AVISO_LEGAL_EXIGIBLE', u);
    });
    return { ...doc, notice, due };
  }
  async registerTask(id: string, d: { doneOn: string; externalRef: string; responsible: string }, file: Upload | undefined, u: U) {
    this.require(u, 'finiquito.manage');
    const t = await this.prisma.finTask.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Trámite no encontrado');
    const c = await this.load(t.caseId);
    if (t.status !== 'PENDIENTE') throw new ConflictException('El trámite ya fue resuelto');
    return this.prisma.$transaction(async (tx) => {
      const doc = await this.evidence(tx, c, `Comprobante ${t.kind} expediente ${c.number}`, `FIN:${t.id}`, file, u);
      await tx.finTask.update({ where: { id }, data: { status: 'EFECTUADO', doneOn: date(d.doneOn), externalRef: d.externalRef, responsible: d.responsible, documentId: doc.documentId, documentSha256: doc.sha256 } });
      await this.event(tx, c, `TRAMITE_${t.kind}`.slice(0, 40), u, { detail: { referencia: d.externalRef, sha256: doc.sha256 } });
      if (t.kind === 'AVISO_TRABAJADOR' && c.status === 'APROBADO') await this.move(tx, c, 'NOTIFICADO', 'NOTIFICACION', u);
      return { ok: true };
    });
  }
  async skipTask(id: string, reason: string, u: U) {
    this.require(u, 'finiquito.manage');
    const t = await this.prisma.finTask.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Trámite no encontrado');
    if (t.kind === 'AVISO_TRABAJADOR' || t.kind === 'OTORGAR_FINIQUITO') throw new ConflictException('Este trámite no se puede omitir');
    const c = await this.load(t.caseId);
    await this.event(this.prisma, c, 'TRAMITE_NO_APLICA', u, { detail: { tipo: t.kind, reason } });
    return this.prisma.finTask.update({ where: { id }, data: { status: 'NO_APLICA', notes: reason } });
  }
  async applyTermination(id: string, u: U) {
    this.require(u, 'finiquito.manage');
    const c = await this.load(id);
    if (!['NOTIFICADO', 'EN_CALCULO', 'PENDIENTE_RATIFICACION', 'RATIFICADO', 'EN_PAGO', 'CONCILIADO'].includes(c.status)) throw new ConflictException('El término se aplica después de notificar');
    if (c.terminationAppliedAt) throw new ConflictException('El término ya fue aplicado');
    await this.contracts.update(c.contractId, { endDate: c.proposedEnd } as never);
    await this.event(this.prisma, c, 'TERMINO_APLICADO_CONTRATO', u, { detail: { termino: dayOf(c.proposedEnd) } });
    return this.prisma.finCase.update({ where: { id }, data: { terminationAppliedAt: new Date() } });
  }

  // ── Retenciones judiciales sobre el finiquito ──────────────────────────
  async addRetention(caseId: string, d: { orderId: string; component: 'REMUNERACION' | 'INDEMNIZACION' | 'FERIADO'; amount: string; basis: string }, u: U) {
    this.require(u, 'finiquito.calculate');
    const c = await this.load(caseId);
    const o = await this.prisma.rjOrder.findFirst({ where: { id: d.orderId, employeeId: c.employeeId, status: 'VIGENTE' } });
    if (!o) throw new ConflictException('La obligación no está vigente para este colaborador');
    return this.prisma.$transaction(async (tx) => {
      await this.event(tx, c, 'RETENCION_JUDICIAL', u, { detail: { obligacion: `RJ-${o.number}`, componente: d.component, monto: d.amount } });
      return tx.finRetention.create({ data: { caseId, cycle: c.cycle, orderId: d.orderId, component: d.component, amount: d.amount, basis: d.basis, registeredBy: u.email } });
    });
  }
  async judicialDeclaration(id: string, u: U) {
    this.require(u, 'finiquito.manage');
    const c = await this.load(id);
    const orders = await this.prisma.rjOrder.findMany({ where: { employeeId: c.employeeId, status: 'VIGENTE' }, select: { number: true, type: true, court: true, rit: true, ruc: true } });
    const alimony = orders.filter((o) => o.type === 'PENSION_ALIMENTOS');
    return this.generated(c, 'DECLARACION_RJ', `Declaración de retenciones expediente ${c.number}`, declarationHtml({ ...await this.people(c), number: c.number, orders: alimony.map((o) => ({ number: o.number, court: o.court, cause: o.rit ?? o.ruc ?? '' })) }), u);
  }

  // ── Cálculo ────────────────────────────────────────────────────────────
  private async buildInput(c: Case, d: CalcDto): Promise<CalcInput> {
    const end = dayOf(c.proposedEnd), period = end.slice(0, 7);
    const [y, m] = period.split('-').map(Number);
    const [rules, regime, contract, retentions, alimony] = await Promise.all([this.rules(c.regime, end), this.prisma.finRegime.findUnique({ where: { regime: c.regime } }), this.prisma.contract.findUniqueOrThrow({ where: { id: c.contractId }, include: { contractType: { select: { code: true } } } }), this.prisma.finRetention.findMany({ where: { caseId: c.id, cycle: c.cycle } }), this.prisma.rjOrder.count({ where: { employeeId: c.employeeId, status: 'VIGENTE', type: 'PENSION_ALIMENTOS' } })]);
    const orders = await this.prisma.rjOrder.findMany({ where: { id: { in: retentions.map((r) => r.orderId) } }, select: { id: true, number: true } });
    const results = await this.prisma.payrollResult.findMany({ where: { employeeId: c.employeeId, isCurrent: true, status: { in: ['CALCULATED', 'FINAL'] }, resultType: 'REGULAR' }, include: { payrollPeriod: { select: { year: true, month: true } }, details: true, paymentInstructions: true }, orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }], take: 6 });
    const term = results.find((r) => r.payrollPeriod.year === y && r.payrollPeriod.month === m);
    const before = results.filter((r) => r.status === 'FINAL' && (r.payrollPeriod.year < y || (r.payrollPeriod.year === y && r.payrollPeriod.month < m))).slice(0, 3);
    const variable = before.map((r) => r.details.filter((x) => x.conceptType === 'EARNING' && x.pensionable && !x.informative && !x.employerCost && !/^(SUELDO_BASE|GRATIFICACION|HORA|LICENCIA)/.test(x.conceptCode)).reduce((s, x) => s.plus(x.amount), D(0)));
    let feriado: CalcInput['feriado'] = null;
    try {
      const ctx = await this.vacations.context(c.employeeId, c.legalEntityId, end);
      if (ctx.regimeSupported) { const { balance: b } = await this.vacations.vacationBalance(ctx, end); const h = await this.holidays(end, addDays(end, 180)); const pending = Math.max(b.available, 0); feriado = { supported: true, pendingDays: pending, proportionalDays: b.accrued, progressiveDays: b.progressiveAcquired, calendarDays: feriadoCalendarDays(end, pending, h) }; }
      else feriado = { supported: false, pendingDays: 0, proportionalDays: 0, progressiveDays: 0, calendarDays: 0 };
    } catch { feriado = null; }
    const uf = await this.parameters.resolveNumber('UF', date(end)).then((p) => p.value.toString()).catch(() => null);
    const paid = !!term && (term.paymentInstructions.some((p) => p.status !== 'REJECTED') || (await this.prisma.bankTransfer.count({ where: { payrollResultId: term.id, status: { not: 'RECHAZADA' } } })) > 0);
    return {
      regime: c.regime, cause: c.causeCode, causeRule: rules[`CAUSAL:${c.causeCode}`], rules, regimeActive: !!regime?.active, hiredOn: dayOf(c.recognizedFrom), endDate: end, noticeGivenOn: c.noticeGivenOn ? dayOf(c.noticeGivenOn) : null,
      fixedMonthly: d.fixedMonthly ?? contract.baseSalary.toString(), variableLast3: d.variableLast3 ?? (variable.some((v) => v.greaterThan(0)) ? variable.map((v) => v.toString()) : []), uf,
      payroll: term ? { resultId: term.id, gross: term.totalEarnings.toString(), legalDeductions: term.totalLegalDeductions.toString(), net: term.netAmount.toString(), alreadyPaid: paid } : null, feriado,
      afc: { decision: d.afcDecision ?? null, certificateAmount: d.afcCertificateAmount ?? null, indefinite: !/PLAZO|OBRA/i.test(contract.contractType?.code ?? '') },
      extras: d.extras ?? [], deductions: d.deductions ?? [], judicial: retentions.map((r) => ({ orderNumber: orders.find((o) => o.id === r.orderId)!.number, component: r.component as 'REMUNERACION', amount: r.amount.toString(), basis: r.basis })), activeAlimonyOrders: alimony,
    };
  }
  async calculate(id: string, kind: 'SIMULACION' | 'DEFINITIVO', d: CalcDto, u: U) {
    this.require(u, 'finiquito.calculate');
    let c = await this.load(id);
    if (kind === 'DEFINITIVO' && !['NOTIFICADO', 'EN_CALCULO'].includes(c.status)) throw new ConflictException('El cálculo definitivo exige el expediente notificado');
    const input = await this.buildInput(c, d);
    const result: CalcResult = calculate(input);
    if (kind === 'DEFINITIVO' && result.blocks.length) throw new ConflictException(`Cálculo definitivo bloqueado: ${result.blocks.join(' · ')}`);
    const payload = JSON.parse(JSON.stringify({ input: { ...input, rules: undefined, causeRule: undefined }, result })) as { input: Prisma.InputJsonValue; result: Prisma.InputJsonValue };
    const sha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    return this.prisma.$transaction(async (tx) => {
      if (kind === 'DEFINITIVO') {
        if (await tx.finApproval.count({ where: { caseId: id, stage: 'CALCULO', cycle: c.cycle } })) c = await tx.finCase.update({ where: { id }, data: { cycle: c.cycle + 1 } });
        if (c.status === 'NOTIFICADO') c = await this.move(tx, c, 'EN_CALCULO', 'INICIO_CALCULO', u);
      }
      const row = await tx.finCalculation.create({ data: { caseId: id, cycle: c.cycle, kind, input: payload.input, result: payload.result, sha256, createdBy: u.email, createdByUserId: u.userId } });
      await this.event(tx, c, `CALCULO_${kind}`, u, { detail: { calculo: row.number, sha256, liquido: result.totals.liquido } });
      return { ...row, result };
    });
  }

  // ── Finiquito y ratificación ───────────────────────────────────────────
  async generateSettlement(id: string, u: U) {
    this.require(u, 'finiquito.manage');
    const c = await this.load(id);
    if (c.status !== 'PENDIENTE_RATIFICACION') throw new ConflictException('El finiquito se genera con el cálculo aprobado');
    const calc = await this.latestDefinitive(c);
    const cRule = await this.prisma.finRule.findFirst({ where: { code: `CAUSAL:${c.causeCode}`, regime: c.regime }, orderBy: { version: 'desc' } });
    return this.generated(c, 'FINIQUITO', `Finiquito expediente ${c.number}`, settlementHtml({ ...await this.people(c), number: c.number, causeTitle: cRule?.title ?? c.causeCode, article: cRule?.article ?? '', hiredOn: dayOf(c.hiredOn), endDate: dayOf(c.proposedEnd), result: calc!.result as unknown as CalcResult, sha256: calc!.sha256 }), u);
  }
  /** Registra evidencia externa. GPR nunca actúa como ministro de fe ni como la Dirección del Trabajo. */
  async ratify(id: string, d: { mode: 'PRESENCIAL' | 'ELECTRONICA_DT' | 'EXCEPCION'; result: 'ACEPTADO' | 'CON_RESERVA' | 'RECHAZADO' | 'NO_FIRMADO' | 'NO_EXIGIBLE'; ratifiedOn: string; officerName?: string; officerKind?: string; office?: string; reference: string; reservation?: string; paymentDue?: string }, file: Upload | undefined, u: U) {
    this.require(u, 'finiquito.ratify');
    const c = await this.load(id);
    if (c.status !== 'PENDIENTE_RATIFICACION') throw new ConflictException('El expediente no está pendiente de ratificación');
    if (!(await this.prisma.finDocument.count({ where: { caseId: id, cycle: c.cycle, kind: 'FINIQUITO' } }))) throw new ConflictException('Primero debe generarse el finiquito');
    if (d.mode === 'PRESENCIAL' && !['RECHAZADO', 'NO_FIRMADO'].includes(d.result) && (!d.officerName || !d.officerKind || !d.office)) throw new BadRequestException('La ratificación presencial exige identificar al ministro de fe y su oficina');
    if (d.result === 'CON_RESERVA' && !d.reservation) throw new BadRequestException('Indique la reserva de derechos');
    if (d.mode === 'ELECTRONICA_DT' && d.result === 'NO_EXIGIBLE') throw new BadRequestException('El trámite electrónico no admite ese resultado');
    if (d.mode === 'EXCEPCION' && d.result !== 'NO_EXIGIBLE' && d.result !== 'NO_FIRMADO') throw new BadRequestException('La excepción legal solo registra documentos no exigibles o no firmados');
    return this.prisma.$transaction(async (tx) => {
      const doc = await this.evidence(tx, c, `Ratificación expediente ${c.number}`, `FIN:${c.id}:RAT:${c.cycle}:${d.reference}`, file, u);
      await tx.finRatification.create({ data: { caseId: id, cycle: c.cycle, mode: d.mode, result: d.result, ratifiedOn: date(d.ratifiedOn), officerName: d.officerName ?? null, officerKind: d.officerKind ?? null, office: d.office ?? null, reference: d.reference, reservation: d.reservation ?? null, paymentDue: d.paymentDue ? date(d.paymentDue) : null, documentId: doc.documentId, documentSha256: doc.sha256, registeredBy: u.email } });
      await this.event(tx, c, 'RATIFICACION', u, { detail: { modalidad: d.mode, resultado: d.result, referencia: d.reference, sha256: doc.sha256 } });
      if (d.result === 'ACEPTADO' || d.result === 'CON_RESERVA') return this.move(tx, c, 'RATIFICADO', 'RATIFICADO', u);
      if (d.result === 'NO_EXIGIBLE') return this.move(tx, c, 'EN_PAGO', 'EXCEPCION_SIN_RATIFICACION', u);
      return c;
    });
  }

  // ── Pagos ──────────────────────────────────────────────────────────────
  async payments(caseId: string) {
    const rows = await this.prisma.finPayment.findMany({ where: { caseId }, orderBy: { number: 'asc' } });
    const moves = await this.prisma.finPaymentMovement.findMany({ where: { paymentId: { in: rows.map((r) => r.id) } }, orderBy: { createdAt: 'asc' } });
    return rows.map((r) => ({ ...r, balance: r.amount.minus(r.paidAmount).toFixed(0), movements: moves.filter((m) => m.paymentId === r.id) }));
  }
  async allPayments() { const ids = (await this.prisma.finCase.findMany({ where: await this.scope.where('legalEntityId'), select: { id: true, number: true } })); const rows = await this.prisma.finPayment.findMany({ where: { caseId: { in: ids.map((i) => i.id) } }, orderBy: { number: 'desc' }, take: 300 }); const moves = await this.prisma.finPaymentMovement.findMany({ where: { paymentId: { in: rows.map((r) => r.id) } } }); return rows.map((r) => ({ ...r, caseNumber: ids.find((i) => i.id === r.caseId)?.number, balance: r.amount.minus(r.paidAmount).toFixed(0), movements: moves.filter((m) => m.paymentId === r.id) })); }

  /** Separa lo del trabajador de lo que debe enterarse al destinatario judicial. */
  async preparePayments(id: string, d: { method: 'TRANSFERENCIA' | 'VALE_VISTA' | 'OTRO'; installments?: Array<{ amount: string; dueDate: string; interest?: string; readjustment?: string }>; accelerationClause?: string }, u: U) {
    this.require(u, 'finiquito.payment.prepare');
    let c = await this.load(id);
    if (!['RATIFICADO', 'EN_PAGO'].includes(c.status)) throw new ConflictException('El pago se prepara con el finiquito ratificado o legalmente no exigible');
    if (await this.prisma.finPayment.count({ where: { caseId: id, cycle: c.cycle, status: { notIn: ['RECHAZADO', 'ANULADO'] } } })) throw new ConflictException('Ya hay pagos en curso para este cálculo: se evita la duplicidad');
    const calc = await this.latestDefinitive(c);
    if (!calc) throw new ConflictException('No hay cálculo definitivo');
    const result = calc.result as unknown as CalcResult;
    const installments = d.installments?.length ? d.installments : [{ amount: result.totals.liquido, dueDate: '' }];
    if (d.installments?.length) { if (!(await this.prisma.finRatification.count({ where: { caseId: id, cycle: c.cycle, result: { in: ['ACEPTADO', 'CON_RESERVA'] } } }))) throw new ConflictException('El pago en cuotas exige un finiquito ratificado'); const issues = installmentIssues(result.totals.liquido, d.installments.map((x) => ({ amount: x.amount, dueDate: x.dueDate })), d.accelerationClause ?? null); if (issues.length) throw new ConflictException(issues.join(' · ')); }
    const retentions = await this.prisma.finRetention.findMany({ where: { caseId: id, cycle: c.cycle } });
    const byOrder = new Map<string, Prisma.Decimal>(); for (const r of retentions) byOrder.set(r.orderId, (byOrder.get(r.orderId) ?? D(0)).plus(r.amount));
    const accounts = await this.prisma.rjAccount.findMany({ where: { orderId: { in: [...byOrder.keys()] }, status: 'ACTIVA' } });
    for (const orderId of byOrder.keys()) if (!accounts.some((a) => a.orderId === orderId)) throw new ConflictException('Una retención judicial no tiene destinatario con medio de pago autorizado: el pago judicial queda bloqueado');
    const base = { caseId: id, cycle: c.cycle, calculationId: calc.id, preparedBy: u.email, preparedByUserId: u.userId };
    return this.prisma.$transaction(async (tx) => {
      if (Number(result.totals.liquido) > 0) { let n = 1; for (const i of installments) await tx.finPayment.create({ data: { ...base, kind: 'TRABAJADOR', method: d.method, installment: n++, dueDate: i.dueDate ? date(i.dueDate) : null, interest: i.interest ?? null, readjustment: i.readjustment ?? null, accelerationClause: d.accelerationClause ?? null, amount: i.amount } }); }
      for (const [orderId, amount] of byOrder) { const a = accounts.find((x) => x.orderId === orderId)!; await tx.finPayment.create({ data: { ...base, kind: 'JUDICIAL', orderId, accountId: a.id, method: 'TRANSFERENCIA', accountMask: maskAccount(a.accountLast4), amount } }); }
      if (c.status === 'RATIFICADO') c = await this.move(tx, c, 'EN_PAGO', 'INICIO_PAGO', u);
      await this.event(tx, c, 'PAGOS_PREPARADOS', u, { detail: { calculo: calc.number } });
      return { ok: true };
    });
  }
  private async payment(id: string, allowed: string[]) {
    const p = await this.prisma.finPayment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Pago no encontrado');
    const c = await this.load(p.caseId);
    if (!allowed.includes(p.status)) throw new ConflictException(`El pago debe estar en estado ${allowed.join(' o ')}`);
    return { p, c };
  }
  private async step(id: string, from: string, to: string, data: Prisma.FinPaymentUpdateInput, action: string, u: U, chain: (p: Prisma.FinPaymentGetPayload<object>) => Array<string | null>) {
    const { p, c } = await this.payment(id, [from]);
    const issue = chainIssue(chain(p), u.userId); if (issue) throw new ForbiddenException(issue);
    return this.prisma.$transaction(async (tx) => { const r = await tx.finPayment.update({ where: { id }, data: { ...data, status: to } }); await this.event(tx, c, action, u, { detail: { pago: p.number } }); return r; });
  }
  review(id: string, u: U) { this.require(u, 'finiquito.payment.review'); return this.step(id, 'PREPARADO', 'REVISADO', { reviewedByUserId: u.userId }, 'PAGO_REVISADO', u, (p) => [p.preparedByUserId]); }
  authorize(id: string, u: U) { this.require(u, 'finiquito.payment.authorize'); return this.step(id, 'REVISADO', 'AUTORIZADO', { authorizedByUserId: u.userId }, 'PAGO_AUTORIZADO', u, (p) => [p.preparedByUserId, p.reviewedByUserId]); }
  async registerPayment(id: string, d: { amount: string; paidOn: string; operationId: string }, file: Upload | undefined, u: U) {
    this.require(u, 'finiquito.payment.register');
    const { p, c } = await this.payment(id, ['AUTORIZADO', 'PARCIAL']);
    const issue = chainIssue([p.authorizedByUserId], u.userId); if (issue) throw new ForbiddenException(issue);
    const next = paymentAfter(p.amount, p.paidAmount, D(d.amount));
    if (next.over) throw new ConflictException('El monto excede el saldo del pago o no es válido');
    if (await this.prisma.finPaymentMovement.findFirst({ where: { kind: 'PAGO', operationId: d.operationId } })) throw new ConflictException('Esa operación ya fue registrada: posible pago duplicado');
    return this.prisma.$transaction(async (tx) => {
      const doc = await this.evidence(tx, c, `Comprobante pago ${p.number} expediente ${c.number}`, `FIN:${p.id}:${d.operationId}`, file, u);
      await tx.finPaymentMovement.create({ data: { paymentId: id, kind: 'PAGO', amount: d.amount, movementDate: date(d.paidOn), operationId: d.operationId, documentId: doc.documentId, documentSha256: doc.sha256, performedBy: u.email, performedByUserId: u.userId } });
      await this.event(tx, c, 'PAGO_REGISTRADO', u, { detail: { pago: p.number, monto: d.amount, operacion: d.operationId } });
      return tx.finPayment.update({ where: { id }, data: { paidAmount: next.total, status: next.status } });
    });
  }
  async rejectPayment(id: string, reason: string, u: U) {
    this.require(u, 'finiquito.payment.register');
    const { p, c } = await this.payment(id, ['AUTORIZADO', 'PARCIAL']);
    return this.prisma.$transaction(async (tx) => {
      await tx.finPaymentMovement.create({ data: { paymentId: id, kind: 'RECHAZO', amount: p.amount.minus(p.paidAmount), movementDate: new Date(), evidence: reason, performedBy: u.email, performedByUserId: u.userId } });
      await this.event(tx, c, 'PAGO_RECHAZADO', u, { detail: { pago: p.number } });
      return tx.finPayment.update({ where: { id }, data: { status: 'RECHAZADO', reason } });
    });
  }
  async conciliate(id: string, d: { operationId: string; bankAmount: string; evidence: string }, u: U) {
    this.require(u, 'finiquito.payment.register');
    const { p, c } = await this.payment(id, ['PAGADO', 'PARCIAL']);
    const moves = await this.prisma.finPaymentMovement.findMany({ where: { paymentId: id } });
    const pay = moves.find((m) => m.kind === 'PAGO' && m.operationId === d.operationId);
    if (!pay) throw new NotFoundException('Operación no encontrada en este pago');
    if (moves.some((m) => m.kind === 'CONCILIACION' && m.operationId === d.operationId)) throw new ConflictException('La operación ya fue conciliada');
    const issue = chainIssue([pay.performedByUserId], u.userId); if (issue) throw new ForbiddenException(issue);
    const ok = pay.amount.equals(d.bankAmount);
    return this.prisma.$transaction(async (tx) => {
      await tx.finPaymentMovement.create({ data: { paymentId: id, kind: ok ? 'CONCILIACION' : 'CONCILIACION_FALLIDA', amount: d.bankAmount, movementDate: new Date(), operationId: d.operationId, evidence: d.evidence, performedBy: u.email, performedByUserId: u.userId } });
      await this.event(tx, c, ok ? 'CONCILIACION' : 'CONCILIACION_FALLIDA', u, { detail: { pago: p.number, operacion: d.operationId } });
      if (!ok) return { conciliated: false };
      const conciliated = p.conciliatedAmount.plus(pay.amount), done = conciliated.equals(p.amount);
      await tx.finPayment.update({ where: { id }, data: { conciliatedAmount: conciliated, status: done ? 'CONCILIADO' : p.status } });
      if (done && !(await tx.finPayment.count({ where: { caseId: c.id, cycle: c.cycle, status: { notIn: ['CONCILIADO', 'ANULADO', 'RECHAZADO'] }, id: { not: id } } })) && !(await tx.finPayment.count({ where: { caseId: c.id, cycle: c.cycle, status: 'RECHAZADO' } })) && c.status === 'EN_PAGO') await this.move(tx, c, 'CONCILIADO', 'PAGOS_CONCILIADOS', u);
      return { conciliated: true };
    });
  }
  /** Cerrar con pagos pendientes solo como excepción expresa y con responsable. */
  async close(id: string, reason: string | undefined, u: U) {
    this.require(u, 'finiquito.approve.l2');
    const c = await this.load(id);
    const pendingPays = await this.prisma.finPayment.count({ where: { caseId: id, cycle: c.cycle, status: { notIn: ['CONCILIADO', 'ANULADO'] } } });
    if (c.status === 'EN_PAGO' || pendingPays) { if (!reason || reason.trim().length < 20) throw new ConflictException('Hay pagos sin conciliar: el cierre exige registrar el estado excepcional y su fundamento'); }
    if (!['CONCILIADO', 'EN_PAGO', 'JUDICIALIZADO'].includes(c.status)) throw new ConflictException('El expediente no se puede cerrar en este estado');
    return this.prisma.$transaction(async (tx) => { if (reason) await tx.finCase.update({ where: { id }, data: { exceptionalClose: `${reason} — responsable: ${u.email}` } }); return this.move(tx, c, 'CERRADO', reason ? 'CIERRE_EXCEPCIONAL' : 'CIERRE', u, reason ? { reason } : undefined); });
  }

  // ── Informes y auditoría ───────────────────────────────────────────────
  async report(q: Record<string, string | undefined>) {
    const rows = await this.list(q);
    const calcs = await this.prisma.finCalculation.findMany({ where: { caseId: { in: rows.map((r) => r.id) } }, orderBy: { number: 'asc' } });
    const pays = await this.prisma.finPayment.findMany({ where: { caseId: { in: rows.map((r) => r.id) }, status: { notIn: ['ANULADO', 'RECHAZADO'] } } });
    const provision = { certain: 0, simulated: 0, contingent: 0 };
    const items = rows.map((c) => {
      const mine = calcs.filter((x) => x.caseId === c.id), last = [...mine].reverse()[0], def = [...mine].reverse().find((x) => x.kind === 'DEFINITIVO' && x.cycle === c.cycle);
      const net = Number(((def ?? last)?.result as unknown as CalcResult | undefined)?.totals.liquido ?? 0);
      const paid = pays.filter((p) => p.caseId === c.id && p.kind === 'TRABAJADOR').reduce((s, p) => s + Number(p.paidAmount), 0);
      const open = !['CERRADO', 'RECHAZADO'].includes(c.status);
      if (open) { if (c.status === 'JUDICIALIZADO') provision.contingent += net - paid; else if (def && ['PENDIENTE_RATIFICACION', 'RATIFICADO', 'EN_PAGO', 'CONCILIADO'].includes(c.status)) provision.certain += net - paid; else provision.simulated += net; }
      return { id: c.id, number: c.number, regime: c.regime, cause: c.causeCode, status: c.status, establishment: c.establishment, costCenterId: c.costCenterId, end: dayOf(c.proposedEnd), net, paid, basis: def ? 'DEFINITIVO' : last ? 'SIMULACION' : 'SIN_CALCULO' };
    });
    return { items, provision, accountingNote: 'Información preparada para centralización. GPR no tiene módulo contable: no existen asientos reales.' };
  }
  async runAudit(u: U) {
    this.require(u, 'finiquito.audit');
    const findings = await separationFindings(this.prisma, null);
    const body = JSON.stringify(findings);
    return this.prisma.finAuditRun.create({ data: { ranBy: u.email, findingsCount: findings.length, findings: JSON.parse(body) as Prisma.InputJsonValue, sha256: createHash('sha256').update(body).digest('hex') } });
  }
  auditRuns() { return this.prisma.finAuditRun.findMany({ orderBy: { ranAt: 'desc' }, take: 30 }); }
  async downloadDoc(documentId: string, u: U) { return this.documents.download(documentId, undefined, u); }
}
