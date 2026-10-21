import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PayrollDataSourcesService } from './payroll-data-sources.service.js';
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

export interface LoadSummary {
  loadBatch: string;
  dryRun: boolean;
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
 * Carga inicial y sincronización de las Clases de Datos desde Gestión de Personas.
 * Idempotente: concilia lo construido con lo vigente (sin cambios no escribe; con
 * cambios supera el registro anterior y registra el nuevo). Nunca modifica ni
 * elimina las estructuras de origen. Los registros MANUAL no se tocan.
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
    return { rules, ids, codeOf: Object.fromEntries(items.map((i) => [i.id, i.code])) as Record<string, string> };
  }

  private async lock(db: Db, key: string) {
    await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`payroll_data:${key}`}))::text`;
  }

  private async existing(db: Db, where: Prisma.PayrollDataRecordWhereInput, codeOf: Record<string, string>): Promise<ExistingRecord[]> {
    const rows = await db.payrollDataRecord.findMany({ where: { ...where, supersededAt: null, origin: { not: 'MANUAL' } } });
    return rows.map((r) => ({
      id: r.id, itemCode: codeOf[r.dataItemId], employeeId: r.employeeId, contractId: r.contractId, legalEntityId: r.legalEntityId,
      validFrom: dayOf(r.validFrom), validTo: r.validTo ? dayOf(r.validTo) : null, value: valueOfRecord(r),
      sourceKey: r.sourceKey, sourceEventId: r.sourceEventId,
    }));
  }

  private async apply(db: Db, plan: ReconcilePlan, ids: Record<string, string>, loadBatch: string, user: string | undefined) {
    for (const s of plan.supersede) {
      await db.payrollDataRecord.update({ where: { id: s.id }, data: { supersededAt: new Date(), supersedeReason: s.reason } });
    }
    if (plan.insert.length) {
      await db.payrollDataRecord.createMany({
        data: plan.insert.map((p: PlannedSegment & { replacesId: string | null }) => ({
          dataItemId: ids[p.itemCode], employeeId: p.employeeId, contractId: p.contractId, legalEntityId: p.legalEntityId,
          validFrom: dateOf(p.validFrom), validTo: p.validTo ? dateOf(p.validTo) : null, ...columnsOf(p.value),
          origin: p.origin, sourceTable: p.sourceTable, sourceId: p.sourceId, sourceEventType: p.sourceEventType, sourceEventId: p.sourceEventId,
          sourceKey: p.sourceKey, loadBatch, recordedBy: user ?? null, replacesId: p.replacesId,
        })),
      });
    }
  }

  /** Concilia un colaborador (sus contratos y atributos propios) dentro de la transacción dada. */
  async syncEmployee(db: Db, employeeId: string, opts: { loadBatch: string; user?: string; dryRun?: boolean }) {
    await this.lock(db, `employee:${employeeId}`);
    const { rules, ids, codeOf } = await this.rules(db);
    const contracts = await db.contract.findMany({ where: { employeeId }, select: { id: true } });
    const ctr = await this.sources.contractSegments(contracts.map((c) => c.id), db);
    const planned = [...[...ctr.values()].flat(), ...(await this.sources.employeeSegments(employeeId, db))];
    const plan = planReconcile(planned, await this.existing(db, { employeeId }, codeOf), rules);
    if (!opts.dryRun) await this.apply(db, plan, ids, opts.loadBatch, opts.user);
    return plan;
  }

  async syncLegalEntity(db: Db, legalEntityId: string, opts: { loadBatch: string; user?: string; dryRun?: boolean }) {
    await this.lock(db, `legal-entity:${legalEntityId}`);
    const { rules, ids, codeOf } = await this.rules(db);
    const plan = planReconcile(await this.sources.legalEntitySegments(legalEntityId, db), await this.existing(db, { legalEntityId }, codeOf), rules);
    if (!opts.dryRun) await this.apply(db, plan, ids, opts.loadBatch, opts.user);
    return plan;
  }

  /**
   * Carga controlada: un colaborador o todos, más los empleadores. Cada sujeto se
   * concilia en su propia transacción; los conflictos de origen se informan y ese
   * grupo no se modifica. dryRun informa el plan sin escribir.
   */
  async load(opts: { employeeId?: string; dryRun?: boolean; user?: string }): Promise<LoadSummary> {
    const loadBatch = `${opts.dryRun ? 'DRYRUN' : 'LOAD'}-${new Date().toISOString().replace(/[-:.Z]/g, '')}`;
    const summary: LoadSummary = { loadBatch, dryRun: !!opts.dryRun, employees: 0, legalEntities: 0, kept: 0, inserted: 0, superseded: 0, conflicts: [], errors: [] };
    const employees = await this.prisma.employee.findMany({ where: opts.employeeId ? { id: opts.employeeId } : {}, select: { id: true }, orderBy: { id: 'asc' } });
    const legalEntityIds = opts.employeeId
      ? [...new Set((await this.prisma.contract.findMany({ where: { employeeId: opts.employeeId }, select: { legalEntityId: true } })).map((c) => c.legalEntityId))]
      : (await this.prisma.legalEntity.findMany({ select: { id: true }, orderBy: { id: 'asc' } })).map((l) => l.id);

    const run = async (scope: string, fn: (tx: Db) => Promise<ReconcilePlan>) => {
      try {
        const plan = await this.prisma.$transaction(fn, { timeout: 60_000 });
        summary.kept += plan.keep.length;
        summary.inserted += plan.insert.length;
        summary.superseded += plan.supersede.length;
        summary.conflicts.push(...plan.conflicts.map((c) => ({ scope, ...c })));
      } catch (err) {
        const cause = (err as { meta?: { driverAdapterError?: { cause?: { message?: string } } } })?.meta?.driverAdapterError?.cause?.message;
        summary.errors.push({ scope, message: cause ?? (err as Error).message });
      }
    };
    for (const e of employees) {
      summary.employees++;
      await run(`employee:${e.id}`, (tx) => this.syncEmployee(tx, e.id, { loadBatch, user: opts.user, dryRun: opts.dryRun }));
    }
    for (const id of legalEntityIds) {
      summary.legalEntities++;
      await run(`legal-entity:${id}`, (tx) => this.syncLegalEntity(tx, id, { loadBatch, user: opts.user, dryRun: opts.dryRun }));
    }
    return summary;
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
