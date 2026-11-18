import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { bienniumPlan } from '../bienniums/biennium-policy.js';
import { effectiveSegments, type ResolutionKind } from '../judicial-retentions/rj-rules.js';
import { employmentRelationship, type RelationshipContract } from './employment-relationship.js';
import {
  canonicalNumber,
  clampToContract,
  contractTimeline,
  dayOf,
  EVENT_CONTRACT_FIELDS,
  type ProfileSegmentSource,
  ORIGIN_OF_TIME,
  rowSegment,
  valueOn,
  type DataValue,
  type Day,
  type PlannedSegment,
  type Provenance,
  type Subject,
} from './timeline.js';

type Db = Prisma.TransactionClient;

const prov = (origin: Provenance['origin'], sourceTable: string, sourceId: string): Provenance => ({
  origin, sourceTable, sourceId, sourceEventType: null, sourceEventId: null,
});

/**
 * CD-001: valor de un antecedente complementario según el tipo del elemento (sin valor,
 * no se planifica: el test de consistencia lo informa al faltar la información).
 */
function supplementalValue(valueType: string, r: { numericValue: Prisma.Decimal | null; textValue: string | null; dateValue: Date | null; boolValue: boolean | null }): DataValue | null {
  if (valueType === 'DECIMAL' || valueType === 'INTEGER') { const n = r.numericValue !== null ? canonicalNumber(r.numericValue.toString()) : null; return n !== null ? { kind: 'numeric', value: n } : null; }
  if (valueType === 'TEXT') return r.textValue?.trim() ? { kind: 'text', value: r.textValue.trim() } : null;
  if (valueType === 'DATE') return r.dateValue ? { kind: 'date', value: dayOf(r.dateValue) } : null;
  if (valueType === 'BOOLEAN') return r.boolValue !== null ? { kind: 'bool', value: r.boolValue } : null;
  return null;
}

/** Estados de afiliación que constituyen historia aplicable (PENDING aún no rige). */
const AFFILIATION_STATUSES = ['ACTIVE', 'FINISHED'] as const;
const FUND_TYPES = new Set(['A', 'B', 'C', 'D', 'E']);

/**
 * Reemplazo en el registro (INT-001): al registrar en Gestión de Personas una nueva
 * afiliación o cuenta principal que rige desde el MISMO día que la vigente, el servicio
 * cierra la anterior en ese mismo día (closingDayFor no puede cerrarla antes de su
 * inicio). Esa anterior queda FINISHED con vigencia [D a D] y la registrada después
 * rige desde D: fue reemplazada al registrarse y nunca rigió sola, así que no es historia
 * aplicable ni un traslape del origen. Se excluye sin modificar los antecedentes.
 * Cualquier otro traslape (registros independientes) sigue siendo incidencia.
 */
export function withoutSameDayReplaced<T extends { id: string; status: string; effectiveFrom: Date; effectiveTo: Date | null; createdAt: Date }>(rows: T[]): T[] {
  return rows.filter((a) => !(
    a.status === 'FINISHED' && a.effectiveTo !== null && a.effectiveTo.getTime() === a.effectiveFrom.getTime()
    && rows.some((b) => b.id !== a.id && b.effectiveFrom.getTime() === a.effectiveFrom.getTime() && b.createdAt.getTime() > a.createdAt.getTime())
  ));
}

export interface ContractTerms {
  on: Day;
  baseSalary: string | null;
  weeklyHours: number | null;
  baseSalarySource: string | null;
  weeklyHoursSource: string | null;
}

/**
 * Lectura de las estructuras de Gestión de Personas para construir los tramos con
 * vigencia de las Clases de Datos. Es el ÚNICO punto que lee esas tablas con este
 * fin: el motor de nómina lee a través de DataClassReader. Solo lectura.
 */
@Injectable()
export class PayrollDataSourcesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Tramos CTR de los contratos indicados (contrato + anexos ACTIVOS + eventos APLICADOS). */
  async contractSegments(contractIds: string[], db: Db = this.prisma): Promise<Map<string, PlannedSegment[]>> {
    const out = new Map<string, PlannedSegment[]>();
    if (!contractIds.length) return out;
    const [contracts, annexValues, changes, apsProfiles, teacherProfiles] = await Promise.all([
      db.contract.findMany({ where: { id: { in: contractIds } } }),
      db.agreementEventValue.findMany({
        where: { imputationTarget: { not: null }, contractAnnex: { contractId: { in: contractIds }, status: 'ACTIVE' } },
        include: { contractAnnex: { select: { contractId: true } } },
      }),
      db.employeeEventChange.findMany({
        where: { fieldCode: { in: Object.keys(EVENT_CONTRACT_FIELDS) }, employeeEvent: { contractId: { in: contractIds }, status: 'APPLIED' } },
        include: { employeeEvent: { select: { id: true, contractId: true, effectiveDate: true, createdAt: true } } },
      }),
      // MREG-05: perfiles de régimen vigentes o reemplazados (conservan su tramo de vigencia).
      db.apsContractProfile.findMany({ where: { contractId: { in: contractIds }, status: { in: ['ACTIVE', 'SUPERSEDED'] } }, select: { id: true, contractId: true, categoryId: true, careerLevel: true, effectiveFrom: true, effectiveTo: true } }),
      db.teacherContractProfile.findMany({ where: { contractId: { in: contractIds }, status: { in: ['ACTIVE', 'SUPERSEDED'] } }, select: { id: true, contractId: true, teachingHours: true, effectiveFrom: true, effectiveTo: true } }),
    ]);
    const profileSegments = (contractId: string): ProfileSegmentSource[] => [
      ...apsProfiles.filter((p) => p.contractId === contractId).flatMap((p) => {
        const base = { sourceTable: 'ApsContractProfile' as const, sourceId: p.id, from: dayOf(p.effectiveFrom), to: p.effectiveTo ? dayOf(p.effectiveTo) : null };
        return [
          { ...base, itemCode: 'CTR.CATEGORIA_FUNCIONARIA' as const, value: { kind: 'ref' as const, value: p.categoryId } },
          { ...base, itemCode: 'CTR.NIVEL' as const, value: { kind: 'numeric' as const, value: String(p.careerLevel) } },
        ];
      }),
      ...teacherProfiles.filter((p) => p.contractId === contractId).map((p) => ({
        itemCode: 'CTR.HORAS_AULA' as const, sourceTable: 'TeacherContractProfile' as const, sourceId: p.id, from: dayOf(p.effectiveFrom), to: p.effectiveTo ? dayOf(p.effectiveTo) : null,
        value: { kind: 'numeric' as const, value: canonicalNumber(p.teachingHours.toString())! },
      })),
    ];
    const positionIds = new Set(contracts.map((c) => c.positionId));
    for (const v of annexValues) if (v.imputationTarget === 'CONTRACT_POSITION' && (v.newReferenceId ?? v.newValue)) positionIds.add((v.newReferenceId ?? v.newValue)!);
    const positions = await db.position.findMany({ where: { id: { in: [...positionIds] } }, select: { id: true, departmentId: true } });
    const departments = Object.fromEntries(positions.map((p) => [p.id, p.departmentId ?? null]));

    for (const c of contracts) {
      out.set(c.id, contractTimeline(
        {
          id: c.id, employeeId: c.employeeId, legalEntityId: c.legalEntityId, laborRegimeId: c.laborRegimeId,
          contractTypeId: c.contractTypeId, staffCategoryId: c.staffCategoryId, positionId: c.positionId, costCenterId: c.costCenterId,
          startDate: dayOf(c.startDate), endDate: c.endDate ? dayOf(c.endDate) : null,
          baseSalary: c.baseSalary.toString(), weeklyHours: c.weeklyHours, gratificationMode: c.gratificationMode,
        },
        annexValues.filter((v) => v.contractAnnex?.contractId === c.id).map((v) => ({
          id: v.id, annexId: v.contractAnnexId!, imputationTarget: v.imputationTarget!, newValue: v.newValue, newReferenceId: v.newReferenceId,
          effectiveFrom: dayOf(v.effectiveFrom), effectiveTo: v.effectiveTo ? dayOf(v.effectiveTo) : null, createdAt: v.createdAt.getTime(),
        })),
        changes.filter((ch) => ch.employeeEvent.contractId === c.id).map((ch) => ({
          eventId: ch.employeeEvent.id, changeId: ch.id, fieldCode: ch.fieldCode, newValue: ch.newValue, newReferenceId: ch.newReferenceId,
          effectiveDate: dayOf(ch.employeeEvent.effectiveDate), createdAt: ch.employeeEvent.createdAt.getTime(),
        })),
        departments,
        profileSegments(c.id),
      ));
    }
    // PROC-002: relación laboral de cada contrato (inicio y continuidad acreditada) para el
    // límite del Seguro de cesantía, desde los contratos del trabajador y sus motivos y términos.
    const employeeIds = [...new Set(contracts.map((c) => c.employeeId))];
    const siblings = await db.contract.findMany({
      where: { employeeId: { in: employeeIds } },
      select: { id: true, employeeId: true, legalEntityId: true, startDate: true, endDate: true, eventReason: { select: { code: true, eventType: { select: { code: true } } } } },
    });
    const terminations = await db.employeeEvent.findMany({
      where: { contractId: { in: siblings.map((x) => x.id) }, status: 'APPLIED', eventType: { code: 'TERMINATION' } },
      select: { contractId: true, effectiveDate: true, eventReason: { select: { code: true } } }, orderBy: { effectiveDate: 'desc' },
    });
    const rel = (x: (typeof siblings)[number]): RelationshipContract => ({
      id: x.id, legalEntityId: x.legalEntityId, start: dayOf(x.startDate), end: x.endDate ? dayOf(x.endDate) : null,
      eventType: x.eventReason?.eventType.code ?? null, eventReason: x.eventReason?.code ?? null,
      terminationReason: terminations.find((t) => t.contractId === x.id)?.eventReason?.code ?? null,
    });
    for (const c of contracts) {
      const all = siblings.filter((x) => x.employeeId === c.employeeId).map(rel);
      const r = employmentRelationship(all.find((x) => x.id === c.id)!, all);
      const subject = { employeeId: c.employeeId, contractId: c.id, legalEntityId: null, instanceKey: null };
      const p = prov('CONTRACT', 'Contract', c.id);
      const to = c.endDate ? dayOf(c.endDate) : null;
      out.get(c.id)!.push(
        ...rowSegment('CTR.INICIO_RELACION', subject, dayOf(c.startDate), to, { kind: 'date', value: r.start }, p),
        ...rowSegment('CTR.CONTINUIDAD', subject, dayOf(c.startDate), to, { kind: 'text', value: r.continuity }, p),
      );
    }
    return out;
  }

  /** Tramos de las clases PRE, SAL, BAN y TRI del colaborador. */
  async employeeSegments(employeeId: string, db: Db = this.prisma): Promise<PlannedSegment[]> {
    const subject: Subject = { employeeId, contractId: null, legalEntityId: null };
    const [employee, afpRows, healthRows, accountRows, savings] = await Promise.all([
      db.employee.findUnique({ where: { id: employeeId }, select: { id: true, rut: true } }),
      db.employeeAfp.findMany({ where: { employeeId, status: { in: [...AFFILIATION_STATUSES] } } }),
      db.healthAffiliation.findMany({ where: { employeeId, status: { in: [...AFFILIATION_STATUSES] } } }),
      db.employeeBankAccount.findMany({ where: { employeeId, isPrimary: true, status: { in: [...AFFILIATION_STATUSES] } } }),
      // APV con descuento por planilla (vigentes y su historia); los suspendidos no descuentan.
      db.employeePensionSaving.findMany({ where: { employeeId, payrollDeduction: true, status: { in: ['ACTIVE', 'FINISHED'] } } }),
    ]);
    if (!employee) return [];
    const afps = withoutSameDayReplaced(afpRows), healths = withoutSameDayReplaced(healthRows), accounts = withoutSameDayReplaced(accountRows);
    const range =(r: { effectiveFrom: Date; effectiveTo: Date | null }) => [dayOf(r.effectiveFrom), r.effectiveTo ? dayOf(r.effectiveTo) : null] as const;
    const segs: PlannedSegment[] = [];
    for (const a of afps) {
      const [from, to] = range(a);
      const p = prov('AFP_AFFILIATION', 'EmployeeAfp', a.id);
      segs.push(...rowSegment('PRE.AFP', subject, from, to, { kind: 'ref', value: a.afpId }, p));
      segs.push(...rowSegment('PRE.FONDO', subject, from, to, a.fundType && FUND_TYPES.has(a.fundType) ? { kind: 'text', value: a.fundType } : null, p));
      segs.push(...rowSegment('PRE.TRABAJO_PESADO', subject, from, to, { kind: 'bool', value: a.heavyWork }, p));
      segs.push(...rowSegment('PRE.FECHA_AFILIACION', subject, from, to, { kind: 'date', value: dayOf(a.affiliationDate) }, p));
    }
    for (const h of healths) {
      const [from, to] = range(h);
      const p = prov('HEALTH_AFFILIATION', 'HealthAffiliation', h.id);
      segs.push(...rowSegment('SAL.INSTITUCION', subject, from, to, { kind: 'ref', value: h.healthInstitutionId }, p));
      const uf = h.planUfValue ? canonicalNumber(h.planUfValue.toString()) : null;
      segs.push(...rowSegment('SAL.PLAN_UF', subject, from, to, uf ? { kind: 'numeric', value: uf } : null, p));
    }
    for (const b of accounts) {
      const [from, to] = range(b);
      segs.push(...rowSegment('BAN.CUENTA_PAGO', subject, from, to, { kind: 'ref', value: b.id }, prov('BANK_ACCOUNT', 'EmployeeBankAccount', b.id)));
    }
    // APV (B5): una instancia por producto, para que sus cambios también respeten las puertas.
    for (const sv of savings) {
      const [from, to] = range(sv);
      const inst: Subject = { ...subject, instanceKey: sv.id };
      const p = prov('PENSION_SAVING', 'EmployeePensionSaving', sv.id);
      const num = (v: { toString(): string } | null) => (v === null ? null : canonicalNumber(v.toString()));
      const amount = num(sv.amount);
      const pct = num(sv.percentage);
      segs.push(...rowSegment('APV.PRODUCTO', inst, from, to, { kind: 'text', value: sv.productType }, p));
      segs.push(...rowSegment('APV.INSTITUCION', inst, from, to, { kind: 'ref', value: sv.institutionId }, p));
      segs.push(...rowSegment('APV.REGIMEN_TRIBUTARIO', inst, from, to, sv.taxRegime?.trim() ? { kind: 'text', value: sv.taxRegime.trim() } : null, p));
      segs.push(...rowSegment('APV.MODALIDAD', inst, from, to, { kind: 'text', value: sv.contributionMode }, p));
      segs.push(...rowSegment('APV.MONTO', inst, from, to, amount ? { kind: 'numeric', value: amount } : null, p));
      segs.push(...rowSegment('APV.PORCENTAJE', inst, from, to, pct ? { kind: 'numeric', value: pct } : null, p));
      segs.push(...rowSegment('APV.MONEDA', inst, from, to, sv.currency?.trim() ? { kind: 'text', value: sv.currency.trim() } : null, p));
    }
    if (employee.rut?.trim()) {
      segs.push(...rowSegment('TRI.RUT', subject, ORIGIN_OF_TIME, null, { kind: 'text', value: employee.rut.trim() }, prov('EMPLOYEE', 'Employee', employee.id)));
    }
    // CD-001: licencias médicas aprobadas (módulo de Licencias), una instancia por licencia.
    const leaves = await db.leave.findMany({ where: { employeeId, type: 'SICK_LEAVE', status: 'APPROVED' } });
    for (const l of leaves) {
      segs.push(...rowSegment('LIC.LICENCIA_MEDICA', { ...subject, instanceKey: l.id }, dayOf(l.startDate), dayOf(l.endDate), { kind: 'numeric', value: String(l.days) }, prov('LEAVE', 'Leave', l.id)));
    }
    // LM-5: licencias del módulo de Licencias Médicas (no anuladas ni rechazadas), una instancia por
    // licencia y contrato, con los antecedentes de su valorización vigente para el motor de Nómina.
    const medical = await db.medicalLeave.findMany({
      where: { employeeId, annulledAt: null, adminStatus: { not: 'RECHAZADA' }, contractId: { not: null } },
      include: { valuations: { where: { status: 'VIGENTE' } } },
    });
    for (const m of medical) {
      const subj: Subject = { employeeId, contractId: m.contractId, legalEntityId: null, instanceKey: m.id };
      const from = dayOf(m.startDate), to = dayOf(m.endDate), p = prov('MEDICAL_LEAVE', 'MedicalLeave', m.id);
      const v = m.valuations[0];
      const det = v?.detail as { gap?: { complementDaily?: number } | null; reimbursementRight?: { kind?: string } | null; contributions?: { carencia?: { obligation?: unknown }; tope?: { dailyDifference?: number; obligation?: unknown } } } | undefined;
      const add = (code: string, value: DataValue | null) => { if (value) segs.push(...rowSegment(code, subj, from, to, value, p)); };
      add('LIC.MEDICA', { kind: 'numeric', value: String(m.days) });
      add('LIC.MEDICA_RESPONSABLE', m.remunerationResponsible ? { kind: 'text', value: m.remunerationResponsible } : null);
      add('LIC.MEDICA_VALORIZACION', { kind: 'text', value: v ? `${v.method} v${v.version}` : 'SIN_VALORIZAR' });
      if (v) {
        add('LIC.MEDICA_CARENCIA_DIAS', { kind: 'numeric', value: String(v.carenciaDays) });
        add('LIC.MEDICA_CARENCIA_EMPLEADOR', { kind: 'bool', value: !!det?.contributions?.carencia?.obligation });
        // LM-7: complemento diario = parte de la brecha cubierta por la obligación (valorizaciones anteriores: diferencia por tope).
        const comp = det?.gap ? Number(det.gap.complementDaily ?? 0) : det?.contributions?.tope?.obligation ? Number(det.contributions.tope.dailyDifference ?? 0) : 0;
        add('LIC.MEDICA_COMPLEMENTO_DIARIO', { kind: 'numeric', value: canonicalNumber(String(Math.round(comp * 10000) / 10000)) ?? '0' });
        add('LIC.MEDICA_SUBSIDIO_DIARIO', v.dailyBase ? { kind: 'numeric', value: canonicalNumber(v.dailyBase.toString()) ?? '0' } : null);
        // LM-5A: convenio de anticipo (el empleador paga el subsidio y lo recupera de la entidad).
        add('LIC.MEDICA_ANTICIPO', { kind: 'bool', value: det?.reimbursementRight?.kind === 'CONVENIO' });
      }
    }
    // SG-01: afiliaciones sindicales y gremiales (no anuladas) con la cuota aprobada vigente en cada tramo.
    // Instancia = afiliación y clase de cuota (ordinaria, o cada extraordinaria); vigencia 9999-12-31 = abierta.
    const unions = await db.unionAffiliation.findMany({
      where: { employeeId, eventType: 'AFILIACION', status: { not: 'ANULADA' } },
      include: { organization: { include: { concept: { select: { code: true } }, fees: true } } },
    });
    for (const a of unions) {
      const from = dayOf(a.effectiveFrom), to = dayOf(a.effectiveTo) >= '9999-12-31' ? null : dayOf(a.effectiveTo);
      const p = prov('UNION_AFFILIATION', 'UnionAffiliation', a.id);
      for (const fee of a.organization.fees) {
        const fFrom = dayOf(fee.effectiveFrom), fTo = fee.effectiveTo ? dayOf(fee.effectiveTo) : null;
        const sFrom = fFrom > from ? fFrom : from, sTo = fTo === null ? to : to === null ? fTo : fTo < to ? fTo : to;
        if (sTo !== null && sTo < sFrom) continue;
        const subj: Subject = { employeeId, contractId: a.contractId, legalEntityId: null, instanceKey: fee.feeKind === 'ORDINARIA' ? `${a.id}:ORD` : `${a.id}:EXT:${fee.id}` };
        const add = (code: string, value: DataValue) => segs.push(...rowSegment(code, subj, sFrom, sTo, value, p));
        add('SIN.AFILIACION', { kind: 'text', value: a.organization.code });
        add('SIN.TIPO_ORGANIZACION', { kind: 'text', value: a.organizationType });
        add('SIN.CONCEPTO', { kind: 'text', value: a.organization.concept.code });
        add('SIN.CUOTA_CLASE', { kind: 'text', value: fee.feeKind });
        add('SIN.CUOTA_TIPO', { kind: 'text', value: fee.feeType });
        add('SIN.CUOTA_VALOR', { kind: 'numeric', value: canonicalNumber(fee.value.toString()) ?? '0' });
        add('SIN.CUOTA_BASE', { kind: 'text', value: `${fee.percentageBase ?? '-'}|${fee.partialMonthRule}|${fee.ufValuationDate}` });
      }
    }
    // ASF-02: asignación familiar OFICIAL aprobada que paga el empleador (af_pago_autorizado). Instancia = pago;
    // vigencia = mes de pago. Los pagos que realiza directamente la entidad y los anulados no se integran.
    const afPayments = await db.familyAllowancePayment.findMany({ where: { employeeId, status: 'APROBADO', payer: 'EMPLEADOR' } });
    for (const p of afPayments) {
      const [y, m] = p.payPeriod.split('-').map(Number);
      const pFrom = `${p.payPeriod}-01`, pTo = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const subj: Subject = { ...subject, instanceKey: p.id };
      const pv = prov('FAMILY_ALLOWANCE', 'af_pago_autorizado', p.id);
      const add = (code: string, value: DataValue | null) => segs.push(...rowSegment(code, subj, pFrom, pTo, value, pv));
      add('AFA.PAGO_MES', { kind: 'numeric', value: canonicalNumber(p.monthAmount.toString()) ?? '0' });
      add('AFA.PAGO_RETRO', { kind: 'numeric', value: canonicalNumber(p.retroAmount.toString()) ?? '0' });
      add('AFA.PAGO_CARGAS', p.chargesCount === null ? null : { kind: 'numeric', value: String(p.chargesCount) });
      add('AFA.PAGO_TIPOS', { kind: 'text', value: [p.chargesSimple, p.chargesDouble, p.chargesMaternal, p.chargesUnknown].join('|') });
      add('AFA.PAGO_CLASIFICACION', p.classification && Object.keys(p.classification as object).length ? { kind: 'text', value: JSON.stringify(p.classification) } : null);
      add('AFA.PAGO_ORIGEN', { kind: 'text', value: [p.originPeriod, p.movementType, p.source, p.entity ?? '-', p.folio ?? '-', p.batchId ?? '-'].join('|').slice(0, 300) });
    }
    // RJ: resoluciones judiciales APROBADAS. Instancia = obligación; cada versión rige hasta la siguiente.
    const rjOrders = await db.rjOrder.findMany({ where: { employeeId }, include: { resolutions: { where: { status: 'APROBADA' } }, payees: { where: { status: 'VERIFICADA' }, select: { id: true } } } });
    for (const o of rjOrders) {
      const start = (r: { firstPayrollPeriod: string; legalEffectDate: Date }) => { const first = `${r.firstPayrollPeriod}-01`, effect = dayOf(r.legalEffectDate); return first > effect ? first : effect; };
      const windows = o.resolutions.map((r) => ({ id: r.id, version: r.version, kind: r.kind as ResolutionKind, from: start(r), to: r.validTo ? dayOf(r.validTo) : null }));
      for (const seg of effectiveSegments(windows)) {
        const r = o.resolutions.find((x) => x.id === seg.resolutionId)!;
        const subj: Subject = { ...subject, instanceKey: o.id };
        const pv = prov('JUDICIAL_RETENTION', 'rj_resolucion', r.id);
        const add = (code: string, value: DataValue | null) => segs.push(...rowSegment(code, subj, seg.from, seg.to, value, pv));
        add('RJU.VALOR', { kind: 'numeric', value: canonicalNumber(r.value!.toString()) ?? '0' });
        add('RJU.TIPO', { kind: 'text', value: o.type });
        add('RJU.MODALIDAD', { kind: 'text', value: r.modality! });
        add('RJU.BASE', { kind: 'text', value: r.baseCode ?? '-' });
        add('RJU.RESOLUCION', { kind: 'text', value: [r.id, r.version, dayOf(r.resolutionDate), o.number].join('|') });
        add('RJU.EMPRESA', { kind: 'text', value: o.legalEntityId });
        add('RJU.CONTRATO', { kind: 'text', value: o.contractId ?? '-' });
        add('RJU.DESTINATARIO', { kind: 'text', value: o.payees[0]?.id ?? '-' });
        add('RJU.CUOTAS', { kind: 'text', value: `${r.installments ?? '-'}|${r.firstPayrollPeriod}` });
      }
    }
    // CD-001: antecedentes complementarios vigentes (no anulados) del colaborador y de sus contratos.
    const supplemental = await db.hrSupplementalRecord.findMany({ where: { employeeId, status: 'ACTIVE' }, include: { dataItem: true } });
    for (const r of supplemental) {
      const item = r.dataItem;
      const subj: Subject = item.scope === 'CONTRACT'
        ? { employeeId, contractId: r.contractId, legalEntityId: null, instanceKey: item.multiInstance ? r.instanceKey : null }
        : { ...subject, instanceKey: item.multiInstance ? r.instanceKey : null };
      segs.push(...rowSegment(item.code, subj, dayOf(r.validFrom), r.validTo ? dayOf(r.validTo) : null, supplementalValue(item.valueType, r), prov('SUPPLEMENTAL', 'HrSupplementalRecord', r.id)));
    }
    // BIE-002: bienios reconocidos (Control de Bienios): contratos de la empresa y antecedentes
    // aprobados, consolidados sin superposición. Un tramo por bienio con su fecha de cumplimiento:
    // el siguiente bienio rige en su fecha y una consolidación sin cambios no genera registros.
    const bie = await bienniumPlan(db, employeeId);
    const pb = prov('BIENNIUM', 'BienniumConsolidation', employeeId);
    for (const b of bie.segments) {
      segs.push(...rowSegment('BIE.BIENIOS', subject, b.from, b.to, { kind: 'numeric', value: String(b.biennium) }, pb));
      segs.push(...rowSegment('BIE.DIAS_RECONOCIDOS', subject, b.from, b.to, { kind: 'numeric', value: String(b.days) }, pb));
      if (b.completedOn) segs.push(...rowSegment('BIE.FECHA_RECONOCIMIENTO', subject, b.from, b.to, { kind: 'date', value: b.completedOn }, pb));
    }
    return segs;
  }

  /** Tramos de la clase EMP del empleador. */
  async legalEntitySegments(legalEntityId: string, db: Db = this.prisma): Promise<PlannedSegment[]> {
    const le = await db.legalEntity.findUnique({ where: { id: legalEntityId } });
    if (!le) return [];
    const subject: Subject = { employeeId: null, contractId: null, legalEntityId };
    const from = dayOf(le.effectiveFrom);
    const to = le.effectiveTo ? dayOf(le.effectiveTo) : null;
    const p = prov('LEGAL_ENTITY', 'LegalEntity', le.id);
    const segs = [
      ...rowSegment('EMP.RUT', subject, from, to, le.rut?.trim() ? { kind: 'text', value: le.rut.trim() } : null, p),
      ...rowSegment('EMP.RAZON_SOCIAL', subject, from, to, le.legalName?.trim() ? { kind: 'text', value: le.legalName.trim() } : null, p),
    ];
    // CD-001: indicadores institucionales y otros antecedentes colectivos; la instancia es el
    // centro de costo o establecimiento al que se refieren.
    const collective = await db.hrSupplementalRecord.findMany({ where: { legalEntityId, employeeId: null, status: 'ACTIVE' }, include: { dataItem: true } });
    for (const r of collective) {
      const instanceKey = r.dataItem.multiInstance ? (r.costCenterId ?? r.instanceKey) : null;
      segs.push(...rowSegment(r.dataItem.code, { ...subject, instanceKey }, dayOf(r.validFrom), r.validTo ? dayOf(r.validTo) : null, supplementalValue(r.dataItem.valueType, r), prov('SUPPLEMENTAL', 'HrSupplementalRecord', r.id)));
    }
    return segs;
  }

  /**
   * Sueldo base y jornada vigentes de cada contrato a una fecha (acotada a la
   * vigencia del contrato), considerando anexos y eventos con fecha. Compatibilidad
   * para pantallas y el cálculo vigente, que antes leían el contrato sobrescrito.
   */
  async contractTerms(contracts: Array<{ id: string; startDate: Date; endDate: Date | null }>, on: Day, db: Db = this.prisma): Promise<Map<string, ContractTerms>> {
    const segments = await this.contractSegments(contracts.map((c) => c.id), db);
    const out = new Map<string, ContractTerms>();
    for (const c of contracts) {
      const segs = segments.get(c.id) ?? [];
      const day = clampToContract({ startDate: dayOf(c.startDate), endDate: c.endDate ? dayOf(c.endDate) : null }, on);
      const salary = valueOn(segs, 'CTR.SUELDO_BASE', day);
      const hours = valueOn(segs, 'CTR.JORNADA_SEMANAL', day);
      out.set(c.id, {
        on: day,
        baseSalary: salary ? (salary.value.value as string) : null,
        weeklyHours: hours ? Number(hours.value.value) : null,
        baseSalarySource: salary?.origin ?? null,
        weeklyHoursSource: hours?.origin ?? null,
      });
    }
    return out;
  }
}
