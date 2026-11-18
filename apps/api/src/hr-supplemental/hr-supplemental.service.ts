import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { assertPersonVisible } from '../common/security/person-visibility.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { CreateHrSupplementalRecordDto } from './dto/create-hr-supplemental-record.dto.js';

/** Clases cuyos antecedentes se registran como complementarios en Gestión de Personas. */
/** (BIE se alimenta del Control de Bienios: fuente única.) */
export const SUPPLEMENTAL_CLASSES = ['DTE', 'DEM', 'ASI', 'AFA', 'CAP', 'IND'];

/**
 * PERM-HRS: elementos que tienen su propio módulo de origen con aprobación y NO se registran aquí.
 * AFA.PAGO_* es la asignación familiar OFICIAL APROBADA del módulo Asignación Familiar: registrarla
 * por esta ruta eludiría su circuito de aprobación y duplicaría la fuente.
 */
export const OWNED_ELSEWHERE = [{ prefix: 'AFA.PAGO_', module: 'Asignación Familiar (pagos aprobados)' }];
export const ownedElsewhere = (code: string) => OWNED_ELSEWHERE.find((o) => code.startsWith(o.prefix)) ?? null;
/** Datos de cargas familiares (Ley 21.719): exigen el permiso granular de Grupo Familiar, como su módulo. */
export const FAMILY_CLASS = 'AFA';
export const FAMILY_VIEW = ['people.family.view', 'people.family.manage'];
export const FAMILY_MANAGE = 'people.family.manage';
type Actor = Pick<AuthenticatedUser, 'role' | 'permissions' | 'email'> | null | undefined;
const canFamily = (u: Actor, manage: boolean) => (manage ? [FAMILY_MANAGE] : FAMILY_VIEW).some((p) => hasEffectivePermission(u as never, p));

const include = {
  dataItem: { select: { code: true, name: true, valueType: true, scope: true, multiInstance: true, dataClass: { select: { code: true, name: true } } } },
  employee: { select: { firstName: true, lastName: true } },
  contract: { select: { contractNumber: true } },
  legalEntity: { select: { name: true } },
  costCenter: { select: { code: true, name: true } },
};

/**
 * CD-001: antecedentes complementarios de Gestión de Personas. Se registran y anulan
 * (nunca se editan ni eliminan: una corrección es una anulación y un registro nuevo), y
 * cada cambio genera su evento de integración en la misma transacción. Nómina los recibe
 * solo integrados en Clases de Datos, tras el test de consistencia.
 */
@Injectable()
export class HrSupplementalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: IntegrationOutboxService,
    private readonly scope: EmployerScopeService,
  ) {}

  /**
   * PERM-HRS: segregación por empleador del sujeto del antecedente (colaborador, contrato o empleador),
   * con el mismo criterio que la Ficha. 403 si está fuera del alcance.
   */
  private async assertSubject(s: { employeeId: string | null; contractId: string | null; legalEntityId: string | null }) {
    if (s.contractId) {
      const c = await this.prisma.contract.findUnique({ where: { id: s.contractId }, select: { legalEntityId: true } });
      if (c) await this.scope.assert([c.legalEntityId]);
    }
    if (s.employeeId) await assertPersonVisible(this.prisma, this.scope, s.employeeId);
    else if (s.legalEntityId) await this.scope.assert([s.legalEntityId]);
  }

  /** Antecedente existente, dentro del alcance y con el permiso que exija su clase. */
  private async owned(id: string, user: Actor) {
    const current = await this.prisma.hrSupplementalRecord.findUnique({ where: { id }, include });
    if (!current) throw new NotFoundException('Antecedente no encontrado');
    await this.assertSubject(current);
    if (current.dataItem.dataClass.code === FAMILY_CLASS && !canFamily(user, true)) throw new ForbiddenException('Los antecedentes de cargas familiares exigen el permiso «Mantener grupo familiar»');
    if (ownedElsewhere(current.dataItem.code)) throw new BadRequestException(`${current.dataItem.name} se administra en su módulo de origen (${ownedElsewhere(current.dataItem.code)!.module})`);
    return current;
  }

  /** Elementos que se registran aquí (catálogo de Clases de Datos). */
  items() {
    return this.prisma.payrollDataItem.findMany({
      where: { isActive: true, dataClass: { code: { in: SUPPLEMENTAL_CLASSES } }, NOT: OWNED_ELSEWHERE.map((o) => ({ code: { startsWith: o.prefix } })) },
      select: { code: true, name: true, description: true, valueType: true, scope: true, multiInstance: true, allowedValues: true, minValue: true, dataClass: { select: { code: true, name: true } } },
      orderBy: { code: 'asc' },
    });
  }

  async findAll(q: { employeeId?: string; legalEntityId?: string; itemCode?: string }, user?: Actor) {
    if (!q.employeeId && !q.legalEntityId) throw new BadRequestException('Indique colaborador o empleador');
    // PERM-HRS: alcance por empleador; los contratos de otras empresas y las cargas familiares sin permiso no se entregan.
    if (q.employeeId) await assertPersonVisible(this.prisma, this.scope, q.employeeId);
    else await this.scope.assert([q.legalEntityId!]);
    const allowed = await this.scope.current();
    const family = canFamily(user, false);
    return this.prisma.hrSupplementalRecord.findMany({
      where: {
        ...(q.employeeId ? { employeeId: q.employeeId } : { legalEntityId: q.legalEntityId, employeeId: null }),
        ...(q.itemCode ? { dataItem: { code: q.itemCode } } : {}),
        ...(allowed ? { OR: [{ contractId: null }, { contract: { legalEntityId: { in: allowed } } }] } : {}),
        ...(family ? {} : { NOT: { dataItem: { dataClass: { code: FAMILY_CLASS } } } }),
      },
      include,
      orderBy: [{ dataItem: { code: 'asc' } }, { validFrom: 'desc' }],
    });
  }

  private emit(tx: Prisma.TransactionClient, r: { id: string; employeeId: string | null; legalEntityId: string | null; validFrom: Date; validTo: Date | null; updatedAt: Date }, operation: 'CREATE' | 'CANCEL' | 'UPDATE') {
    const collective = !r.employeeId;
    return this.outbox.record(tx, {
      aggregateType: collective ? 'LEGAL_ENTITY' : 'EMPLOYEE', aggregateId: (collective ? r.legalEntityId : r.employeeId)!,
      sourceType: 'SUPPLEMENTAL', sourceTable: 'HrSupplementalRecord', sourceId: r.id, operation,
      effectiveFrom: r.validFrom, effectiveTo: r.validTo, version: r.updatedAt,
    });
  }

  async create(dto: CreateHrSupplementalRecordDto, actor: Actor) {
    const user = actor?.email ?? null;
    const item = await this.prisma.payrollDataItem.findUnique({ where: { code: dto.itemCode }, include: { dataClass: true } });
    if (!item || !item.isActive) throw new BadRequestException(`Elemento ${dto.itemCode} inexistente o inactivo`);
    const owner = ownedElsewhere(item.code);
    if (owner) throw new BadRequestException(`${item.name} no se registra como antecedente complementario: se origina en ${owner.module} y sigue su aprobación`);
    if (item.dataClass.code === FAMILY_CLASS && !canFamily(actor, true)) throw new ForbiddenException('Los antecedentes de cargas familiares exigen el permiso «Mantener grupo familiar»');
    if (!SUPPLEMENTAL_CLASSES.includes(item.dataClass.code)) {
      throw new BadRequestException(`${item.name} (${item.dataClass.name}) no se registra como antecedente complementario: proviene de su propio módulo de Gestión de Personas`);
    }
    if (dto.validTo && dto.validTo < dto.validFrom) throw new BadRequestException('La fecha «Hasta» no puede ser anterior a «Desde»');

    // Sujeto según el alcance del elemento.
    let employeeId: string | null = null, contractId: string | null = null, legalEntityId: string | null = null, costCenterId: string | null = null;
    if (item.scope === 'CONTRACT') {
      if (!dto.contractId) throw new BadRequestException(`${item.name} es un antecedente del contrato: indique el contrato`);
      const c = await this.prisma.contract.findUnique({ where: { id: dto.contractId }, select: { employeeId: true } });
      if (!c) throw new BadRequestException('Contrato inexistente');
      if (dto.employeeId && dto.employeeId !== c.employeeId) throw new BadRequestException('El contrato no pertenece al colaborador indicado');
      employeeId = c.employeeId; contractId = dto.contractId;
    } else if (item.scope === 'EMPLOYEE') {
      if (!dto.employeeId) throw new BadRequestException(`${item.name} es un antecedente del colaborador: indíquelo`);
      employeeId = dto.employeeId;
    } else {
      if (!dto.legalEntityId) throw new BadRequestException(`${item.name} es un antecedente colectivo: indique el empleador`);
      legalEntityId = dto.legalEntityId;
      if (item.multiInstance) {
        if (!dto.costCenterId) throw new BadRequestException(`${item.name} se registra por centro de costo o establecimiento: indíquelo`);
        const cc = await this.prisma.costCenter.findUnique({ where: { id: dto.costCenterId }, select: { id: true } });
        if (!cc) throw new BadRequestException('Centro de costo inexistente');
        costCenterId = dto.costCenterId;
      }
    }
    await this.assertSubject({ employeeId, contractId, legalEntityId });
    const instanceKey = item.multiInstance ? (costCenterId ?? dto.instanceKey?.trim() ?? null) : null;
    if (item.multiInstance && !instanceKey) throw new BadRequestException(`${item.name} admite varias instancias: indique su identificación (crédito, convenio o curso)`);

    // Valor según el tipo del elemento.
    const t = item.valueType;
    const value: Prisma.HrSupplementalRecordUncheckedCreateInput = { dataItemId: item.id, validFrom: dto.validFrom, validTo: dto.validTo ?? null, employeeId, contractId, legalEntityId, costCenterId, instanceKey };
    if (t === 'DECIMAL' || t === 'INTEGER') {
      if (dto.numericValue === undefined || dto.numericValue === null) throw new BadRequestException(`${item.name} requiere un valor numérico`);
      if (t === 'INTEGER' && !Number.isInteger(dto.numericValue)) throw new BadRequestException(`${item.name} requiere un número entero`);
      if (item.minValue !== null && dto.numericValue < item.minValue.toNumber()) throw new BadRequestException(`${item.name}: el valor mínimo es ${item.minValue.toString()}`);
      value.numericValue = new Prisma.Decimal(dto.numericValue);
    } else if (t === 'TEXT') {
      if (!dto.textValue?.trim()) throw new BadRequestException(`${item.name} requiere un texto`);
      if (item.allowedValues.length && !item.allowedValues.includes(dto.textValue.trim())) throw new BadRequestException(`${item.name}: valores permitidos ${item.allowedValues.join(', ')}`);
      value.textValue = dto.textValue.trim();
    } else if (t === 'BOOLEAN') {
      if (dto.boolValue === undefined) throw new BadRequestException(`${item.name} requiere Sí o No`);
      value.boolValue = dto.boolValue;
    } else if (t === 'DATE') {
      if (!dto.dateValue) throw new BadRequestException(`${item.name} requiere una fecha`);
      value.dateValue = dto.dateValue;
    }
    // MOV-01: no se aceptan dos tramos activos del mismo elemento y sujeto que se traslapen.
    // Un cambio de valor es un término del tramo vigente (Fecha Efectiva − 1) y un tramo nuevo.
    const overlapping = await this.prisma.hrSupplementalRecord.findFirst({
      where: {
        dataItemId: item.id, status: 'ACTIVE', employeeId, contractId, legalEntityId, instanceKey,
        ...(dto.validTo ? { validFrom: { lte: dto.validTo } } : {}),
        OR: [{ validTo: null }, { validTo: { gte: dto.validFrom } }],
      },
    });
    if (overlapping) {
      const d = (x: Date | null) => (x ? x.toISOString().slice(0, 10) : 'sin término');
      throw new ConflictException(`${item.name}: ya existe un tramo activo (${d(overlapping.validFrom)} a ${d(overlapping.validTo)}) que se superpone. Para cambiar el valor, termine primero ese tramo con la Fecha Efectiva que corresponda`);
    }
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.hrSupplementalRecord.create({ data: { ...value, document: dto.document, notes: dto.notes, createdBy: user }, include });
      await recordMaintainerAudit(tx, {
        entity: 'HrSupplementalRecord', entityId: created.id, action: 'ALTA', employeeId: created.employeeId, reason: dto.notes ?? null, performedBy: user ?? 'sistema',
        after: { itemCode: item.code, validFrom: created.validFrom, validTo: created.validTo, contractId, legalEntityId, instanceKey, document: dto.document ?? null },
      });
      await this.emit(tx, created, 'CREATE');
      return created;
    });
  }

  /**
   * MOV-01: término con Fecha Efectiva (baja funcional, no anulación). El tramo se conserva y
   * deja de regir desde el día siguiente a `validTo`: lo ya aplicable se mantiene en la
   * historia (p. ej. un descuento vigente hasta noviembre que termina desde diciembre).
   * Solo acorta la vigencia; ampliarla o reabrirla exige un tramo nuevo.
   */
  async terminate(id: string, validTo: Date, reason: string, actor: Actor) {
    const user = actor?.email ?? null;
    const current = await this.owned(id, actor);
    if (current.status !== 'ACTIVE') throw new BadRequestException('Solo se termina un antecedente activo');
    if (validTo < current.validFrom) throw new BadRequestException('El último día de vigencia no puede ser anterior al inicio del tramo');
    if (current.validTo && validTo >= current.validTo) throw new BadRequestException('El término solo puede acortar la vigencia vigente; para extenderla registre un tramo nuevo');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.hrSupplementalRecord.update({ where: { id }, data: { validTo }, include });
      await recordMaintainerAudit(tx, {
        entity: 'HrSupplementalRecord', entityId: id, action: 'TERMINO', employeeId: current.employeeId, reason, performedBy: user ?? 'sistema',
        before: { validTo: current.validTo }, after: { validTo },
      });
      await this.emit(tx, updated, 'UPDATE');
      return updated;
    });
  }

  /** Anulación (conserva el registro): la integración retira el antecedente de las Clases de Datos. */
  async cancel(id: string, reason: string, actor: Actor) {
    const user = actor?.email ?? null;
    const current = await this.owned(id, actor);
    if (current.status === 'CANCELLED') throw new BadRequestException('El antecedente ya está anulado');
    return this.prisma.$transaction(async (tx) => {
      const cancelled = await tx.hrSupplementalRecord.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledBy: user, cancelReason: reason }, include });
      await recordMaintainerAudit(tx, {
        entity: 'HrSupplementalRecord', entityId: id, action: 'ANULACION', employeeId: current.employeeId, reason, performedBy: user ?? 'sistema',
        before: { status: current.status }, after: { status: 'CANCELLED' },
      });
      await this.emit(tx, cancelled, 'CANCEL');
      return cancelled;
    });
  }
}
