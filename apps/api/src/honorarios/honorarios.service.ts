import { randomUUID } from 'node:crypto';
import { plainAccount } from '../common/security/bank-crypto.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { TwoLevelApprovalService, type TwoLevelSubject } from '../common/two-level/two-level.service.js';
import { normalizeRut } from '../common/validators/rut.util.js';
import { EmployeesService } from '../employees/employees.service.js';
import { LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { DocumentManagementService } from '../document-management/document-management.service.js';
import { SecurityService } from '../security/security.service.js';
import { todayDay } from '../contracts/agreement-validity.js';
import { activationMissing, functionDate, imputationErrors, invoiceSquareError, paymentDate, periodBounds, validPeriod, verificationMismatches, type NonBusiness, retention as hypotheticalRetention } from './hon-rules.js';
import { describeObligations, loadObligations, OBLIGATION_INCLUDE } from './hon-sources.js';
import { honorariosPaymentsEnabled } from './hon-constants.js';
import { paymentReadiness } from './hon-readiness.js';
import { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { isValidRut } from '../common/validators/rut.util.js';
import { validAccount } from '../bank-payments/bank-rules.js';

const P = { config: 'honorarios.config', manage: 'honorarios.contract.manage', activate: 'honorarios.contract.activate', document: 'honorarios.document.register', sii: 'honorarios.sii.validate', reception: 'honorarios.reception', enable: 'honorarios.enable', minister: 'honorarios.minister.manage', exRequest: 'honorarios.extra.request', exReview: 'honorarios.extra.review', exApprove: 'honorarios.extra.approve' };
export const RETENTION_PARAMETER = 'RETENCION_HONORARIOS';
const D = (v: string | number | Prisma.Decimal) => new Prisma.Decimal(v);
const date = (d: string) => new Date(`${d}T00:00:00.000Z`);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const ref = (u: AuthenticatedUser) => ({ userId: u.userId, email: u.email, employeeId: u.employeeId });
const name = (e: { firstName: string; lastName: string }) => `${e.firstName} ${e.lastName}`.trim();
type U = AuthenticatedUser;
type Tx = Prisma.TransactionClient;
type Contract = Prisma.HonContractGetPayload<object>;
const STATE_LABEL: Record<string, string> = { PAGADA: 'Ya pagado', EN_PAGO: 'Con pago en curso' };

export interface VerificationDto { validationRef: string; documentId: string; verifiedOn: string; issuerRut: string; number: string; issueDate: string; grossAmount: string }
export interface ContractDto { employeeId: string; legalEntityId: string; workplaceId?: string; departmentId?: string; ministerEmployeeId?: string; imputations?: Array<{ costCenterId: string; percentage: string }>; serviceObject?: string; activities?: string; deliverables?: string; startDate: string; endDate: string; totalAmount?: string; economicTerms?: string; documentId?: string }
export type ResponsibleFunction = 'reception' | 'activation';

/** Honorarios: contratos, antecedentes, nómina separada y pagos por el motor bancario existente. Ningún pago sin sus cuatro requisitos. */
@Injectable()
export class HonorariosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityService,
    private readonly scope: EmployerScopeService,
    private readonly approvals: TwoLevelApprovalService,
    private readonly employees: EmployeesService,
    private readonly parameters: LegalParameterResolverService,
    private readonly documents_: DocumentManagementService,
    private readonly security: SecurityService,
    private readonly reader: DataClassReader,
  ) {}

  private require(u: U, code: string) { if (!hasEffectivePermission(u, code)) throw new ForbiddenException(`Requiere el permiso ${code}`); }
  private audit(db: Tx | PrismaService, entity: string, entityId: string, action: string, u: U, after?: unknown, reason?: string | null, employeeId?: string) {
    return recordMaintainerAudit(db, { entity, entityId, action, after, reason: reason ?? null, performedBy: u.email, employeeId: employeeId ?? null });
  }
  private notOwn(u: U, employeeId: string, what: string) { return this.identity.assertNotOwnEmployees(ref(u), [employeeId], what); }

  private async doc(id: string | undefined, employeeId: string, label: string) {
    if (!id) throw new BadRequestException(`${label}: adjunte el documento`);
    const d = await this.prisma.employeeDocument.findUnique({ where: { id }, select: { employeeId: true, status: true, isSimulation: true } });
    if (!d || d.employeeId !== employeeId || d.isSimulation || d.status !== 'VIGENTE') throw new BadRequestException(`${label}: el documento debe ser vigente y pertenecer a la persona`);
    return id;
  }

  /** Disponibilidad real del módulo en la base a la que está conectada la API. */
  async status() {
    const [r] = await this.prisma.$queryRaw<Array<{ ok: boolean }>>`SELECT to_regclass('public.hon_boleta_verificacion') IS NOT NULL AS ok`;
    const rate = r.ok ? await this.parameters.resolveNumber(RETENTION_PARAMETER, new Date()).catch(() => null) : null;
    return { available: r.ok, ratePercent: rate ? String(rate.value) : null, paymentsEnabled: honorariosPaymentsEnabled() };
  }

  private async rateAt(on: Date) {
    const rate = await this.parameters.resolveNumber(RETENTION_PARAMETER, on).catch(() => null);
    return rate ? String(rate.value) : null;
  }

  /** Mismos criterios de cuenta que el motor bancario. Nunca devuelve el número de cuenta. */
  private async accountIssue(employeeId: string, day: string): Promise<string | null> {
    const reading = await this.reader.value('BAN.CUENTA_PAGO', { employeeId }, day);
    if (!reading || reading.value.kind !== 'ref') return 'Sin cuenta de pago vigente';
    const a = await this.prisma.employeeBankAccount.findUnique({ where: { id: reading.value.value }, select: { accountNumber: true, accountNumberEnc: true, accountHolderRut: true } });
    if (!a) return 'Sin cuenta de pago vigente';
    if (!isValidRut(a.accountHolderRut)) return 'RUN del titular inválido';
    return validAccount(plainAccount(a)) ? null : 'Número de cuenta inválido';
  }

  async paymentReadiness(legalEntityId: string) {
    await this.scope.assert([legalEntityId]);
    return paymentReadiness(this.prisma, legalEntityId, (d) => this.rateAt(d), (e, day) => this.accountIssue(e, day));
  }

  /** Solo lee: no crea nómina, lote, transferencia ni registro de auditoría, y funciona con el interruptor apagado. */
  async simulatePayment(legalEntityId: string, periodKey: string) {
    const v = await this.payroll(legalEntityId, periodKey);
    const day = todayDay();
    const items = await Promise.all(v.items.map(async (o) => {
      const cause = o.state === 'HABILITADA' ? await this.accountIssue(o.employeeId, day) : o.causes.join('; ') || STATE_LABEL[o.state] || o.state;
      return { id: o.id, person: o.person, rut: o.rut, gross: o.gross, retention: o.retention, retentionRate: o.retentionRate, net: o.net, state: o.state, included: !cause, cause };
    }));
    const included = items.filter((i) => i.included);
    const total = (f: (i: (typeof items)[number]) => string | null) => included.reduce((t, i) => t.plus(f(i) ?? 0), D(0)).toString();
    return { simulated: true, legalEntityId, periodKey, paymentDate: v.paymentDate, calendarWarning: v.calendarWarning, items, totals: { count: included.length, excluded: items.length - included.length, gross: total((i) => i.gross), retention: total((i) => i.retention), net: total((i) => i.net) } };
  }

  async simulateRetention(gross: string, on: string) {
    if (!/^\d+(\.\d{1,2})?$/.test(gross ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(on ?? '')) throw new BadRequestException('Indique un monto bruto y una fecha válidos');
    const rate = await this.rateAt(date(on));
    if (!rate) throw new BadRequestException('No hay una tasa de retención aprobada vigente en esa fecha');
    const r = hypotheticalRetention(gross, rate);
    return { simulated: true, on, ratePercent: rate, gross: r.gross.toString(), retention: r.retained.toString(), net: r.net.toString() };
  }

  private async assertIntegrity(ids: Array<string | null | undefined>, u: U) {
    for (const id of new Set(ids.filter((x): x is string => !!x))) {
      const r = await this.documents_.integrity(id, u);
      if (!r.ok) throw new ConflictException(`El archivo del documento ${r.number} no coincide con su huella registrada`);
    }
  }

  // ── Configuración ───────────────────────────────────────────────────────
  async config(legalEntityId: string) {
    await this.scope.assert([legalEntityId]);
    return (await this.prisma.honConfig.findUnique({ where: { legalEntityId } })) ?? { legalEntityId, paymentDay: 5, nonBusiness: 'MISMO_DIA', revalidationDays: 5, multiCostCenter: false, multiCostRule: null, updatedBy: null, updatedAt: null };
  }

  async saveConfig(dto: { legalEntityId: string; paymentDay: number; nonBusiness: NonBusiness; revalidationDays: number; multiCostCenter?: boolean; multiCostRule?: string }, u: U) {
    this.require(u, P.config);
    await this.scope.assert([dto.legalEntityId]);
    if (dto.multiCostCenter && (dto.multiCostRule ?? '').trim().length < 10) throw new BadRequestException('Imputar a varios centros exige una regla expresa');
    const before = await this.config(dto.legalEntityId);
    const data = { paymentDay: dto.paymentDay, nonBusiness: dto.nonBusiness, revalidationDays: dto.revalidationDays, multiCostCenter: !!dto.multiCostCenter, multiCostRule: dto.multiCostCenter ? dto.multiCostRule!.trim() : null, updatedBy: u.email, updatedAt: new Date() };
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.honConfig.upsert({ where: { legalEntityId: dto.legalEntityId }, create: { legalEntityId: dto.legalEntityId, ...data }, update: data });
      await recordMaintainerAudit(tx, { entity: 'HonConfig', entityId: dto.legalEntityId, action: 'CONFIGURAR', before, after: data, performedBy: u.email });
      return row;
    });
  }

  // ── Persona única por RUN ───────────────────────────────────────────────
  async person(rawRut: string) {
    const rut = normalizeRut(rawRut);
    if (!rut) throw new BadRequestException('RUN inválido');
    const e = await this.prisma.employee.findUnique({ where: { rut }, select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true, status: true } });
    if (!e) return { rut, found: false as const };
    const today = new Date();
    const [labor, honorarios] = await Promise.all([
      this.prisma.contract.findMany({ where: { employeeId: e.id, startDate: { lte: today }, OR: [{ endDate: null }, { endDate: { gte: today } }] }, select: { id: true, contractNumber: true, startDate: true, endDate: true, legalEntityId: true } }),
      this.prisma.honContract.findMany({ where: { employeeId: e.id }, select: { id: true, number: true, status: true, startDate: true, endDate: true }, orderBy: { startDate: 'desc' } }),
    ]);
    return { rut, found: true as const, person: e, laborContracts: labor, honorariosContracts: honorarios, situation: labor.length ? 'Trabajador con contrato laboral vigente' : 'Sin contrato laboral vigente' };
  }

  // ── Administración de responsables (usa la asignación de roles de Seguridad) ──
  private roleOf(fn: ResponsibleFunction) { return fn === 'reception' ? 'HON_RECEPTION' : 'HON_CONTRACT_ACTIVATION'; }

  async roleHolders() {
    const rows = await this.prisma.user.findMany({ where: { isActive: true }, select: { id: true, email: true, personRut: true, accessRoles: { select: { role: { select: { code: true } } } }, legalEntityScopes: { select: { legalEntityId: true } } }, orderBy: { email: 'asc' } });
    const users = rows.map((r) => ({ id: r.id, email: r.email, hasRut: !!r.personRut, legalEntityIds: r.legalEntityScopes.map((s) => s.legalEntityId), roles: r.accessRoles.map((a) => a.role.code) }));
    return { users, functions: (['reception', 'activation'] as const).map((fn) => ({ key: fn, label: fn === 'reception' ? 'Recepción conforme' : 'Activación de contratos', permission: fn === 'reception' ? P.reception : P.activate, holders: users.filter((x) => x.roles.includes(this.roleOf(fn))) })) };
  }

  async setRoleHolder(dto: { userId: string; fn: ResponsibleFunction; grant: boolean }, u: U) {
    const code = this.roleOf(dto.fn);
    const user = await this.prisma.user.findUnique({ where: { id: dto.userId }, select: { personRut: true, accessRoles: { select: { role: { select: { code: true } } } } } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (dto.grant && !user.personRut) throw new BadRequestException('El usuario debe tener RUN registrado');
    const current = user.accessRoles.map((a) => a.role.code);
    if (dto.grant === current.includes(code)) throw new ConflictException(dto.grant ? 'El usuario ya tiene esta función' : 'El usuario no tiene esta función');
    await this.security.setUserRoles(dto.userId, dto.grant ? [...current, code] : current.filter((c) => c !== code), u);
    return this.roleHolders();
  }

  documents(employeeId: string) {
    return this.prisma.employeeDocument.findMany({ where: { employeeId, isSimulation: false, status: 'VIGENTE' }, select: { id: true, number: true, title: true }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  /** Crea la ficha solo si el RUN no existe, con el servicio común de Personas. Nunca duplica. */
  async registerPerson(dto: { rut: string; firstName: string; lastName: string; secondLastName?: string; email?: string }, u: U) {
    this.require(u, P.manage);
    const rut = normalizeRut(dto.rut);
    if (!rut) throw new BadRequestException('RUN inválido');
    const existing = await this.prisma.employee.findUnique({ where: { rut } });
    if (existing) return { created: false, person: existing };
    const person = await this.employees.create({ documentType: 'CI', documentNumber: rut, rut, firstName: dto.firstName.trim(), lastName: dto.lastName.trim(), secondLastName: dto.secondLastName?.trim() || undefined, email: dto.email?.trim() || undefined } as never);
    await this.audit(this.prisma, 'HonPerson', person!.id, 'CREAR_FICHA', u, { origen: 'Honorarios' }, null, person!.id);
    return { created: true, person };
  }

  // ── Contratos ───────────────────────────────────────────────────────────
  /** Mínimos para guardar: persona, empresa, período y que lo informado exista y sea coherente. */
  private async refs(dto: ContractDto) {
    const [e, le, dep, wp] = await Promise.all([this.prisma.employee.findUnique({ where: { id: dto.employeeId } }), this.prisma.legalEntity.findUnique({ where: { id: dto.legalEntityId } }), dto.departmentId ? this.prisma.department.findUnique({ where: { id: dto.departmentId } }) : Promise.resolve(true), dto.workplaceId ? this.prisma.positionCatalogItem.findUnique({ where: { id: dto.workplaceId } }) : Promise.resolve(true)]);
    if (!e?.rut || !normalizeRut(e.rut)) throw new BadRequestException('La persona debe tener RUN válido');
    if (!le || !dep || !wp) throw new BadRequestException('Empresa, unidad o establecimiento no existen');
    if (dto.endDate < dto.startDate) throw new BadRequestException('El término no puede ser anterior al inicio');
    if (dto.totalAmount && D(dto.totalAmount).lessThanOrEqualTo(0)) throw new BadRequestException('El valor contratado debe ser positivo');
    if (dto.ministerEmployeeId) await this.assertMinister(dto.ministerEmployeeId, dto.legalEntityId, functionDate(date(dto.startDate), date(dto.endDate), date(todayDay())), dto.employeeId);
    if (dto.imputations?.length) await this.assertImputations(dto.imputations, dto.legalEntityId, date(dto.startDate));
  }

  // ── Ministro de fe ───────────────────────────────────────────────────────
  private laborContracts(where: Prisma.ContractWhereInput, on: Date) {
    return this.prisma.contract.findMany({ where: { ...where, isActive: true, startDate: { lte: on }, OR: [{ endDate: null }, { endDate: { gte: on } }], NOT: [{ contractType: { code: 'HONORARIOS' } }, { laborRegime: { engineRegime: 'HONORARIOS' } }] }, include: { position: { select: { title: true, departmentId: true, establishmentId: true, cargo: { select: { name: true } }, department: { select: { name: true } }, establishment: { select: { name: true } } } } }, orderBy: { startDate: 'asc' } });
  }

  private authorizations(where: Prisma.HonMinisterAuthorizationWhereInput, on: Date) {
    return this.prisma.honMinisterAuthorization.findMany({ where: { ...where, status: 'ACTIVA', validFrom: { lte: on }, OR: [{ validTo: null }, { validTo: { gte: on } }] } });
  }
  private covering(a: { workplaceId: string | null; departmentId: string | null }, c: { position: { establishmentId: string | null; departmentId: string } }) {
    return (!a.workplaceId || a.workplaceId === c.position.establishmentId) && (!a.departmentId || a.departmentId === c.position.departmentId);
  }

  /** Contrato laboral dependiente vigente en la empresa, autorización formal vigente y distinto del prestador. */
  private async assertMinister(employeeId: string, legalEntityId: string, on: Date, providerId: string) {
    const same = employeeId === providerId || (await this.identity.same({ employeeId }, { employeeId: providerId }));
    if (same) throw new BadRequestException('El ministro de fe no puede ser el propio prestador');
    const labor = await this.laborContracts({ employeeId, legalEntityId }, on);
    if (!labor.length) throw new BadRequestException(`El ministro de fe no tiene contrato laboral dependiente vigente en la empresa al ${dayOf(on)}`);
    const auths = await this.authorizations({ employeeId, legalEntityId }, on);
    const auth = auths.find((a) => labor.some((c) => this.covering(a, c)));
    if (!auth) throw new BadRequestException(`El funcionario no está autorizado como ministro de fe al ${dayOf(on)}`);
    return { auth, labor: labor[0] };
  }

  /** Selector: consulta Gestión de Personas. Con `candidates`, incluye a quienes aún no están autorizados. */
  async ministers(q: { legalEntityId: string; on?: string; q?: string; providerId?: string; candidates?: boolean }) {
    if (!q.legalEntityId) return [];
    await this.scope.assert([q.legalEntityId]);
    const on = date(q.on || todayDay());
    const labor = await this.laborContracts({ legalEntityId: q.legalEntityId }, on);
    const [auths, people, users] = await Promise.all([this.authorizations({ legalEntityId: q.legalEntityId }, on), this.prisma.employee.findMany({ where: { id: { in: labor.map((c) => c.employeeId) } }, select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true } }), this.prisma.user.findMany({ where: { employeeId: { in: labor.map((c) => c.employeeId) }, isActive: true }, select: { employeeId: true, accessRoles: { select: { role: { select: { permissions: { select: { permission: { select: { code: true } } } } } } } } } })]);
    const term = (q.q ?? '').trim().toLowerCase(), norm = (v: string) => v.replace(/[.\-\s]/g, '').toLowerCase();
    const out: Array<{ employeeId: string; rut: string | null; name: string; cargo: string; establishment: string | null; department: string; contractFrom: string; contractTo: string | null; authorizationId: string | null; canEmit: boolean }> = [];
    for (const c of labor) {
      if (c.employeeId === q.providerId) continue;
      if (q.providerId && (await this.identity.same({ employeeId: c.employeeId }, { employeeId: q.providerId }))) continue;
      const auth = auths.find((a) => a.employeeId === c.employeeId && this.covering(a, c));
      if (!q.candidates && !auth) continue;
      const p = people.find((x) => x.id === c.employeeId); if (!p) continue;
      const row = { employeeId: c.employeeId, rut: p.rut, name: `${name(p)}${p.secondLastName ? ` ${p.secondLastName}` : ''}`, cargo: c.position.cargo?.name ?? c.position.title, establishment: c.position.establishment?.name ?? null, department: c.position.department.name, contractFrom: dayOf(c.startDate), contractTo: c.endDate && dayOf(c.endDate) < '9999' ? dayOf(c.endDate) : null, authorizationId: auth?.id ?? null, canEmit: users.some((u) => u.employeeId === c.employeeId && u.accessRoles.some((a) => a.role.permissions.some((x) => x.permission.code === P.reception))) };
      if (term && ![row.name, row.establishment ?? '', row.department].some((v) => v.toLowerCase().includes(term)) && !norm(row.rut ?? '').includes(norm(term))) continue;
      if (!out.some((x) => x.employeeId === row.employeeId)) out.push(row);
    }
    return out.sort((x, y) => x.name.localeCompare(y.name, 'es'));
  }

  async listAuthorizations(legalEntityId: string) {
    await this.scope.assert([legalEntityId]);
    const rows = await this.prisma.honMinisterAuthorization.findMany({ where: { legalEntityId }, orderBy: { grantedAt: 'desc' } });
    const people = await this.prisma.employee.findMany({ where: { id: { in: rows.map((r) => r.employeeId) } }, select: { id: true, rut: true, firstName: true, lastName: true } });
    return rows.map((r) => { const p = people.find((x) => x.id === r.employeeId); return { ...r, rut: p?.rut ?? null, name: p ? name(p) : r.employeeId }; });
  }

  async grantMinister(dto: { employeeId: string; legalEntityId: string; workplaceId?: string; departmentId?: string; validFrom: string; validTo?: string; instrument: string }, u: U) {
    this.require(u, P.minister);
    await this.scope.assert([dto.legalEntityId]);
    await this.notOwn(u, dto.employeeId, 'no puede autorizarse a sí mismo como ministro de fe');
    if ((await this.laborContracts({ employeeId: dto.employeeId, legalEntityId: dto.legalEntityId }, date(dto.validFrom))).length === 0) throw new BadRequestException('El funcionario no tiene contrato laboral dependiente vigente en la empresa en esa fecha');
    const id = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      await tx.honMinisterAuthorization.create({ data: { id, employeeId: dto.employeeId, legalEntityId: dto.legalEntityId, workplaceId: dto.workplaceId || null, departmentId: dto.departmentId || null, validFrom: date(dto.validFrom), validTo: dto.validTo ? date(dto.validTo) : null, instrument: dto.instrument.trim(), grantedBy: u.email } });
      await this.audit(tx, 'HonMinister', id, 'AUTORIZAR', u, dto, dto.instrument, dto.employeeId);
    });
    return this.listAuthorizations(dto.legalEntityId);
  }

  async revokeMinister(id: string, reason: string, u: U) {
    this.require(u, P.minister);
    const a = await this.prisma.honMinisterAuthorization.findUnique({ where: { id } });
    if (!a) throw new NotFoundException('Autorización no encontrada');
    await this.scope.assert([a.legalEntityId]);
    if (a.status !== 'ACTIVA') throw new ConflictException('La autorización ya fue revocada');
    await this.prisma.$transaction(async (tx) => {
      await tx.honMinisterAuthorization.update({ where: { id }, data: { status: 'REVOCADA', revokedBy: u.email, revokedAt: new Date(), revokeReason: reason } });
      await this.audit(tx, 'HonMinister', id, 'REVOCAR', u, null, reason, a.employeeId);
    });
    return this.listAuthorizations(a.legalEntityId);
  }

  // ── Imputaciones ─────────────────────────────────────────────────────────
  private async assertImputations(rows: Array<{ costCenterId: string; percentage: string }>, legalEntityId: string, on: Date) {
    const cfg = await this.prisma.honConfig.findUnique({ where: { legalEntityId } });
    const errors = imputationErrors(rows, !!cfg?.multiCostCenter && !!cfg.multiCostRule);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    const centers = await this.prisma.costCenter.findMany({ where: { id: { in: rows.map((r) => r.costCenterId) } } });
    for (const r of rows) {
      const c = centers.find((x) => x.id === r.costCenterId);
      if (!c) throw new BadRequestException('El centro de costos no existe');
      if (c.status !== 'ACTIVE' || c.effectiveFrom > on || (c.effectiveTo && c.effectiveTo < on)) throw new BadRequestException(`El centro de costos ${c.code} no está vigente`);
      if (c.legalEntityId && c.legalEntityId !== legalEntityId) throw new BadRequestException(`El centro de costos ${c.code} pertenece a otra empresa`);
    }
  }

  private async setImputations(tx: Tx, contractId: string, rows: Array<{ costCenterId: string; percentage: string }>, u: U) {
    const key = (r: { costCenterId: string; percentage: string | Prisma.Decimal }) => `${r.costCenterId}:${D(r.percentage).toFixed(2)}`;
    const current = await tx.honImputation.findMany({ where: { contractId, supersededAt: null } });
    if (current.map(key).sort().join() === rows.map(key).sort().join()) return; // Sin cambios no genera historial.
    await tx.honImputation.updateMany({ where: { contractId, supersededAt: null }, data: { supersededAt: new Date(), supersededBy: u.email } });
    await tx.honImputation.createMany({ data: rows.map((r) => ({ id: randomUUID(), contractId, costCenterId: r.costCenterId, percentage: D(r.percentage), createdBy: u.email })) });
  }

  async imputations() {
    const scope = await this.scope.where('legalEntityId');
    const contracts = await this.prisma.honContract.findMany({ where: { ...scope, status: { in: ['BORRADOR', 'VIGENTE', 'FINALIZADO'] } }, orderBy: { number: 'desc' }, take: 300 });
    const [rows, centers, people] = await Promise.all([this.prisma.honImputation.findMany({ where: { contractId: { in: contracts.map((c) => c.id) }, supersededAt: null } }), this.prisma.costCenter.findMany({ select: { id: true, code: true, name: true } }), this.prisma.employee.findMany({ where: { id: { in: contracts.map((c) => c.employeeId) } }, select: { id: true, firstName: true, lastName: true } })]);
    return contracts.map((c) => { const p = people.find((x) => x.id === c.employeeId); return { contractId: c.id, number: c.number, status: c.status, person: p ? name(p) : '', imputations: rows.filter((r) => r.contractId === c.id).map((r) => ({ center: centers.find((x) => x.id === r.costCenterId), percentage: r.percentage.toString() })) }; });
  }

  // ── Documentos del Expediente Digital ────────────────────────────────────
  private async assertDocFree(documentId: string, contractId: string) {
    const other = await this.prisma.honDocumentLink.findFirst({ where: { documentId, contractId: { not: contractId } } });
    if (!other) return;
    const c = await this.prisma.honContract.findUnique({ where: { id: other.contractId }, select: { status: true, number: true } });
    if (c?.status !== 'ANULADO') throw new ConflictException(`El documento ya respalda el contrato N° ${c?.number}`);
  }
  private async link(tx: Tx, documentId: string, contractId: string, kind: string, u: U, obligation?: { id: string; periodKey: string }) {
    const exists = await tx.honDocumentLink.findFirst({ where: { documentId, contractId, kind, obligationId: obligation?.id ?? null } });
    if (!exists) await tx.honDocumentLink.create({ data: { id: randomUUID(), documentId, contractId, obligationId: obligation?.id ?? null, periodKey: obligation?.periodKey ?? null, kind, linkedBy: u.email } });
  }

  async addObligationDocument(id: string, dto: { kind: string; documentId: string }, u: U) {
    this.require(u, P.document);
    const o = await this.one(id);
    await this.doc(dto.documentId, o.employeeId, 'Documento');
    await this.assertDocFree(dto.documentId, o.contractId);
    await this.prisma.$transaction(async (tx) => { await this.link(tx, dto.documentId, o.contractId, dto.kind, u, o); await this.audit(tx, 'HonObligation', id, `DOCUMENTO_${dto.kind}`, u, { documentId: dto.documentId }, null, o.employeeId); });
    return this.obligation(id, u);
  }

  private async linkedDocuments(where: Prisma.HonDocumentLinkWhereInput) {
    const links = await this.prisma.honDocumentLink.findMany({ where, orderBy: { linkedAt: 'asc' } });
    const docs = await this.prisma.employeeDocument.findMany({ where: { id: { in: links.map((l) => l.documentId) } }, select: { id: true, number: true, title: true, status: true } });
    return links.map((l) => ({ ...l, document: docs.find((d) => d.id === l.documentId) ?? null }));
  }

  // ── Prestadores, bandejas, historial y reportes ──────────────────────────
  async providers() {
    const contracts = await this.prisma.honContract.findMany({ where: await this.scope.where('legalEntityId'), select: { employeeId: true, status: true, startDate: true, endDate: true } });
    const ids = [...new Set(contracts.map((c) => c.employeeId))];
    const people = await this.prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, rut: true, firstName: true, lastName: true } });
    const today = date(todayDay());
    const labor = ids.length ? await this.laborContracts({ employeeId: { in: ids } }, today) : [];
    return people.map((p) => { const mine = contracts.filter((c) => c.employeeId === p.id); return { employeeId: p.id, rut: p.rut, name: name(p), total: mine.length, active: mine.filter((c) => c.status === 'VIGENTE').length, situation: labor.some((c) => c.employeeId === p.id) ? 'Con contrato laboral vigente' : 'Prestador exclusivo' }; }).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  async provider(employeeId: string) {
    const p = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, rut: true, firstName: true, lastName: true } });
    if (!p) throw new NotFoundException('Persona no encontrada');
    const [contracts, labor] = await Promise.all([this.contracts({ employeeId }), this.laborContracts({ employeeId }, date(todayDay()))]);
    const links = await this.linkedDocuments({ contractId: { in: contracts.map((c) => c.id) } });
    return { employeeId: p.id, rut: p.rut, name: name(p), laborContracts: labor.map((c) => ({ id: c.id, contractNumber: c.contractNumber, cargo: c.position.cargo?.name ?? c.position.title, from: dayOf(c.startDate) })), contracts, documents: links };
  }

  async queue(q: { periodKey?: string; state?: string; employeeId?: string }) {
    const scope = await this.scope.where('legalEntityId');
    // FICHA-ACC: el filtro por persona se suma al alcance por empresa (nunca lo reemplaza).
    const rows = await describeObligations(this.prisma, await this.prisma.honObligation.findMany({ where: { ...scope, status: { not: 'ANULADA' }, ...(q.periodKey ? { periodKey: q.periodKey } : {}), ...(q.employeeId ? { employeeId: q.employeeId } : {}) }, include: OBLIGATION_INCLUDE, orderBy: { number: 'desc' }, take: 500 }));
    const people = await this.prisma.employee.findMany({ where: { id: { in: rows.map((r) => r.obligation.employeeId) } }, select: { id: true, rut: true, firstName: true, lastName: true } });
    return rows.filter((r) => !q.state || r.state === q.state).map((r) => { const p = people.find((x) => x.id === r.obligation.employeeId); return { ...this.present(r), rut: p?.rut ?? null, person: p ? name(p) : '' }; });
  }

  async history(q: { entity?: string }) {
    return this.prisma.maintainerAudit.findMany({ where: { entity: q.entity ? q.entity : { in: ['HonContract', 'HonObligation', 'HonExtra', 'HonPayroll', 'HonConfig', 'HonMinister', 'HonPerson'] } }, orderBy: { performedAt: 'desc' }, take: 300 });
  }

  async report(legalEntityId: string, year: number) {
    await this.scope.assert([legalEntityId]);
    const rows = await describeObligations(this.prisma, await loadObligations(this.prisma, { legalEntityId, periodKey: { startsWith: String(year) }, status: { not: 'ANULADA' } }));
    const months = [...new Set(rows.map((r) => r.obligation.periodKey))].sort();
    return months.map((periodKey) => { const g = rows.filter((r) => r.obligation.periodKey === periodKey), t = (f: (r: (typeof g)[number]) => Prisma.Decimal | null) => g.reduce((s, r) => s.plus(f(r) ?? 0), D(0)).toString(); return { periodKey, count: g.length, gross: t((r) => r.obligation.grossAmount), retention: t((r) => r.obligation.retentionAmount), net: t((r) => r.obligation.netAmount), paid: t((r) => r.paid), byState: Object.fromEntries(['HABILITADA', 'PENDIENTE', 'BLOQUEADA', 'EN_PAGO', 'PAGADA'].map((st) => [st, g.filter((r) => r.state === st).length])) }; });
  }

  private overlap<T>(fn: () => Promise<T>): Promise<T> {
    return fn().catch((err: Error & { code?: string }) => {
      if (/hon_contrato_sin_traslape|23P01|conflicting key/.test(`${err.code} ${err.message}`)) throw new ConflictException('La persona ya tiene un contrato de honorarios en fechas superpuestas');
      throw err;
    });
  }

  private snapshot(db: Tx, c: Contract, action: string, u: U, reason?: string | null, documentId?: string | null) {
    const { totalAmount, ...rest } = c;
    return db.honContractVersion.create({ data: { id: randomUUID(), contractId: c.id, action, snapshot: { ...rest, totalAmount: totalAmount?.toString() ?? null } as unknown as Prisma.InputJsonValue, reason: reason ?? null, documentId: documentId ?? null, performedBy: u.email } });
  }

  private fields(dto: ContractDto) {
    const text = (v?: string) => v?.trim() || null;
    return { employeeId: dto.employeeId, legalEntityId: dto.legalEntityId, workplaceId: dto.workplaceId || null, departmentId: dto.departmentId || null, ministerEmployeeId: dto.ministerEmployeeId || null, serviceObject: text(dto.serviceObject), activities: text(dto.activities), deliverables: text(dto.deliverables), startDate: date(dto.startDate), endDate: date(dto.endDate), totalAmount: dto.totalAmount ? D(dto.totalAmount) : null, economicTerms: text(dto.economicTerms), documentId: dto.documentId || null };
  }

  async createContract(dto: ContractDto, u: U) {
    this.require(u, P.manage);
    await this.scope.assert([dto.legalEntityId]);
    await this.refs(dto);
    await this.notOwn(u, dto.employeeId, 'no puede registrar su propio contrato de honorarios');
    if (dto.documentId) await this.doc(dto.documentId, dto.employeeId, 'Contrato');
    const id = randomUUID();
    if (dto.documentId) await this.assertDocFree(dto.documentId, id);
    await this.overlap(() => this.prisma.$transaction(async (tx) => {
      const c = await tx.honContract.create({ data: { id, ...this.fields(dto), createdBy: u.email, createdByUserId: u.userId } });
      await this.snapshot(tx, c, 'CREAR', u);
      if (dto.imputations?.length) await this.setImputations(tx, id, dto.imputations, u);
      if (dto.documentId) await this.link(tx, dto.documentId, id, 'CONTRATO', u);
      await this.audit(tx, 'HonContract', id, 'CREAR', u, { numero: c.number }, null, c.employeeId);
    }));
    return this.contract(id);
  }

  private async loadContract(id: string) {
    const c = await this.prisma.honContract.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Contrato de honorarios no encontrado');
    await this.scope.assert([c.legalEntityId]);
    return c;
  }

  async updateDraft(id: string, dto: ContractDto, u: U) {
    this.require(u, P.manage);
    const c = await this.loadContract(id);
    if (c.status !== 'BORRADOR') throw new ConflictException('Solo un borrador se edita libremente; un contrato vigente se modifica con motivo');
    await this.scope.assert([dto.legalEntityId]);
    await this.refs(dto);
    if (dto.documentId) { await this.doc(dto.documentId, dto.employeeId, 'Contrato'); await this.assertDocFree(dto.documentId, id); }
    await this.overlap(() => this.prisma.$transaction(async (tx) => {
      if (dto.imputations) await this.setImputations(tx, id, dto.imputations, u);
      if (dto.documentId) await this.link(tx, dto.documentId, id, 'CONTRATO', u);
      // Cambiar un borrador retira la solicitud anterior: lo que se activa es lo último revisado.
      const n = await tx.honContract.update({ where: { id }, data: { ...this.fields(dto), activationRequestedAt: null, activationRequestedBy: null, updatedAt: new Date() } });
      await this.snapshot(tx, n, 'EDITAR_BORRADOR', u);
    }));
    return this.contract(id);
  }

  private async readiness(c: Contract) {
    const imputations = await this.prisma.honImputation.findMany({ where: { contractId: c.id, supersededAt: null } });
    const missing = activationMissing({ ...c, imputationOk: imputations.length > 0 });
    if (c.documentId) { const d = await this.prisma.employeeDocument.findUnique({ where: { id: c.documentId }, select: { status: true, employeeId: true, isSimulation: true } }); if (!d || d.status !== 'VIGENTE' || d.isSimulation || d.employeeId !== c.employeeId) missing.push('Documento original vigente de la persona'); }
    if (c.ministerEmployeeId) { try { await this.assertMinister(c.ministerEmployeeId, c.legalEntityId, functionDate(c.startDate, c.endDate, date(todayDay())), c.employeeId); } catch (e) { missing.push((e as Error).message); } }
    if (imputations.length) { try { await this.assertImputations(imputations.map((i) => ({ costCenterId: i.costCenterId, percentage: i.percentage.toString() })), c.legalEntityId, c.startDate); } catch (e) { missing.push((e as Error).message); } }
    return missing;
  }

  /** Único punto que exige todos los antecedentes antes de pasar el contrato a quien lo activa. */
  async requestActivation(id: string, u: U) {
    this.require(u, P.manage);
    const c = await this.loadContract(id);
    if (c.status !== 'BORRADOR') throw new ConflictException('Solo se solicita la activación de un borrador');
    const missing = await this.readiness(c);
    if (missing.length) throw new BadRequestException(`Faltan antecedentes para solicitar la activación: ${missing.join('; ')}`);
    await this.prisma.$transaction(async (tx) => {
      const n = await tx.honContract.update({ where: { id }, data: { activationRequestedBy: u.email, activationRequestedAt: new Date(), updatedAt: new Date() } });
      await this.snapshot(tx, n, 'SOLICITAR_ACTIVACION', u);
      await this.audit(tx, 'HonContract', id, 'SOLICITAR_ACTIVACION', u, null, null, c.employeeId);
    });
    return this.contract(id);
  }

  async activate(id: string, u: U) {
    this.require(u, P.activate);
    const c = await this.loadContract(id);
    if (c.status !== 'BORRADOR') throw new ConflictException('Solo se activa un borrador');
    if (!c.activationRequestedAt) throw new ConflictException('Primero debe solicitarse la activación');
    const missing = await this.readiness(c);
    if (missing.length) throw new BadRequestException(`Faltan antecedentes: ${missing.join('; ')}`);
    if (await this.identity.same(ref(u), { email: c.activationRequestedBy! })) throw new ForbiddenException('Segregación de funciones: activa una persona distinta de quien solicitó la activación');
    if (await this.identity.same(ref(u), { userId: c.createdByUserId, email: c.createdBy })) throw new ForbiddenException('Segregación de funciones: activa una persona distinta de quien registró el contrato');
    await this.notOwn(u, c.employeeId, 'no puede activar su propio contrato');
    await this.prisma.$transaction(async (tx) => {
      const n = await tx.honContract.update({ where: { id }, data: { status: 'VIGENTE', activatedBy: u.email, activatedAt: new Date(), updatedAt: new Date() } });
      await this.snapshot(tx, n, 'ACTIVAR', u);
      await this.audit(tx, 'HonContract', id, 'ACTIVAR', u, null, null, c.employeeId);
    });
    return this.contract(id);
  }

  private async committed(contractId: string, excludeId?: string) {
    const rows = await this.prisma.honObligation.findMany({ where: { contractId, status: { not: 'ANULADA' }, grossAmount: { not: null }, ...(excludeId ? { id: { not: excludeId } } : {}) }, select: { grossAmount: true } });
    return rows.reduce((s, r) => s.plus(r.grossAmount!), D(0));
  }

  /** Modifica un contrato vigente conservando la versión anterior. No cambia persona, inicio ni documento original. */
  async modify(id: string, dto: { endDate?: string; totalAmount?: string; ministerEmployeeId?: string; imputations?: Array<{ costCenterId: string; percentage: string }>; economicTerms?: string; activities?: string; deliverables?: string; reason: string; documentId?: string }, u: U) {
    this.require(u, P.manage);
    const c = await this.loadContract(id);
    if (c.status !== 'VIGENTE') throw new ConflictException('Solo se modifica un contrato vigente');
    await this.doc(dto.documentId, c.employeeId, 'Respaldo de la modificación');
    const data: Prisma.HonContractUpdateInput = { updatedAt: new Date() };
    if (dto.endDate) {
      if (dto.endDate < dayOf(c.startDate)) throw new BadRequestException('El término no puede ser anterior al inicio');
      const beyond = await this.prisma.honObligation.findFirst({ where: { contractId: id, status: { not: 'ANULADA' }, periodKey: { gt: dto.endDate.slice(0, 7) } } });
      if (beyond) throw new ConflictException(`Hay una obligación del período ${beyond.periodKey} posterior a ese término`);
      data.endDate = date(dto.endDate);
    }
    if (dto.totalAmount) { if (D(dto.totalAmount).lessThan(await this.committed(id))) throw new ConflictException('El valor no puede quedar bajo lo ya comprometido'); data.totalAmount = D(dto.totalAmount); }
    if (dto.ministerEmployeeId) { await this.assertMinister(dto.ministerEmployeeId, c.legalEntityId, functionDate(c.startDate, c.endDate, date(todayDay())), c.employeeId); data.ministerEmployeeId = dto.ministerEmployeeId; }
    if (dto.imputations) await this.assertImputations(dto.imputations, c.legalEntityId, c.startDate);
    for (const k of ['economicTerms', 'activities', 'deliverables'] as const) if (dto[k]) data[k] = dto[k]!.trim();
    await this.overlap(() => this.prisma.$transaction(async (tx) => {
      await this.snapshot(tx, c, 'ANTES_DE_MODIFICAR', u, dto.reason, dto.documentId);
      if (dto.imputations) await this.setImputations(tx, id, dto.imputations, u);
      if (dto.documentId) await this.link(tx, dto.documentId, id, 'MODIFICACION', u);
      const n = await tx.honContract.update({ where: { id }, data });
      await this.snapshot(tx, n, 'MODIFICAR', u, dto.reason, dto.documentId);
      await recordMaintainerAudit(tx, { entity: 'HonContract', entityId: id, employeeId: c.employeeId, action: 'MODIFICAR', before: { endDate: dayOf(c.endDate), totalAmount: c.totalAmount?.toString() ?? null }, after: { ...dto }, reason: dto.reason, performedBy: u.email });
    }));
    return this.contract(id);
  }

  async finalize(id: string, dto: { endDate: string; reason: string }, u: U) {
    this.require(u, P.manage);
    const c = await this.loadContract(id);
    if (c.status !== 'VIGENTE') throw new ConflictException('Solo se finaliza un contrato vigente');
    if (dto.endDate > dayOf(c.endDate) || dto.endDate < dayOf(c.startDate)) throw new BadRequestException('La fecha de finalización debe estar dentro del contrato');
    const beyond = await this.prisma.honObligation.findFirst({ where: { contractId: id, status: { not: 'ANULADA' }, periodKey: { gt: dto.endDate.slice(0, 7) } } });
    if (beyond) throw new ConflictException(`Hay una obligación del período ${beyond.periodKey} posterior a esa fecha`);
    await this.prisma.$transaction(async (tx) => {
      await this.snapshot(tx, c, 'ANTES_DE_FINALIZAR', u, dto.reason);
      await tx.honContract.update({ where: { id }, data: { status: 'FINALIZADO', endDate: date(dto.endDate), updatedAt: new Date() } });
      await this.audit(tx, 'HonContract', id, 'FINALIZAR', u, { endDate: dto.endDate }, dto.reason, c.employeeId);
    });
    return this.contract(id);
  }

  async annulContract(id: string, reason: string, u: U) {
    this.require(u, P.manage);
    const c = await this.loadContract(id);
    if (await this.prisma.honObligation.count({ where: { contractId: id, status: { not: 'ANULADA' } } })) throw new ConflictException('El contrato tiene obligaciones: no puede anularse');
    await this.prisma.$transaction(async (tx) => {
      await this.snapshot(tx, c, 'ANTES_DE_ANULAR', u, reason);
      await tx.honContract.update({ where: { id }, data: { status: 'ANULADO', updatedAt: new Date() } });
      await this.audit(tx, 'HonContract', id, 'ANULAR', u, null, reason, c.employeeId);
    });
    return this.contract(id);
  }

  async contracts(q: { status?: string; employeeId?: string }) {
    const rows = await this.prisma.honContract.findMany({ where: { ...(q.status ? { status: q.status } : {}), ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(await this.scope.where('legalEntityId')) }, orderBy: { number: 'desc' }, take: 300 });
    const people = await this.prisma.employee.findMany({ where: { id: { in: rows.map((r) => r.employeeId) } }, select: { id: true, rut: true, firstName: true, lastName: true } });
    return rows.map((r) => { const p = people.find((x) => x.id === r.employeeId); return { ...r, totalAmount: r.totalAmount?.toString() ?? null, rut: p?.rut ?? null, person: p ? name(p) : '' }; });
  }

  async contract(id: string) {
    const c = await this.loadContract(id);
    const [p, versions, obligations, committed, audit] = await Promise.all([
      this.prisma.employee.findUnique({ where: { id: c.employeeId }, select: { rut: true, firstName: true, lastName: true } }),
      this.prisma.honContractVersion.findMany({ where: { contractId: id }, orderBy: { performedAt: 'asc' }, select: { id: true, action: true, reason: true, performedBy: true, performedAt: true, documentId: true } }),
      describeObligations(this.prisma, await loadObligations(this.prisma, { contractId: id })),
      this.committed(id),
      this.prisma.maintainerAudit.findMany({ where: { entity: 'HonContract', entityId: id }, orderBy: { performedAt: 'asc' } }),
    ]);
    const [imputations, documents, transfers, minister] = await Promise.all([
      this.prisma.honImputation.findMany({ where: { contractId: id }, orderBy: { createdAt: 'asc' } }),
      this.linkedDocuments({ contractId: id }),
      this.prisma.bankTransfer.findMany({ where: { sourceKey: { in: obligations.map((o) => `HON:${o.obligation.id}`) } }, select: { id: true, sourceKey: true, batchId: true, amount: true, status: true, executedOn: true, batch: { select: { number: true, status: true } } }, orderBy: { createdAt: 'asc' } }),
      c.ministerEmployeeId ? this.prisma.employee.findUnique({ where: { id: c.ministerEmployeeId }, select: { rut: true, firstName: true, lastName: true } }) : null,
    ]);
    const centers = await this.prisma.costCenter.findMany({ where: { id: { in: imputations.map((i) => i.costCenterId) } }, select: { id: true, code: true, name: true } });
    return { imputations: imputations.map((i) => ({ id: i.id, costCenterId: i.costCenterId, center: centers.find((x) => x.id === i.costCenterId) ?? null, percentage: i.percentage.toString(), createdBy: i.createdBy, createdAt: i.createdAt, supersededAt: i.supersededAt })), documents, payments: transfers.map((t) => ({ ...t, amount: t.amount.toString(), periodKey: obligations.find((o) => `HON:${o.obligation.id}` === t.sourceKey)?.obligation.periodKey ?? null })), minister: minister && { rut: minister.rut, name: name(minister) }, ...c, totalAmount: c.totalAmount?.toString() ?? null, missing: c.status === 'BORRADOR' ? await this.readiness(c) : [], rut: p?.rut ?? null, person: p ? name(p) : '', versions, audit, committed: committed.toString(), available: c.totalAmount?.minus(committed).toString() ?? null, obligations: obligations.map((o) => this.present(o)) };
  }

  // ── Obligaciones ────────────────────────────────────────────────────────
  private present(r: Awaited<ReturnType<typeof describeObligations>>[number]) {
    const o = r.obligation;
    return { id: o.id, number: o.number, contractId: o.contractId, employeeId: o.employeeId, periodKey: o.periodKey, status: o.status, state: r.state, causes: r.causes, requirements: r.requirements, gross: o.grossAmount?.toString() ?? null, retentionRate: o.retentionRate?.toString() ?? null, retention: o.retentionAmount?.toString() ?? null, net: o.netAmount?.toString() ?? null, paid: r.paid.toString(), inProcess: r.inProcess.toString(), balance: r.balance?.toString() ?? null, extra: r.extra && { id: r.extra.id, number: r.extra.number, status: r.extra.status }, invoice: o.invoices[0] ? { ...o.invoices[0], grossAmount: o.invoices[0].grossAmount.toString(), retentionAmount: o.invoices[0].retentionAmount.toString(), netAmount: o.invoices[0].netAmount.toString() } : null, report: o.reports[0] ?? null, reception: o.receptions[0] ?? null, ministerEmployeeId: o.contract.ministerEmployeeId, verifications: r.verifications.map((v) => ({ id: v.id, kind: v.kind, verifiedOn: v.verifiedOn, reference: v.reference, performedBy: v.performedBy })), lastVerifiedOn: r.lastVerifiedOn, reviewCause: r.reviewCause, review: r.review && { reason: r.review.reason, cause: r.review.cause, performedBy: r.review.performedBy, performedAt: r.review.performedAt }, dates: r.dates };
  }

  async createObligation(dto: { contractId: string; periodKey: string }, u: U) {
    this.require(u, P.document);
    const c = await this.loadContract(dto.contractId);
    if (!validPeriod(dto.periodKey)) throw new BadRequestException('Período no válido');
    if (!['VIGENTE', 'FINALIZADO'].includes(c.status)) throw new ConflictException('El contrato no está activado');
    const { start, end } = periodBounds(dto.periodKey);
    if (c.startDate > end || c.endDate < start) throw new ConflictException('El período no está dentro del contrato');
    const id = randomUUID();
    try {
      await this.prisma.$transaction(async (tx) => { await tx.honObligation.create({ data: { id, contractId: c.id, employeeId: c.employeeId, legalEntityId: c.legalEntityId, periodKey: dto.periodKey, createdBy: u.email } }); await this.audit(tx, 'HonObligation', id, 'CREAR', u, dto, null, c.employeeId); });
    } catch (err) { if ((err as { code?: string }).code === 'P2002') throw new ConflictException('Ya existe la obligación de ese contrato y período'); throw err; }
    return this.obligation(id, u);
  }

  private async one(id: string) {
    const [o] = await loadObligations(this.prisma, { id });
    if (!o) throw new NotFoundException('Obligación no encontrada');
    await this.scope.assert([o.legalEntityId]);
    return o;
  }

  async obligation(id: string, u: U) {
    const o = await this.one(id);
    const [r] = await describeObligations(this.prisma, [o]);
    const [p, history, docs, audit] = await Promise.all([
      this.prisma.employee.findUnique({ where: { id: o.employeeId }, select: { rut: true, firstName: true, lastName: true } }),
      Promise.all([this.prisma.honInvoice.findMany({ where: { obligationId: id }, orderBy: { registeredAt: 'asc' } }), this.prisma.honReport.findMany({ where: { obligationId: id }, orderBy: { registeredAt: 'asc' } }), this.prisma.honReception.findMany({ where: { obligationId: id }, orderBy: { createdAt: 'asc' } })]),
      this.prisma.employeeDocument.findMany({ where: { employeeId: o.employeeId, isSimulation: false, status: 'VIGENTE' }, select: { id: true, number: true, title: true }, orderBy: { createdAt: 'desc' }, take: 100 }),
      this.prisma.maintainerAudit.findMany({ where: { entity: 'HonObligation', entityId: id }, orderBy: { performedAt: 'asc' } }),
    ]);
    const open = o.status === 'ABIERTA';
    const links = await this.linkedDocuments({ obligationId: id });
    return { ...this.present(r), person: p ? name(p) : '', rut: p?.rut ?? null, documents: docs, linkedDocuments: links, audit, history: { invoices: history[0].map((i) => ({ id: i.id, number: i.number, status: i.status, validatedBy: i.validatedBy, annulReason: i.annulReason })), reports: history[1].map((i) => ({ id: i.id, status: i.status, registeredBy: i.registeredBy, annulReason: i.annulReason })), receptions: history[2] },
      can: { register: open && hasEffectivePermission(u, P.document), validate: open && !!o.invoices[0] && !o.invoices[0].validatedAt && hasEffectivePermission(u, P.sii), receive: open && !!o.reports[0] && hasEffectivePermission(u, P.reception) && !!o.contract.ministerEmployeeId && (await this.identity.same(ref(u), { employeeId: o.contract.ministerEmployeeId })), enable: open && r.requirements.every((x) => x.ok) && hasEffectivePermission(u, P.enable), disable: o.status === 'HABILITADA' && ['HABILITADA'].includes(r.state) && hasEffectivePermission(u, P.enable), extra: o.status === 'HABILITADA' && r.state === 'HABILITADA' && hasEffectivePermission(u, P.exRequest), revalidate: !!o.invoices[0]?.validatedAt && r.state !== 'PAGADA' && hasEffectivePermission(u, P.sii), review: !!r.reviewCause && hasEffectivePermission(u, 'honorarios.tax.review') } };
  }

  private assertOpen(o: { status: string }) { if (o.status !== 'ABIERTA') throw new ConflictException('La obligación ya está habilitada: sus antecedentes no se modifican'); }

  private async rate(issueDay: Date) {
    const p = await this.parameters.resolveNumber(RETENTION_PARAMETER, issueDay).catch(() => null);
    if (!p) throw new ConflictException(`No hay una tasa de retención aprobada (${RETENTION_PARAMETER}) vigente a la fecha de la boleta`);
    return p;
  }

  async registerInvoice(id: string, dto: { issuerRut: string; number: string; issueDate: string; grossAmount: string; retentionAmount: string; netAmount: string; documentId: string }, u: U) {
    this.require(u, P.document);
    const o = await this.one(id);
    this.assertOpen(o);
    await this.notOwn(u, o.employeeId, 'no puede registrar su propia boleta');
    await this.assertDocFree(dto.documentId, o.contractId);
    if (o.invoices[0]) throw new ConflictException('Ya hay una boleta activa: anúlela para registrar otra');
    await this.doc(dto.documentId, o.employeeId, 'Boleta');
    const e = await this.prisma.employee.findUniqueOrThrow({ where: { id: o.employeeId }, select: { rut: true } });
    if (normalizeRut(dto.issuerRut) !== e.rut) throw new BadRequestException('El RUN emisor de la boleta no corresponde al prestador del contrato');
    const issue = date(dto.issueDate), p = await this.rate(issue);
    if (issue < periodBounds(o.periodKey).start) throw new BadRequestException('La boleta no puede ser anterior al inicio del período del servicio');
    // Se registra lo consignado en el documento. Una diferencia con la tasa bloquea hasta su revisión; GPR no recalcula la boleta.
    const err = invoiceSquareError({ gross: dto.grossAmount, retained: dto.retentionAmount, net: dto.netAmount });
    if (err) throw new BadRequestException(err);
    const available = o.contract.totalAmount!.minus(await this.committed(o.contractId, id));
    if (D(dto.grossAmount).greaterThan(available)) throw new ConflictException('El monto supera el saldo disponible del contrato');
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.honInvoice.create({ data: { id: randomUUID(), obligationId: id, issuerRut: e.rut!, number: dto.number.trim(), issueDate: issue, grossAmount: D(dto.grossAmount), retentionAmount: D(dto.retentionAmount), netAmount: D(dto.netAmount), documentId: dto.documentId, registeredBy: u.email } });
        await tx.honObligation.update({ where: { id }, data: { grossAmount: D(dto.grossAmount), retentionAmount: D(dto.retentionAmount), netAmount: D(dto.netAmount), retentionRate: D(p.value), parameterId: p.parameterId } });
        await this.link(tx, dto.documentId, o.contractId, 'BOLETA', u, o);
        await this.audit(tx, 'HonObligation', id, 'BOLETA_REGISTRAR', u, { numero: dto.number, bruto: dto.grossAmount, retencion: dto.retentionAmount, tasa: String(p.value) }, null, o.employeeId);
      });
    } catch (ex) { if ((ex as { code?: string }).code === 'P2002') throw new ConflictException('Esa boleta ya respalda otra obligación'); throw ex; }
    return this.obligation(id, u);
  }

  private assertVerification(inv: { issuerRut: string; number: string; issueDate: Date; grossAmount: Prisma.Decimal; registeredBy: string }, dto: VerificationDto) {
    if (dto.verifiedOn > todayDay()) throw new BadRequestException('La fecha de verificación no puede ser futura');
    const diff = verificationMismatches(inv, dto, normalizeRut);
    if (diff.length) throw new ConflictException(`Lo constatado en el SII no coincide con la boleta: ${diff.join(', ')}`);
  }
  private confirmed(dto: VerificationDto) { return { issuerRut: dto.issuerRut, number: dto.number, issueDate: dto.issueDate, grossAmount: dto.grossAmount }; }

  /** Registro de la verificación manual por procedimiento documentado: GPR no consulta al SII. */
  async validateInvoice(id: string, dto: VerificationDto, u: U) {
    this.require(u, P.sii);
    const o = await this.one(id);
    this.assertOpen(o);
    const inv = o.invoices[0];
    if (!inv) throw new ConflictException('No hay boleta activa');
    if (inv.validatedAt) throw new ConflictException('La boleta ya fue validada');
    if (await this.identity.same(ref(u), { email: inv.registeredBy })) throw new ForbiddenException('Segregación de funciones: valida una persona distinta de quien registró la boleta');
    await this.notOwn(u, o.employeeId, 'no puede validar su propia boleta');
    await this.doc(dto.documentId, o.employeeId, 'Evidencia de validación');
    this.assertVerification(inv, dto);
    await this.prisma.$transaction(async (tx) => {
      await tx.honInvoice.update({ where: { id: inv.id }, data: { validationMethod: 'PROCEDIMIENTO_DOCUMENTADO', validationRef: dto.validationRef.trim(), validationDocId: dto.documentId, validatedBy: u.email, validatedAt: new Date() } });
      await tx.honInvoiceVerification.create({ data: { id: randomUUID(), invoiceId: inv.id, kind: 'INICIAL', verifiedOn: date(dto.verifiedOn), reference: dto.validationRef.trim(), evidenceDocId: dto.documentId, confirmedData: this.confirmed(dto), performedBy: u.email } });
      await this.link(tx, dto.documentId, o.contractId, 'VALIDACION_SII', u, o);
      await this.audit(tx, 'HonObligation', id, 'BOLETA_VALIDAR', u, { metodo: 'PROCEDIMIENTO_DOCUMENTADO', referencia: dto.validationRef, fecha: dto.verifiedOn }, null, o.employeeId);
    });
    return this.obligation(id, u);
  }

  /** Nueva verificación antes de liberar el pago. Se agrega al historial; no altera la boleta. */
  async revalidateInvoice(id: string, dto: VerificationDto, u: U) {
    this.require(u, P.sii);
    const o = await this.one(id);
    const inv = o.invoices[0];
    if (!inv?.validatedAt) throw new ConflictException('La boleta aún no tiene validación inicial');
    if (await this.identity.same(ref(u), { email: inv.registeredBy })) throw new ForbiddenException('Segregación de funciones: revalida una persona distinta de quien registró la boleta');
    await this.notOwn(u, o.employeeId, 'no puede revalidar su propia boleta');
    await this.doc(dto.documentId, o.employeeId, 'Evidencia de revalidación');
    this.assertVerification(inv, dto);
    await this.assertIntegrity([inv.documentId, dto.documentId, o.contract.documentId, o.reports[0]?.documentId, o.receptions[0]?.evidenceDocId], u);
    await this.prisma.$transaction(async (tx) => {
      await tx.honInvoiceVerification.create({ data: { id: randomUUID(), invoiceId: inv.id, kind: 'REVALIDACION', verifiedOn: date(dto.verifiedOn), reference: dto.validationRef.trim(), evidenceDocId: dto.documentId, confirmedData: this.confirmed(dto), performedBy: u.email } });
      await this.link(tx, dto.documentId, o.contractId, 'VALIDACION_SII', u, o);
      await this.audit(tx, 'HonObligation', id, 'BOLETA_REVALIDAR', u, { referencia: dto.validationRef, fecha: dto.verifiedOn }, null, o.employeeId);
    });
    return this.obligation(id, u);
  }

  /** Acepta lo consignado tras revisión documentada. No cambia montos: para corregir, se anula y se registra otra boleta. */
  async taxReview(id: string, dto: { reason: string; documentId: string; paymentDate?: string }, u: U) {
    this.require(u, 'honorarios.tax.review');
    const o = await this.one(id);
    const inv = o.invoices[0];
    if (!inv) throw new ConflictException('No hay boleta activa');
    const [r] = await describeObligations(this.prisma, [o], dto.paymentDate ? date(dto.paymentDate) : null);
    if (!r.reviewCause) throw new ConflictException('La boleta no requiere revisión tributaria');
    if (await this.identity.same(ref(u), { email: inv.registeredBy })) throw new ForbiddenException('Segregación de funciones: revisa una persona distinta de quien registró la boleta');
    await this.notOwn(u, o.employeeId, 'no puede revisar su propia boleta');
    await this.doc(dto.documentId, o.employeeId, 'Respaldo de la revisión');
    await this.prisma.$transaction(async (tx) => {
      await tx.honTaxReview.create({ data: { id: randomUUID(), invoiceId: inv.id, cause: r.reviewCause!, reason: dto.reason.trim(), documentId: dto.documentId, performedBy: u.email } });
      await this.link(tx, dto.documentId, o.contractId, 'REVISION', u, o);
      await this.audit(tx, 'HonObligation', id, 'REVISION_TRIBUTARIA', u, { causa: r.reviewCause, retencion: inv.retentionAmount.toString() }, dto.reason, o.employeeId);
    });
    return this.obligation(id, u);
  }

  async annulInvoice(id: string, reason: string, u: U) {
    this.require(u, P.document);
    const o = await this.one(id);
    this.assertOpen(o);
    if (!o.invoices[0]) throw new ConflictException('No hay boleta activa');
    await this.prisma.$transaction(async (tx) => {
      await tx.honInvoice.update({ where: { id: o.invoices[0].id }, data: { status: 'ANULADA', annulReason: reason } });
      await tx.honObligation.update({ where: { id }, data: { grossAmount: null, retentionAmount: null, netAmount: null, retentionRate: null, parameterId: null } });
      await this.audit(tx, 'HonObligation', id, 'BOLETA_ANULAR', u, null, reason, o.employeeId);
    });
    return this.obligation(id, u);
  }

  async registerReport(id: string, dto: { summary: string; documentId: string }, u: U) {
    this.require(u, P.document);
    const o = await this.one(id);
    this.assertOpen(o);
    await this.notOwn(u, o.employeeId, 'no puede registrar su propio informe');
    await this.assertDocFree(dto.documentId, o.contractId);
    if (o.reports[0]) throw new ConflictException('Ya hay un informe activo: anúlelo para registrar otro');
    await this.doc(dto.documentId, o.employeeId, 'Informe');
    await this.prisma.$transaction(async (tx) => { await tx.honReport.create({ data: { id: randomUUID(), obligationId: id, summary: dto.summary.trim(), documentId: dto.documentId, registeredBy: u.email } }); await this.link(tx, dto.documentId, o.contractId, 'INFORME', u, o); await this.audit(tx, 'HonObligation', id, 'INFORME_REGISTRAR', u, null, null, o.employeeId); });
    return this.obligation(id, u);
  }

  async annulReport(id: string, reason: string, u: U) {
    this.require(u, P.document);
    const o = await this.one(id);
    this.assertOpen(o);
    if (!o.reports[0]) throw new ConflictException('No hay informe activo');
    await this.prisma.$transaction(async (tx) => { await tx.honReport.update({ where: { id: o.reports[0].id }, data: { status: 'ANULADO', annulReason: reason } }); await this.audit(tx, 'HonObligation', id, 'INFORME_ANULAR', u, null, reason, o.employeeId); });
    return this.obligation(id, u);
  }

  async reception(id: string, dto: { decision: 'CONFORME' | 'RECHAZADA'; receptionDate: string; comment?: string; documentId: string }, u: U) {
    this.require(u, P.reception);
    const o = await this.one(id);
    this.assertOpen(o);
    if (!o.contract.ministerEmployeeId) throw new ConflictException('El contrato no tiene ministro de fe designado');
    if (!(await this.identity.same(ref(u), { employeeId: o.contract.ministerEmployeeId }))) throw new ForbiddenException('Solo el ministro de fe designado en el contrato emite la recepción');
    await this.notOwn(u, o.employeeId, 'no puede recibir su propio servicio');
    const rep = o.reports[0];
    if (!rep) throw new ConflictException('Falta el informe del servicio');
    if (dto.decision === 'RECHAZADA' && (dto.comment ?? '').trim().length < 10) throw new BadRequestException('El rechazo requiere un motivo');
    await this.doc(dto.documentId, o.employeeId, 'Evidencia de recepción');
    const m = await this.assertMinister(o.contract.ministerEmployeeId, o.legalEntityId, date(dto.receptionDate), o.employeeId);
    const person = await this.prisma.employee.findUniqueOrThrow({ where: { id: o.contract.ministerEmployeeId }, select: { rut: true, firstName: true, lastName: true } });
    await this.prisma.$transaction(async (tx) => { await tx.honReception.create({ data: { id: randomUUID(), obligationId: id, reportId: rep.id, decision: dto.decision, receptionDate: date(dto.receptionDate), comment: dto.comment?.trim() || null, evidenceDocId: dto.documentId, responsibleUserId: u.userId, responsibleEmail: u.email, ministerEmployeeId: o.contract.ministerEmployeeId, ministerRut: person.rut, ministerName: name(person), authorizationId: m.auth.id } }); await this.link(tx, dto.documentId, o.contractId, 'RECEPCION', u, o); await this.audit(tx, 'HonObligation', id, `RECEPCION_${dto.decision}`, u, null, dto.comment ?? null, o.employeeId); });
    return this.obligation(id, u);
  }

  async enable(id: string, u: U) {
    this.require(u, P.enable);
    const o = await this.one(id);
    this.assertOpen(o);
    const [r] = await describeObligations(this.prisma, [o]);
    if (r.reviewCause) throw new ConflictException(`No se puede habilitar. Requiere revisión tributaria: ${r.reviewCause}`);
    const missing = r.requirements.filter((x) => !x.ok);
    if (missing.length) throw new ConflictException(`No se puede habilitar: ${missing.map((x) => x.cause).join('; ')}`);
    await this.notOwn(u, o.employeeId, 'no puede habilitar su propio pago');
    await this.assertIntegrity([o.contract.documentId, o.invoices[0].documentId, o.invoices[0].validationDocId, o.reports[0].documentId, o.receptions[0].evidenceDocId], u);
    const who = [o.invoices[0].registeredBy, o.receptions[0].responsibleEmail];
    for (const email of who) if (await this.identity.same(ref(u), { email })) throw new ForbiddenException('Segregación de funciones: habilita una persona distinta de quien registró la boleta o recibió el servicio');
    await this.prisma.$transaction(async (tx) => { await tx.honObligation.update({ where: { id }, data: { status: 'HABILITADA', enabledBy: u.email, enabledAt: new Date() } }); await this.audit(tx, 'HonObligation', id, 'HABILITAR', u, { liquido: o.netAmount?.toString() }, null, o.employeeId); });
    return this.obligation(id, u);
  }

  async disable(id: string, reason: string, u: U) {
    this.require(u, P.enable);
    const o = await this.one(id);
    const [r] = await describeObligations(this.prisma, [o]);
    if (r.state !== 'HABILITADA') throw new ConflictException('Solo se revierte una habilitación sin pagos en curso');
    await this.prisma.$transaction(async (tx) => { await tx.honObligation.update({ where: { id }, data: { status: 'ABIERTA', enabledBy: null, enabledAt: null } }); await this.audit(tx, 'HonObligation', id, 'DESHABILITAR', u, null, reason, o.employeeId); });
    return this.obligation(id, u);
  }

  // ── Nómina mensual ──────────────────────────────────────────────────────
  private async scheduled(legalEntityId: string, periodKey: string) {
    const cfg = await this.config(legalEntityId);
    const [y, m] = periodKey.split('-').map(Number);
    const from = new Date(Date.UTC(y, m - 1, 20)), to = new Date(Date.UTC(y, m + 1, 15));
    const rows = await this.prisma.calendarHoliday.findMany({ where: { active: true, scope: 'NACIONAL', date: { gte: from, lte: to } }, select: { date: true } });
    return { day: paymentDate(periodKey, cfg.paymentDay, cfg.nonBusiness as NonBusiness, new Set(rows.map((r) => dayOf(r.date)))), config: cfg };
  }

  /** Crea la nómina y las obligaciones faltantes de cada contrato del mes. Regenerar solo incorpora lo nuevo. */
  async generatePayroll(dto: { legalEntityId: string; periodKey: string }, u: U) {
    this.require(u, P.document);
    await this.scope.assert([dto.legalEntityId]);
    if (!validPeriod(dto.periodKey)) throw new BadRequestException('Período no válido');
    const { start, end } = periodBounds(dto.periodKey);
    const { day } = await this.scheduled(dto.legalEntityId, dto.periodKey);
    const contracts = await this.prisma.honContract.findMany({ where: { legalEntityId: dto.legalEntityId, status: { in: ['VIGENTE', 'FINALIZADO'] }, startDate: { lte: end }, endDate: { gte: start } } });
    const existing = await this.prisma.honObligation.findMany({ where: { contractId: { in: contracts.map((c) => c.id) }, periodKey: dto.periodKey, status: { not: 'ANULADA' } }, select: { contractId: true } });
    const missing = contracts.filter((c) => !existing.some((e) => e.contractId === c.id));
    await this.prisma.$transaction(async (tx) => {
      await tx.honPayroll.upsert({ where: { legalEntityId_periodKey: { legalEntityId: dto.legalEntityId, periodKey: dto.periodKey } }, create: { id: randomUUID(), legalEntityId: dto.legalEntityId, periodKey: dto.periodKey, paymentDate: date(day), generatedBy: u.email }, update: { paymentDate: date(day) } });
      if (missing.length) await tx.honObligation.createMany({ data: missing.map((c) => ({ id: randomUUID(), contractId: c.id, employeeId: c.employeeId, legalEntityId: c.legalEntityId, periodKey: dto.periodKey, createdBy: u.email })) });
      await this.audit(tx, 'HonPayroll', `${dto.legalEntityId}/${dto.periodKey}`, 'GENERAR', u, { obligacionesNuevas: missing.length, fechaPago: day });
    });
    return this.payroll(dto.legalEntityId, dto.periodKey);
  }

  async payroll(legalEntityId: string, periodKey: string) {
    await this.scope.assert([legalEntityId]);
    if (!validPeriod(periodKey)) throw new BadRequestException('Período no válido');
    const [nomina, { day, config }, rows, calendar] = await Promise.all([
      this.prisma.honPayroll.findUnique({ where: { legalEntityId_periodKey: { legalEntityId, periodKey } } }),
      this.scheduled(legalEntityId, periodKey),
      describeObligations(this.prisma, await loadObligations(this.prisma, { legalEntityId, periodKey, status: { not: 'ANULADA' } })),
      this.prisma.calendarYear.findUnique({ where: { year: Number(periodKey.slice(0, 4)) } }).catch(() => null),
    ]);
    const people = await this.prisma.employee.findMany({ where: { id: { in: rows.map((r) => r.obligation.employeeId) } }, select: { id: true, rut: true, firstName: true, lastName: true } });
    const items = rows.map((r) => { const p = people.find((x) => x.id === r.obligation.employeeId); return { ...this.present(r), rut: p?.rut ?? null, person: p ? name(p) : '' }; });
    const summary = Object.fromEntries(['HABILITADA', 'PENDIENTE', 'BLOQUEADA', 'EN_PAGO', 'PAGADA'].map((s) => { const g = rows.filter((r) => r.state === s); return [s, { count: g.length, net: g.reduce((t, r) => t.plus(r.obligation.netAmount ?? 0), D(0)).toString() }]; }));
    return { id: nomina?.id ?? null, number: nomina?.number ?? null, legalEntityId, periodKey, paymentDate: day, config, calendarWarning: calendar ? null : 'El calendario de feriados de ese año no está cargado', items, summary };
  }

  // ── Pago extraordinario ─────────────────────────────────────────────────
  private extraSubject(x: { id: string; cycle: number; createdBy: string; createdByUserId: string }, employeeId: string, level: 1 | 2): TwoLevelSubject {
    return { type: 'HON_EXTRA', id: x.id, cycle: x.cycle, level, permission: level === 1 ? P.exReview : P.exApprove, requesters: [{ userId: x.createdByUserId, email: x.createdBy }], employeeIds: [employeeId] };
  }

  async requestExtra(dto: { obligationId: string; reason: string }, u: U) {
    this.require(u, P.exRequest);
    if ((dto.reason ?? '').trim().length < 20) throw new BadRequestException('Fundamente la solicitud (mínimo 20 caracteres)');
    const o = await this.one(dto.obligationId);
    const [r] = await describeObligations(this.prisma, [o]);
    if (o.status !== 'HABILITADA' || r.requirements.some((x) => !x.ok)) throw new ConflictException('La obligación debe tener sus cuatro requisitos y estar habilitada');
    if (r.state !== 'HABILITADA') throw new ConflictException(`No corresponde: ${r.state}. ${r.causes.join('; ')}`);
    await this.notOwn(u, o.employeeId, 'no puede solicitar su propio pago');
    const id = randomUUID();
    try {
      await this.prisma.$transaction(async (tx) => { await tx.honExtra.create({ data: { id, obligationId: o.id, legalEntityId: o.legalEntityId, reason: dto.reason.trim(), createdBy: u.email, createdByUserId: u.userId } }); await this.audit(tx, 'HonExtra', id, 'SOLICITAR', u, { obligacion: o.number }, dto.reason, o.employeeId); });
    } catch (err) { if ((err as { code?: string }).code === 'P2002') throw new ConflictException('La obligación ya tiene un pago extraordinario en trámite'); throw err; }
    return this.extra(id, u);
  }

  private async loadExtra(id: string) {
    const x = await this.prisma.honExtra.findUnique({ where: { id }, include: { obligation: true } });
    if (!x) throw new NotFoundException('Pago extraordinario no encontrado');
    await this.scope.assert([x.legalEntityId]);
    return x;
  }

  async extras() {
    const rows = await this.prisma.honExtra.findMany({ where: await this.scope.where('legalEntityId'), orderBy: { number: 'desc' }, take: 200, include: { obligation: true } });
    const people = await this.prisma.employee.findMany({ where: { id: { in: rows.map((r) => r.obligation.employeeId) } }, select: { id: true, firstName: true, lastName: true } });
    return rows.map((r) => { const p = people.find((e) => e.id === r.obligation.employeeId); return { id: r.id, number: r.number, status: r.status, reason: r.reason, periodKey: r.obligation.periodKey, net: r.obligation.netAmount?.toString() ?? null, person: p ? name(p) : '', createdBy: r.createdBy }; });
  }

  async extra(id: string, u: U) {
    const x = await this.loadExtra(id);
    const level = x.status === 'PENDIENTE_N1' ? 1 : x.status === 'PENDIENTE_N2' ? 2 : null;
    const reasons = level ? await this.approvals.reasons(this.extraSubject(x, x.obligation.employeeId, level), u) : ['No está pendiente de autorización'];
    const approvals = await this.approvals.history('HON_EXTRA', id);
    return { id: x.id, number: x.number, status: x.status, reason: x.reason, createdBy: x.createdBy, obligationId: x.obligationId, periodKey: x.obligation.periodKey, net: x.obligation.netAmount?.toString() ?? null, approvals, can: { decide: !reasons.length, decideReasons: reasons } };
  }

  async decideExtra(id: string, dto: { decision: 'APROBAR' | 'RECHAZAR'; comment?: string }, u: U) {
    const x = await this.loadExtra(id);
    if (x.status !== 'PENDIENTE_N1' && x.status !== 'PENDIENTE_N2') throw new ConflictException('No está pendiente de autorización');
    const level = x.status === 'PENDIENTE_N1' ? 1 : 2;
    const s = this.extraSubject(x, x.obligation.employeeId, level);
    await this.approvals.assert(s, u, dto.decision, dto.comment);
    await this.prisma.$transaction(async (tx) => {
      await this.approvals.record(tx, s, u, dto.decision, dto.comment);
      await tx.honExtra.update({ where: { id }, data: { status: dto.decision === 'RECHAZAR' ? 'RECHAZADO' : level === 1 ? 'PENDIENTE_N2' : 'APROBADO' } });
      await this.audit(tx, 'HonExtra', id, `${dto.decision}_N${level}`, u, null, dto.comment ?? null, x.obligation.employeeId);
    });
    return this.extra(id, u);
  }

  // ── Información para DJ 1879 ────────────────────────────────────────────
  /** Datos estructurados por RUN y mes de pago efectivo. No es una declaración: faltan las especificaciones oficiales. */
  async dj1879(legalEntityId: string, taxYear: number) {
    await this.scope.assert([legalEntityId]);
    const year = taxYear - 1;
    const obligations = await this.prisma.honObligation.findMany({ where: { legalEntityId, status: 'HABILITADA' }, select: { id: true, employeeId: true, grossAmount: true, retentionAmount: true, netAmount: true } });
    const transfers = await this.prisma.bankTransfer.findMany({ where: { sourceKey: { in: obligations.map((o) => `HON:${o.id}`) }, status: { in: ['EJECUTADA', 'CONCILIADA'] } }, include: { batch: { select: { paymentDate: true } } } });
    const paidOn = (t: (typeof transfers)[number]) => t.executedOn ?? t.batch.paymentDate;
    const people = await this.prisma.employee.findMany({ where: { id: { in: obligations.map((o) => o.employeeId) } }, select: { id: true, rut: true, firstName: true, lastName: true } });
    const map = new Map<string, { employeeId: string; rut: string | null; name: string; months: Record<number, { gross: Prisma.Decimal; retention: Prisma.Decimal }> }>();
    for (const t of transfers.filter((x) => paidOn(x).getUTCFullYear() === year)) {
      const o = obligations.find((x) => `HON:${x.id}` === t.sourceKey)!, p = people.find((x) => x.id === o.employeeId);
      const row = map.get(o.employeeId) ?? { employeeId: o.employeeId, rut: p?.rut ?? null, name: p ? name(p) : '', months: {} };
      const m = paidOn(t).getUTCMonth() + 1, c = row.months[m] ?? { gross: D(0), retention: D(0) };
      row.months[m] = { gross: c.gross.plus(o.grossAmount!), retention: c.retention.plus(o.retentionAmount!) };
      map.set(o.employeeId, row);
    }
    const rows = [...map.values()].map((r) => ({ ...r, months: Object.entries(r.months).map(([month, v]) => ({ month: Number(month), gross: v.gross.toString(), retention: v.retention.toString() })), totalGross: Object.values(r.months).reduce((s, v) => s.plus(v.gross), D(0)).toString(), totalRetention: Object.values(r.months).reduce((s, v) => s.plus(v.retention), D(0)).toString() }));
    return { taxYear, status: 'PREPARADO', note: 'Información de apoyo. La DJ 1879 y el Certificado N.º 1 no se emiten hasta contar con las especificaciones oficiales.', rows };
  }
}
