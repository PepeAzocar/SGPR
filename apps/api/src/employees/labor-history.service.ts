import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { DataClassReader, type DataReading } from '../payroll-data/data-class-reader.service.js';
import { PayrollDataLoaderService, valueOfRecord } from '../payroll-data/payroll-data-loader.service.js';
import { referenceNames } from '../payroll-data/reference-names.js';
import { PersonContextService } from './person-context.service.js';
import {
  CATEGORY_LABEL, FIELD_LABEL, INTEGRATION_STATUS_LABEL, SOURCE_LABEL, applyFilters, categoryOfFields, compareMovements, dayOf, flagsOf, knownLater,
  reconciliationStatus, situationKind, type HistoryFilters, type IntegrationInfo, type Movement, type MovementSource, type RetroInfo,
} from './labor-history.js';
import { todayCivil } from '../common/time/time.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const today = () => todayCivil();
const iso = (d: Date) => d.toISOString();
const FINAL = ['INTEGRATED', 'NOT_APPLICABLE'];

type Draft = Omit<Movement, 'id' | 'sourceLabel' | 'statusLabel' | 'integration' | 'integrationNote' | 'retroactivity' | 'flags'> & { payrollSource: boolean; outboxSource: boolean };

/**
 * MOV-01: Historial Laboral, Situación a Fecha y Conciliación GP ↔ Nómina de UN colaborador.
 * Solo lectura. Reutiliza el contexto de persona (identidad + alcance por empresa), el outbox de
 * integración, la Clase de Datos bitemporal (DataClassReader) y el plan de conciliación del
 * cargador (PayrollDataLoaderService.planAggregate, que no escribe).
 */
@Injectable()
export class LaborHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: EmployerScopeService,
    private readonly context: PersonContextService,
    private readonly reader: DataClassReader,
    private readonly loader: PayrollDataLoaderService,
  ) {}

  /** Identidad validada + empresas visibles (null = sin restricción). */
  private async access(employeeId: string, user: AuthenticatedUser, rut?: string) {
    await this.context.context(employeeId, user, rut); // 404 / 409 / 403 según corresponda
    return this.scope.scopeOf(user);
  }

  // ── Historial ─────────────────────────────────────────────────────────────────────────
  async history(employeeId: string, user: AuthenticatedUser, f: HistoryFilters & { rut?: string }) {
    for (const k of ['from', 'to'] as const) if (f[k] && !DAY.test(f[k]!)) throw new BadRequestException('Fecha inválida (AAAA-MM-DD)');
    const allowed = await this.access(employeeId, user, f.rut);
    const all = await this.movements(employeeId, allowed);
    const rows = applyFilters(all, f).sort(compareMovements).reverse();
    return {
      employeeId, today: today(), total: all.length, count: rows.length, movements: rows,
      facets: {
        events: uniq(all.map((m) => m.event).filter(Boolean) as Array<{ code: string; name: string }>),
        reasons: uniq(all.map((m) => m.reason).filter(Boolean) as Array<{ code: string; name: string }>),
        contracts: uniq(all.filter((m) => m.contractId).map((m) => ({ code: m.contractId!, name: `${m.contractNumber ?? m.contractId} · ${m.legalEntityName ?? ''}` }))),
        costCenters: await this.costCenters([...new Set(all.flatMap((m) => m.costCenterIds))]),
        categories: Object.entries(CATEGORY_LABEL).map(([code, name]) => ({ code, name })),
      },
    };
  }

  private async costCenters(ids: string[]) {
    if (!ids.length) return [];
    const rows = await this.prisma.costCenter.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } });
    return rows.map((c) => ({ code: c.id, name: `${c.code} · ${c.name}` }));
  }

  private async movements(employeeId: string, allowed: string[] | null): Promise<Movement[]> {
    const p = this.prisma;
    const [contracts, events, annexes, unions, supplemental, inputs, afp, health] = await Promise.all([
      p.contract.findMany({ where: { employeeId }, include: { legalEntity: { select: { name: true } }, eventReason: { include: { eventType: true } }, contractType: { select: { name: true } }, laborRegime: { select: { code: true, name: true } }, staffCategory: { select: { name: true } } } }),
      p.employeeEvent.findMany({ where: { employeeId }, include: { eventType: true, eventReason: true, changes: true } }),
      p.contractAnnex.findMany({ where: { contract: { employeeId } }, include: { annexType: true, eventReason: { include: { eventType: true } }, generatedDocument: { select: { documentNumber: true } } } }),
      p.unionAffiliation.findMany({ where: { employeeId }, include: { organization: { select: { name: true } } } }),
      p.hrSupplementalRecord.findMany({ where: { OR: [{ employeeId }, { contract: { employeeId } }] }, include: { dataItem: { select: { code: true, name: true } } } }),
      p.payrollInput.findMany({ where: { employeeId }, include: { concept: { select: { code: true, name: true, type: true } }, payrollPeriod: { select: { year: true, month: true } } } }),
      p.employeeAfp.findMany({ where: { employeeId }, include: { afp: { select: { name: true } } } }),
      p.healthAffiliation.findMany({ where: { employeeId }, include: { healthInstitution: { select: { name: true } } } }),
    ]);
    const annexValues = annexes.length ? await p.agreementEventValue.findMany({ where: { contractAnnexId: { in: annexes.map((a) => a.id) } } }) : [];
    const ctr = new Map(contracts.map((c) => [c.id, c]));
    const visible = (contractId: string | null, legalEntityId?: string | null) => {
      const le = legalEntityId ?? (contractId ? ctr.get(contractId)?.legalEntityId : null);
      return !allowed || !le || allowed.includes(le);
    };
    const base = (contractId: string | null) => {
      const c = contractId ? ctr.get(contractId) : null;
      return { contractId, contractNumber: c?.contractNumber ?? null, legalEntityId: c?.legalEntityId ?? null, legalEntityName: c?.legalEntity.name ?? null };
    };
    const drafts: Draft[] = [];

    for (const c of contracts) {
      if (!visible(c.id)) continue;
      drafts.push({
        ...base(c.id), source: 'CONTRATO', sourceTable: 'Contract', sourceId: c.id, category: 'INGRESO',
        event: c.eventReason ? { code: c.eventReason.eventType.code, name: c.eventReason.eventType.name } : { code: 'CONTRATACION', name: 'Contratación' },
        reason: c.eventReason ? { code: c.eventReason.code, name: c.eventReason.name } : null,
        effectiveFrom: dayOf(c.startDate)!, effectiveTo: dayOf(c.endDate), registeredAt: iso(c.createdAt), registeredBy: null, sequence: c.sequenceNumber,
        status: c.isActive ? 'ACTIVO' : 'INACTIVO', active: c.isActive, description: c.contractType?.name ?? null, document: null,
        // MREG-01: el régimen y el estamento quedan en el Historial Laboral (pertenecen a la relación, no a la persona).
        changes: [{ field: 'CONTRACT', label: 'Contrato', before: null, after: `${c.contractNumber} · ${c.contractType?.name ?? ''} · ${c.weeklyHours} h` },
          ...(c.laborRegime ? [{ field: 'LABOR_REGIME', label: 'Régimen laboral', before: null, after: c.laborRegime.name }] : []),
          ...(c.staffCategory ? [{ field: 'STAFF_CATEGORY', label: 'Categoría o estamento', before: null, after: c.staffCategory.name }] : [])],
        costCenterIds: c.costCenterId ? [c.costCenterId] : [], rectifiesId: null, payrollSource: true, outboxSource: true,
      });
      const end = dayOf(c.endDate);
      if (end) drafts.push({
        ...base(c.id), source: 'TERMINO_CONTRATO', sourceTable: 'Contract', sourceId: c.id, category: 'CONTRACTUAL',
        event: { code: 'TERMINO', name: 'Término de relación laboral' }, reason: null, effectiveFrom: end, effectiveTo: null,
        registeredAt: iso(c.updatedAt), registeredBy: null, sequence: c.sequenceNumber, status: c.isActive ? 'ACTIVO' : 'INACTIVO', active: c.isActive,
        description: 'Último día de vigencia del contrato', document: null, changes: [{ field: 'END_DATE', label: 'Fecha de término', before: null, after: end }],
        costCenterIds: [], rectifiesId: null, payrollSource: true, outboxSource: false,
      });
    }

    for (const e of events) {
      if (!visible(e.contractId)) continue;
      const fields = e.changes.map((x) => x.fieldCode);
      drafts.push({
        ...base(e.contractId), source: 'EVENTO', sourceTable: 'EmployeeEvent', sourceId: e.id, category: categoryOfFields(fields),
        event: { code: e.eventType.code, name: e.eventType.name }, reason: { code: e.eventReason.code, name: e.eventReason.name },
        effectiveFrom: dayOf(e.effectiveDate)!, effectiveTo: null, registeredAt: iso(e.createdAt), registeredBy: e.createdBy, sequence: e.sequenceNumber,
        status: e.status, active: e.status === 'APPLIED', description: e.description, document: e.documentReference,
        changes: e.changes.map((x) => ({ field: x.fieldCode, label: FIELD_LABEL[x.fieldCode] ?? x.fieldCode, before: x.oldValue, after: x.newValue })),
        costCenterIds: e.changes.filter((x) => /COST_CENTER/.test(x.fieldCode)).map((x) => x.newReferenceId ?? x.newValue).filter((x): x is string => !!x),
        rectifiesId: null, payrollSource: e.payrollRelevant || fields.length > 0, outboxSource: true,
      });
    }

    for (const a of annexes) {
      if (!visible(a.contractId)) continue;
      const vals = annexValues.filter((v) => v.contractAnnexId === a.id);
      const fields = vals.map((v) => v.imputationTarget ?? v.fieldCode);
      drafts.push({
        ...base(a.contractId), source: 'ANEXO', sourceTable: 'ContractAnnex', sourceId: a.id, category: categoryOfFields(fields, 'CONTRACTUAL'),
        event: a.eventReason ? { code: a.eventReason.eventType.code, name: a.eventReason.eventType.name } : { code: a.annexType.code, name: a.annexType.name },
        reason: a.eventReason ? { code: a.eventReason.code, name: a.eventReason.name } : null,
        effectiveFrom: dayOf(a.effectiveFrom)!, effectiveTo: dayOf(a.effectiveTo), registeredAt: iso(a.createdAt), registeredBy: a.createdBy, sequence: 0,
        status: a.status === 'ACTIVE' ? 'VIGENTE' : 'ANULADO', active: a.status === 'ACTIVE', description: a.description ?? a.annexType.name, document: a.generatedDocument?.documentNumber ?? null,
        changes: vals.map((v) => ({ field: v.imputationTarget ?? v.fieldCode, label: FIELD_LABEL[v.imputationTarget ?? ''] ?? v.fieldCode, before: v.previousLabel ?? v.previousValue, after: v.newLabel ?? v.newValue })),
        costCenterIds: [a.costCenterId, ...vals.filter((v) => v.imputationTarget === 'CONTRACT_COST_CENTER').map((v) => v.newReferenceId ?? v.newValue)].filter((x): x is string => !!x),
        rectifiesId: null, payrollSource: vals.some((v) => !!v.imputationTarget), outboxSource: true,
      });
    }

    for (const u of unions) {
      if (!visible(u.contractId, u.legalEntityId)) continue;
      const alta = u.eventType === 'AFILIACION';
      drafts.push({
        ...base(u.contractId), source: 'AFILIACION_SINDICAL', sourceTable: 'UnionAffiliation', sourceId: u.id, category: 'REMUNERACIONAL',
        event: { code: u.eventType, name: alta ? 'Incorporación de descuento sindical' : 'Término de descuento sindical' }, reason: { code: 'MOTIVO', name: u.reason },
        effectiveFrom: dayOf(u.effectiveFrom)!, effectiveTo: dayOf(u.effectiveTo), registeredAt: iso(u.createdAt), registeredBy: u.createdBy, sequence: 0,
        status: u.status, active: u.status !== 'ANULADA', description: u.organization.name, document: u.documentName,
        changes: [{ field: 'UNION', label: 'Organización sindical', before: alta ? null : u.organization.name, after: alta ? u.organization.name : null }],
        costCenterIds: [], rectifiesId: u.correctsId ? `AFILIACION_SINDICAL:${u.correctsId}` : null, payrollSource: true, outboxSource: true,
      });
    }

    for (const s of supplemental) {
      if (!visible(s.contractId, s.legalEntityId)) continue;
      const v = valueOfRecord({ ...s, refId: null });
      drafts.push({
        ...base(s.contractId), source: 'ANTECEDENTE', sourceTable: 'HrSupplementalRecord', sourceId: s.id, category: 'REMUNERACIONAL',
        event: { code: s.dataItem.code, name: s.dataItem.name }, reason: s.cancelReason ? { code: 'ANULACION', name: s.cancelReason } : null,
        effectiveFrom: dayOf(s.validFrom)!, effectiveTo: dayOf(s.validTo), registeredAt: iso(s.createdAt), registeredBy: s.createdBy, sequence: 0,
        status: s.status, active: s.status === 'ACTIVE', description: s.notes, document: s.document,
        changes: [{ field: s.dataItem.code, label: s.dataItem.name, before: null, after: String(v.value) }],
        costCenterIds: s.costCenterId ? [s.costCenterId] : [], rectifiesId: null, payrollSource: true, outboxSource: true,
      });
    }

    for (const i of inputs) {
      if (!visible(i.contractId)) continue;
      drafts.push({
        ...base(i.contractId), source: 'NOVEDAD', sourceTable: 'PayrollInput', sourceId: i.id, category: 'REMUNERACIONAL',
        event: { code: i.concept.code, name: i.concept.name }, reason: null,
        effectiveFrom: dayOf(i.effectiveFrom)!, effectiveTo: dayOf(i.effectiveTo), registeredAt: iso(i.createdAt), registeredBy: i.createdBy, sequence: 0,
        status: i.status, active: i.status !== 'CANCELLED', description: `${i.concept.type} · período ${i.payrollPeriod.year}-${String(i.payrollPeriod.month).padStart(2, '0')}`, document: i.documentReference,
        changes: [{ field: i.concept.code, label: i.concept.name, before: null, after: i.amount?.toString() ?? i.quantity?.toString() ?? (i.hours !== null ? `${i.hours} h` : null) }],
        costCenterIds: [], rectifiesId: null, payrollSource: true, outboxSource: false,
      });
    }

    for (const a of afp) drafts.push({
      ...base(null), source: 'AFP', sourceTable: 'EmployeeAfp', sourceId: a.id, category: 'PREVISIONAL', event: { code: 'AFP', name: 'Afiliación AFP' }, reason: null,
      effectiveFrom: dayOf(a.effectiveFrom)!, effectiveTo: dayOf(a.effectiveTo), registeredAt: iso(a.createdAt), registeredBy: null, sequence: 0,
      status: a.status, active: a.status !== 'ANNULLED', description: null, document: null, changes: [{ field: 'AFP', label: 'AFP', before: null, after: a.afp.name }],
      costCenterIds: [], rectifiesId: null, payrollSource: true, outboxSource: true,
    });
    for (const h of health) drafts.push({
      ...base(null), source: 'SALUD', sourceTable: 'HealthAffiliation', sourceId: h.id, category: 'PREVISIONAL', event: { code: 'SALUD', name: 'Afiliación de salud' }, reason: null,
      effectiveFrom: dayOf(h.effectiveFrom)!, effectiveTo: dayOf(h.effectiveTo), registeredAt: iso(h.createdAt), registeredBy: null, sequence: 0,
      status: h.status, active: h.status !== 'ANNULLED', description: null, document: null, changes: [{ field: 'SALUD', label: 'Institución de salud', before: null, after: h.healthInstitution.name }],
      costCenterIds: [], rectifiesId: null, payrollSource: true, outboxSource: true,
    });

    return this.enrich(employeeId, drafts.filter((d) => d.effectiveFrom));
  }

  /** Estado de integración (outbox), registros de Clase de Datos y retroactividad de cada movimiento. */
  private async enrich(employeeId: string, drafts: Draft[]): Promise<Movement[]> {
    const [events, records, retro] = await Promise.all([
      this.prisma.integrationEvent.findMany({ where: { aggregateType: 'EMPLOYEE', aggregateId: employeeId }, orderBy: { sequence: 'asc' } }),
      this.prisma.payrollDataRecord.findMany({ where: { employeeId }, select: { sourceTable: true, sourceId: true, sourceEventId: true } }),
      this.prisma.integrationRetroactivity.findMany({ where: { employeeId }, include: { process: { select: { id: true, status: true, payrollPeriod: { select: { year: true, month: true } } } } } }),
    ]);
    const lastEvent = new Map<string, (typeof events)[number]>();
    for (const e of events) lastEvent.set(`${e.sourceTable}:${e.sourceId}`, e);
    const t = today();
    return drafts.map((d) => {
      const ev = d.outboxSource ? lastEvent.get(`${d.sourceTable}:${d.sourceId}`) : undefined;
      const recs = records.filter((r) => (r.sourceTable === d.sourceTable && r.sourceId === d.sourceId) || r.sourceEventId === d.sourceId).length;
      const integration: IntegrationInfo | null = ev ? {
        eventId: ev.id, status: ev.status, operation: ev.operation, occurredAt: iso(ev.occurredAt), processedAt: ev.processedAt ? iso(ev.processedAt) : null,
        attempts: ev.attempts, lastError: ev.lastError, statusReason: ev.statusReason, records: recs,
      } : null;
      const evIds = events.filter((e) => e.sourceTable === d.sourceTable && e.sourceId === d.sourceId).map((e) => e.id);
      const retroactivity: RetroInfo[] = retro.filter((r) => r.eventIds.some((id) => evIds.includes(id))).map((r) => ({
        id: r.id, processId: r.processId, processStatus: r.process.status, itemCode: r.itemCode, status: r.status,
        period: r.process.payrollPeriod ? `${r.process.payrollPeriod.year}-${String(r.process.payrollPeriod.month).padStart(2, '0')}` : null,
        impactFrom: dayOf(r.impactFrom)!, impactTo: dayOf(r.impactTo),
      }));
      const { payrollSource, outboxSource, ...rest } = d;
      const m: Movement = {
        ...rest, id: `${d.source}:${d.sourceId}`, sourceLabel: SOURCE_LABEL[d.source as MovementSource], statusLabel: d.status, integration, retroactivity,
        integrationNote: !outboxSource ? (d.source === 'NOVEDAD' ? 'Las novedades del período las lee el cálculo directamente (no pasan por la Clase de Datos)' : 'Se integra con el contrato (fecha de término en la Clase de Datos)') : ev ? null : recs ? 'Integrado por conciliación' : 'Sin evento de integración registrado',
        flags: { future: false, registeredAfterEffective: false, closedPeriodImpact: false, payrollImpact: false, rectification: false },
      };
      m.flags = flagsOf(m, t, payrollSource);
      if (m.integration) m.statusLabel = `${d.status} · ${INTEGRATION_STATUS_LABEL[m.integration.status] ?? m.integration.status}`;
      return m;
    });
  }

  // ── Situación a fecha ─────────────────────────────────────────────────────────────────
  async situation(employeeId: string, user: AuthenticatedUser, q: { date?: string; asOf?: string; rut?: string }) {
    const date = q.date ?? today();
    if (!DAY.test(date)) throw new BadRequestException('Fecha inválida (AAAA-MM-DD)');
    const asOf = q.asOf ? new Date(q.asOf.length === 10 ? `${q.asOf}T23:59:59.999Z` : q.asOf) : undefined;
    if (asOf && Number.isNaN(asOf.getTime())) throw new BadRequestException('Instante de conocimiento inválido');
    const allowed = await this.access(employeeId, user, q.rut);
    const [current, known] = await Promise.all([
      this.reader.snapshot({ employeeId, on: date }),
      asOf ? this.reader.snapshot({ employeeId, on: date, asOf }) : Promise.resolve(null),
    ]);
    const items = await this.prisma.payrollDataItem.findMany({ select: { code: true, name: true, referenceEntity: true, valueType: true, dataClass: { select: { code: true, name: true } } } });
    const meta = new Map(items.map((i) => [i.code, i]));
    const contractIds = Object.keys(current.contracts);
    const contracts = await this.prisma.contract.findMany({ where: { id: { in: contractIds } }, select: { id: true, contractNumber: true, legalEntityId: true, legalEntity: { select: { name: true } } } });
    const visibleContracts = contracts.filter((c) => !allowed || allowed.includes(c.legalEntityId));
    const all: DataReading[] = [...visibleContracts.flatMap((c) => Object.values(current.contracts[c.id] ?? {})), ...Object.values(current.employee)];
    const names = await referenceNames(this.prisma, all.filter((r) => r.value.kind === 'ref' && meta.get(r.itemCode)?.referenceEntity).map((r) => ({ entity: meta.get(r.itemCode)!.referenceEntity!, id: String(r.value.value) })));
    const present = (r: DataReading, before?: DataReading) => {
      const m = meta.get(r.itemCode);
      const raw = String(r.value.value);
      return {
        itemCode: r.itemCode, name: m?.name ?? r.itemCode, dataClass: m?.dataClass.name ?? null,
        value: r.value.kind === 'ref' ? (names.get(`${m?.referenceEntity}|${raw}`) ?? raw) : raw,
        validFrom: r.validFrom, validTo: r.validTo && !r.validTo.startsWith('9999') ? r.validTo : null, origin: r.origin, sourceTable: r.sourceTable, sourceId: r.sourceId, sourceEventId: r.sourceEventId,
        recordedAt: iso(r.recordedAt), knownLater: knownLater(r.recordedAt, date),
        // Con «según lo conocido al»: valor que el sistema tenía registrado en ese instante (si difiere).
        knownThen: asOf ? (before ? (before.recordId === r.recordId ? 'IGUAL' : String(before.value.value)) : 'NO_REGISTRADO') : null,
      };
    };
    const kind = situationKind(date, today());
    const contractRows = visibleContracts.map((c) => ({
      contractId: c.id, contractNumber: c.contractNumber, legalEntityId: c.legalEntityId, legalEntityName: c.legalEntity.name,
      items: Object.values(current.contracts[c.id] ?? {}).map((r) => present(r, known?.contracts[c.id]?.[r.itemCode])).sort((a, b) => a.itemCode.localeCompare(b.itemCode)),
    }));
    const employee = Object.values(current.employee).map((r) => present(r, known?.employee[r.itemCode])).sort((a, b) => a.itemCode.localeCompare(b.itemCode));
    const reconstructed = [...contractRows.flatMap((c) => c.items), ...employee].some((i) => i.knownLater);
    return {
      employeeId, date, asOf: asOf ? iso(asOf) : null, kind, reconstructed,
      note: reconstructed ? 'Parte de esta situación se registró después de la fecha consultada (movimiento retroactivo o rectificación): se muestra lo que hoy se sabe que regía.' : null,
      contracts: contractRows, employee, hiddenContracts: contractIds.length - visibleContracts.length,
    };
  }

  // ── Conciliación GP ↔ Clase de Datos ─────────────────────────────────────────────────
  async reconciliation(employeeId: string, user: AuthenticatedUser, rut?: string) {
    const allowed = await this.access(employeeId, user, rut);
    const contracts = await this.prisma.contract.findMany({ where: { employeeId }, select: { id: true, contractNumber: true, legalEntityId: true } });
    const inScope = (contractId: string | null) => !contractId || !allowed || allowed.includes(contracts.find((c) => c.id === contractId)?.legalEntityId ?? '');
    const { plan, existing } = await this.loader.planAggregate(this.prisma, 'EMPLOYEE', employeeId);
    const ex = new Map(existing.map((e) => [e.id, e]));
    const label = (contractId: string | null) => (contractId ? contracts.find((c) => c.id === contractId)?.contractNumber ?? contractId : 'Colaborador');
    const missing = plan.insert.filter((s) => inScope(s.contractId)).map((s) => ({
      itemCode: s.itemCode, subject: label(s.contractId), validFrom: s.validFrom, validTo: s.validTo, value: String(s.value.value), origin: s.origin, sourceTable: s.sourceTable, sourceId: s.sourceId,
      replaces: s.replacesId ? (() => { const r = ex.get(s.replacesId!); return r ? { validFrom: r.validFrom, validTo: r.validTo, value: String(r.value.value) } : null; })() : null,
    }));
    const stale = plan.supersede.map((s) => ({ ...s, record: ex.get(s.id) })).filter((s) => s.record && inScope(s.record.contractId)).map((s) => ({
      itemCode: s.record!.itemCode, subject: label(s.record!.contractId), validFrom: s.record!.validFrom, validTo: s.record!.validTo, value: String(s.record!.value.value), reason: s.reason,
    }));
    const [pending, exceptions, retro, events] = await Promise.all([
      this.prisma.integrationEvent.findMany({ where: { aggregateType: 'EMPLOYEE', aggregateId: employeeId, status: { notIn: FINAL as never } }, orderBy: { sequence: 'asc' } }),
      this.prisma.integrationException.findMany({ where: { employeeId, status: 'OPEN' } }),
      this.prisma.integrationRetroactivity.findMany({ where: { employeeId, status: 'PENDING_CORRECTION' }, include: { process: { select: { status: true, payrollPeriod: { select: { year: true, month: true } } } } } }),
      this.prisma.employeeEvent.findMany({ where: { employeeId, status: 'APPLIED' }, select: { id: true, sequenceNumber: true, effectiveDate: true, contractId: true } }),
    ]);
    const withOutbox = new Set((await this.prisma.integrationEvent.findMany({ where: { aggregateType: 'EMPLOYEE', aggregateId: employeeId, sourceTable: 'EmployeeEvent' }, select: { sourceId: true } })).map((e) => e.sourceId));
    const parts = {
      missingInPayroll: missing,
      staleInPayroll: stale,
      conflicts: plan.conflicts,
      pendingIntegration: pending.map((e) => ({ eventId: e.id, sourceType: e.sourceType, sourceId: e.sourceId, operation: e.operation, status: e.status, statusLabel: INTEGRATION_STATUS_LABEL[e.status] ?? e.status, attempts: e.attempts, lastError: e.lastError, statusReason: e.statusReason, occurredAt: iso(e.occurredAt) })),
      openExceptions: exceptions.map((x) => ({ id: x.id, kind: x.kind, itemCode: x.itemCode, message: x.message, occurrences: x.occurrences, firstSeenAt: iso(x.firstSeenAt) })),
      pendingCorrections: retro.map((r) => ({ id: r.id, itemCode: r.itemCode, impactFrom: dayOf(r.impactFrom), impactTo: dayOf(r.impactTo), processStatus: r.process.status, period: r.process.payrollPeriod ? `${r.process.payrollPeriod.year}-${String(r.process.payrollPeriod.month).padStart(2, '0')}` : null })),
      eventsWithoutIntegration: events.filter((e) => !withOutbox.has(e.id) && inScope(e.contractId)).map((e) => ({ id: e.id, sequence: e.sequenceNumber, effectiveDate: dayOf(e.effectiveDate) })),
    };
    return { employeeId, checkedAt: iso(new Date()), status: reconciliationStatus(parts), kept: plan.keep.length, ...parts };
  }
}

function uniq(rows: Array<{ code: string; name: string }>) {
  const m = new Map<string, { code: string; name: string }>();
  rows.forEach((r) => m.set(r.code, r));
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

