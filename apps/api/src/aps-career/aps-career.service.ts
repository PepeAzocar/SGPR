import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IdentityService, type IdentityRef } from '../common/identity/identity.service.js';
import { TwoLevelApprovalService, type SubjectType } from '../common/two-level/two-level.service.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { assertPersonVisible } from '../common/security/person-visibility.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { LegalParameterResolutionError, LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { bienniumPlan } from '../bienniums/biennium-policy.js';
import {
  APS_ALGORITHM_VERSION, CATEGORIES, blocking, determineBaseSalary, levelFor, parseScaleMatrix, scaleContentHash, sha256, suggestCategory, trainingLedger, trainingPoints, validateCareerMatrix, validateSalaryScale,
  type CareerCell, type Check, type SalaryCell, type TrainingParams,
} from './aps-rules.js';
import type { ActDto, CreateCareerMatrixDto, CreateSalaryScaleDto, DecisionCommentDto, DeterminationDto, ImportReferenceScaleDto, ProposeCategoryDto, ProposeLevelDto, ResolutionDto } from './aps-career.dto.js';

type Tx = Prisma.TransactionClient;
type Kind = 'career' | 'scale';
const D = (v: string | number | Prisma.Decimal) => new Prisma.Decimal(v);
const day = (d: Date) => d.toISOString().slice(0, 10);
const dayDate = (d: Date | string) => new Date(`${typeof d === 'string' ? d.slice(0, 10) : day(d)}T00:00:00.000Z`);
const prevDay = (d: Date) => new Date(dayDate(d).getTime() - 86_400_000);
const ref = (u: AuthenticatedUser): IdentityRef => ({ userId: u.userId, email: u.email, employeeId: u.employeeId });
const SUBJECT: Record<Kind, SubjectType> = { career: 'APS_MATRIZ_CARRERA', scale: 'APS_ESCALA_SUELDOS' };

/**
 * APS-01 — Carrera funcionaria APS (Ley 19.378): matrices versionadas, categoría y nivel (propuesta ≠ aprobación),
 * capacitación (motor de puntajes y libro anual), determinación del Sueldo Base APS y su integración controlada.
 * Toda escritura de resultados ocurre en una transacción marcada como del motor APS (los triggers rechazan cualquier otra vía).
 * Segregación por PERSONA (RUN) en cada paso; el ADMIN legado no tiene atajo para validar, aprobar ni controlar.
 */
@Injectable()
export class ApsCareerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityService,
    private readonly twoLevel: TwoLevelApprovalService,
    private readonly scope: EmployerScopeService,
    private readonly outbox: IntegrationOutboxService,
    private readonly params: LegalParameterResolverService,
  ) {}

  // ── utilidades ──────────────────────────────────────────────────────────────────────────────────────
  private async engine(tx: Tx) {
    await tx.$executeRawUnsafe(`SELECT set_config('gpr.aps_engine', 'on', true)`);
  }

  private async audit(tx: Tx, actor: string, action: string, entity: string, entityId: string, employeeId: string | null, payload: Prisma.InputJsonValue) {
    await tx.apsCareerAudit.create({ data: { actor, action, entity, entityId, employeeId, payload } });
  }

  private need(user: AuthenticatedUser, permission: string) {
    if (!hasEffectivePermission(user, permission)) throw new ForbiddenException(`Requiere el permiso ${permission}`);
  }

  private async notSelf(user: AuthenticatedUser, other: string | null | undefined, message: string) {
    if (other) await this.identity.assertNotSelf(ref(user), { email: other }, message);
  }

  private async notOwn(user: AuthenticatedUser, employeeIds: string[], message = 'no puede operar sobre su propia carrera funcionaria ni su remuneración') {
    await this.identity.assertNotOwnEmployees(ref(user), employeeIds, message);
  }

  private async hasRun(user: AuthenticatedUser) {
    if (!(await this.identity.rutOf(user.userId))) throw new ForbiddenException('Segregación de funciones: su cuenta no tiene identidad (RUN) registrada; no puede validar, aprobar ni controlar');
  }

  private async optNumber(code: string, on: Date, scopeRef?: string | null) {
    try {
      return await this.params.resolveNumber(code, on, scopeRef);
    } catch (e) {
      if (e instanceof LegalParameterResolutionError) return null;
      throw e;
    }
  }

  private async apsContract(contractId: string) {
    const c = await this.prisma.contract.findUnique({ where: { id: contractId }, include: { laborRegime: true, position: { select: { title: true } } } });
    if (!c) throw new NotFoundException('Contrato no encontrado');
    await this.scope.assert([c.legalEntityId]);
    if (c.laborRegime.code !== 'LEY_19378') throw new BadRequestException('La carrera funcionaria APS solo aplica a contratos de la Ley 19.378');
    return c;
  }

  // ── Matrices (Matriz 1: carrera; Matriz 2: escala de sueldos) ───────────────────────────────────────
  private header(kind: Kind) {
    return kind === 'career' ? this.prisma.apsCareerMatrix : this.prisma.apsSalaryScale;
  }

  async listMatrices(kind: Kind, legalEntityId?: string) {
    const where = { ...(legalEntityId ? { legalEntityId } : {}), ...(await this.scope.where('legalEntityId')) };
    return kind === 'career'
      ? this.prisma.apsCareerMatrix.findMany({ where, orderBy: [{ legalEntityId: 'asc' }, { version: 'desc' }] })
      : this.prisma.apsSalaryScale.findMany({ where: { ...where, kind: 'ENTIDAD' }, orderBy: [{ legalEntityId: 'asc' }, { version: 'desc' }] });
  }

  /** APS-03: plantillas referenciales (escalas de empleadores que no existen en GPR). Nunca activas ni usadas en cálculos. */
  listReferenceScales() {
    return this.prisma.apsSalaryScale.findMany({ where: { kind: 'REFERENCIAL' }, orderBy: [{ name: 'asc' }, { version: 'desc' }] });
  }

  /**
   * APS-03 — Importador oficial de una matriz de sueldos base como plantilla REFERENCIAL (sin empleador).
   * Valida estructura y montos sin modificarlos; idempotente (mismo nombre, misma fuente y mismos 90 valores → no crea otra
   * versión); con montos distintos crea una nueva versión y conserva la anterior. Todo en una transacción.
   */
  async importReferenceScale(dto: ImportReferenceScaleDto, user: AuthenticatedUser) {
    this.need(user, 'aps.matrix.prepare');
    const parsed = parseScaleMatrix(dto.matrix);
    if (parsed.errors.length) throw new BadRequestException({ message: 'La matriz no supera las validaciones de importación; no se importó nada', errors: parsed.errors, checks: parsed.checks });
    const name = dto.name.trim(), origin = dto.originEmployerName.trim();
    const sameEmployer = await this.prisma.legalEntity.findFirst({ where: { name: { equals: origin, mode: 'insensitive' } }, select: { id: true, name: true } });
    if (sameEmployer) throw new ConflictException(`El empleador «${sameEmployer.name}» existe en GPR: su escala debe registrarse como versión de esa entidad, no como plantilla referencial`);
    const contentHash = scaleContentHash(parsed.cells);
    const findSame = () => this.prisma.apsSalaryScale.findFirst({ where: { kind: 'REFERENCIAL', name, sourceSha256: dto.sourceSha256, contentHash } });
    const same = await findSame();
    if (same) return { created: false, reason: 'La misma plantilla (nombre, documento de origen y 90 montos) ya está importada; no se crea otra versión', scale: same, observations: parsed.observations, differences: [] };
    const cats = await this.prisma.apsEmployeeCategory.findMany({ select: { id: true, code: true } });
    const catId = new Map(cats.map((c) => [c.code, c.id]));
    if (CATEGORIES.some((c) => !catId.has(c))) throw new ConflictException('Faltan categorías funcionarias A–F en GPR');
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.engine(tx);
        await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('aps_ref_scale:' || $1::text))`, name);
        const again = await tx.apsSalaryScale.findFirst({ where: { kind: 'REFERENCIAL', name, sourceSha256: dto.sourceSha256, contentHash } });
        if (again) return { created: false, reason: 'La misma plantilla ya está importada; no se crea otra versión', scale: again, observations: parsed.observations, differences: [] };
        const last = await tx.apsSalaryScale.findFirst({ where: { kind: 'REFERENCIAL', name }, orderBy: { version: 'desc' } });
        const prevCells = last ? await tx.apsBaseSalaryScale.findMany({ where: { scaleId: last.id }, include: { category: { select: { code: true } } } }) : [];
        const differences = last ? parsed.cells.filter((c) => Number(prevCells.find((p) => p.category.code === c.category && p.careerLevel === c.level)?.amount ?? NaN) !== c.amount)
          .map((c) => ({ cell: `${c.category}-${c.level}`, before: prevCells.find((p) => p.category.code === c.category && p.careerLevel === c.level)?.amount.toString() ?? null, after: String(c.amount) })) : [];
        const observations = [...parsed.observations, ...(dto.observations ?? []).map((o) => o.trim()).filter(Boolean)];
        const h = await tx.apsSalaryScale.create({ data: {
          kind: 'REFERENCIAL', legalEntityId: null, name, originEmployerName: origin, currency: 'CLP', referenceDate: dayDate(dto.referenceDate),
          version: (last?.version ?? 0) + 1, validFrom: dayDate(dto.referenceDate), jornadaRule: 'PROPORCIONAL_44', roundingRule: 'PESO_MITAD_ARRIBA',
          reason: dto.reason.trim(), supersedesId: last?.id ?? null, contentHash, sourceUrl: dto.sourceUrl.trim(), sourceDocument: dto.sourceDocument?.trim() || null,
          sourceSha256: dto.sourceSha256, createdBy: user.email, importedBy: user.email, importedAt: new Date(),
          importObservations: observations as unknown as Prisma.InputJsonValue, validationReport: parsed.checks as unknown as Prisma.InputJsonValue,
        } });
        await tx.apsBaseSalaryScale.createMany({ data: parsed.cells.map((c) => ({
          administrativeEntityId: null, categoryId: catId.get(c.category)!, careerLevel: c.level, weeklyHours: 44, amount: D(c.amount), effectiveFrom: dayDate(dto.referenceDate), scaleId: h.id,
          approvalReference: `Plantilla referencial ${name} v${h.version}`,
        })) });
        const stored = await tx.apsBaseSalaryScale.findMany({ where: { scaleId: h.id }, include: { category: { select: { code: true } } } });
        const storedHash = scaleContentHash(stored.map((s) => ({ category: s.category.code, level: s.careerLevel, amount: s.amount })));
        if (stored.length !== 90 || storedHash !== contentHash) throw new ConflictException(`Verificación posterior fallida (${stored.length} celdas; huella ${storedHash === contentHash ? 'igual' : 'distinta'}): se revierte la importación`);
        await this.audit(tx, user.email, 'ESCALA_REFERENCIAL_IMPORTADA', 'ApsSalaryScale', h.id, null, { name, version: h.version, origin, sourceUrl: dto.sourceUrl, sourceSha256: dto.sourceSha256, contentHash, cells: 90, differences: differences.length, supersedes: last?.id ?? null });
        return { created: true, scale: h, observations, differences };
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') {
        const existing = await findSame();
        if (existing) return { created: false, reason: 'Importación concurrente: la misma plantilla ya quedó registrada', scale: existing, observations: parsed.observations, differences: [] };
      }
      throw e;
    }
  }

  private async careerCells(matrixId: string): Promise<CareerCell[]> {
    const rows = await this.prisma.apsCareerLevel.findMany({ where: { matrixId }, include: { category: { select: { code: true } } } });
    return rows.map((r) => ({ category: r.category.code, level: r.levelNumber, min: r.minimumPoints, max: r.maximumPoints, entityId: r.administrativeEntityId }));
  }

  private async salaryCells(scaleId: string): Promise<SalaryCell[]> {
    const rows = await this.prisma.apsBaseSalaryScale.findMany({ where: { scaleId }, include: { category: { select: { code: true } } } });
    return rows.map((r) => ({ category: r.category.code, level: r.careerLevel, amount: r.amount, weeklyHours: r.weeklyHours, entityId: r.administrativeEntityId }));
  }

  private async activeCareer(legalEntityId: string, on: Date) {
    const m = await this.prisma.apsCareerMatrix.findFirst({ where: { legalEntityId, status: 'ACTIVA', validFrom: { lte: dayDate(on) }, OR: [{ validTo: null }, { validTo: { gte: dayDate(on) } }] } });
    return m ? { ...m, cells: await this.careerCells(m.id) } : null;
  }

  private async activeScale(legalEntityId: string, on: Date) {
    const s = await this.prisma.apsSalaryScale.findFirst({ where: { legalEntityId, status: 'ACTIVA', validFrom: { lte: dayDate(on) }, OR: [{ validTo: null }, { validTo: { gte: dayDate(on) } }] } });
    return s ? { ...s, cells: await this.salaryCells(s.id) } : null;
  }

  private async sbmnMap(on: Date) {
    const out: Record<string, Prisma.Decimal | null> = {};
    for (const c of CATEGORIES) out[c] = (await this.optNumber(`APS_SBMN_${c}`, on))?.value ?? null;
    return out;
  }

  /** Validaciones V-01..V-15 de una versión (se recalculan siempre; nunca se confía en el informe guardado). */
  async checks(kind: Kind, id: string): Promise<{ header: Record<string, unknown>; cells: Array<CareerCell | SalaryCell>; checks: Check[] }> {
    if (kind === 'career') {
      const h = await this.prisma.apsCareerMatrix.findUnique({ where: { id } });
      if (!h) throw new NotFoundException('Matriz de carrera no encontrada');
      await this.scope.assert([h.legalEntityId]);
      const cells = await this.careerCells(id);
      const checks = validateCareerMatrix({ entityId: h.legalEntityId, maxExperiencePoints: h.maxExperiencePoints, maxTrainingPoints: h.maxTrainingPoints, pointsPerBiennium: h.pointsPerBiennium, maxBienniums: h.maxBienniums }, cells);
      checks.push(...(await this.commonChecks('career', h)));
      return { header: h, cells, checks };
    }
    const h = await this.prisma.apsSalaryScale.findUnique({ where: { id } });
    if (!h) throw new NotFoundException('Escala de sueldos no encontrada');
    const cells = await this.salaryCells(id);
    if (h.kind === 'REFERENCIAL' || !h.legalEntityId) {
      // APS-03: plantilla sin empleador: se muestran las validaciones de forma, nunca se activa ni se usa en cálculos.
      const checks = validateSalaryScale({ entityId: null, jornadaRule: h.jornadaRule }, cells, await this.sbmnMap(h.validFrom), null).filter((c) => !['V-08', 'V-09'].includes(c.code));
      checks.push({ code: 'REF', ok: false, blocking: true, message: `Escala REFERENCIAL de ${h.originEmployerName ?? 'un empleador externo'}: no pertenece a un empleador de GPR; permanece en BORRADOR y no se usa en cálculos ni se activa` });
      return { header: h, cells, checks };
    }
    await this.scope.assert([h.legalEntityId]);
    const career = await this.activeCareer(h.legalEntityId, h.validFrom);
    const checks = validateSalaryScale({ entityId: h.legalEntityId, jornadaRule: h.jornadaRule }, cells, await this.sbmnMap(h.validFrom), career);
    checks.push(...(await this.commonChecks('scale', { ...h, legalEntityId: h.legalEntityId })));
    checks.push({ code: 'V-15', ok: !!career, blocking: true, message: career ? `Matriz de carrera activa v${career.version} a la fecha de la escala` : 'Sin Matriz de carrera ACTIVA a la fecha de la escala (coherencia cruzada)' });
    return { header: h, cells, checks };
  }

  private async commonChecks(kind: Kind, h: { id: string; legalEntityId: string; validFrom: Date; supersedesId: string | null; reason: string }) {
    const active = kind === 'career'
      ? await this.prisma.apsCareerMatrix.findFirst({ where: { legalEntityId: h.legalEntityId, status: 'ACTIVA', id: { not: h.id } }, orderBy: { validFrom: 'desc' } })
      : await this.prisma.apsSalaryScale.findFirst({ where: { legalEntityId: h.legalEntityId, status: 'ACTIVA', id: { not: h.id } }, orderBy: { validFrom: 'desc' } });
    return [
      { code: 'V-10', ok: !active || dayDate(h.validFrom) > dayDate(active.validFrom), blocking: true, message: active ? `Rige después de la versión activa v${active.version} (desde ${day(active.validFrom)}); la anterior se cerrará el día previo` : 'Sin otra versión activa de la entidad' },
      { code: 'V-13', ok: (active?.id ?? null) === h.supersedesId && h.reason.trim().length >= 10, blocking: true, message: active ? 'La nueva versión referencia a la vigente y declara su motivo' : 'Primera versión de la entidad, con motivo' },
    ] satisfies Check[];
  }

  async createCareerMatrix(dto: CreateCareerMatrixDto, user: AuthenticatedUser) {
    this.need(user, 'aps.matrix.prepare');
    await this.scope.assert([dto.legalEntityId]);
    const cats = await this.prisma.apsEmployeeCategory.findMany({ select: { id: true, code: true } });
    const catId = new Map(cats.map((c) => [c.code, c.id]));
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('aps_matrix:' || $1::text))`, dto.legalEntityId);
      const last = await tx.apsCareerMatrix.findFirst({ where: { legalEntityId: dto.legalEntityId }, orderBy: { version: 'desc' } });
      const active = await tx.apsCareerMatrix.findFirst({ where: { legalEntityId: dto.legalEntityId, status: 'ACTIVA' }, orderBy: { validFrom: 'desc' } });
      const h = await tx.apsCareerMatrix.create({ data: {
        legalEntityId: dto.legalEntityId, version: (last?.version ?? 0) + 1, validFrom: dayDate(dto.validFrom), maxExperiencePoints: D(dto.maxExperiencePoints), maxTrainingPoints: D(dto.maxTrainingPoints),
        pointsPerBiennium: D(dto.pointsPerBiennium), maxBienniums: dto.maxBienniums ?? 15, reason: dto.reason.trim(), supersedesId: active?.id ?? null, createdBy: user.email,
      } });
      await tx.apsCareerLevel.createMany({ data: dto.cells.map((c) => ({
        administrativeEntityId: dto.legalEntityId, categoryId: catId.get(c.category)!, levelNumber: c.level, minimumPoints: D(c.minimumPoints), maximumPoints: c.maximumPoints == null ? null : D(c.maximumPoints),
        effectiveFrom: dayDate(dto.validFrom), matrixId: h.id, conditions: c.conditions ?? null, basis: c.basis ?? null,
      })) });
      await this.audit(tx, user.email, 'MATRIZ_CARRERA_BORRADOR', 'ApsCareerMatrix', h.id, null, { version: h.version, cells: dto.cells.length, supersedesId: h.supersedesId });
      return h;
    }).then(async (h) => ({ ...h, ...(await this.checks('career', h.id)) }));
  }

  async createSalaryScale(dto: CreateSalaryScaleDto, user: AuthenticatedUser) {
    this.need(user, 'aps.matrix.prepare');
    await this.scope.assert([dto.legalEntityId]);
    const cats = await this.prisma.apsEmployeeCategory.findMany({ select: { id: true, code: true } });
    const catId = new Map(cats.map((c) => [c.code, c.id]));
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('aps_scale:' || $1::text))`, dto.legalEntityId);
      const last = await tx.apsSalaryScale.findFirst({ where: { legalEntityId: dto.legalEntityId }, orderBy: { version: 'desc' } });
      const active = await tx.apsSalaryScale.findFirst({ where: { legalEntityId: dto.legalEntityId, status: 'ACTIVA' }, orderBy: { validFrom: 'desc' } });
      const h = await tx.apsSalaryScale.create({ data: {
        legalEntityId: dto.legalEntityId, version: (last?.version ?? 0) + 1, validFrom: dayDate(dto.validFrom), jornadaRule: dto.jornadaRule, roundingRule: dto.roundingRule,
        reason: dto.reason.trim(), supersedesId: active?.id ?? null, createdBy: user.email,
      } });
      await tx.apsBaseSalaryScale.createMany({ data: dto.cells.map((c) => ({
        administrativeEntityId: dto.legalEntityId, categoryId: catId.get(c.category)!, careerLevel: c.level, weeklyHours: c.weeklyHours ?? 44, amount: D(c.amount),
        effectiveFrom: dayDate(dto.validFrom), scaleId: h.id,
      })) });
      await this.audit(tx, user.email, 'ESCALA_SUELDOS_BORRADOR', 'ApsSalaryScale', h.id, null, { version: h.version, cells: dto.cells.length, supersedesId: h.supersedesId });
      return h;
    }).then(async (h) => ({ ...h, ...(await this.checks('scale', h.id)) }));
  }

  /** BORRADOR → PENDIENTE_VALIDACION: solo sin validaciones bloqueantes; la huella fija el contenido enviado. */
  async submit(kind: Kind, id: string, user: AuthenticatedUser) {
    this.need(user, 'aps.matrix.prepare');
    const { header, cells, checks } = await this.checks(kind, id);
    if (header.kind === 'REFERENCIAL') throw new ConflictException('Una escala REFERENCIAL (sin empleador en GPR) no se envía, aprueba ni activa: para usarla, regístrela como versión de un empleador de GPR con su acto');
    if (header.status !== 'BORRADOR') throw new ConflictException('Solo una versión en BORRADOR se envía a validación');
    const bad = blocking(checks);
    if (bad.length) throw new BadRequestException({ message: 'La versión tiene validaciones bloqueantes y no puede enviarse', checks: bad });
    const contentHash = sha256({ header: { ...header, status: undefined, updatedAt: undefined }, cells: [...cells].sort((a, b) => `${a.category}${String(a.level).padStart(2, '0')}`.localeCompare(`${b.category}${String(b.level).padStart(2, '0')}`)) });
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const data = { status: 'PENDIENTE_VALIDACION', submittedBy: user.email, submittedAt: new Date(), contentHash, validationReport: checks as unknown as Prisma.InputJsonValue };
      const r = kind === 'career' ? await tx.apsCareerMatrix.update({ where: { id }, data }) : await tx.apsSalaryScale.update({ where: { id }, data });
      await this.audit(tx, user.email, 'MATRIZ_ENVIADA', kind === 'career' ? 'ApsCareerMatrix' : 'ApsSalaryScale', id, null, { contentHash });
      return r;
    });
  }

  /** Validación técnica (Responsable de Carrera): persona distinta de quien preparó. */
  async technicalValidate(kind: Kind, id: string, dto: DecisionCommentDto, user: AuthenticatedUser) {
    this.need(user, 'aps.matrix.validate');
    await this.hasRun(user);
    const { header, checks } = await this.checks(kind, id);
    if (header.status !== 'PENDIENTE_VALIDACION') throw new ConflictException('La versión no está pendiente de validación técnica');
    await this.notSelf(user, header.createdBy as string, 'quien preparó la matriz no la valida (V-14)');
    if (dto.decision === 'RECHAZAR' && (dto.comment ?? '').trim().length < 10) throw new BadRequestException('El rechazo requiere un motivo (mínimo 10 caracteres)');
    if (dto.decision === 'APROBAR' && blocking(checks).length) throw new BadRequestException({ message: 'La versión tiene validaciones bloqueantes', checks: blocking(checks) });
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const data = dto.decision === 'APROBAR'
        ? { status: 'VALIDADA', technicalValidatedBy: user.email, technicalValidatedAt: new Date() }
        : { status: 'RECHAZADA', rejectedBy: user.email, rejectedAt: new Date(), rejectionReason: dto.comment!.trim() };
      const r = kind === 'career' ? await tx.apsCareerMatrix.update({ where: { id }, data }) : await tx.apsSalaryScale.update({ where: { id }, data });
      await this.audit(tx, user.email, dto.decision === 'APROBAR' ? 'MATRIZ_VALIDADA' : 'MATRIZ_RECHAZADA', kind === 'career' ? 'ApsCareerMatrix' : 'ApsSalaryScale', id, null, { comment: dto.comment ?? null });
      return r;
    });
  }

  /** Beneficiarios potenciales: funcionarios APS de la entidad (un aprobador no puede ser uno de ellos). */
  private async apsEmployeesOf(legalEntityId: string) {
    const rows = await this.prisma.contract.findMany({ where: { legalEntityId, laborRegime: { code: 'LEY_19378' } }, select: { employeeId: true } });
    return [...new Set(rows.map((r) => r.employeeId))];
  }

  /** Aprobación administrativa en dos niveles (personas distintas por RUN; ninguna beneficiaria; sin atajo ADMIN). */
  async approveLevelOf(kind: Kind, id: string, level: 1 | 2, dto: DecisionCommentDto, user: AuthenticatedUser) {
    const { header } = await this.checks(kind, id);
    if (header.status !== 'VALIDADA') throw new ConflictException('La versión debe estar VALIDADA técnicamente antes de su aprobación');
    const prior = await this.twoLevel.history(SUBJECT[kind], id);
    if (level === 2 && !prior.some((p) => p.level === 1 && p.decision === 'APROBADA')) throw new ConflictException('Falta la aprobación de nivel 1');
    const subject = { type: SUBJECT[kind], id, cycle: 1, level, permission: `aps.matrix.approve.l${level}`, requesters: [{ email: header.createdBy as string }, { email: header.technicalValidatedBy as string }], employeeIds: await this.apsEmployeesOf(header.legalEntityId as string) };
    await this.twoLevel.assert(subject, user, dto.decision, dto.comment);
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      await this.twoLevel.record(tx, subject, user, dto.decision, dto.comment);
      let status = header.status as string;
      if (dto.decision === 'RECHAZAR') status = 'RECHAZADA';
      else if (level === 2) status = 'APROBADA';
      const data = status === 'RECHAZADA' ? { status, rejectedBy: user.email, rejectedAt: new Date(), rejectionReason: dto.comment?.trim() ?? null } : { status };
      const r = status !== header.status ? (kind === 'career' ? await tx.apsCareerMatrix.update({ where: { id }, data }) : await tx.apsSalaryScale.update({ where: { id }, data })) : header;
      await this.audit(tx, user.email, `MATRIZ_APROBACION_N${level}_${dto.decision}`, kind === 'career' ? 'ApsCareerMatrix' : 'ApsSalaryScale', id, null, { comment: dto.comment ?? null });
      return r;
    });
  }

  /** Simulación masiva de impacto (§27.6): no autoriza pagos; antecedente obligatorio del control. */
  async impact(kind: Kind, id: string) {
    const { header } = await this.checks(kind, id);
    const contracts = await this.prisma.contract.findMany({ where: { legalEntityId: header.legalEntityId as string, laborRegime: { code: 'LEY_19378' }, isActive: true }, select: { id: true, employeeId: true, baseSalary: true, weeklyHours: true } });
    const out = [];
    for (const c of contracts) {
      const level = await this.prisma.apsLevelDecision.findFirst({ where: { contractId: c.id, status: 'APROBADA' }, orderBy: { effectiveFrom: 'desc' } });
      const cat = await this.prisma.apsCategoryDecision.findFirst({ where: { contractId: c.id, status: 'APROBADA' }, orderBy: { effectiveFrom: 'desc' } });
      const code = cat ? (await this.prisma.apsEmployeeCategory.findUnique({ where: { id: cat.categoryId } }))?.code : null;
      let next: string | null = null;
      if (kind === 'scale' && code && level) {
        const cell = (await this.salaryCells(id)).find((x) => x.category === code && x.level === level.proposedLevel && x.weeklyHours === 44);
        next = cell ? (header.jornadaRule === 'PROPORCIONAL_44' ? cell.amount.mul(c.weeklyHours).div(44).toDecimalPlaces(0) : cell.amount).toString() : null;
      }
      out.push({ contractId: c.id, category: code ?? null, approvedLevel: level?.proposedLevel ?? null, currentBaseSalary: c.baseSalary.toString(), simulatedBaseSalary: next, monthlyDifference: next ? D(next).sub(c.baseSalary).toString() : null, simulatedPrimaryCare: next });
    }
    return { mode: 'SIMULACION', generatedAt: new Date().toISOString(), affected: out.length, rows: out };
  }

  /** Control de Remuneraciones + acto: APROBADA → ACTIVA; la versión anterior se cierra el día previo (no se borra). */
  async activate(kind: Kind, id: string, act: ActDto, user: AuthenticatedUser) {
    this.need(user, 'aps.remuneration.control');
    await this.hasRun(user);
    const { header, checks } = await this.checks(kind, id);
    if (header.status !== 'APROBADA') throw new ConflictException('Solo una versión APROBADA (dos niveles) se activa');
    const bad = blocking(checks);
    if (bad.length) throw new BadRequestException({ message: 'La versión tiene validaciones bloqueantes a la fecha de activación', checks: bad });
    if (kind === 'scale' && !act.councilAgreement) throw new BadRequestException('Art. 39 Ley 19.378: la escala de sueldos se activa con el acuerdo del Concejo');
    await this.notSelf(user, header.createdBy as string, 'quien preparó la matriz no ejerce su control (V-14)');
    await this.notSelf(user, header.technicalValidatedBy as string, 'quien validó la matriz no ejerce su control (V-14)');
    for (const a of await this.twoLevel.history(SUBJECT[kind], id)) await this.notSelf(user, a.userEmail, 'quien aprobó la matriz no ejerce su control (V-14)');
    await this.notOwn(user, await this.apsEmployeesOf(header.legalEntityId as string), 'es funcionario APS de la entidad: no controla una matriz que lo beneficia');
    const impact = await this.impact(kind, id);
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      if (header.supersedesId) {
        const close = { status: 'REEMPLAZADA', validTo: prevDay(header.validFrom as Date) };
        if (kind === 'career') await tx.apsCareerMatrix.update({ where: { id: header.supersedesId as string }, data: close });
        else await tx.apsSalaryScale.update({ where: { id: header.supersedesId as string }, data: close });
      }
      const data = {
        status: 'ACTIVA', controlledBy: user.email, controlledAt: new Date(), resolutionType: act.resolutionType, resolutionNumber: act.resolutionNumber, resolutionDate: dayDate(act.resolutionDate),
        resolutionSha256: act.resolutionSha256, approvingAuthority: act.approvingAuthority, validationReport: checks as unknown as Prisma.InputJsonValue,
      };
      const r = kind === 'career'
        ? await tx.apsCareerMatrix.update({ where: { id }, data })
        : await tx.apsSalaryScale.update({ where: { id }, data: { ...data, councilAgreement: act.councilAgreement, impactSimulation: impact as unknown as Prisma.InputJsonValue } });
      await this.audit(tx, user.email, 'MATRIZ_ACTIVADA', kind === 'career' ? 'ApsCareerMatrix' : 'ApsSalaryScale', id, null, { act: { ...act, resolutionDate: day(act.resolutionDate) }, affected: impact.affected } as unknown as Prisma.InputJsonValue);
      return r;
    });
  }

  // ── Capacitación (validación técnica, motor de puntajes, reconocimiento y libro anual) ─────────────
  async validateActivity(activityId: string, user: AuthenticatedUser) {
    this.need(user, 'aps.training.validate');
    await this.hasRun(user);
    const a = await this.prisma.apsTrainingActivity.findUnique({ where: { id: activityId } });
    if (!a) throw new NotFoundException('Actividad no encontrada');
    if (a.status === 'VALIDADA') throw new ConflictException('La actividad ya está validada');
    await this.notSelf(user, a.createdBy, 'quien registró la actividad no la valida');
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const r = await tx.apsTrainingActivity.update({ where: { id: activityId }, data: { status: 'VALIDADA', updatedBy: user.email } });
      await this.audit(tx, user.email, 'ACTIVIDAD_VALIDADA', 'ApsTrainingActivity', activityId, null, { pedagogicalHours: a.pedagogicalHours, technicalLevelId: a.technicalLevelId, includedInMunicipalProgram: a.includedInMunicipalProgram });
      return r;
    });
  }

  private async training(trainingId: string) {
    const t = await this.prisma.employeeApsTraining.findUnique({ where: { id: trainingId }, include: { trainingActivity: { include: { technicalLevel: true } }, trainingYear: true } });
    if (!t || t.voidedAt) throw new NotFoundException('Capacitación no encontrada');
    await assertPersonVisible(this.prisma, this.scope, t.employeeId);
    return t;
  }

  private async trainingParams(on: Date, legalEntityId: string | null): Promise<{ params: TrainingParams; versions: Record<string, string | null> }> {
    const codes = {
      lt16: 'APS_CAP_DUR_MENOS_16H', h17_24: 'APS_CAP_DUR_17_24H', h25_32: 'APS_CAP_DUR_25_32H', h33_40: 'APS_CAP_DUR_33_40H', h41_79: 'APS_CAP_DUR_41_79H', h80: 'APS_CAP_DUR_80H_MAS', h16: 'APS_CAP_DUR_16H',
    } as const;
    const versions: Record<string, string | null> = {};
    const get = async (code: string, scopeRef?: string | null) => { const r = await this.optNumber(code, on, scopeRef); versions[code] = r ? `${r.parameterId}@v${r.version}` : null; return r?.value ?? null; };
    const duration = {} as TrainingParams['duration'];
    for (const [k, code] of Object.entries(codes)) duration[k as keyof typeof codes] = await get(code);
    const approvalMin = legalEntityId ? await get('APS_CAP_NOTA_APROBACION', legalEntityId) : null;
    const mediaMin = legalEntityId ? await get('APS_CAP_NOTA_MEDIA_DESDE', legalEntityId) : null;
    const maximaMin = legalEntityId ? await get('APS_CAP_NOTA_MAXIMA_DESDE', legalEntityId) : null;
    const combination = (await get('APS_CAP_COMBINACION_PRODUCTO'))?.eq(1) ? 'PRODUCTO' as const : null;
    return {
      versions,
      params: {
        duration,
        evaluation: { MINIMA: await get('APS_CAP_EVAL_MINIMA'), MEDIA: await get('APS_CAP_EVAL_MEDIA'), MAXIMA: await get('APS_CAP_EVAL_MAXIMA') },
        technical: { BAJO: await get('APS_CAP_TEC_BAJO'), MEDIO: await get('APS_CAP_TEC_MEDIO'), ALTO: await get('APS_CAP_TEC_ALTO') },
        gradeMapping: approvalMin && mediaMin && maximaMin && approvalMin.lte(mediaMin) && mediaMin.lte(maximaMin) ? { approvalMin, mediaMin, maximaMin } : null,
        combination,
      },
    };
  }

  private async employerOf(employeeId: string) {
    const c = await this.prisma.contract.findFirst({ where: { employeeId, laborRegime: { code: 'LEY_19378' } }, orderBy: { startDate: 'desc' }, select: { legalEntityId: true } });
    return c?.legalEntityId ?? null;
  }

  /** Motor de puntajes (art. 45, 51–53): nunca acepta valores externos; deja CALCULADO, PENDIENTE o NO_COMPUTABLE con motivo. */
  async calculateTraining(trainingId: string, user: AuthenticatedUser, tx?: Tx) {
    const t = await this.training(trainingId);
    if (t.status === 'RECOGNIZED') throw new ConflictException('Una capacitación reconocida no se recalcula (revisión formal)');
    const on = t.trainingActivity.endDate ?? t.registrationDate;
    const { params, versions } = await this.trainingParams(on, await this.employerOf(t.employeeId));
    const a = t.trainingActivity;
    const input = {
      pedagogicalHours: a.pedagogicalHours, finalGrade: t.finalGrade === null ? null : Number(t.finalGrade), attendancePercentage: t.attendancePercentage === null ? null : Number(t.attendancePercentage),
      minimumAttendance: a.minimumAttendance === null ? null : Number(a.minimumAttendance), evaluationRequired: a.evaluationRequired, technicalLevelCode: a.technicalLevel.code,
      activityValidated: a.status === 'VALIDADA', includedInMunicipalProgram: a.includedInMunicipalProgram, technicallyValidated: !!t.technicalValidatedBy,
    };
    const r = trainingPoints(input, params);
    const write = async (db: Tx) => {
      await this.engine(db);
      const inputs = { input, parameters: versions } as unknown as Prisma.InputJsonValue;
      const u = await db.employeeApsTraining.update({ where: { id: trainingId }, data: {
        calcStatus: r.status, calcReasons: r.reasons as unknown as Prisma.InputJsonValue, calcAlgorithm: APS_ALGORITHM_VERSION, calcInputs: inputs, calcHash: sha256({ input, versions, r }),
        calculatedAt: new Date(), durationPoints: r.durationPoints, evaluationFactor: r.evaluationFactor, technicalFactor: r.technicalFactor, calculatedPoints: r.points,
      } });
      await this.audit(db, user.email, 'CAPACITACION_CALCULADA', 'EmployeeApsTraining', trainingId, t.employeeId, { status: r.status, points: r.points?.toString() ?? null, reasons: r.reasons });
      return u;
    };
    return tx ? write(tx) : this.prisma.$transaction(write);
  }

  /** Validación técnica individual (Responsable Técnico): persona distinta de quien registró; nunca la propia. */
  async validateTraining(trainingId: string, user: AuthenticatedUser) {
    this.need(user, 'aps.training.validate');
    await this.hasRun(user);
    const t = await this.training(trainingId);
    if (t.technicalValidatedBy) throw new ConflictException('El antecedente ya tiene validación técnica');
    await this.notOwn(user, [t.employeeId]);
    await this.notSelf(user, t.registeredBy, 'quien registró el antecedente no lo valida');
    await this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      await tx.employeeApsTraining.update({ where: { id: trainingId }, data: { technicalValidatedBy: user.email, technicalValidatedAt: new Date(), status: 'IN_PROGRESS' } });
      await this.audit(tx, user.email, 'CAPACITACION_VALIDADA', 'EmployeeApsTraining', trainingId, t.employeeId, {});
    });
    // El motor lee el antecedente ya validado (confirmado) y calcula en su propia transacción.
    return this.calculateTraining(trainingId, user);
  }

  /** Reconocimiento (Responsable de Carrera): solo un resultado CALCULADO; persona distinta de quien registró y de quien validó. */
  async recognizeTraining(trainingId: string, dto: ResolutionDto, user: AuthenticatedUser) {
    this.need(user, 'aps.training.recognize');
    await this.hasRun(user);
    const t = await this.training(trainingId);
    if (t.status === 'RECOGNIZED') throw new ConflictException('La capacitación ya está reconocida');
    if (t.calcStatus !== 'CALCULADO' || !t.calculatedPoints) throw new ConflictException(`Solo se reconoce un puntaje CALCULADO por el motor (estado ${t.calcStatus}${Array.isArray(t.calcReasons) && t.calcReasons.length ? `: ${(t.calcReasons as string[]).join('; ')}` : ''})`);
    await this.notOwn(user, [t.employeeId]);
    await this.notSelf(user, t.registeredBy, 'quien registró el antecedente no lo reconoce');
    await this.notSelf(user, t.technicalValidatedBy, 'quien validó técnicamente el antecedente no lo reconoce');
    // El cálculo debe seguir vigente (mismos insumos y parámetros) al reconocer.
    const fresh = await this.calculateTraining(trainingId, user);
    if (fresh.calcHash !== t.calcHash) throw new ConflictException('Los insumos o parámetros del cálculo cambiaron; revise el nuevo resultado antes de reconocer');
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('aps_ledger:' || $1::text))`, t.employeeId);
      await tx.employeeApsTraining.update({ where: { id: trainingId }, data: {
        status: 'RECOGNIZED', recognizedPoints: t.calculatedPoints, recognizedBy: user.email, recognitionDate: dayDate(dto.resolutionDate), recognitionResolution: dto.resolutionNumber,
      } });
      await this.audit(tx, user.email, 'CAPACITACION_RECONOCIDA', 'EmployeeApsTraining', trainingId, t.employeeId, { points: t.calculatedPoints!.toString(), resolution: dto.resolutionNumber, sha256: dto.resolutionSha256 });
      const ledger = await this.recomputeLedger(tx, t.employeeId, user);
      await this.outbox.record(tx, { aggregateId: t.employeeId, sourceType: 'APS_CAREER', sourceTable: 'EmployeeApsTraining', sourceId: trainingId, operation: 'UPDATE', recordedBy: user.email, eventClass: 'ADMINISTRATIVO', payload: { action: 'CAPACITACION_RECONOCIDA' } });
      return { trainingId, ledger };
    });
  }

  async rejectTraining(trainingId: string, reason: string, user: AuthenticatedUser) {
    this.need(user, 'aps.training.validate');
    const t = await this.training(trainingId);
    if (t.status === 'RECOGNIZED') throw new ConflictException('Una capacitación reconocida no se rechaza: requiere revisión formal');
    await this.notOwn(user, [t.employeeId]);
    await this.notSelf(user, t.registeredBy, 'quien registró el antecedente no lo rechaza');
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const r = await tx.employeeApsTraining.update({ where: { id: trainingId }, data: { status: 'REJECTED', rejectionReason: reason.trim() } });
      await this.audit(tx, user.email, 'CAPACITACION_RECHAZADA', 'EmployeeApsTraining', trainingId, t.employeeId, { reason });
      return r;
    });
  }

  /** Libro anual (art. 54; FIFO; excedentes de la DT): nueva versión del asiento por año, sin editar a mano. */
  private async recomputeLedger(tx: Tx, employeeId: string, user: AuthenticatedUser) {
    const years = await tx.apsEmployeeTrainingYear.findMany({ where: { employeeId, voidedAt: null }, orderBy: { year: 'asc' } });
    const lots = (await tx.employeeApsTraining.findMany({ where: { employeeId, status: 'RECOGNIZED', voidedAt: null }, include: { trainingYear: true } }))
      .map((l) => ({ id: l.id, year: l.trainingYear.year, points: l.recognizedPoints ?? D(0) }));
    const on = new Date();
    const annual = await this.optNumber('APS_CAP_TOPE_ANUAL', on), career = await this.optNumber('APS_CAP_TOPE_CARRERA', on), carry = await this.optNumber('APS_CAP_ARRASTRE_SUCESIVO', on);
    if (!annual || !career) {
      await this.audit(tx, user.email, 'LIBRO_PENDIENTE', 'ApsEmployeeTrainingYear', employeeId, employeeId, { reason: 'Topes del art. 54 (APS_CAP_TOPE_ANUAL / APS_CAP_TOPE_CARRERA) sin aprobar: el libro no se asienta' });
      return { status: 'PENDIENTE', reason: 'Topes del art. 54 sin aprobar' };
    }
    const rows = trainingLedger(lots, years.map((y) => y.year), { annualCap: annual.value, careerCap: career.value, successiveCarry: !!carry?.value.eq(1) });
    const paramsUsed = { APS_CAP_TOPE_ANUAL: `${annual.parameterId}@v${annual.version}`, APS_CAP_TOPE_CARRERA: `${career.parameterId}@v${career.version}`, APS_CAP_ARRASTRE_SUCESIVO: carry ? `${carry.parameterId}@v${carry.version}` : 'PENDIENTE (PVJ-07 b)' };
    for (const y of years) {
      const r = rows.find((x) => x.year === y.year)!;
      await tx.apsEmployeeTrainingYear.update({ where: { id: y.id }, data: {
        earnedPoints: r.generated, recognizedPoints: r.generated, computablePoints: r.computable, careerAccumulatedPoints: r.accumulated, annualLimit: annual.value,
        carriedInPoints: r.carriedIn, pendingExcessPoints: r.pendingExcess, careerCapExcessPoints: r.careerCapExcess, blockedPoints: r.blocked,
        ledgerVersion: y.ledgerVersion + 1, ledgerAt: new Date(), ledgerParameters: paramsUsed,
      } });
    }
    await this.audit(tx, user.email, 'LIBRO_ASENTADO', 'ApsEmployeeTrainingYear', employeeId, employeeId, { years: rows.map((r) => ({ year: r.year, PAC: r.computable.toString(), EP: r.pendingExcess.toString(), ACC: r.accumulated.toString() })) });
    return { status: 'ASENTADO', years: rows };
  }

  // ── Categoría funcionaria (sugerencia → validación técnica → aprobación) ─────────────────────────────
  async suggestion(contractId: string) {
    const c = await this.apsContract(contractId);
    const titles = await this.prisma.employeeAcademicBackground.findMany({ where: { employeeId: c.employeeId, status: { in: ['COMPLETED', 'RECOGNIZED'] } }, select: { titleName: true, programName: true } });
    const professions = await this.prisma.apsProfession.findMany({ where: { active: true }, include: { category: { select: { code: true } } } });
    const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const matches = professions.filter((p) => titles.some((t) => [t.titleName, t.programName].some((x) => x && norm(x).includes(norm(p.name)))));
    return suggestCategory(matches.map((p) => ({ code: p.code, name: p.name, categoryCode: p.category.code, professionalTitleRequired: p.professionalTitleRequired, healthRegistryRequired: p.healthRegistryRequired })), c.position?.title ?? null);
  }

  async proposeCategory(contractId: string, dto: ProposeCategoryDto, user: AuthenticatedUser) {
    this.need(user, 'aps.manage');
    const c = await this.apsContract(contractId);
    await this.notOwn(user, [c.employeeId]);
    const cat = await this.prisma.apsEmployeeCategory.findUnique({ where: { id: dto.categoryId } });
    if (!cat || !cat.active) throw new BadRequestException('Categoría funcionaria inexistente o inactiva');
    if (dayDate(dto.effectiveFrom) < dayDate(c.startDate) || (c.endDate && dayDate(dto.effectiveFrom) > dayDate(c.endDate))) throw new BadRequestException('La fecha efectiva debe estar dentro de la vigencia del contrato');
    const s = await this.suggestion(contractId);
    const suggested = s.categoryCode ? await this.prisma.apsEmployeeCategory.findUnique({ where: { code: s.categoryCode } }) : null;
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const r = await tx.apsCategoryDecision.create({ data: {
        contractId, employeeId: c.employeeId, legalEntityId: c.legalEntityId, categoryId: cat.id, suggestedCategoryId: suggested?.id ?? null,
        suggestion: { ...s, differsFromProposal: !!suggested && suggested.id !== cat.id } as unknown as Prisma.InputJsonValue, effectiveFrom: dayDate(dto.effectiveFrom), basis: dto.basis.trim(), proposedBy: user.email,
      } }).catch((e: { code?: string }) => { if (e.code === 'P2002') throw new ConflictException('El contrato ya tiene una propuesta de categoría en curso'); throw e; });
      await this.audit(tx, user.email, 'CATEGORIA_PROPUESTA', 'ApsCategoryDecision', r.id, c.employeeId, { category: cat.code, suggested: s.categoryCode });
      return r;
    });
  }

  private async categoryDecision(id: string) {
    const d = await this.prisma.apsCategoryDecision.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Decisión de categoría no encontrada');
    await this.scope.assert([d.legalEntityId]);
    return d;
  }

  async validateCategory(id: string, dto: DecisionCommentDto, user: AuthenticatedUser) {
    this.need(user, 'aps.category.validate');
    await this.hasRun(user);
    const d = await this.categoryDecision(id);
    if (d.status !== 'PROPUESTA') throw new ConflictException('La propuesta no está pendiente de validación técnica');
    await this.notOwn(user, [d.employeeId]);
    await this.notSelf(user, d.proposedBy, 'quien propuso la categoría no la valida');
    if (dto.decision === 'RECHAZAR' && (dto.comment ?? '').trim().length < 10) throw new BadRequestException('El rechazo requiere un motivo (mínimo 10 caracteres)');
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const r = await tx.apsCategoryDecision.update({ where: { id }, data: dto.decision === 'APROBAR'
        ? { status: 'VALIDADA', validatedBy: user.email, validatedAt: new Date() }
        : { status: 'RECHAZADA', rejectedBy: user.email, rejectedAt: new Date(), rejectionReason: dto.comment!.trim() } });
      await this.audit(tx, user.email, `CATEGORIA_VALIDACION_${dto.decision}`, 'ApsCategoryDecision', id, d.employeeId, { comment: dto.comment ?? null });
      return r;
    });
  }

  async approveCategory(id: string, dto: ResolutionDto, user: AuthenticatedUser) {
    this.need(user, 'aps.category.approve');
    await this.hasRun(user);
    const d = await this.categoryDecision(id);
    if (d.status !== 'VALIDADA') throw new ConflictException('La categoría debe estar validada técnicamente antes de aprobarse');
    await this.notOwn(user, [d.employeeId]);
    await this.notSelf(user, d.proposedBy, 'quien propuso la categoría no la aprueba');
    await this.notSelf(user, d.validatedBy, 'quien validó la categoría no la aprueba');
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const prev = await tx.apsCategoryDecision.findFirst({ where: { contractId: d.contractId, status: 'APROBADA' }, orderBy: { effectiveFrom: 'desc' } });
      if (prev) {
        if (dayDate(prev.effectiveFrom) >= dayDate(d.effectiveFrom)) throw new ConflictException(`La nueva categoría debe regir después de la vigente (desde ${day(prev.effectiveFrom)})`);
        await tx.apsCategoryDecision.update({ where: { id: prev.id }, data: { status: 'REEMPLAZADA', effectiveTo: prevDay(d.effectiveFrom) } });
      }
      const r = await tx.apsCategoryDecision.update({ where: { id }, data: { status: 'APROBADA', approvedBy: user.email, approvedAt: new Date(), resolutionNumber: dto.resolutionNumber, resolutionDate: dayDate(dto.resolutionDate), resolutionSha256: dto.resolutionSha256 } });
      await this.audit(tx, user.email, 'CATEGORIA_APROBADA', 'ApsCategoryDecision', id, d.employeeId, { resolution: dto.resolutionNumber, supersedes: prev?.id ?? null });
      await this.outbox.record(tx, { aggregateId: d.employeeId, sourceType: 'APS_CAREER', sourceTable: 'ApsCategoryDecision', sourceId: id, operation: 'UPDATE', recordedBy: user.email, eventClass: 'ADMINISTRATIVO', effectiveFrom: d.effectiveFrom, payload: { action: 'CATEGORIA_APROBADA' } });
      return r;
    });
  }

  async rejectCategory(id: string, reason: string, user: AuthenticatedUser) {
    this.need(user, 'aps.category.approve');
    const d = await this.categoryDecision(id);
    if (!['PROPUESTA', 'VALIDADA'].includes(d.status)) throw new ConflictException('Solo una propuesta pendiente se rechaza');
    await this.notSelf(user, d.proposedBy, 'quien propuso la categoría no la rechaza');
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const r = await tx.apsCategoryDecision.update({ where: { id }, data: { status: 'RECHAZADA', rejectedBy: user.email, rejectedAt: new Date(), rejectionReason: reason.trim() } });
      await this.audit(tx, user.email, 'CATEGORIA_RECHAZADA', 'ApsCategoryDecision', id, d.employeeId, { reason });
      return r;
    });
  }

  private async approvedCategory(contractId: string, on: Date) {
    const d = await this.prisma.apsCategoryDecision.findFirst({ where: { contractId, status: { in: ['APROBADA', 'REEMPLAZADA'] }, approvedAt: { not: null }, effectiveFrom: { lte: dayDate(on) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: dayDate(on) } }] }, orderBy: { effectiveFrom: 'desc' } });
    if (!d) return null;
    const cat = await this.prisma.apsEmployeeCategory.findUnique({ where: { id: d.categoryId } });
    return { decisionId: d.id, code: cat!.code, decision: d };
  }

  private async approvedLevel(contractId: string, on: Date) {
    const d = await this.prisma.apsLevelDecision.findFirst({ where: { contractId, status: { in: ['APROBADA', 'REEMPLAZADA'] }, approvedAt: { not: null }, effectiveFrom: { lte: dayDate(on) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: dayDate(on) } }] }, orderBy: { effectiveFrom: 'desc' } });
    return d ? { decisionId: d.id, level: d.proposedLevel, decision: d } : null;
  }

  // ── Experiencia y capacitación reconocidas (fuentes oficiales) ───────────────────────────────────────
  private async experience(employeeId: string, on: Date, matrix: { pointsPerBiennium: Prisma.Decimal; maxBienniums: number; maxExperiencePoints: Prisma.Decimal } | null) {
    const plan = await bienniumPlan(this.prisma, employeeId);
    const limit = Math.min(plan.policy.maxBienniums, matrix?.maxBienniums ?? plan.policy.maxBienniums);
    const bienniums = Math.min(plan.segments.filter((s) => s.completedOn && s.completedOn <= day(on)).length, limit);
    const points = matrix ? Prisma.Decimal.min(matrix.pointsPerBiennium.mul(bienniums), matrix.maxExperiencePoints) : D(0);
    return { bienniums, points, policy: plan.policy };
  }

  private async trainingCV(employeeId: string, on: Date) {
    // CV(F): acumulado computado del último año asentado ≤ año de la fecha, SIN excedentes (Ord. DT 673/2025).
    const y = await this.prisma.apsEmployeeTrainingYear.findFirst({ where: { employeeId, voidedAt: null, year: { lte: on.getUTCFullYear() }, ledgerVersion: { gt: 0 } }, orderBy: { year: 'desc' } });
    return y?.careerAccumulatedPoints ?? D(0);
  }

  /** Evaluación (sin efecto): puntaje y nivel calculado desde la Matriz 1 activa. */
  async evaluateLevel(contractId: string, asOf: Date) {
    const c = await this.apsContract(contractId);
    const category = await this.approvedCategory(contractId, asOf);
    const matrix = await this.activeCareer(c.legalEntityId, asOf);
    const exp = await this.experience(c.employeeId, asOf, matrix);
    const training = await this.trainingCV(c.employeeId, asOf);
    const total = exp.points.add(training);
    const calculated = matrix && category ? levelFor(matrix.cells, category.code, total) : null;
    const current = await this.approvedLevel(contractId, asOf);
    return { contractId, asOf: day(asOf), category: category?.code ?? null, matrix: matrix ? { id: matrix.id, version: matrix.version } : null, bienniums: exp.bienniums, experiencePoints: exp.points.toString(), trainingPoints: training.toString(), totalPoints: total.toString(), calculatedLevel: calculated, approvedLevel: current?.level ?? null };
  }

  async proposeLevel(contractId: string, dto: ProposeLevelDto, user: AuthenticatedUser) {
    this.need(user, 'aps.level.propose');
    await this.hasRun(user);
    const c = await this.apsContract(contractId);
    await this.notOwn(user, [c.employeeId]);
    const category = await this.approvedCategory(contractId, dto.effectiveFrom);
    if (!category) throw new ConflictException('Sin categoría funcionaria APROBADA a la fecha: el nivel no puede proponerse');
    const ev = await this.evaluateLevel(contractId, dto.effectiveFrom);
    const current = await this.approvedLevel(contractId, dto.effectiveFrom);
    let level: number;
    if (dto.kind === 'INGRESO') {
      if (current) throw new ConflictException('El contrato ya tiene un nivel aprobado: use PROMOCION o REVISION');
      level = ev.calculatedLevel ?? 15; // sin matriz activa: nivel de inicio 15 (arts. 27–28 DS), con su acto
    } else if (dto.kind === 'RECONOCIMIENTO_ORIGEN') {
      if (!dto.originLevel) throw new BadRequestException('Indique el nivel reconocido en la entidad de origen (con su resolución)');
      if (ev.calculatedLevel === null) throw new ConflictException('Sin Matriz de carrera activa: el reconocimiento de origen requiere contrastar con el nivel calculado');
      level = Math.min(ev.calculatedLevel, dto.originLevel); // garantía del nivel de origen (PVJ-03): el mejor de ambos
    } else {
      if (ev.calculatedLevel === null) throw new ConflictException('Sin Matriz de carrera activa o sin tramo para el puntaje: no hay nivel calculado');
      level = ev.calculatedLevel;
      if (current && level === current.level) throw new ConflictException(`El nivel calculado (${level}) es igual al aprobado vigente`);
      if (current && level > current.level && dto.kind !== 'REVISION') throw new ConflictException(`El nivel calculado (${level}) es inferior al aprobado (${current.level}): no se rebaja automáticamente; requiere REVISION formal (PVJ-11)`);
    }
    if (dto.expectedLevel !== undefined && dto.expectedLevel !== level) throw new BadRequestException(`El nivel no se fija libremente: según los antecedentes reconocidos y la matriz corresponde ${level}, no ${dto.expectedLevel}`);
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const r = await tx.apsLevelDecision.create({ data: {
        contractId, employeeId: c.employeeId, legalEntityId: c.legalEntityId, categoryDecisionId: category.decisionId, careerMatrixId: ev.matrix?.id ?? null, kind: dto.kind,
        experiencePoints: D(ev.experiencePoints), trainingPoints: D(ev.trainingPoints), totalPoints: D(ev.totalPoints), recognizedBienniums: ev.bienniums,
        calculatedLevel: ev.calculatedLevel, originLevel: dto.originLevel ?? null, proposedLevel: level, inputs: ev as unknown as Prisma.InputJsonValue,
        effectiveFrom: dayDate(dto.effectiveFrom), basis: dto.basis.trim(), proposedBy: user.email,
      } }).catch((e: { code?: string }) => { if (e.code === 'P2002') throw new ConflictException('El contrato ya tiene una propuesta de nivel en curso'); throw e; });
      await this.audit(tx, user.email, 'NIVEL_PROPUESTO', 'ApsLevelDecision', r.id, c.employeeId, { kind: dto.kind, level, calculated: ev.calculatedLevel });
      return r;
    });
  }

  private async levelDecision(id: string) {
    const d = await this.prisma.apsLevelDecision.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Decisión de nivel no encontrada');
    await this.scope.assert([d.legalEntityId]);
    return d;
  }

  async approveLevel(id: string, dto: ResolutionDto, user: AuthenticatedUser) {
    this.need(user, 'aps.level.approve');
    await this.hasRun(user);
    const d = await this.levelDecision(id);
    if (d.status !== 'PROPUESTA') throw new ConflictException('La propuesta de nivel no está pendiente');
    await this.notOwn(user, [d.employeeId]);
    await this.notSelf(user, d.proposedBy, 'quien propuso el nivel no lo aprueba');
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const prev = await tx.apsLevelDecision.findFirst({ where: { contractId: d.contractId, status: 'APROBADA' }, orderBy: { effectiveFrom: 'desc' } });
      if (prev) {
        if (dayDate(prev.effectiveFrom) >= dayDate(d.effectiveFrom)) throw new ConflictException(`El nuevo nivel debe regir después del vigente (desde ${day(prev.effectiveFrom)})`);
        await tx.apsLevelDecision.update({ where: { id: prev.id }, data: { status: 'REEMPLAZADA', effectiveTo: prevDay(d.effectiveFrom) } });
      }
      const r = await tx.apsLevelDecision.update({ where: { id }, data: { status: 'APROBADA', approvedBy: user.email, approvedAt: new Date(), resolutionNumber: dto.resolutionNumber, resolutionDate: dayDate(dto.resolutionDate), resolutionSha256: dto.resolutionSha256 } });
      await this.audit(tx, user.email, 'NIVEL_APROBADO', 'ApsLevelDecision', id, d.employeeId, { level: d.proposedLevel, resolution: dto.resolutionNumber, supersedes: prev?.id ?? null });
      await this.outbox.record(tx, { aggregateId: d.employeeId, sourceType: 'APS_CAREER', sourceTable: 'ApsLevelDecision', sourceId: id, operation: 'UPDATE', recordedBy: user.email, eventClass: 'ADMINISTRATIVO', effectiveFrom: d.effectiveFrom, payload: { action: 'NIVEL_APROBADO' } });
      return r;
    });
  }

  async rejectLevel(id: string, reason: string, user: AuthenticatedUser) {
    this.need(user, 'aps.level.approve');
    const d = await this.levelDecision(id);
    if (d.status !== 'PROPUESTA') throw new ConflictException('Solo una propuesta pendiente se rechaza');
    await this.notSelf(user, d.proposedBy, 'quien propuso el nivel no lo rechaza');
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const r = await tx.apsLevelDecision.update({ where: { id }, data: { status: 'RECHAZADA', rejectedBy: user.email, rejectedAt: new Date(), rejectionReason: reason.trim() } });
      await this.audit(tx, user.email, 'NIVEL_RECHAZADO', 'ApsLevelDecision', id, d.employeeId, { reason });
      return r;
    });
  }

  // ── Determinación del Sueldo Base APS (20 pasos) ──────────────────────────────────────────────────────
  private async determinationInput(contractId: string, asOf: Date) {
    const c = await this.apsContract(contractId);
    const category = await this.approvedCategory(contractId, asOf);
    const level = await this.approvedLevel(contractId, asOf);
    const matrix = await this.activeCareer(c.legalEntityId, asOf);
    const scale = await this.activeScale(c.legalEntityId, asOf);
    const exp = await this.experience(c.employeeId, asOf, matrix);
    const training = await this.trainingCV(c.employeeId, asOf);
    const sbmn = category ? await this.optNumber(`APS_SBMN_${category.code}`, asOf) : null;
    const pct = await this.optNumber('APS_ASIG_ATENCION_PRIMARIA_PCT', asOf);
    const previous = await this.prisma.apsSalaryDetermination.findFirst({ where: { contractId, status: 'CONTROLADO', mode: 'DEFINITIVO' }, orderBy: { effectiveFrom: 'desc' } });
    const proportional = c.weeklyHours === 44 ? null : await this.optNumber('APS_JORNADA_PROPORCIONAL_44', asOf);
    const input = {
      proportionalValidated: !!proportional?.value.eq(1),
      regimeCode: c.laborRegime.code, weeklyHours: c.weeklyHours, category: category ? { decisionId: category.decisionId, code: category.code } : null,
      experience: { bienniums: exp.bienniums, points: exp.points }, trainingPoints: training,
      careerMatrix: matrix ? { id: matrix.id, cells: matrix.cells } : null, level: level ? { decisionId: level.decisionId, level: level.level } : null,
      salaryScale: scale ? { id: scale.id, jornadaRule: scale.jornadaRule, roundingRule: scale.roundingRule, cells: scale.cells } : null,
      sbmn: sbmn ? { parameterId: sbmn.parameterId, amount: sbmn.value } : null, primaryCarePct: pct?.value ?? null, previousApplicable: previous?.applicableAmount ?? null,
    };
    return { c, input, refs: { matrix, scale, sbmn, pct, category, level, previous } };
  }

  async calculateDetermination(contractId: string, dto: DeterminationDto, user: AuthenticatedUser) {
    const mode = dto.mode ?? 'DEFINITIVO';
    this.need(user, mode === 'SIMULACION' ? 'aps.view' : 'aps.manage');
    const { c, input, refs } = await this.determinationInput(contractId, dto.asOf);
    if (mode === 'DEFINITIVO') await this.notOwn(user, [c.employeeId]);
    const r = determineBaseSalary(input);
    const inputsHash = sha256({ input: { ...input, careerMatrix: input.careerMatrix?.id ?? null, salaryScale: input.salaryScale ? { id: input.salaryScale.id } : null }, algorithm: APS_ALGORITHM_VERSION, pct: refs.pct?.parameterId ?? null, sbmn: refs.sbmn?.parameterId ?? null });
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const d = await tx.apsSalaryDetermination.create({ data: {
        contractId, employeeId: c.employeeId, legalEntityId: c.legalEntityId, asOfDate: dayDate(dto.asOf), effectiveFrom: dayDate(dto.asOf), mode,
        categoryDecisionId: refs.category?.decisionId ?? null, levelDecisionId: refs.level?.decisionId ?? null, categoryCode: refs.category?.code ?? null,
        experiencePoints: input.experience.points, trainingPoints: input.trainingPoints, totalPoints: r.totalPoints, calculatedLevel: r.calculatedLevel, approvedLevel: refs.level?.level ?? null,
        careerMatrixId: refs.matrix?.id ?? null, salaryScaleId: refs.scale?.id ?? null, sbmnParameterId: refs.sbmn?.parameterId ?? null, algorithmVersion: APS_ALGORITHM_VERSION,
        jornadaRule: refs.scale?.jornadaRule ?? null, roundingRule: refs.scale?.roundingRule ?? null, weeklyHours: c.weeklyHours, fullTimeAmount: r.fullTimeAmount, applicableAmount: r.applicableAmount,
        sbmnProportionalAmount: r.sbmnProportionalAmount, primaryCarePct: refs.pct?.value ?? null, primaryCareAmount: r.primaryCareAmount,
        steps: r.steps as unknown as Prisma.InputJsonValue, blockReasons: r.blockReasons as unknown as Prisma.InputJsonValue,
        status: mode === 'SIMULACION' ? 'SIMULACION' : r.status, inputsHash, calculatedBy: user.email,
      } });
      await this.audit(tx, user.email, mode === 'SIMULACION' ? 'DETERMINACION_SIMULADA' : 'DETERMINACION_CALCULADA', 'ApsSalaryDetermination', d.id, c.employeeId, { status: d.status, applicable: r.applicableAmount?.toString() ?? null, blockReasons: r.blockReasons });
      return d;
    });
  }

  private async determination(id: string) {
    const d = await this.prisma.apsSalaryDetermination.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Determinación no encontrada');
    await this.scope.assert([d.legalEntityId]);
    return d;
  }

  /** Aprobación: el resultado debe seguir siendo el mismo (mismos insumos y versiones) que al calcular. */
  async approveDetermination(id: string, user: AuthenticatedUser) {
    this.need(user, 'aps.salary.approve');
    await this.hasRun(user);
    const d = await this.determination(id);
    if (d.status !== 'CALCULADO') throw new ConflictException(`Solo una determinación CALCULADA se aprueba (estado ${d.status})`);
    await this.notOwn(user, [d.employeeId]);
    await this.notSelf(user, d.calculatedBy, 'quien calculó la determinación no la aprueba');
    const { input, refs } = await this.determinationInput(d.contractId, d.asOfDate);
    const again = sha256({ input: { ...input, careerMatrix: input.careerMatrix?.id ?? null, salaryScale: input.salaryScale ? { id: input.salaryScale.id } : null }, algorithm: APS_ALGORITHM_VERSION, pct: refs.pct?.parameterId ?? null, sbmn: refs.sbmn?.parameterId ?? null });
    if (again !== d.inputsHash) throw new ConflictException('Los antecedentes, matrices o parámetros cambiaron desde el cálculo: recalcule antes de aprobar');
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const r = await tx.apsSalaryDetermination.update({ where: { id }, data: { status: 'APROBADO', approvedBy: user.email, approvedAt: new Date() } });
      await this.audit(tx, user.email, 'DETERMINACION_APROBADA', 'ApsSalaryDetermination', id, d.employeeId, { applicable: d.applicableAmount?.toString() ?? null });
      return r;
    });
  }

  /**
   * Control de Remuneraciones (§30, E9–E10): APROBADO → CONTROLADO. Solo entonces el sueldo base del contrato se
   * actualiza desde la determinación (evento AUTORIZADO_PAGO). Si el contrato ya está alcanzado por nóminas
   * iniciadas o cerradas, el efecto queda PENDIENTE_ANEXO (se trata por Correcciones; nunca se reescribe un período cerrado).
   */
  async controlDetermination(id: string, user: AuthenticatedUser) {
    this.need(user, 'aps.remuneration.control');
    await this.hasRun(user);
    const d = await this.determination(id);
    if (d.status !== 'APROBADO') throw new ConflictException('Solo una determinación APROBADA se controla');
    await this.notOwn(user, [d.employeeId]);
    await this.notSelf(user, d.calculatedBy, 'quien calculó la determinación no la controla');
    await this.notSelf(user, d.approvedBy, 'quien aprobó la determinación no la controla');
    const c = await this.apsContract(d.contractId);
    const reached = await this.prisma.payrollProcess.findMany({ where: { type: 'REGULAR', status: { not: 'PLANNED' }, legalEntityId: c.legalEntityId, laborRegimeId: c.laborRegimeId }, select: { payrollPeriod: { select: { year: true, month: true } } } });
    const hitsClosed = reached.some(({ payrollPeriod: p }) => new Date(Date.UTC(p.year, p.month, 0)) >= dayDate(d.effectiveFrom));
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const prev = await tx.apsSalaryDetermination.findFirst({ where: { contractId: d.contractId, status: 'CONTROLADO', id: { not: id } }, orderBy: { effectiveFrom: 'desc' } });
      if (prev) await tx.apsSalaryDetermination.update({ where: { id: prev.id }, data: { status: 'REEMPLAZADO', effectiveTo: prevDay(d.effectiveFrom) } });
      const integration = hitsClosed ? 'PENDIENTE_ANEXO' : 'ENVIADO';
      const r = await tx.apsSalaryDetermination.update({ where: { id }, data: { status: 'CONTROLADO', controlledBy: user.email, controlledAt: new Date(), integration } });
      if (!hitsClosed && d.applicableAmount) {
        const updated = await tx.contract.update({ where: { id: c.id }, data: { baseSalary: d.applicableAmount } });
        await this.outbox.record(tx, { aggregateId: c.employeeId, sourceType: 'CONTRACT', sourceTable: 'Contract', sourceId: c.id, operation: 'UPDATE', effectiveFrom: d.effectiveFrom, effectiveTo: c.endDate, version: updated.updatedAt, recordedBy: user.email, eventClass: 'AUTORIZADO_PAGO', correlationId: id, payload: { fields: ['baseSalary'], source: 'ApsSalaryDetermination', determinationId: id } });
        // Perfil APS: nueva versión (instantánea de la determinación controlada; nunca digitada).
        await this.snapshotProfile(tx, c, d, user);
      }
      await this.audit(tx, user.email, 'DETERMINACION_CONTROLADA', 'ApsSalaryDetermination', id, d.employeeId, { integration, supersedes: prev?.id ?? null });
      return r;
    });
  }

  private async snapshotProfile(tx: Tx, c: { id: string; employeeId: string; endDate: Date | null; weeklyHours: number }, d: { id: string; effectiveFrom: Date; applicableAmount: Prisma.Decimal | null; primaryCareAmount: Prisma.Decimal | null; approvedLevel: number | null; categoryDecisionId: string | null }, user: AuthenticatedUser) {
    const prev = await tx.apsContractProfile.findFirst({ where: { contractId: c.id, status: 'ACTIVE' }, orderBy: { version: 'desc' } });
    if (!prev) return; // el perfil (establecimiento) se crea en la ficha; la instantánea se toma en el siguiente control
    const cat = d.categoryDecisionId ? await tx.apsCategoryDecision.findUnique({ where: { id: d.categoryDecisionId } }) : null;
    // MREG-03: la nueva versión rige después de la vigente (al menos desde el día siguiente) y la anterior se cierra el
    // día previo: nunca hay vigencias traslapadas en el origen de CTR.NIVEL / CTR.CATEGORIA_FUNCIONARIA.
    const nextDay = new Date(dayDate(prev.effectiveFrom).getTime() + 86_400_000);
    const from = dayDate(d.effectiveFrom) > nextDay ? dayDate(d.effectiveFrom) : nextDay;
    await tx.apsContractProfile.update({ where: { id: prev.id }, data: { status: 'SUPERSEDED', effectiveTo: prevDay(from) } });
    const created = await tx.apsContractProfile.create({ data: {
      contractId: c.id, categoryId: cat?.categoryId ?? prev.categoryId, careerLevel: d.approvedLevel ?? prev.careerLevel, facilityId: prev.facilityId, weeklyHours: c.weeklyHours,
      baseSalaryAmount: d.applicableAmount ?? D(0), primaryCareAssignmentAmount: d.primaryCareAmount, totalApsAssignments: d.primaryCareAmount ?? D(0),
      effectiveFrom: from, version: prev.version + 1, status: 'ACTIVE', createdBy: `${user.email} (determinación ${d.id})`,
    } });
    await this.profileEvent(tx, c, created, user);
  }

  /** MREG-05: la categoría y el nivel del perfil alimentan la Clase de Datos (CTR.CATEGORIA_FUNCIONARIA, CTR.NIVEL) por Fecha Efectiva. */
  private profileEvent(tx: Tx, c: { id: string; employeeId: string; endDate: Date | null }, p: { version: number; effectiveFrom: Date }, user: AuthenticatedUser) {
    return this.outbox.record(tx, {
      aggregateId: c.employeeId, sourceType: 'CONTRACT_PROFILE', sourceTable: 'ApsContractProfile', sourceId: c.id, operation: p.version > 1 ? 'UPDATE' : 'CREATE',
      effectiveFrom: p.effectiveFrom, effectiveTo: c.endDate, recordedBy: user.email, payload: { fields: ['CTR.CATEGORIA_FUNCIONARIA', 'CTR.NIVEL'], version: p.version },
    });
  }

  // ── Ficha contractual APS (perfil: establecimiento; todo lo demás derivado y de solo lectura) ──────────
  async createProfile(contractId: string, facilityId: string, user: AuthenticatedUser) {
    this.need(user, 'aps.manage');
    const c = await this.apsContract(contractId);
    await this.notOwn(user, [c.employeeId]);
    const facility = await this.prisma.apsHealthFacility.findUnique({ where: { id: facilityId } });
    if (!facility) throw new BadRequestException('Establecimiento de salud inexistente');
    const cat = await this.approvedCategory(contractId, new Date());
    if (!cat) throw new ConflictException('El perfil APS requiere una categoría funcionaria APROBADA');
    const level = await this.approvedLevel(contractId, new Date());
    const det = await this.prisma.apsSalaryDetermination.findFirst({ where: { contractId, status: 'CONTROLADO' }, orderBy: { effectiveFrom: 'desc' } });
    return this.prisma.$transaction(async (tx) => {
      await this.engine(tx);
      const prev = await tx.apsContractProfile.findFirst({ where: { contractId, status: 'ACTIVE' }, orderBy: { version: 'desc' } });
      // Rige desde hoy (o desde el inicio del contrato si aún no comienza); nunca antes de la versión vigente.
      let from = dayDate(new Date());
      if (dayDate(c.startDate) > from) from = dayDate(c.startDate);
      if (prev && dayDate(prev.effectiveFrom) >= from) from = new Date(dayDate(prev.effectiveFrom).getTime() + 86_400_000);
      if (prev) await tx.apsContractProfile.update({ where: { id: prev.id }, data: { status: 'SUPERSEDED', effectiveTo: prevDay(from) } });
      const r = await tx.apsContractProfile.create({ data: {
        contractId, categoryId: cat.decision.categoryId, careerLevel: level?.level ?? 15, facilityId, weeklyHours: c.weeklyHours, baseSalaryAmount: det?.applicableAmount ?? D(0),
        primaryCareAssignmentAmount: det?.primaryCareAmount ?? null, totalApsAssignments: det?.primaryCareAmount ?? D(0), effectiveFrom: from,
        version: (prev?.version ?? 0) + 1, status: 'ACTIVE', createdBy: user.email,
      } });
      await this.profileEvent(tx, c, r, user);
      await this.audit(tx, user.email, 'PERFIL_APS_VERSIONADO', 'ApsContractProfile', r.id, c.employeeId, { facilityId, level: r.careerLevel, determination: det?.id ?? null });
      return r;
    });
  }

  async ficha(contractId: string) {
    const c = await this.apsContract(contractId);
    await assertPersonVisible(this.prisma, this.scope, c.employeeId);
    const today = new Date();
    const [categories, levels, determinations, profile, years] = await Promise.all([
      this.prisma.apsCategoryDecision.findMany({ where: { contractId }, orderBy: { proposedAt: 'desc' } }),
      this.prisma.apsLevelDecision.findMany({ where: { contractId }, orderBy: { proposedAt: 'desc' } }),
      this.prisma.apsSalaryDetermination.findMany({ where: { contractId }, orderBy: { calculatedAt: 'desc' }, take: 20 }),
      this.prisma.apsContractProfile.findFirst({ where: { contractId, status: 'ACTIVE' }, orderBy: { version: 'desc' } }),
      this.prisma.apsEmployeeTrainingYear.findMany({ where: { employeeId: c.employeeId, voidedAt: null }, orderBy: { year: 'asc' } }),
    ]);
    const current = determinations.find((d) => d.status === 'CONTROLADO') ?? null;
    return {
      contract: { id: c.id, number: c.contractNumber, employeeId: c.employeeId, legalEntityId: c.legalEntityId, regime: c.laborRegime.code, weeklyHours: c.weeklyHours, startDate: c.startDate, endDate: c.endDate, baseSalary: c.baseSalary, position: c.position?.title ?? null },
      evaluation: await this.evaluateLevel(contractId, today),
      suggestion: await this.suggestion(contractId),
      categoryDecisions: categories, levelDecisions: levels, determinations, currentDetermination: current, profile,
      trainingLedger: years.map((y) => ({ year: y.year, generated: y.earnedPoints, computable: y.computablePoints, pendingExcess: y.pendingExcessPoints, blocked: y.blockedPoints, careerCapExcess: y.careerCapExcessPoints, accumulated: y.careerAccumulatedPoints, ledgerVersion: y.ledgerVersion })),
      payment: { enabled: false, reason: 'Cálculo de nómina APS no habilitado: clasificación previsional y tributaria de los haberes pendiente (PVJ-13); conceptos reales y reglas CONTAB-02 no creados' },
      editable: { baseSalary: false, primaryCare: false, level: false, category: false },
    };
  }

  async audits(entity: string, entityId: string) {
    return this.prisma.apsCareerAudit.findMany({ where: { entity, entityId }, orderBy: { id: 'asc' } }).then((rows) => rows.map((r) => ({ ...r, id: r.id.toString() })));
  }
}
