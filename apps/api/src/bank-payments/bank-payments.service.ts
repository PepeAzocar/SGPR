import { createHash, randomUUID } from 'node:crypto';
import { revealNullable } from '../common/security/bank-crypto.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { TwoLevelApprovalService, type TwoLevelSubject } from '../common/two-level/two-level.service.js';
import { renderFile, specErrors, type LayoutSpec, type Values } from '../common/file-layout/file-layout.js';
import { isValidRut } from '../common/validators/rut.util.js';
import { todayDay } from '../contracts/agreement-validity.js';
import { assertNoBlockedResults } from '../payroll-run/blocks.js';
import { honorariosPaymentsEnabled, PAYMENTS_DISABLED } from '../honorarios/hon-constants.js';
import { honorariosReleaseErrors, honorariosSources } from '../honorarios/hon-sources.js';
import { applyOutcome, batchDone, canRetry, IN_FLIGHT, LIVE, maskAccount, sharedAccounts, validAccount, type BankOutcome, type TransferStatus } from './bank-rules.js';

const P = { format: 'payroll.bank.format.manage', publish: 'payroll.bank.format.publish', generate: 'payroll.bank.generate', review: 'payroll.bank.review', approve: 'payroll.bank.approve', download: 'payroll.bank.download', reconcile: 'payroll.bank.reconcile', sensitive: 'payroll.bank.sensitive' };
type Db = Prisma.TransactionClient | PrismaService;
type Batch = Prisma.BankBatchGetPayload<{ include: { transfers: true } }>;
interface Source { key: string; employeeId: string; amount: Prisma.Decimal; payrollResultId: string | null }
interface Excluded { employeeId: string; reason: string }
const id = () => randomUUID();
const ref = (u: AuthenticatedUser) => ({ userId: u.userId, email: u.email, employeeId: u.employeeId });

/**
 * Lotes bancarios: generación por empresa, banco pagador, proceso y fecha; dos aprobaciones; archivo solo después de
 * aprobar; y seguimiento por evidencia. GPR no transfiere dinero: registra lo que el banco informa.
 */
@Injectable()
export class BankPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: DataClassReader,
    private readonly identity: IdentityService,
    private readonly scope: EmployerScopeService,
    private readonly approvals: TwoLevelApprovalService,
  ) {}

  private assertHonorariosEnabled(sourceType: string) {
    if (sourceType === 'HONORARIOS' && !honorariosPaymentsEnabled()) throw new ConflictException(PAYMENTS_DISABLED);
  }

  private require(u: AuthenticatedUser, code: string, label: string) {
    if (!hasEffectivePermission(u, code)) throw new ForbiddenException(`${label} requiere el permiso ${code}`);
  }
  private event(db: Db, batchId: string, kind: string, by: string, extra: { transferId?: string; evidence?: string | null; detail?: unknown } = {}) {
    return db.bankEvent.create({ data: { id: id(), batchId, kind, performedBy: by, transferId: extra.transferId ?? null, evidence: extra.evidence ?? null, detail: (extra.detail ?? undefined) as Prisma.InputJsonValue } });
  }

  // ── Formatos ─────────────────────────────────────────────────────────────
  formats() {
    return this.prisma.bankFormat.findMany({ include: { versions: { orderBy: { version: 'desc' } } }, orderBy: { code: 'asc' } });
  }

  async createFormat(dto: { code: string; name: string; payerBankId: string }, u: AuthenticatedUser) {
    this.require(u, P.format, 'Mantener formatos');
    if (!(await this.prisma.bank.findUnique({ where: { id: dto.payerBankId } }))) throw new BadRequestException('El banco pagador no existe');
    return this.prisma.bankFormat.create({ data: { id: id(), code: dto.code.trim(), name: dto.name.trim(), payerBankId: dto.payerBankId, createdBy: u.email } });
  }

  /** Guarda el borrador vigente o abre una versión nueva: lo publicado nunca se edita. */
  async saveDraft(formatId: string, dto: { spec: LayoutSpec; technicalSource?: string }, u: AuthenticatedUser) {
    this.require(u, P.format, 'Mantener formatos');
    const errors = specErrors(dto.spec);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    const versions = await this.prisma.bankFormatVersion.findMany({ where: { formatId }, orderBy: { version: 'desc' } });
    const data = { spec: dto.spec as unknown as Prisma.InputJsonValue, technicalSource: dto.technicalSource?.trim() || null, createdBy: u.email };
    if (versions[0]?.status === 'BORRADOR') return this.prisma.bankFormatVersion.update({ where: { id: versions[0].id }, data });
    if (!(await this.prisma.bankFormat.findUnique({ where: { id: formatId } }))) throw new NotFoundException('Formato no encontrado');
    return this.prisma.bankFormatVersion.create({ data: { id: id(), formatId, version: (versions[0]?.version ?? 0) + 1, ...data } });
  }

  /** Vista previa con datos ficticios: nunca usa información real. */
  async preview(versionId: string) {
    const v = await this.prisma.bankFormatVersion.findUnique({ where: { id: versionId } });
    if (!v) throw new NotFoundException('Versión no encontrada');
    const spec = v.spec as unknown as LayoutSpec;
    const bank = Object.keys(spec.equivalences?.bank ?? {})[0] ?? 'BANCO', type = Object.keys(spec.equivalences?.accountType ?? {})[0] ?? 'CTA';
    const r = renderFile(spec, { lote: 1, fecha: '2000-01-31', empresaRut: '11111111-1', empresa: 'EMPRESA FICTICIA', proceso: 'PRUEBA' }, [{ rut: '11111111-1', nombre: 'BENEFICIARIO FICTICIO', banco: bank, tipoCuenta: type, cuenta: '000123456', monto: '1000', fecha: '2000-01-31', referencia: 'PRUEBA' }]);
    return { fileName: r.fileName, errors: r.errors, sample: r.content.toString(spec.encoding === 'utf8' ? 'utf8' : 'latin1') };
  }

  async publish(versionId: string, u: AuthenticatedUser) {
    this.require(u, P.publish, 'Publicar formatos');
    const v = await this.prisma.bankFormatVersion.findUnique({ where: { id: versionId } });
    if (!v || v.status !== 'BORRADOR') throw new ConflictException('Solo se publica un borrador');
    if (!v.technicalSource) throw new BadRequestException('Indique la documentación técnica del banco que respalda el formato');
    if (await this.identity.same(ref(u), { email: v.createdBy })) throw new ForbiddenException('Segregación de funciones: publica una persona distinta de quien configuró el formato');
    const errors = specErrors(v.spec as unknown as LayoutSpec);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    return this.prisma.$transaction(async (tx) => {
      await tx.bankFormatVersion.updateMany({ where: { formatId: v.formatId, status: 'VIGENTE' }, data: { status: 'RETIRADA' } });
      return tx.bankFormatVersion.update({ where: { id: versionId }, data: { status: 'VIGENTE', publishedBy: u.email, publishedAt: new Date() } });
    });
  }

  // ── Generación ───────────────────────────────────────────────────────────
  private async account(employeeId: string, day: string) {
    const reading = await this.reader.value('BAN.CUENTA_PAGO', { employeeId }, day);
    if (!reading || reading.value.kind !== 'ref') return null;
    // DP-02: número completo para validar y copiar en la instrucción (descifra si está cifrado).
    return revealNullable(await this.prisma.employeeBankAccount.findUnique({ where: { id: reading.value.value }, include: { bank: true, accountType: true } }));
  }

  private async sources(sourceType: string, sourceId: string): Promise<{ legalEntityId: string; label: string; items: Source[]; excluded: Excluded[]; employeeIds?: string[] }> {
    if (sourceType === 'HONORARIOS') {
      this.assertHonorariosEnabled(sourceType);
      const h = await honorariosSources(this.prisma, sourceId);
      if (!h) throw new NotFoundException('Nómina o pago extraordinario de honorarios no encontrado');
      if ('error' in h && h.error) throw new ConflictException(h.error);
      return { legalEntityId: h.legalEntityId, label: h.label, items: h.items, excluded: h.excluded };
    }
    if (sourceType === 'EXTRAORDINARIO') {
      const p = await this.prisma.extraPayment.findUnique({ where: { id: sourceId }, include: { beneficiaries: true } });
      if (!p) throw new NotFoundException('Pago extraordinario no encontrado');
      if (p.status !== 'APROBADO') throw new ConflictException('Solo se paga un pago extraordinario aprobado');
      return { legalEntityId: p.legalEntityId, label: `EXTRA${p.number}`, excluded: [], items: p.beneficiaries.filter((b) => b.advanceAmount.greaterThan(0)).map((b) => ({ key: `EXTRA:${b.id}`, employeeId: b.employeeId, amount: b.advanceAmount, payrollResultId: null })) };
    }
    const p = await this.prisma.payrollProcess.findUnique({ where: { id: sourceId } });
    if (!p) throw new NotFoundException('Proceso de nómina no encontrado');
    if ((sourceType === 'CORRECCION') !== (p.type === 'CORRECTION')) throw new BadRequestException('El origen indicado no corresponde al tipo de proceso');
    const allowed = p.type === 'REGULAR' ? ['CALCULATED', 'CLOSED'] : ['APPROVED', 'CLOSED'];
    if (!allowed.includes(p.status)) throw new ConflictException(p.type === 'REGULAR' ? 'Solo se paga una nómina regular calculada o cerrada' : 'Solo se paga una corrección aprobada o cerrada');
    if (p.activeRunId) throw new ConflictException('Hay un cálculo en curso');
    await assertNoBlockedResults(this.prisma, sourceId, 'Lote bancario');
    const results = await this.prisma.payrollResult.findMany({ where: { processId: sourceId, isCurrent: true, status: { in: ['CALCULATED', 'FINAL'] } }, orderBy: { employeeId: 'asc' } });
    const excluded: Excluded[] = results.filter((r) => r.netAmount.lessThanOrEqualTo(0)).map((r) => ({ employeeId: r.employeeId, reason: r.netAmount.isZero() ? 'Líquido en cero' : 'Diferencia negativa: saldo por cobrar, no se transfiere' }));
    return { legalEntityId: p.legalEntityId, label: p.type === 'REGULAR' ? 'NOMINA' : `CORR${p.correctionNumber}`, excluded, items: results.filter((r) => r.netAmount.greaterThan(0)).map((r) => ({ key: `RESULT:${r.id}`, employeeId: r.employeeId, amount: r.netAmount, payrollResultId: r.id })) };
  }

  private async plan(items: Array<Source & { retryOfId?: string }>, spec: LayoutSpec, excluded: Excluded[]) {
    const day = todayDay();
    const keys = items.map((i) => i.key);
    const [live, legacy] = await Promise.all([
      this.prisma.bankTransfer.findMany({ where: { sourceKey: { in: keys }, status: { in: LIVE } }, select: { sourceKey: true } }),
      this.prisma.paymentInstruction.findMany({ where: { payrollResultId: { in: items.flatMap((i) => i.payrollResultId ?? []) }, status: { not: 'REJECTED' } }, select: { payrollResultId: true } }),
    ]);
    const liveKeys = new Set(live.map((l) => l.sourceKey)), legacyIds = new Set(legacy.map((l) => l.payrollResultId));
    const withAccount: Array<{ item: (typeof items)[number]; a: NonNullable<Awaited<ReturnType<BankPaymentsService['account']>>> }> = [];
    for (const item of items) {
      if (liveKeys.has(item.key) || (item.payrollResultId && legacyIds.has(item.payrollResultId))) { excluded.push({ employeeId: item.employeeId, reason: 'Ya tiene un pago en curso o realizado' }); continue; }
      const a = await this.account(item.employeeId, day);
      if (!a) { excluded.push({ employeeId: item.employeeId, reason: 'Sin cuenta de pago vigente' }); continue; }
      if (!isValidRut(a.accountHolderRut)) { excluded.push({ employeeId: item.employeeId, reason: 'RUN del titular inválido' }); continue; }
      if (!validAccount(a.accountNumber)) { excluded.push({ employeeId: item.employeeId, reason: 'Número de cuenta inválido' }); continue; }
      if (spec.equivalences?.bank && spec.equivalences.bank[a.bank.code] === undefined) { excluded.push({ employeeId: item.employeeId, reason: `Banco destino ${a.bank.code} sin equivalencia en el formato` }); continue; }
      if (spec.equivalences?.accountType && spec.equivalences.accountType[a.accountType.code] === undefined) { excluded.push({ employeeId: item.employeeId, reason: `Tipo de cuenta ${a.accountType.code} sin equivalencia en el formato` }); continue; }
      withAccount.push({ item, a });
    }
    const shared = sharedAccounts(withAccount.map((x) => ({ employeeId: x.item.employeeId, bankId: x.a.bankId, accountNumber: x.a.accountNumber })));
    return withAccount.filter((x) => { if (!shared.has(x.item.employeeId)) return true; excluded.push({ employeeId: x.item.employeeId, reason: 'Cuenta compartida con otro beneficiario: revisar' }); return false; });
  }

  private async vigente(formatId: string) {
    const [f, v] = await Promise.all([this.prisma.bankFormat.findUnique({ where: { id: formatId } }), this.prisma.bankFormatVersion.findFirst({ where: { formatId, status: 'VIGENTE' } })]);
    if (!f || !v) throw new ConflictException('El formato no tiene una versión vigente publicada');
    return { f, v, spec: v.spec as unknown as LayoutSpec };
  }

  private async persist(input: { legalEntityId: string; payerBankId: string; formatVersionId: string; sourceType: string; sourceId: string; paymentDate: string; retryOfBatchId?: string; planned: Awaited<ReturnType<BankPaymentsService['plan']>>; excluded: Excluded[] }, u: AuthenticatedUser) {
    if (!input.planned.length) throw new BadRequestException(`Ningún pago es transferible: ${[...new Set(input.excluded.map((e) => e.reason))].join('; ') || 'sin montos positivos'}`);
    const total = input.planned.reduce((s, p) => s.plus(p.item.amount), new Prisma.Decimal(0));
    const batchId = id();
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.bankBatch.create({ data: { id: batchId, legalEntityId: input.legalEntityId, payerBankId: input.payerBankId, formatVersionId: input.formatVersionId, sourceType: input.sourceType, sourceId: input.sourceId, paymentDate: new Date(`${input.paymentDate}T00:00:00.000Z`), retryOfBatchId: input.retryOfBatchId ?? null, totalAmount: total, transferCount: input.planned.length, excluded: input.excluded as unknown as Prisma.InputJsonValue, createdBy: u.email, createdByUserId: u.userId } });
        await tx.bankTransfer.createMany({ data: input.planned.map(({ item, a }) => ({ id: id(), batchId, employeeId: item.employeeId, sourceKey: item.key, payrollResultId: item.payrollResultId, retryOfId: item.retryOfId ?? null, amount: item.amount, bankAccountId: a.id, bankId: a.bankId, bankCode: a.bank.code, accountTypeCode: a.accountType.code, accountNumber: a.accountNumber, holderName: a.accountHolderName, holderRut: a.accountHolderRut })) });
        await this.event(tx, batchId, input.retryOfBatchId ? 'REINTENTO_GENERADO' : 'GENERADO', u.email, { detail: { total: total.toFixed(0), transferencias: input.planned.length, excluidos: input.excluded.length } });
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException('Ya existe un lote activo para este origen, banco y fecha, o un pago en curso');
      throw err;
    }
    return batchId;
  }

  async create(dto: { sourceType: string; sourceId: string; formatId: string; paymentDate: string }, u: AuthenticatedUser) {
    this.require(u, P.generate, 'Generar lotes');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.paymentDate)) throw new BadRequestException('Fecha de pago no válida');
    const src = await this.sources(dto.sourceType, dto.sourceId);
    await this.scope.assert([src.legalEntityId]);
    const { f, v, spec } = await this.vigente(dto.formatId);
    await this.identity.assertNotOwnEmployees(ref(u), src.items.map((i) => i.employeeId), 'no puede generar un lote en el que usted es beneficiario');
    const excluded = [...src.excluded];
    const planned = await this.plan(src.items, spec, excluded);
    const batchId = await this.persist({ legalEntityId: src.legalEntityId, payerBankId: f.payerBankId, formatVersionId: v.id, sourceType: dto.sourceType, sourceId: dto.sourceId, paymentDate: dto.paymentDate, planned, excluded }, u);
    return this.state(batchId, u);
  }

  // ── Consulta ─────────────────────────────────────────────────────────────
  private async load(batchId: string): Promise<Batch> {
    const b = await this.prisma.bankBatch.findUnique({ where: { id: batchId }, include: { transfers: { orderBy: { id: 'asc' } } } });
    if (!b) throw new NotFoundException('Lote no encontrado');
    await this.scope.assert([b.legalEntityId]);
    return b;
  }

  async list(status?: string) {
    const rows = await this.prisma.bankBatch.findMany({ where: { ...(status ? { status } : {}), ...(await this.scope.where('legalEntityId')) }, orderBy: { number: 'desc' }, take: 200, omit: { fileContent: true } });
    return rows.map((r) => ({ ...r, totalAmount: r.totalAmount.toString() }));
  }

  private subject(b: Batch, level: 1 | 2): TwoLevelSubject {
    return { type: 'LOTE_BANCO', id: b.id, cycle: b.cycle, level, permission: level === 1 ? P.review : P.approve, requesters: [{ userId: b.createdByUserId, email: b.createdBy }], employeeIds: b.transfers.map((t) => t.employeeId) };
  }

  async state(batchId: string, u: AuthenticatedUser) {
    const b = await this.load(batchId);
    const [events, approvals, employees] = await Promise.all([
      this.prisma.bankEvent.findMany({ where: { batchId }, orderBy: { performedAt: 'asc' } }),
      this.approvals.history('LOTE_BANCO', batchId),
      this.prisma.employee.findMany({ where: { id: { in: [...b.transfers.map((t) => t.employeeId), ...((b.excluded as unknown as Excluded[] | null) ?? []).map((e) => e.employeeId)] } }, select: { id: true, firstName: true, lastName: true } }),
    ]);
    const names = new Map(employees.map((e) => [e.id, `${e.firstName} ${e.lastName}`.trim()]));
    const sensitive = hasEffectivePermission(u, P.sensitive);
    const paymentsBlocked = b.sourceType === 'HONORARIOS' && !honorariosPaymentsEnabled();
    const level = b.status === 'PENDIENTE_N1' ? 1 : b.status === 'PENDIENTE_N2' ? 2 : null;
    const decideReasons = level ? await this.approvals.reasons(this.subject(b, level), u) : ['El lote no está pendiente de aprobación'];
    const { fileContent: _omit, transfers, ...head } = b;
    return {
      ...head, totalAmount: b.totalAmount.toString(), approvals, events, paymentsBlocked,
      excluded: ((b.excluded as unknown as Excluded[] | null) ?? []).map((e) => ({ ...e, name: names.get(e.employeeId) ?? e.employeeId })),
      transfers: transfers.map((t) => ({ id: t.id, employeeId: t.employeeId, name: names.get(t.employeeId) ?? t.employeeId, holderName: t.holderName, holderRut: t.holderRut, bankCode: t.bankCode, accountTypeCode: t.accountTypeCode, accountNumber: sensitive ? t.accountNumber : maskAccount(t.accountNumber), amount: t.amount.toString(), status: t.status, confirmedAmount: t.confirmedAmount?.toString() ?? null, bankReference: t.bankReference, executedOn: t.executedOn, retryOfId: t.retryOfId })),
      can: {
        submit: !paymentsBlocked && b.status === 'BORRADOR' && hasEffectivePermission(u, P.generate), decide: !decideReasons.length, approve: !paymentsBlocked, decideReasons,
        file: !paymentsBlocked && b.status === 'APROBADO' && hasEffectivePermission(u, P.download), download: !paymentsBlocked && !!b.fileHash && hasEffectivePermission(u, P.download),
        upload: !paymentsBlocked && b.status === 'ARCHIVO_GENERADO' && hasEffectivePermission(u, P.reconcile), respond: ['CARGADO', 'EN_BANCO', 'CONCILIADO'].includes(b.status) && hasEffectivePermission(u, P.reconcile),
        retry: !paymentsBlocked && transfers.some((t) => canRetry(t.status)) && hasEffectivePermission(u, P.generate), cancel: ['BORRADOR', 'PENDIENTE_N1', 'PENDIENTE_N2', 'APROBADO', 'ARCHIVO_GENERADO'].includes(b.status) && hasEffectivePermission(u, P.generate),
      },
    };
  }

  // ── Aprobación ───────────────────────────────────────────────────────────
  async submit(batchId: string, u: AuthenticatedUser) {
    this.require(u, P.generate, 'Enviar a aprobación');
    const b = await this.load(batchId);
    this.assertHonorariosEnabled(b.sourceType);
    if (b.status !== 'BORRADOR') throw new ConflictException('Solo se envía un lote en borrador');
    await this.prisma.$transaction(async (tx) => { await tx.bankBatch.update({ where: { id: batchId }, data: { status: 'PENDIENTE_N1', updatedAt: new Date() } }); await this.event(tx, batchId, 'ENVIADO_APROBACION', u.email); });
    return this.state(batchId, u);
  }

  /** Comprueba que cada liquidación siga vigente y con el mismo líquido antes de aprobar. */
  private async assertSourcesIntact(b: Batch) {
    if (b.sourceType === 'HONORARIOS') {
      this.assertHonorariosEnabled(b.sourceType);
      const errors = await honorariosReleaseErrors(this.prisma, b.transfers.map((t) => t.sourceKey), b.createdAt, b.paymentDate);
      if (errors.length) throw new ConflictException(`No se puede liberar el pago: ${errors.join('; ')}`);
      const day = todayDay();
      for (const t of b.transfers) { const a = await this.account(t.employeeId, day); if (a?.id !== t.bankAccountId) throw new ConflictException('La cuenta de pago de un beneficiario cambió desde la generación del lote: anúlelo y genere uno nuevo'); }
    }
    const ids = b.transfers.flatMap((t) => t.payrollResultId ?? []);
    const rows = await this.prisma.payrollResult.findMany({ where: { id: { in: ids } }, select: { id: true, isCurrent: true, isBlocked: true, netAmount: true } });
    for (const t of b.transfers) {
      if (!t.payrollResultId) continue;
      const r = rows.find((x) => x.id === t.payrollResultId);
      if (!r || !r.isCurrent || r.isBlocked || !r.netAmount.equals(t.amount)) throw new ConflictException('Una liquidación del lote cambió desde su generación: anule el lote y genere uno nuevo');
    }
  }

  async decide(batchId: string, dto: { decision: 'APROBAR' | 'RECHAZAR'; comment?: string }, u: AuthenticatedUser) {
    const b = await this.load(batchId);
    if (b.status !== 'PENDIENTE_N1' && b.status !== 'PENDIENTE_N2') throw new ConflictException('El lote no está pendiente de aprobación');
    // Rechazar sigue disponible: retira el lote y no acerca ningún pago.
    if (dto.decision === 'APROBAR') this.assertHonorariosEnabled(b.sourceType);
    const level = b.status === 'PENDIENTE_N1' ? 1 : 2;
    const s = this.subject(b, level);
    await this.approvals.assert(s, u, dto.decision, dto.comment);
    const approve = dto.decision === 'APROBAR';
    if (approve && level === 2) await this.assertSourcesIntact(b);
    await this.prisma.$transaction(async (tx) => {
      await this.approvals.record(tx, s, u, dto.decision, dto.comment);
      await tx.bankBatch.update({ where: { id: batchId }, data: { status: !approve ? 'RECHAZADO' : level === 1 ? 'PENDIENTE_N2' : 'APROBADO', updatedAt: new Date() } });
      if (!approve) await tx.bankTransfer.updateMany({ where: { batchId }, data: { status: 'ANULADA', updatedAt: new Date() } });
      // La aprobación final protege las liquidaciones: desde aquí no se recalculan.
      if (approve && level === 2 && ['NOMINA', 'CORRECCION'].includes(b.sourceType)) await tx.payrollProcess.updateMany({ where: { id: b.sourceId, paymentLockedAt: null }, data: { paymentLockedAt: new Date(), paymentLockedBy: u.email } });
      await this.event(tx, batchId, approve ? `APROBADO_N${level}` : `RECHAZADO_N${level}`, u.email, { detail: dto.comment ? { comentario: dto.comment } : undefined });
    });
    return this.state(batchId, u);
  }

  async cancel(batchId: string, reason: string, u: AuthenticatedUser) {
    this.require(u, P.generate, 'Anular lotes');
    const b = await this.load(batchId);
    if (!['BORRADOR', 'PENDIENTE_N1', 'PENDIENTE_N2', 'APROBADO', 'ARCHIVO_GENERADO'].includes(b.status)) throw new ConflictException('Un lote cargado al banco no se anula: registre la respuesta del banco');
    await this.prisma.$transaction(async (tx) => {
      await tx.bankBatch.update({ where: { id: batchId }, data: { status: 'ANULADO', updatedAt: new Date() } });
      await tx.bankTransfer.updateMany({ where: { batchId }, data: { status: 'ANULADA', updatedAt: new Date() } });
      await this.event(tx, batchId, 'ANULADO', u.email, { detail: { motivo: reason } });
    });
    return this.state(batchId, u);
  }

  // ── Archivo ──────────────────────────────────────────────────────────────
  async generateFile(batchId: string, u: AuthenticatedUser) {
    this.require(u, P.download, 'Generar el archivo');
    const b = await this.load(batchId);
    if (b.status !== 'APROBADO') throw new ConflictException('El archivo solo se genera con las dos aprobaciones completas');
    this.assertHonorariosEnabled(b.sourceType);
    const [v, entity] = await Promise.all([this.prisma.bankFormatVersion.findUniqueOrThrow({ where: { id: b.formatVersionId } }), this.prisma.legalEntity.findUniqueOrThrow({ where: { id: b.legalEntityId } })]);
    const spec = v.spec as unknown as LayoutSpec;
    const fecha = b.paymentDate.toISOString().slice(0, 10);
    const rows: Values[] = b.transfers.map((t) => ({ rut: t.holderRut, nombre: t.holderName, banco: t.bankCode, tipoCuenta: t.accountTypeCode, cuenta: t.accountNumber, monto: t.amount.toString(), fecha, referencia: `L${b.number}-${t.id.slice(0, 8)}` }));
    const r = renderFile(spec, { lote: b.number, fecha, empresaRut: entity.rut, empresa: entity.name, proceso: b.sourceType }, rows);
    if (r.errors.length) throw new ConflictException(`El archivo no cumple el formato: ${r.errors.slice(0, 10).join('; ')}`);
    const hash = createHash('sha256').update(r.content).digest('hex');
    await this.prisma.$transaction(async (tx) => {
      await tx.bankBatch.update({ where: { id: batchId }, data: { status: 'ARCHIVO_GENERADO', fileName: r.fileName, fileHash: hash, fileContent: new Uint8Array(r.content), fileGeneratedAt: new Date(), fileGeneratedBy: u.email, updatedAt: new Date() } });
      await tx.bankTransfer.updateMany({ where: { batchId, status: 'PENDIENTE' }, data: { status: 'EN_ARCHIVO', updatedAt: new Date() } });
      await this.event(tx, batchId, 'ARCHIVO_GENERADO', u.email, { detail: { archivo: r.fileName, hash, version: v.version } });
    });
    return this.state(batchId, u);
  }

  async download(batchId: string, u: AuthenticatedUser) {
    this.require(u, P.download, 'Descargar el archivo');
    const b = await this.prisma.bankBatch.findUnique({ where: { id: batchId } });
    if (!b) throw new NotFoundException('Lote no encontrado');
    await this.scope.assert([b.legalEntityId]);
    this.assertHonorariosEnabled(b.sourceType);
    if (!b.fileContent || !b.fileHash) throw new ConflictException('El lote aún no tiene archivo generado');
    const content = Buffer.from(b.fileContent);
    if (createHash('sha256').update(content).digest('hex') !== b.fileHash) throw new ConflictException('El archivo no coincide con su huella: no se entrega');
    await this.event(this.prisma, batchId, 'DESCARGA', u.email, { detail: { hash: b.fileHash } });
    return { fileName: b.fileName, hash: b.fileHash, base64: content.toString('base64') };
  }

  // ── Banco y conciliación ─────────────────────────────────────────────────
  private evidence(v: string | undefined) {
    if (!v || v.trim().length < 5) throw new BadRequestException('Indique la evidencia bancaria (comprobante, cartola o número de carga)');
    return v.trim();
  }

  async markUploaded(batchId: string, dto: { evidence: string }, u: AuthenticatedUser) {
    this.require(u, P.reconcile, 'Registrar la carga');
    const evidence = this.evidence(dto.evidence);
    const b = await this.load(batchId);
    this.assertHonorariosEnabled(b.sourceType);
    if (b.status !== 'ARCHIVO_GENERADO') throw new ConflictException('El lote no tiene archivo pendiente de carga');
    await this.prisma.$transaction(async (tx) => {
      await tx.bankBatch.update({ where: { id: batchId }, data: { status: 'CARGADO', updatedAt: new Date() } });
      await tx.bankTransfer.updateMany({ where: { batchId, status: 'EN_ARCHIVO' }, data: { status: 'CARGADA', updatedAt: new Date() } });
      await this.event(tx, batchId, 'CARGA_BANCO', u.email, { evidence });
    });
    return this.state(batchId, u);
  }

  /** Registra lo informado por el banco. Cada línea es independiente; las no aplicables se informan sin cambios. */
  async bankResponse(batchId: string, dto: { evidence: string; lines: Array<{ transferId: string; outcome: BankOutcome; confirmedAmount?: string; bankReference?: string; executedOn?: string }> }, u: AuthenticatedUser) {
    this.require(u, P.reconcile, 'Registrar la respuesta del banco');
    const evidence = this.evidence(dto.evidence);
    const b = await this.load(batchId);
    if (!['CARGADO', 'EN_BANCO', 'CONCILIADO'].includes(b.status)) throw new ConflictException('El lote aún no se ha cargado al banco');
    if (b.sourceType === 'HONORARIOS' && dto.lines.some((l) => l.outcome === 'EJECUTADA' && !l.executedOn)) throw new BadRequestException('Indique la fecha efectiva de pago informada por el banco: define el período de retención');
    const byId = new Map(b.transfers.map((t) => [t.id, t]));
    const skipped: Array<{ transferId: string; reason: string }> = [];
    await this.prisma.$transaction(async (tx) => {
      for (const l of dto.lines) {
        const t = byId.get(l.transferId);
        if (!t) { skipped.push({ transferId: l.transferId, reason: 'No pertenece al lote' }); continue; }
        const r = applyOutcome(t.status as TransferStatus, l.outcome, t.amount.toString(), l.confirmedAmount);
        if ('error' in r) { skipped.push({ transferId: t.id, reason: r.error }); continue; }
        await tx.bankTransfer.update({ where: { id: t.id }, data: { status: r.status, confirmedAmount: l.confirmedAmount ? new Prisma.Decimal(l.confirmedAmount) : undefined, bankReference: l.bankReference ?? undefined, executedOn: l.executedOn ? new Date(`${l.executedOn}T00:00:00.000Z`) : undefined, updatedAt: new Date() } });
        await this.event(tx, batchId, `BANCO_${r.status}`, u.email, { transferId: t.id, evidence, detail: { referencia: l.bankReference ?? null, monto: l.confirmedAmount ?? null } });
      }
      if (b.status === 'CARGADO') await tx.bankBatch.update({ where: { id: batchId }, data: { status: 'EN_BANCO', updatedAt: new Date() } });
    });
    return { skipped, state: await this.state(batchId, u) };
  }

  async reconcile(batchId: string, dto: { evidence: string }, u: AuthenticatedUser) {
    this.require(u, P.reconcile, 'Conciliar');
    const evidence = this.evidence(dto.evidence);
    const b = await this.load(batchId);
    if (b.status !== 'EN_BANCO') throw new ConflictException('Solo se concilia un lote con respuesta del banco');
    if (b.transfers.some((t) => IN_FLIGHT.includes(t.status as TransferStatus))) throw new ConflictException('Hay transferencias sin respuesta del banco');
    await this.prisma.$transaction(async (tx) => {
      await tx.bankTransfer.updateMany({ where: { batchId, status: 'EJECUTADA' }, data: { status: 'CONCILIADA', updatedAt: new Date() } });
      const rest = await tx.bankTransfer.findMany({ where: { batchId }, select: { status: true } });
      if (batchDone(rest.map((x) => x.status))) await tx.bankBatch.update({ where: { id: batchId }, data: { status: 'CONCILIADO', updatedAt: new Date() } });
      await this.event(tx, batchId, 'CONCILIADO', u.email, { evidence });
    });
    return this.state(batchId, u);
  }

  /** Lote nuevo solo con lo rechazado o devuelto, a la cuenta vigente y con todo el circuito de aprobación. */
  async retry(batchId: string, dto: { transferIds?: string[]; paymentDate: string }, u: AuthenticatedUser) {
    this.require(u, P.generate, 'Reintentar pagos');
    const b = await this.load(batchId);
    this.assertHonorariosEnabled(b.sourceType);
    const chosen = b.transfers.filter((t) => canRetry(t.status) && (!dto.transferIds?.length || dto.transferIds.includes(t.id)));
    const already = await this.prisma.bankTransfer.findMany({ where: { retryOfId: { in: chosen.map((t) => t.id) } }, select: { retryOfId: true, status: true } });
    const pending = chosen.filter((t) => !already.some((a) => a.retryOfId === t.id));
    if (!pending.length) throw new BadRequestException('No hay pagos rechazados o devueltos pendientes de reintento');
    await this.identity.assertNotOwnEmployees(ref(u), pending.map((t) => t.employeeId), 'no puede generar un reintento en el que usted es beneficiario');
    const { spec } = await this.formatOf(b);
    const excluded: Excluded[] = [];
    const planned = await this.plan(pending.map((t) => ({ key: t.sourceKey, employeeId: t.employeeId, amount: t.amount, payrollResultId: t.payrollResultId, retryOfId: t.id })), spec, excluded);
    const newId = await this.persist({ legalEntityId: b.legalEntityId, payerBankId: b.payerBankId, formatVersionId: b.formatVersionId, sourceType: b.sourceType, sourceId: b.sourceId, paymentDate: dto.paymentDate, retryOfBatchId: b.id, planned, excluded }, u);
    return this.state(newId, u);
  }

  private async formatOf(b: Batch) {
    const v = await this.prisma.bankFormatVersion.findUniqueOrThrow({ where: { id: b.formatVersionId } });
    return { v, spec: v.spec as unknown as LayoutSpec };
  }
}
