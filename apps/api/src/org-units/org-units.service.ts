import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import type { CreateOrgUnitDto, OrgLevelsDto, OrgUnitQuery, OrgUnitStatusDto, UpdateOrgUnitDto } from './dto/org-unit.dto.js';

/** Modelo inicial aprobado: tres niveles estándar; la persistencia admite hasta 9 sin reconstruir la estructura. */
export const APPROVED_LEVELS = 3;
export const DEFAULT_LEVEL_LABELS: Record<number, string> = { 1: 'Unidad Organizacional Superior', 2: 'Unidad Organizacional Intermedia', 3: 'Unidad Organizacional Operativa' };
const DAY = (s: string) => new Date(`${s}T00:00:00Z`);
type Tx = Prisma.TransactionClient;

/** Reglas de la jerarquía (triggers ORG_GUARD → 409 con su mensaje) y demás errores de escritura. */
const dbRule = (err: unknown): never => rethrowAsHttpError(err);

/**
 * ORG-01 — Estructura organizacional universal. Opera sobre la misma entidad que Departamentos,
 * Posiciones y Nómina (Department = unidad organizacional, con nivel). La jerarquía, la validez y el
 * historial los garantiza la base (triggers); este servicio agrega el alcance por empresa, el motivo y
 * la fecha de efecto de cada cambio, las denominaciones de nivel y las vistas a una fecha.
 */
@Injectable()
export class OrgUnitsService {
  constructor(private readonly prisma: PrismaService) {}

  async scope(user: AuthenticatedUser): Promise<string[] | null> {
    if (!user || user.role === 'ADMIN') return null;
    const rows = await this.prisma.userLegalEntityScope.findMany({ where: { userId: user.userId }, select: { legalEntityId: true } });
    return rows.length ? rows.map((r) => r.legalEntityId) : null;
  }
  private async assertScope(user: AuthenticatedUser, legalEntityId: string | null) {
    const s = await this.scope(user);
    if (s && (!legalEntityId || !s.includes(legalEntityId))) throw new ForbiddenException('No tiene acceso a la estructura de esta empresa');
  }

  /** Motivo, usuario y fecha de efecto del cambio para la versión que escribe el trigger. */
  private context(tx: Tx, user: AuthenticatedUser, reason: string | null, effectiveDate?: string) {
    return tx.$executeRaw`SELECT set_config('gpr.org_reason', ${reason ?? ''}, true), set_config('gpr.org_user', ${user?.email ?? ''}, true), set_config('gpr.org_effective', ${effectiveDate ?? ''}, true)`;
  }

  // ── Denominaciones de nivel ────────────────────────────────────────────
  async levels(legalEntityId: string, user: AuthenticatedUser) {
    await this.assertScope(user, legalEntityId);
    const rows = await this.prisma.orgLevelLabel.findMany({ where: { legalEntityId }, orderBy: { level: 'asc' } });
    const maxLevel = Math.max(APPROVED_LEVELS, ...rows.map((r) => r.level));
    return Array.from({ length: maxLevel }, (_, i) => i + 1).map((level) => {
      const r = rows.find((x) => x.level === level);
      return { level, code: `ORG_N${level}`, name: r?.name ?? DEFAULT_LEVEL_LABELS[level] ?? `Nivel ${level}`, description: r?.description ?? null, configured: !!r };
    });
  }

  async saveLevels(dto: OrgLevelsDto, user: AuthenticatedUser) {
    await this.assertScope(user, dto.legalEntityId);
    const levels = dto.levels.map((l) => l.level).sort((a, b) => a - b);
    if (new Set(levels).size !== levels.length) throw new BadRequestException('Un nivel figura más de una vez');
    if (levels.some((l) => l > APPROVED_LEVELS)) throw new BadRequestException(`El modelo aprobado tiene ${APPROVED_LEVELS} niveles (ORG_N1 a ORG_N${APPROVED_LEVELS}); niveles adicionales requieren aprobación`);
    await this.prisma.$transaction(dto.levels.map((l) => this.prisma.orgLevelLabel.upsert({
      where: { legalEntityId_level: { legalEntityId: dto.legalEntityId, level: l.level } },
      create: { legalEntityId: dto.legalEntityId, level: l.level, code: `ORG_N${l.level}`, name: l.name.trim(), description: l.description?.trim() || null, updatedBy: user?.email ?? null },
      update: { name: l.name.trim(), description: l.description?.trim() || null, updatedBy: user?.email ?? null },
    })));
    return this.levels(dto.legalEntityId, user);
  }

  // ── Consulta ───────────────────────────────────────────────────────────
  /** Posiciones activas y ocupantes (contratos vigentes a la fecha) por unidad; sin contadores guardados. */
  private async occupancy(unitIds: string[], on: Date) {
    if (!unitIds.length) return new Map<string, { positions: number; occupants: number }>();
    const rows = await this.prisma.$queryRaw<Array<{ unitId: string; positions: number; occupants: number }>>`
      SELECT p."departmentId" AS "unitId", count(DISTINCT p.id)::int AS positions,
             count(DISTINCT c."employeeId") FILTER (WHERE c.id IS NOT NULL)::int AS occupants
      FROM "Position" p
      LEFT JOIN "Contract" c ON c."positionId" = p.id AND c."startDate" <= ${on} AND (c."endDate" IS NULL OR c."endDate" >= ${on})
      WHERE p."departmentId" IN (${Prisma.join(unitIds)}) AND p.status = 'ACTIVE'
      GROUP BY p."departmentId"`;
    return new Map(rows.map((r) => [r.unitId, { positions: r.positions, occupants: r.occupants }]));
  }

  /**
   * Unidades a una fecha: con `on`, la estructura se reconstruye desde el historial (última versión con
   * efecto ≤ fecha y vigencia que cubre la fecha); sin `on`, el registro actual.
   */
  async list(q: OrgUnitQuery, user: AuthenticatedUser) {
    const scope = await this.scope(user);
    const on = q.on ? DAY(q.on) : DAY(dayOfDate(new Date()));
    // El alcance del usuario siempre se aplica; el filtro por empresa lo acota más (nunca lo amplía).
    const where: Prisma.DepartmentWhereInput = { AND: [scope ? { legalEntityId: { in: scope } } : {}, q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}] };
    const units = await this.prisma.department.findMany({
      where, orderBy: [{ level: 'asc' }, { code: 'asc' }, { name: 'asc' }],
      include: { costCenter: { select: { id: true, code: true, name: true } }, responsible: { select: { id: true, firstName: true, lastName: true } }, legalEntity: { select: { id: true, name: true } },
        versions: q.on ? { where: { effectiveDate: { lte: on } }, orderBy: { version: 'desc' }, take: 1 } : false },
    });
    // Vista histórica: atributos de la versión vigente a la fecha (si la unidad existía).
    const view = units.map((u) => {
      const v = q.on ? (u as typeof u & { versions?: Array<Record<string, unknown>> }).versions?.[0] : null;
      if (q.on && !v) return null;
      const s = (v ?? u) as typeof u;
      const from = s.effectiveFrom, to = s.effectiveTo;
      const valid = (!from || from <= on) && (!to || to >= on) && s.status === 'ACTIVE';
      return { ...u, ...(v ? { code: s.code, name: s.name, level: s.level, parentId: s.parentId, description: s.description, costCenterId: s.costCenterId, responsibleEmployeeId: s.responsibleEmployeeId, location: s.location, status: s.status, effectiveFrom: from, effectiveTo: to } : {}), validAt: valid, versions: undefined };
    }).filter((u): u is NonNullable<typeof u> => !!u);
    const filtered = view.filter((u) => (!q.level || u.level === q.level) && (!q.parentId || u.parentId === q.parentId) && (!q.costCenterId || u.costCenterId === q.costCenterId)
      && (!q.status || u.status === q.status) && (!q.validOnly || u.validAt)
      && (!q.q || `${u.code ?? ''} ${u.name}`.toLowerCase().includes(q.q.toLowerCase())));
    const occ = await this.occupancy(filtered.map((u) => u.id), on);
    const byId = new Map(view.map((u) => [u.id, u]));
    const labels = new Map<string, Awaited<ReturnType<OrgUnitsService['levels']>>>();
    const labelOf = async (le: string | null, level: number) => {
      if (!le) return DEFAULT_LEVEL_LABELS[level] ?? `Nivel ${level}`;
      if (!labels.has(le)) labels.set(le, await this.levels(le, { role: 'ADMIN' } as AuthenticatedUser));
      return labels.get(le)!.find((x) => x.level === level)?.name ?? `Nivel ${level}`;
    };
    const out = [];
    for (const u of filtered) {
      const parent = u.parentId ? byId.get(u.parentId) : null;
      const issues: string[] = [];
      if (!u.legalEntityId) issues.push('Unidad heredada sin empresa: regularizar (asignar empresa y unidad superior)');
      else if (u.level > 1 && !parent) issues.push('Unidad sin unidad superior (huérfana)');
      if (u.validAt && parent && !parent.validAt) issues.push('La unidad superior no está vigente a la fecha');
      out.push({ ...u, levelCode: `ORG_N${u.level}`, levelName: await labelOf(u.legalEntityId, u.level), parent: parent ? { id: parent.id, code: parent.code, name: parent.name, level: parent.level } : null,
        positions: occ.get(u.id)?.positions ?? 0, occupants: occ.get(u.id)?.occupants ?? 0, issues });
    }
    return out;
  }

  /** Árbol a una fecha (base del diseñador gráfico, ORG-02). */
  async tree(q: OrgUnitQuery, user: AuthenticatedUser) {
    const all = await this.list({ ...q, level: undefined, parentId: undefined, q: undefined }, user);
    const nodes = new Map(all.map((u) => [u.id, { ...u, children: [] as unknown[] }]));
    const roots: unknown[] = [];
    for (const n of nodes.values()) { const p = n.parentId ? nodes.get(n.parentId) : null; if (p) p.children.push(n); else roots.push(n); }
    return roots;
  }

  async get(id: string, user: AuthenticatedUser) {
    const u = await this.prisma.department.findUnique({
      where: { id },
      include: {
        legalEntity: { select: { id: true, name: true } }, costCenter: { select: { id: true, code: true, name: true } }, responsible: { select: { id: true, firstName: true, lastName: true } },
        parent: { select: { id: true, code: true, name: true, level: true } }, children: { select: { id: true, code: true, name: true, level: true, status: true } },
        versions: { orderBy: { version: 'desc' } },
        positions: { orderBy: { code: 'asc' }, include: { cargo: { select: { code: true, name: true } }, contracts: { select: { id: true, employeeId: true, startDate: true, endDate: true } } } },
      },
    });
    if (!u) throw new NotFoundException('Unidad organizacional no encontrada');
    await this.assertScope(user, u.legalEntityId);
    const today = DAY(dayOfDate(new Date()));
    const positions = u.positions.map(({ contracts, ...p }) => ({ ...p, occupants: new Set(contracts.filter((c) => c.startDate <= today && (!c.endDate || c.endDate >= today)).map((c) => c.employeeId)).size, contractsHistory: contracts.length }));
    return { ...u, levelCode: `ORG_N${u.level}`, levelName: u.legalEntityId ? (await this.levels(u.legalEntityId, user)).find((x) => x.level === u.level)?.name : DEFAULT_LEVEL_LABELS[u.level], positions };
  }

  // ── Mantención ─────────────────────────────────────────────────────────
  private async checkRefs(legalEntityId: string, d: { costCenterId?: string | null; responsibleEmployeeId?: string | null; level?: number }) {
    if (d.level !== undefined && (d.level < 1 || d.level > APPROVED_LEVELS)) throw new BadRequestException(`Nivel fuera del modelo aprobado (1 a ${APPROVED_LEVELS})`);
    if (d.costCenterId) {
      const cc = await this.prisma.costCenter.findUnique({ where: { id: d.costCenterId }, select: { legalEntityId: true, status: true } });
      if (!cc) throw new BadRequestException('El centro de costo no existe');
      if (cc.legalEntityId && cc.legalEntityId !== legalEntityId) throw new BadRequestException('El centro de costo pertenece a otra empresa');
    }
    if (d.responsibleEmployeeId && !(await this.prisma.employee.findUnique({ where: { id: d.responsibleEmployeeId }, select: { id: true } }))) throw new BadRequestException('El responsable no existe');
  }

  async create(dto: CreateOrgUnitDto, user: AuthenticatedUser) {
    await this.assertScope(user, dto.legalEntityId);
    await this.checkRefs(dto.legalEntityId, dto);
    if (dto.effectiveTo && dto.effectiveTo < dto.effectiveFrom) throw new BadRequestException('La vigencia hasta no puede ser anterior a la vigencia desde');
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.context(tx, user, dto.reason?.trim() || 'Creación de la unidad', dto.effectiveFrom);
        return tx.department.create({
          data: { legalEntityId: dto.legalEntityId, level: dto.level, parentId: dto.parentId || null, code: dto.code.trim(), name: dto.name.trim(), description: dto.description?.trim() || null,
            costCenterId: dto.costCenterId || null, responsibleEmployeeId: dto.responsibleEmployeeId || null, location: dto.location?.trim() || null,
            effectiveFrom: DAY(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? DAY(dto.effectiveTo) : null, status: 'ACTIVE', createdBy: user?.email ?? null, updatedBy: user?.email ?? null },
        });
      });
    } catch (err) { dbRule(err); }
  }

  async update(id: string, dto: UpdateOrgUnitDto, user: AuthenticatedUser) {
    const cur = await this.prisma.department.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Unidad organizacional no encontrada');
    await this.assertScope(user, cur.legalEntityId);
    const legalEntityId = dto.legalEntityId ?? cur.legalEntityId;
    if (!legalEntityId) throw new BadRequestException('Asigne la empresa de la unidad (unidad heredada por regularizar)');
    if (dto.legalEntityId && cur.legalEntityId && dto.legalEntityId !== cur.legalEntityId) throw new BadRequestException('Una unidad no cambia de empresa: cree la unidad en la otra empresa');
    await this.checkRefs(legalEntityId, dto);
    const from = dto.effectiveFrom ?? (cur.effectiveFrom ? dayOfDate(cur.effectiveFrom) : undefined), to = dto.effectiveTo === null ? null : dto.effectiveTo ?? (cur.effectiveTo ? dayOfDate(cur.effectiveTo) : null);
    if (from && to && to < from) throw new BadRequestException('La vigencia hasta no puede ser anterior a la vigencia desde');
    const t = (s?: string | null) => (s === undefined ? undefined : s?.trim() || null);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.context(tx, user, dto.reason.trim(), dto.effectiveDate);
        return tx.department.update({
          where: { id },
          data: { legalEntityId, ...(dto.level !== undefined ? { level: dto.level } : {}), ...(dto.parentId !== undefined ? { parentId: dto.parentId || null } : {}),
            ...(dto.code !== undefined ? { code: dto.code.trim() } : {}), ...(dto.name !== undefined ? { name: dto.name.trim() } : {}), description: t(dto.description),
            ...(dto.costCenterId !== undefined ? { costCenterId: dto.costCenterId || null } : {}), ...(dto.responsibleEmployeeId !== undefined ? { responsibleEmployeeId: dto.responsibleEmployeeId || null } : {}),
            location: t(dto.location), ...(dto.effectiveFrom ? { effectiveFrom: DAY(dto.effectiveFrom) } : {}), ...(dto.effectiveTo !== undefined ? { effectiveTo: dto.effectiveTo ? DAY(dto.effectiveTo) : null } : {}),
            updatedBy: user?.email ?? null },
        });
      });
    } catch (err) { dbRule(err); }
  }

  /** Desactivación (nunca eliminación física): cierra la vigencia; la base exige que no queden dependientes ni posiciones activas. */
  async setStatus(id: string, active: boolean, dto: OrgUnitStatusDto, user: AuthenticatedUser) {
    const cur = await this.prisma.department.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Unidad organizacional no encontrada');
    await this.assertScope(user, cur.legalEntityId);
    const date = dto.effectiveDate ?? dayOfDate(new Date());
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.context(tx, user, dto.reason.trim(), date);
        return tx.department.update({ where: { id }, data: active ? { status: 'ACTIVE', effectiveTo: null, updatedBy: user?.email ?? null } : { status: 'INACTIVE', effectiveTo: DAY(date), updatedBy: user?.email ?? null } });
      });
    } catch (err) { dbRule(err); }
  }
}
