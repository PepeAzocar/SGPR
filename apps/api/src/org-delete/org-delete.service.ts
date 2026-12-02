import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { masterScope } from '../master-data/scope.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { APPROVED_LEVELS } from '../org-units/org-units.service.js';
import { translateDbError } from '../common/filters/prisma-exception.filter.js';
import { todayCivil } from '../common/time/time.js';

/**
 * ORG-DEL — Administración integral de objetos de la estructura organizacional:
 * análisis de impacto, eliminación física, eliminación con subordinados, reasignación de dependencias,
 * desactivación (cierre de vigencia) y traslado de unidades.
 *
 * Reglas:
 * - Una referencia PROTEGIDA (contratos, anexos, honorarios, liquidaciones, datos de nómina, LRE, reorganizaciones
 *   vigentes o cualquier otra tabla que apunte al objeto y no sea parte de la propia estructura) impide eliminar: se
 *   ofrece desactivar (cierre de vigencia), que conserva la historia.
 * - Las referencias ESTRUCTURALES (unidades/centros de costo/posiciones subordinadas, asignaciones de centro de costo,
 *   establecimiento o cargo en posiciones y unidades) se resuelven con la opción elegida: eliminar en conjunto,
 *   reasignar a otro objeto compatible o quitar la asignación.
 * - Las referencias se detectan con el catálogo de llaves foráneas de PostgreSQL (cubre cualquier tabla actual o futura)
 *   y con las referencias por texto conocidas de nómina e integración.
 * - Cada operación es atómica (una transacción). El historial propio de unidades y posiciones del objeto eliminado se
 *   purga con la marca de sesión gpr.org_purge (migración 20261219090000); la eliminación queda en MasterDataHistory
 *   (ELIMINACION, con copia del registro y el usuario).
 * - Separación por empleador: el objeto, sus subordinados y el destino de una reasignación pertenecen a la misma empresa.
 */
export type OrgKind = 'unit' | 'costCenter' | 'workplace' | 'cargo' | 'position';
export type OrgMode = 'DELETE' | 'CASCADE' | 'REASSIGN' | 'DEACTIVATE';
type Tx = Prisma.TransactionClient;
type Row = { id: string; code: string | null; name: string; legalEntityId: string | null; status: string; parentId?: string | null; level?: number };
type Ref = { tabla: string; columna: string; etiqueta: string; cantidad: number };

const TABLE: Record<OrgKind, string> = { unit: 'Department', costCenter: 'CostCenter', workplace: 'PositionCatalogItem', cargo: 'Cargo', position: 'Position' };
const KIND_LABEL: Record<OrgKind, string> = { unit: 'unidad organizacional', costCenter: 'centro de costo', workplace: 'establecimiento', cargo: 'cargo', position: 'posición' };
/** Referencias que la propia operación resuelve (no protegidas). */
const MANAGED: Record<OrgKind, string[]> = {
  unit: ['Department.parentId', 'OrgUnitVersion.unitId', 'Position.departmentId', 'CostCenter.responsibleUnitId'],
  costCenter: ['CostCenter.parentId', 'Department.costCenterId', 'Position.costCenterId', 'PositionCostCenterAllocation.costCenterId'],
  workplace: ['Position.establishmentId', 'Position.workplaceId'],
  cargo: ['Position.cargoId', 'CargoCatalogItem.cargoId'],
  position: ['Position.parentPositionId', 'PositionVersion.positionId', 'PositionLaborRegime.positionId', 'PositionProfessionalRequirement.positionId', 'PositionCostCenterAllocation.positionId'],
};
/** Referencias por texto (sin llave foránea) que deben conservarse. */
const TEXT_REFS: Record<OrgKind, string[]> = {
  unit: ['PayrollResultContract.departmentId', 'PayrollResultEmployment.departmentId', 'PayrollDataRecord.refId', 'hon_contrato.departmentId'],
  costCenter: ['PayrollResultContract.costCenterId', 'PayrollResultEmployment.costCenterId', 'PayrollDataRecord.refId', 'hon_imputacion.costCenterId'],
  workplace: ['PayrollDataRecord.refId', 'hon_contrato.workplaceId', 'lre_prestacion.establishmentId'],
  cargo: ['PayrollDataRecord.refId'],
  position: ['PayrollResultContract.positionId', 'PayrollResultEmployment.positionId', 'PayrollDataRecord.refId'],
};
const LABEL: Record<string, string> = {
  Contract: 'contratos', ContractAnnex: 'anexos de contrato', hon_contrato: 'contratos de honorarios', hon_imputacion: 'imputaciones de honorarios',
  PayrollResultContract: 'liquidaciones (contrato)', PayrollResultEmployment: 'liquidaciones (relación laboral)', PayrollDataRecord: 'datos de nómina',
  HrSupplementalRecord: 'antecedentes complementarios', PayrollConcept: 'conceptos de remuneración (presupuesto)', lre_prestacion: 'lugar de prestación (LRE)',
  OrgReorganization: 'reorganizaciones vigentes', ApsHealthFacility: 'establecimientos APS', ApsStaffingPosition: 'dotación APS', ApsEmployeeAssignment: 'asignaciones APS',
  ApsResponsibilityAssignment: 'responsabilidades APS', Division: 'divisiones', BusinessUnit: 'unidades de negocio', MedicalLeave: 'licencias médicas',
};
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const today = () => todayCivil();

export interface Impact {
  tipo: OrgKind; tipoEtiqueta: string; id: string; codigo: string | null; nombre: string; estado: string; empresaId: string | null;
  subordinados: Array<{ tipo: OrgKind; id: string; codigo: string | null; nombre: string; estado: string }>;
  referenciasEstructurales: Array<{ etiqueta: string; cantidad: number }>;
  referenciasProtegidas: Array<Ref & { objeto: string }>;
  contratosVigentes: number;
  /** Registros de historial de versiones propios del objeto y de lo que se eliminaría con él (creación/edición). */
  historialPropio: number;
  opciones: { eliminar: boolean; eliminarConSubordinados: boolean; reasignar: boolean; desactivar: boolean; trasladar: boolean };
  destinosReasignacion: Array<{ id: string; codigo: string | null; nombre: string }>;
  destinosTraslado: Array<{ id: string | null; codigo: string | null; nombre: string; nivel: number }>;
  mensajes: string[];
}

@Injectable()
export class OrgDeleteService {
  private fkCache = new Map<string, Array<{ src: string; col: string }>>();
  private colCache = new Map<string, boolean>();
  constructor(private readonly prisma: PrismaService) {}

  // ── Análisis de impacto ──────────────────────────────────────────────────────────────
  async impact(kind: OrgKind, id: string, user: AuthenticatedUser): Promise<Impact> {
    this.kindOk(kind);
    const obj = await this.load(this.prisma, kind, id);
    await this.assertScope(user, obj.legalEntityId);
    const subs = await this.subtree(this.prisma, kind, obj);
    const positions = kind === 'unit' ? await this.positionsOf(this.prisma, [obj.id, ...subs.map((s) => s.id)]) : [];
    const setIds = [obj.id, ...subs.map((s) => s.id)];
    const prot: Array<Ref & { objeto: string }> = [];
    for (const r of await this.protectedRefs(this.prisma, kind, [obj.id])) prot.push({ ...r, objeto: 'objeto' });
    const subProt = subs.length ? await this.protectedRefs(this.prisma, kind, subs.map((s) => s.id)) : [];
    for (const r of subProt) prot.push({ ...r, objeto: 'subordinados' });
    const posProt = positions.length ? await this.protectedRefs(this.prisma, 'position', positions.map((p) => p.id)) : [];
    for (const r of posProt) prot.push({ ...r, objeto: 'posiciones' });
    const struct = await this.structuralRefs(this.prisma, kind, obj, setIds);
    const contratos = await this.activeContracts(this.prisma, kind, setIds, positions.map((p) => p.id));
    const ownProt = prot.filter((p) => p.objeto === 'objeto').length > 0;
    const anyProt = prot.length > 0;
    const hasSubs = subs.length > 0 || positions.length > 0;
    const blocksPlainDelete = (kind === 'cargo' && struct.some((s) => s.clave === 'Position.cargoId' && s.cantidad > 0))
      || (kind === 'costCenter' && struct.some((s) => s.clave === 'PositionCostCenterAllocation.costCenterId' && s.cantidad > 0));
    const targets = await this.reassignTargets(this.prisma, kind, obj, setIds);
    const moves = kind === 'unit' ? await this.moveTargets(this.prisma, obj, setIds, subs) : [];
    const historial = await this.ownHistory(this.prisma, kind, setIds, positions.map((p) => p.id));
    // Unidades y posiciones tienen historial inalterable: purgarlo exige la regla de la migración 20261219090000.
    const purgeOk = (kind !== 'unit' && kind !== 'position') || (await this.purgeReady(this.prisma));
    const mensajes: string[] = [];
    if (!purgeOk) mensajes.push('La base de datos aún no tiene instalada la regla que permite eliminar el historial de versiones propio (migración 20261219090000_org_delete_purge). Mientras tanto solo se puede desactivar o trasladar. Informe al administrador del sistema.');
    if (anyProt) mensajes.push('Tiene referencias que deben conservarse (historia laboral, remuneracional o legal): no se puede eliminar; puede desactivarlo (cierre de vigencia).');
    if (hasSubs && !anyProt) mensajes.push('Tiene objetos subordinados: elimínelos en conjunto, reasígnelos a otro objeto compatible o cancele.');
    if (blocksPlainDelete) mensajes.push(kind === 'cargo' ? 'Hay posiciones con este cargo: reasígnelas a otro cargo antes de eliminarlo.' : 'Hay posiciones con distribución de costos en este centro: reasígnelas a otro centro de costo.');
    if (contratos > 0) mensajes.push(`Hay ${contratos} contrato(s) vigente(s) en posiciones afectadas: para desactivar, traslade antes esas posiciones o termine los contratos.`);
    const sub = [
      ...subs.map((s) => ({ tipo: kind, id: s.id, codigo: s.code, nombre: s.name, estado: s.status })),
      ...positions.map((p) => ({ tipo: 'position' as OrgKind, id: p.id, codigo: p.code, nombre: p.name, estado: p.status })),
    ];
    return {
      tipo: kind, tipoEtiqueta: KIND_LABEL[kind], id: obj.id, codigo: obj.code, nombre: obj.name, estado: obj.status, empresaId: obj.legalEntityId,
      subordinados: sub,
      referenciasEstructurales: struct.filter((s) => s.cantidad > 0).map(({ etiqueta, cantidad }) => ({ etiqueta, cantidad })),
      referenciasProtegidas: prot,
      contratosVigentes: contratos,
      historialPropio: historial,
      opciones: {
        eliminar: purgeOk && !anyProt && !hasSubs && !blocksPlainDelete,
        eliminarConSubordinados: purgeOk && !anyProt && hasSubs && !blocksPlainDelete && kind !== 'cargo' && kind !== 'workplace',
        reasignar: purgeOk && !ownProt && targets.length > 0 && (hasSubs || struct.some((s) => s.cantidad > 0)),
        desactivar: obj.status === 'ACTIVE' && contratos === 0,
        trasladar: kind === 'unit' && obj.status === 'ACTIVE',
      },
      destinosReasignacion: targets, destinosTraslado: moves, mensajes,
    };
  }

  // ── Ejecución ────────────────────────────────────────────────────────────────────────
  async execute(kind: OrgKind, id: string, dto: { mode: OrgMode; targetId?: string | null; date?: string | null; reason?: string | null }, user: AuthenticatedUser) {
    this.kindOk(kind);
    const mode = dto.mode;
    if (!['DELETE', 'CASCADE', 'REASSIGN', 'DEACTIVATE'].includes(mode)) throw new BadRequestException('Operación no reconocida');
    const imp = await this.impact(kind, id, user);
    const allowed = { DELETE: imp.opciones.eliminar, CASCADE: imp.opciones.eliminarConSubordinados, REASSIGN: imp.opciones.reasignar, DEACTIVATE: imp.opciones.desactivar }[mode];
    if (!allowed) throw new ConflictException({ message: `La operación no está disponible para ${KIND_LABEL[kind]} ${imp.codigo ?? imp.nombre}`, motivos: imp.mensajes, impacto: imp });
    if (mode === 'REASSIGN' && !imp.destinosReasignacion.some((t) => t.id === dto.targetId)) throw new BadRequestException('Seleccione un destino compatible (misma empresa, mismo tipo y nivel)');
    const date = dto.date && /^\d{4}-\d{2}-\d{2}$/.test(dto.date) ? dto.date : today();
    const reason = (dto.reason ?? '').trim() || ({ DELETE: 'Eliminación', CASCADE: 'Eliminación con subordinados', REASSIGN: 'Reasignación y eliminación', DEACTIVATE: 'Desactivación' }[mode]);
    let result: Record<string, number>;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        await this.context(tx, user, reason, date, mode !== 'DEACTIVATE');
        const obj = await this.load(tx, kind, id);
        const subs = await this.subtree(tx, kind, obj);
        if (mode === 'DEACTIVATE') return this.deactivate(tx, kind, obj, subs, date, user);
        if (mode === 'REASSIGN') return this.reassign(tx, kind, obj, dto.targetId!, user);
        return this.remove(tx, kind, obj, mode === 'CASCADE' ? subs : [], user);
      }, { timeout: 120000, maxWait: 20000 });
    } catch (e) {
      // Conflicto de integridad detectado por la base (p. ej., una dependencia creada entre el análisis y la
      // ejecución): la transacción se revirtió completa; se informa la causa en vez de un error interno.
      const t = translateDbError(e);
      if (!t) throw e;
      throw new ConflictException({ message: `No se pudo completar la operación sobre ${KIND_LABEL[kind]} ${imp.codigo ?? imp.nombre}: ${t.message}`, motivos: [t.message], codigo: t.codigo });
    }
    return { ok: true, operacion: mode, objeto: { tipo: kind, codigo: imp.codigo, nombre: imp.nombre }, ...result };
  }

  /** Traslado de una unidad (con todo su subárbol) bajo otra unidad superior de la misma empresa, o a la raíz. */
  async move(id: string, dto: { parentId: string | null; date?: string | null; reason?: string | null }, user: AuthenticatedUser) {
    const unit = await this.load(this.prisma, 'unit', id);
    await this.assertScope(user, unit.legalEntityId);
    const date = dto.date && /^\d{4}-\d{2}-\d{2}$/.test(dto.date) ? dto.date : today();
    return this.prisma.$transaction(async (tx) => {
      await this.context(tx, user, (dto.reason ?? '').trim() || 'Traslado de unidad', date, false);
      const u = await this.load(tx, 'unit', id);
      const subs = await this.subtree(tx, 'unit', u);
      const subIds = new Set(subs.map((s) => s.id));
      let newLevel = 1;
      if (dto.parentId) {
        if (dto.parentId === u.id || subIds.has(dto.parentId)) throw new BadRequestException('Dependencia circular: la unidad no puede depender de sí misma ni de una subordinada');
        const p = await this.load(tx, 'unit', dto.parentId);
        if (p.legalEntityId !== u.legalEntityId) throw new BadRequestException('La unidad de destino pertenece a otra empresa');
        if (p.status !== 'ACTIVE') throw new BadRequestException('La unidad de destino no está activa');
        newLevel = (p.level ?? 0) + 1;
      }
      if ((u.parentId ?? null) === (dto.parentId ?? null)) throw new BadRequestException('La unidad ya depende de esa unidad superior');
      const delta = newLevel - (u.level ?? 0);
      const deepest = Math.max(u.level ?? 0, ...subs.map((s) => s.level ?? 0));
      if (deepest + delta > APPROVED_LEVELS) throw new BadRequestException(`El traslado dejaría unidades en el nivel ${deepest + delta}; el modelo aprobado llega a ${APPROVED_LEVELS}`);
      if (newLevel < 1) throw new BadRequestException('Nivel resultante inválido');
      await tx.$executeRawUnsafe(`update "Department" set "parentId" = $1, level = $2, "updatedBy" = $3, "updatedAt" = now() where id = $4`, dto.parentId ?? null, newLevel, user.email, u.id);
      // Subordinados de arriba hacia abajo: su unidad superior ya tiene el nivel nuevo.
      for (const s of [...subs].sort((a, b) => (a.level ?? 0) - (b.level ?? 0))) {
        if (delta !== 0) await tx.$executeRawUnsafe(`update "Department" set level = level + $1, "updatedBy" = $2, "updatedAt" = now() where id = $3`, delta, user.email, s.id);
      }
      return { ok: true, unidad: u.code ?? u.name, nuevoNivel: newLevel, unidadesAjustadas: delta !== 0 ? subs.length : 0 };
    }, { timeout: 120000, maxWait: 20000 });
  }

  /** Denominación de nivel: al eliminarla el nivel vuelve a su nombre estándar. */
  async deleteLevelLabel(legalEntityId: string, level: number, user: AuthenticatedUser) {
    await this.assertScope(user, legalEntityId);
    return this.prisma.$transaction(async (tx) => {
      await this.context(tx, user, 'Eliminación de denominación de nivel', today(), false);
      const n = await tx.$executeRawUnsafe(`delete from "OrgLevelLabel" where "legalEntityId" = $1 and level = $2`, legalEntityId, level);
      if (!n) throw new NotFoundException('La denominación de ese nivel no está configurada');
      const units = await tx.department.count({ where: { legalEntityId, level } });
      return { ok: true, nivel: level, unidadesEnElNivel: units, mensaje: units ? `El nivel ${level} conserva sus ${units} unidad(es); vuelve a mostrarse con su nombre estándar.` : `Denominación del nivel ${level} eliminada.` };
    });
  }

  // ── Operaciones internas ─────────────────────────────────────────────────────────────
  private async remove(tx: Tx, kind: OrgKind, obj: Row, subs: Row[], user: AuthenticatedUser) {
    const ids = [obj.id, ...subs.map((s) => s.id)];
    const out: Record<string, number> = {};
    if (kind === 'unit') {
      const pos = await this.positionsOf(tx, ids);
      out.posicionesEliminadas = await this.purgePositions(tx, pos.map((p) => p.id), user);
      out.centrosCostoSinResponsable = await tx.$executeRawUnsafe(`update "CostCenter" set "responsibleUnitId" = null, "updatedBy" = $2, "updatedAt" = now() where "responsibleUnitId" = any($1::text[])`, ids, user.email);
      out.establecimientosDesvinculados = await tx.$executeRawUnsafe(`update "PositionCatalogItem" set attributes = attributes - 'unidadOrganizacionalId' - 'unidadOrganizacionalCodigo', "updatedBy" = $2, "updatedAt" = now() where "catalogType" = 'WORKPLACE' and attributes ->> 'unidadOrganizacionalId' = any($1::text[])`, ids, user.email);
      const levels = [...new Set([obj, ...subs].map((u) => u.level ?? 0))].sort((a, b) => b - a);
      let n = 0;
      for (const lv of levels) {
        const lvIds = [obj, ...subs].filter((u) => (u.level ?? 0) === lv).map((u) => u.id);
        await this.archiveHistory(tx, 'OrgUnitVersion', 'unitId', lvIds, user);
        await tx.$executeRawUnsafe(`delete from "OrgUnitVersion" where "unitId" = any($1::text[])`, lvIds);
        n += await tx.$executeRawUnsafe(`delete from "Department" where id = any($1::text[])`, lvIds);
      }
      out.unidadesEliminadas = n;
    } else if (kind === 'costCenter') {
      out.unidadesSinCentroCosto = await tx.$executeRawUnsafe(`update "Department" set "costCenterId" = null, "updatedBy" = $2, "updatedAt" = now() where "costCenterId" = any($1::text[])`, ids, user.email);
      out.posicionesSinCentroCosto = await tx.$executeRawUnsafe(`update "Position" set "costCenterId" = null, "updatedBy" = $2, "updatedAt" = now() where "costCenterId" = any($1::text[])`, ids, user.email);
      let n = 0;
      for (const cc of [...subs].reverse().concat([obj])) n += await tx.$executeRawUnsafe(`delete from "CostCenter" where id = $1`, cc.id);
      out.centrosCostoEliminados = n;
    } else if (kind === 'workplace') {
      out.posicionesSinEstablecimiento = await tx.$executeRawUnsafe(`update "Position" set "establishmentId" = case when "establishmentId" = $1 then null else "establishmentId" end, "workplaceId" = case when "workplaceId" = $1 then null else "workplaceId" end, "updatedBy" = $2, "updatedAt" = now() where "establishmentId" = $1 or "workplaceId" = $1`, obj.id, user.email);
      out.establecimientosEliminados = await tx.$executeRawUnsafe(`delete from "PositionCatalogItem" where id = $1 and "catalogType" = 'WORKPLACE'`, obj.id);
    } else if (kind === 'cargo') {
      out.cargosEliminados = await tx.$executeRawUnsafe(`delete from "Cargo" where id = $1`, obj.id);
    } else {
      out.posicionesEliminadas = await this.purgePositions(tx, ids, user);
    }
    return out;
  }

  /** Elimina posiciones con su detalle e historial propio (dentro de la transacción con gpr.org_purge). */
  private async purgePositions(tx: Tx, ids: string[], user: AuthenticatedUser) {
    if (!ids.length) return 0;
    await tx.$executeRawUnsafe(`update "Position" set "parentPositionId" = null, "updatedBy" = $2, "updatedAt" = now() where "parentPositionId" = any($1::text[])`, ids, user.email);
    for (const t of ['PositionLaborRegime', 'PositionProfessionalRequirement', 'PositionCostCenterAllocation']) await tx.$executeRawUnsafe(`delete from ${q(t)} where "positionId" = any($1::text[])`, ids);
    await this.archiveHistory(tx, 'PositionVersion', 'positionId', ids, user);
    await tx.$executeRawUnsafe(`delete from "PositionVersion" where "positionId" = any($1::text[])`, ids);
    return tx.$executeRawUnsafe(`delete from "Position" where id = any($1::text[])`, ids);
  }

  private async reassign(tx: Tx, kind: OrgKind, obj: Row, targetId: string, user: AuthenticatedUser) {
    const out: Record<string, number> = {};
    const e = user.email;
    if (kind === 'unit') {
      out.unidadesTrasladadas = await tx.$executeRawUnsafe(`update "Department" set "parentId" = $1, "updatedBy" = $3, "updatedAt" = now() where "parentId" = $2`, targetId, obj.id, e);
      out.posicionesTrasladadas = await tx.$executeRawUnsafe(`update "Position" set "departmentId" = $1, "updatedBy" = $3, "updatedAt" = now() where "departmentId" = $2`, targetId, obj.id, e);
      out.centrosCostoReasignados = await tx.$executeRawUnsafe(`update "CostCenter" set "responsibleUnitId" = $1, "updatedBy" = $3, "updatedAt" = now() where "responsibleUnitId" = $2`, targetId, obj.id, e);
      out.establecimientosRevinculados = await tx.$executeRawUnsafe(`update "PositionCatalogItem" p set attributes = coalesce(p.attributes, '{}'::jsonb) || jsonb_build_object('unidadOrganizacionalId', t.id, 'unidadOrganizacionalCodigo', t.code), "updatedBy" = $3, "updatedAt" = now() from "Department" t where t.id = $1 and p."catalogType" = 'WORKPLACE' and p.attributes ->> 'unidadOrganizacionalId' = $2`, targetId, obj.id, e);
      await this.archiveHistory(tx, 'OrgUnitVersion', 'unitId', [obj.id], user);
      await tx.$executeRawUnsafe(`delete from "OrgUnitVersion" where "unitId" = $1`, obj.id);
      out.unidadesEliminadas = await tx.$executeRawUnsafe(`delete from "Department" where id = $1`, obj.id);
    } else if (kind === 'costCenter') {
      const clash = await tx.$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from "PositionCostCenterAllocation" a where a."costCenterId" = $1 and exists (select 1 from "PositionCostCenterAllocation" b where b."positionId" = a."positionId" and b."costCenterId" = $2)`, obj.id, targetId);
      if (clash[0].n) throw new ConflictException(`${clash[0].n} posición(es) ya distribuyen costos en ambos centros: ajuste su distribución antes de reasignar`);
      out.centrosCostoTrasladados = await tx.$executeRawUnsafe(`update "CostCenter" set "parentId" = $1, "updatedBy" = $3, "updatedAt" = now() where "parentId" = $2`, targetId, obj.id, e);
      out.unidadesReasignadas = await tx.$executeRawUnsafe(`update "Department" set "costCenterId" = $1, "updatedBy" = $3, "updatedAt" = now() where "costCenterId" = $2`, targetId, obj.id, e);
      out.posicionesReasignadas = await tx.$executeRawUnsafe(`update "Position" set "costCenterId" = $1, "updatedBy" = $3, "updatedAt" = now() where "costCenterId" = $2`, targetId, obj.id, e);
      out.distribucionesReasignadas = await tx.$executeRawUnsafe(`update "PositionCostCenterAllocation" set "costCenterId" = $1 where "costCenterId" = $2`, targetId, obj.id);
      out.centrosCostoEliminados = await tx.$executeRawUnsafe(`delete from "CostCenter" where id = $1`, obj.id);
    } else if (kind === 'workplace') {
      out.posicionesReasignadas = await tx.$executeRawUnsafe(`update "Position" set "establishmentId" = case when "establishmentId" = $2 then $1 else "establishmentId" end, "workplaceId" = case when "workplaceId" = $2 then $1 else "workplaceId" end, "updatedBy" = $3, "updatedAt" = now() where "establishmentId" = $2 or "workplaceId" = $2`, targetId, obj.id, e);
      out.establecimientosEliminados = await tx.$executeRawUnsafe(`delete from "PositionCatalogItem" where id = $1 and "catalogType" = 'WORKPLACE'`, obj.id);
    } else if (kind === 'cargo') {
      out.posicionesReasignadas = await tx.$executeRawUnsafe(`update "Position" set "cargoId" = $1, "updatedBy" = $3, "updatedAt" = now() where "cargoId" = $2`, targetId, obj.id, e);
      out.cargosEliminados = await tx.$executeRawUnsafe(`delete from "Cargo" where id = $1`, obj.id);
    } else {
      out.posicionesReasignadas = await tx.$executeRawUnsafe(`update "Position" set "parentPositionId" = $1, "updatedBy" = $3, "updatedAt" = now() where "parentPositionId" = $2`, targetId, obj.id, e);
      out.posicionesEliminadas = await this.purgePositions(tx, [obj.id], user);
    }
    return out;
  }

  private async deactivate(tx: Tx, kind: OrgKind, obj: Row, subs: Row[], date: string, user: AuthenticatedUser) {
    const out: Record<string, number> = {};
    const e = user.email;
    const ids = [obj.id, ...subs.map((s) => s.id)];
    if (kind === 'unit') {
      const pos = await this.positionsOf(tx, ids);
      out.posicionesDesactivadas = pos.length ? await tx.$executeRawUnsafe(`update "Position" set status = 'INACTIVE', "effectiveTo" = $2::date, "updatedBy" = $3, "updatedAt" = now() where id = any($1::text[]) and status = 'ACTIVE'`, pos.map((p) => p.id), date, e) : 0;
      let n = 0;
      for (const u of [...subs].sort((a, b) => (b.level ?? 0) - (a.level ?? 0)).concat([obj])) n += await tx.$executeRawUnsafe(`update "Department" set status = 'INACTIVE', "effectiveTo" = $2::date, "updatedBy" = $3, "updatedAt" = now() where id = $1 and status = 'ACTIVE'`, u.id, date, e);
      out.unidadesDesactivadas = n;
    } else if (kind === 'position') {
      let n = 0;
      for (const p of [...subs].reverse().concat([obj])) n += await tx.$executeRawUnsafe(`update "Position" set status = 'INACTIVE', "effectiveTo" = $2::date, "updatedBy" = $3, "updatedAt" = now() where id = $1 and status = 'ACTIVE'`, p.id, date, e);
      out.posicionesDesactivadas = n;
    } else {
      const t = TABLE[kind];
      out.desactivados = await tx.$executeRawUnsafe(`update ${q(t)} set status = 'INACTIVE', "effectiveTo" = $2::date, "updatedBy" = $3, "updatedAt" = now() where id = any($1::text[]) and status = 'ACTIVE'`, ids, date, e);
    }
    return out;
  }

  // ── Lecturas ─────────────────────────────────────────────────────────────────────────
  private async load(db: Tx | PrismaService, kind: OrgKind, id: string): Promise<Row> {
    const rows = await (db as Tx).$queryRawUnsafe<Row[]>(this.selectSql(kind) + ` where t.id = $1`, id);
    if (!rows.length) throw new NotFoundException(`No existe la ${KIND_LABEL[kind]} indicada`);
    return rows[0];
  }
  private selectSql(kind: OrgKind) {
    switch (kind) {
      case 'unit': return `select t.id, t.code, t.name, t."legalEntityId", t.status::text, t."parentId", t.level from "Department" t`;
      case 'costCenter': return `select t.id, t.code, t.name, t."legalEntityId", t.status::text, t."parentId" from "CostCenter" t`;
      case 'workplace': return `select t.id, t.code, t.name, t."legalEntityId", t.status::text, null as "parentId" from "PositionCatalogItem" t`;
      case 'cargo': return `select t.id, t.code, t.name, null as "legalEntityId", t.status::text, null as "parentId" from "Cargo" t`;
      default: return `select t.id, t.code, t.title as name, t."legalEntityId", t.status::text, t."parentPositionId" as "parentId" from "Position" t`;
    }
  }
  /** Objetos subordinados del mismo tipo (subárbol completo, sin el objeto). */
  private async subtree(db: Tx | PrismaService, kind: OrgKind, obj: Row): Promise<Row[]> {
    const parentCol = { unit: '"parentId"', costCenter: '"parentId"', position: '"parentPositionId"' } as Record<string, string>;
    if (!parentCol[kind]) return [];
    const t = q(TABLE[kind]);
    const rows = await (db as Tx).$queryRawUnsafe<Array<{ id: string }>>(`with recursive s as (select id, 0 d from ${t} where ${parentCol[kind]} = $1 union all select c.id, s.d + 1 from ${t} c join s on c.${parentCol[kind]} = s.id where s.d < 30) select id from s`, obj.id);
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    return (db as Tx).$queryRawUnsafe<Row[]>(this.selectSql(kind) + ` where t.id = any($1::text[]) order by 1`, ids);
  }
  private async positionsOf(db: Tx | PrismaService, unitIds: string[]) {
    if (!unitIds.length) return [];
    return (db as Tx).$queryRawUnsafe<Array<{ id: string; code: string | null; name: string; status: string; departmentId: string }>>(`select id, code, title as name, status::text, "departmentId" from "Position" where "departmentId" = any($1::text[]) order by code`, unitIds);
  }
  private async activeContracts(db: Tx | PrismaService, kind: OrgKind, ids: string[], positionIds: string[]) {
    const col = kind === 'position' ? '"positionId"' : null;
    const sets: Array<[string, string[]]> = [];
    if (kind === 'unit' && positionIds.length) sets.push(['"positionId"', positionIds]);
    if (col) sets.push([col, ids]);
    let n = 0;
    for (const [c, v] of sets) {
      const r = await (db as Tx).$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from "Contract" where ${c} = any($1::text[]) and "isActive" = true and ("endDate" is null or "endDate" >= current_date)`, v);
      n += r[0].n;
    }
    return n;
  }
  /** Referencias protegidas: toda llave foránea no gestionada + referencias por texto conocidas. */
  private async protectedRefs(db: Tx | PrismaService, kind: OrgKind, ids: string[]): Promise<Ref[]> {
    const out: Ref[] = [];
    if (!ids.length) return out;
    const managed = new Set(MANAGED[kind]);
    const fks = await this.fks(db, TABLE[kind]);
    const seen = new Set<string>();
    for (const { src, col } of fks) {
      const key = `${src}.${col}`; seen.add(key);
      if (managed.has(key)) continue;
      const r = await (db as Tx).$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from ${q(src)} where ${q(col)} = any($1::text[])`, ids);
      if (r[0].n) out.push({ tabla: src, columna: col, etiqueta: LABEL[src] ?? src, cantidad: r[0].n });
    }
    for (const key of TEXT_REFS[kind]) {
      if (seen.has(key)) continue;
      const [src, col] = key.split('.');
      if (!(await this.hasColumn(db, src, col))) continue;
      const r = await (db as Tx).$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from ${q(src)} where ${q(col)} = any($1::text[])`, ids);
      if (r[0].n) out.push({ tabla: src, columna: col, etiqueta: LABEL[src] ?? src, cantidad: r[0].n });
    }
    if (kind === 'unit' || kind === 'costCenter' || kind === 'position') {
      const like = ids.map((i) => `%${i}%`);
      const r = await (db as Tx).$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from "OrgReorganization" where status <> 'DESCARTADA' and (changes::text like any($1::text[]) or coalesce(result::text, '') like any($1::text[]))`, like);
      if (r[0].n) out.push({ tabla: 'OrgReorganization', columna: 'changes', etiqueta: LABEL.OrgReorganization, cantidad: r[0].n });
    }
    return out;
  }
  private async structuralRefs(db: Tx | PrismaService, kind: OrgKind, obj: Row, setIds: string[]) {
    const defs: Record<OrgKind, Array<[string, string, string]>> = {
      unit: [['CostCenter.responsibleUnitId', `select count(*)::int n from "CostCenter" where "responsibleUnitId" = any($1::text[])`, 'centros de costo con esta unidad como responsable (quedarán sin responsable o pasarán al destino)'],
        ['PositionCatalogItem.attributes', `select count(*)::int n from "PositionCatalogItem" where "catalogType" = 'WORKPLACE' and attributes ->> 'unidadOrganizacionalId' = any($1::text[])`, 'establecimientos vinculados a la unidad (se desvinculan o pasan al destino; el establecimiento se conserva)']],
      costCenter: [
        ['Department.costCenterId', `select count(*)::int n from "Department" where "costCenterId" = any($1::text[])`, 'unidades asignadas al centro de costo (quedarán sin centro o pasarán al destino)'],
        ['Position.costCenterId', `select count(*)::int n from "Position" where "costCenterId" = any($1::text[])`, 'posiciones asignadas al centro de costo (quedarán sin centro o pasarán al destino)'],
        ['PositionCostCenterAllocation.costCenterId', `select count(*)::int n from "PositionCostCenterAllocation" where "costCenterId" = any($1::text[])`, 'distribuciones de costo de posiciones (requieren reasignación)'],
      ],
      workplace: [['Position.establishmentId', `select count(*)::int n from "Position" where "establishmentId" = any($1::text[]) or "workplaceId" = any($1::text[])`, 'posiciones en este establecimiento (quedarán sin establecimiento o pasarán al destino)']],
      cargo: [['Position.cargoId', `select count(*)::int n from "Position" where "cargoId" = any($1::text[])`, 'posiciones con este cargo (requieren reasignación a otro cargo)']],
      position: [['Position.parentPositionId', `select count(*)::int n from "Position" where "parentPositionId" = any($1::text[]) and not (id = any($1::text[]))`, 'posiciones que reportan a esta (quedarán sin posición superior o pasarán al destino)']],
    };
    const out: Array<{ clave: string; etiqueta: string; cantidad: number }> = [];
    for (const [clave, sql, etiqueta] of defs[kind]) {
      const r = await (db as Tx).$queryRawUnsafe<Array<{ n: number }>>(sql, setIds);
      out.push({ clave, etiqueta, cantidad: r[0].n });
    }
    void obj;
    return out;
  }
  private async reassignTargets(db: Tx | PrismaService, kind: OrgKind, obj: Row, exclude: string[]) {
    const ex = exclude;
    let sql: string; let params: unknown[];
    switch (kind) {
      case 'unit': sql = `select id, code as codigo, name as nombre from "Department" where "legalEntityId" is not distinct from $1 and level = $2 and status = 'ACTIVE' and not (id = any($3::text[])) order by code`; params = [obj.legalEntityId, obj.level, ex]; break;
      case 'costCenter': sql = `select id, code as codigo, name as nombre from "CostCenter" where "legalEntityId" is not distinct from $1 and status = 'ACTIVE' and not (id = any($2::text[])) order by code`; params = [obj.legalEntityId, ex]; break;
      case 'workplace': sql = `select id, code as codigo, name as nombre from "PositionCatalogItem" where "catalogType" = 'WORKPLACE' and "legalEntityId" is not distinct from $1 and status = 'ACTIVE' and not (id = any($2::text[])) order by code`; params = [obj.legalEntityId, ex]; break;
      case 'cargo': sql = `select id, code as codigo, name as nombre from "Cargo" where status = 'ACTIVE' and not (id = any($1::text[])) order by code`; params = [ex]; break;
      default: sql = `select id, code as codigo, title as nombre from "Position" where "legalEntityId" is not distinct from $1 and status = 'ACTIVE' and not (id = any($2::text[])) order by code`; params = [obj.legalEntityId, ex];
    }
    return (db as Tx).$queryRawUnsafe<Array<{ id: string; codigo: string | null; nombre: string }>>(sql, ...params);
  }
  private async moveTargets(db: Tx | PrismaService, u: Row, setIds: string[], subs: Row[]) {
    const depthBelow = Math.max(0, ...subs.map((s) => (s.level ?? 0) - (u.level ?? 0)));
    const rows = await (db as Tx).$queryRawUnsafe<Array<{ id: string; codigo: string | null; nombre: string; nivel: number }>>(
      `select id, code as codigo, name as nombre, level as nivel from "Department" where "legalEntityId" is not distinct from $1 and status = 'ACTIVE' and not (id = any($2::text[])) and level + 1 + $3 <= $4 and id is distinct from $5 order by level, code`,
      u.legalEntityId, setIds, depthBelow, APPROVED_LEVELS, u.parentId ?? null);
    const root = u.parentId && 1 + depthBelow <= APPROVED_LEVELS ? [{ id: null, codigo: null, nombre: '(Raíz: unidad de nivel 1)', nivel: 0 }] : [];
    return [...root, ...rows];
  }
  /**
   * Copia íntegra, en la bitácora de datos maestros (ELIMINACION), del historial de versiones propio que se purga junto
   * con su unidad o posición: la trazabilidad de la creación y ediciones se conserva aunque el objeto deje de existir.
   */
  private async archiveHistory(tx: Tx, table: 'OrgUnitVersion' | 'PositionVersion', col: 'unitId' | 'positionId', ids: string[], user: AuthenticatedUser) {
    if (!ids.length) return 0;
    return tx.$executeRawUnsafe(
      `insert into "MasterDataHistory" (id, entity, "entityId", action, changes, "performedBy")
       select 'mdh_' || md5(random()::text || clock_timestamp()::text || v.${q(col)}), $2, v.${q(col)}, 'ELIMINACION',
              jsonb_build_object('historialPurgado', jsonb_agg(to_jsonb(v) order by v.version)), $3
         from ${q(table)} v where v.${q(col)} = any($1::text[]) group by v.${q(col)}`, ids, table, user.email);
  }
  /** Cantidad de versiones propias (de la unidad/posición y lo que se eliminaría con ella). */
  private async ownHistory(db: Tx | PrismaService, kind: OrgKind, ids: string[], positionIds: string[]) {
    let n = 0;
    if (kind === 'unit') n += (await (db as Tx).$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from "OrgUnitVersion" where "unitId" = any($1::text[])`, ids))[0].n;
    const pos = kind === 'position' ? ids : positionIds;
    if (pos.length) n += (await (db as Tx).$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from "PositionVersion" where "positionId" = any($1::text[])`, pos))[0].n;
    return n;
  }
  /** ¿Está instalada la regla de purga controlada del historial (migración 20261219090000)? */
  private purgeOkCache = false;
  private async purgeReady(db: Tx | PrismaService) {
    if (this.purgeOkCache) return true;
    const r = await (db as Tx).$queryRawUnsafe<Array<{ ok: boolean }>>(
      `select coalesce(bool_and(p.prosrc like '%gpr.org_purge%'), false) and count(*) = 2 as ok from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('org_unit_version_guard', 'position_version_guard')`);
    this.purgeOkCache = !!r[0]?.ok;
    return this.purgeOkCache;
  }
  private async fks(db: Tx | PrismaService, table: string) {
    const hit = this.fkCache.get(table); if (hit) return hit;
    const rows = await (db as Tx).$queryRawUnsafe<Array<{ src: string; col: string }>>(
      `select cl.relname as src, a.attname as col from pg_constraint c join pg_class cl on cl.oid = c.conrelid join pg_class ct on ct.oid = c.confrelid join pg_namespace n on n.oid = ct.relnamespace join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1] where c.contype = 'f' and n.nspname = 'public' and ct.relname = $1 order by 1, 2`, table);
    this.fkCache.set(table, rows); return rows;
  }
  private async hasColumn(db: Tx | PrismaService, table: string, col: string) {
    const k = `${table}.${col}`; if (this.colCache.has(k)) return this.colCache.get(k)!;
    const r = await (db as Tx).$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = $2`, table, col);
    this.colCache.set(k, r[0].n > 0); return r[0].n > 0;
  }
  private context(tx: Tx, user: AuthenticatedUser, reason: string, date: string, purge: boolean) {
    return tx.$executeRawUnsafe(`select set_config('gpr.org_reason', $1, true), set_config('gpr.org_user', $2, true), set_config('gpr.org_effective', $3, true), set_config('gpr.org_purge', $4, true)`, reason, user.email, date, purge ? 'on' : 'off');
  }
  private kindOk(kind: string): asserts kind is OrgKind {
    if (!(kind in TABLE)) throw new BadRequestException('Tipo de objeto no reconocido');
  }
  /** Mismo criterio de alcance por empleador que Estructura/Posiciones. */
  private async assertScope(user: AuthenticatedUser, legalEntityId: string | null) {
    // MNT-01: alcance OBLIGATORIO (sin empresas asignadas = ninguna); los objetos comunes (sin empresa) son compartidos.
    if (!legalEntityId) return;
    const s = await masterScope(this.prisma, user);
    if (s !== null && !s.includes(legalEntityId)) throw new ForbiddenException('No tiene acceso a la estructura de esta empresa');
  }
}
