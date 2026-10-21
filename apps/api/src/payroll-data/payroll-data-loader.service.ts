import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PayrollDataSourcesService } from './payroll-data-sources.service.js';
import { consistencyConflicts } from './consistency.js';
import {
  dayOf,
  planReconcile,
  type DataValue,
  type ExistingRecord,
  type ItemRules,
  type PlannedSegment,
  type ReconcilePlan,
} from './timeline.js';

type Db = Prisma.TransactionClient;

export type DataAggregateType = 'EMPLOYEE' | 'LEGAL_ENTITY';

/**
 * Bloqueo por agregado (colaborador o empleador) compartido por el registro de
 * eventos de integración y por su procesamiento: serializa ambos para un mismo
 * colaborador y evita que una integración vea un cambio a medio confirmar.
 */
export async function lockAggregate(db: Db, type: DataAggregateType, id: string) {
  const key = `payroll_data:${type === 'EMPLOYEE' ? 'employee' : 'legal-entity'}:${id}`;
  await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))::text`;
}

export interface AggregatePlan {
  plan: ReconcilePlan;
  existing: ExistingRecord[];
  planned: PlannedSegment[];
}

export interface PlanPreview {
  dryRun: true;
  employees: number;
  legalEntities: number;
  kept: number;
  inserted: number;
  superseded: number;
  conflicts: Array<{ scope: string; itemCode: string; subject: string; message: string }>;
  errors: Array<{ scope: string; message: string }>;
}

const dateOf = (day: string) => new Date(`${day}T00:00:00.000Z`);

function columnsOf(v: DataValue) {
  return {
    numericValue: v.kind === 'numeric' ? new Prisma.Decimal(v.value) : null,
    textValue: v.kind === 'text' ? v.value : null,
    dateValue: v.kind === 'date' ? dateOf(v.value) : null,
    boolValue: v.kind === 'bool' ? v.value : null,
    refId: v.kind === 'ref' ? v.value : null,
  };
}

export function valueOfRecord(r: { numericValue: Prisma.Decimal | null; textValue: string | null; dateValue: Date | null; boolValue: boolean | null; refId: string | null }): DataValue {
  if (r.numericValue !== null) return { kind: 'numeric', value: r.numericValue.toString() };
  if (r.textValue !== null) return { kind: 'text', value: r.textValue };
  if (r.dateValue !== null) return { kind: 'date', value: dayOf(r.dateValue) };
  if (r.boolValue !== null) return { kind: 'bool', value: r.boolValue };
  return { kind: 'ref', value: r.refId ?? '' };
}

/**
 * Conciliación de las Clases de Datos con Gestión de Personas (B4), usada por el
 * procesador de integración (B5) como ÚNICO mecanismo de escritura: planifica lo
 * construido desde el origen contra lo vigente y aplica el plan cuando las puertas
 * lo permiten. Nunca modifica ni elimina las estructuras de origen. Los registros
 * MANUAL no se tocan.
 */
@Injectable()
export class PayrollDataLoaderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sources: PayrollDataSourcesService,
  ) {}

  private async rules(db: Db) {
    const items = await db.payrollDataItem.findMany();
    const rules: Record<string, ItemRules> = {};
    const ids: Record<string, string> = {};
    for (const i of items) {
      ids[i.code] = i.id;
      rules[i.code] = {
        code: i.code, valueType: i.valueType, storage: i.storage, isActive: i.isActive,
        minValue: i.minValue?.toString() ?? null, maxValue: i.maxValue?.toString() ?? null,
        maxLength: i.maxLength, allowedValues: i.allowedValues,
      };
    }
    return {
      rules, ids, codeOf: Object.fromEntries(items.map((i) => [i.id, i.code])) as Record<string, string>,
      referenceOf: Object.fromEntries(items.map((i) => [i.code, i.valueType === 'REFERENCE' ? i.referenceEntity : null])) as Record<string, string | null>,
    };
  }

  private async existing(db: Db, where: Prisma.PayrollDataRecordWhereInput, codeOf: Record<string, string>): Promise<ExistingRecord[]> {
    const rows = await db.payrollDataRecord.findMany({ where: { ...where, supersededAt: null, origin: { not: 'MANUAL' } } });
    return rows.map((r) => ({
      id: r.id, itemCode: codeOf[r.dataItemId], employeeId: r.employeeId, contractId: r.contractId, legalEntityId: r.legalEntityId,
      instanceKey: r.instanceKey, validFrom: dayOf(r.validFrom), validTo: r.validTo ? dayOf(r.validTo) : null, value: valueOfRecord(r),
      sourceKey: r.sourceKey, sourceEventId: r.sourceEventId,
    }));
  }

  /** Plan de conciliación de un agregado (sin escribir), dentro de la transacción dada. */
  async planAggregate(db: Db, type: DataAggregateType, id: string): Promise<AggregatePlan> {
    const { rules, codeOf, referenceOf } = await this.rules(db);
    let planned: PlannedSegment[];
    let existing: ExistingRecord[];
    if (type === 'EMPLOYEE') {
      const contracts = await db.contract.findMany({ where: { employeeId: id }, select: { id: true } });
      const ctr = await this.sources.contractSegments(contracts.map((c) => c.id), db);
      planned = [...[...ctr.values()].flat(), ...(await this.sources.employeeSegments(id, db))];
      existing = await this.existing(db, { employeeId: id }, codeOf);
    } else {
      planned = await this.sources.legalEntitySegments(id, db);
      existing = await this.existing(db, { legalEntityId: id }, codeOf);
    }
    // Test de consistencia (identidad, referencias, coherencia contractual) antes de integrar.
    const extra = await consistencyConflicts(db, planned, referenceOf);
    return { plan: planReconcile(planned, existing, rules, extra), existing, planned };
  }

  /** Aplica un plan: supera lo reemplazado y registra lo nuevo. Devuelve los ids de destino. */
  async applyPlan(db: Db, plan: ReconcilePlan, loadBatch: string, user: string | null) {
    const { ids } = await this.rules(db);
    for (const s of plan.supersede) {
      await db.payrollDataRecord.update({ where: { id: s.id }, data: { supersededAt: new Date(), supersedeReason: s.reason } });
    }
    const inserted = plan.insert.length
      ? await db.payrollDataRecord.createManyAndReturn({
        select: { id: true },
        data: plan.insert.map((p) => ({
          dataItemId: ids[p.itemCode], employeeId: p.employeeId, contractId: p.contractId, legalEntityId: p.legalEntityId,
          instanceKey: p.instanceKey ?? null,
          validFrom: dateOf(p.validFrom), validTo: p.validTo ? dateOf(p.validTo) : null, ...columnsOf(p.value),
          origin: p.origin, sourceTable: p.sourceTable, sourceId: p.sourceId, sourceEventType: p.sourceEventType, sourceEventId: p.sourceEventId,
          sourceKey: p.sourceKey, loadBatch, recordedBy: user, replacesId: p.replacesId,
        })),
      })
      : [];
    return { inserted: inserted.map((r) => r.id), superseded: plan.supersede.map((s) => s.id) };
  }

  /**
   * Simulación de la conciliación (herramienta administrativa): informa qué cambiaría
   * sin escribir. La recarga real se encola como eventos de integración RECONCILE.
   */
  async preview(opts: { employeeId?: string }): Promise<PlanPreview> {
    const summary: PlanPreview = { dryRun: true, employees: 0, legalEntities: 0, kept: 0, inserted: 0, superseded: 0, conflicts: [], errors: [] };
    const targets = await this.targets(opts.employeeId);
    for (const t of targets) {
      const scope = `${t.type === 'EMPLOYEE' ? 'employee' : 'legal-entity'}:${t.id}`;
      if (t.type === 'EMPLOYEE') summary.employees++; else summary.legalEntities++;
      try {
        const { plan } = await this.planAggregate(this.prisma, t.type, t.id);
        summary.kept += plan.keep.length;
        summary.inserted += plan.insert.length;
        summary.superseded += plan.supersede.length;
        summary.conflicts.push(...plan.conflicts.map((c) => ({ scope, ...c })));
      } catch (err) {
        summary.errors.push({ scope, message: (err as Error).message });
      }
    }
    return summary;
  }

  /** Agregados alcanzados por una carga: un colaborador (y sus empleadores) o todos. */
  async targets(employeeId?: string): Promise<Array<{ type: DataAggregateType; id: string }>> {
    const employees = await this.prisma.employee.findMany({ where: employeeId ? { id: employeeId } : {}, select: { id: true }, orderBy: { id: 'asc' } });
    const legalEntityIds = employeeId
      ? [...new Set((await this.prisma.contract.findMany({ where: { employeeId }, select: { legalEntityId: true } })).map((c) => c.legalEntityId))]
      : (await this.prisma.legalEntity.findMany({ select: { id: true }, orderBy: { id: 'asc' } })).map((l) => l.id);
    return [
      ...employees.map((e) => ({ type: 'EMPLOYEE' as const, id: e.id })),
      ...legalEntityIds.map((id) => ({ type: 'LEGAL_ENTITY' as const, id })),
    ];
  }

  /**
   * Antecedentes derivados de un sujeto que se elimina (sin liquidaciones), en la
   * misma transacción que lo elimina. Fuera de este caso la base prohíbe eliminar.
   */
  async purgeDerived(db: Db, subject: { contractId?: string; employeeId?: string; legalEntityId?: string }) {
    const key = subject.contractId ?? subject.employeeId ?? subject.legalEntityId;
    if (!key) return;
    await db.$queryRaw`SELECT set_config('gpr.payroll_data_purge', ${key}, true)`;
    await db.payrollDataRecord.deleteMany({ where: subject });
    await db.$queryRaw`SELECT set_config('gpr.payroll_data_purge', '', true)`;
  }
}
