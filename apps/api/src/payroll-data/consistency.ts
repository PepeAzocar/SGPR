/**
 * Test de consistencia previo a la integración (B5, corrección): validaciones que no
 * dependen solo de las reglas del elemento. Un antecedente inconsistente NO se integra a
 * las Clases de Datos (su grupo elemento + sujeto queda retenido) y abre una incidencia.
 *  - Identidad: RUT del trabajador con dígito verificador válido.
 *  - Integridad referencial: cada referencia apunta a un registro existente.
 *  - Coherencia contractual: el estamento pertenece al régimen del contrato; el contrato
 *    rige dentro de la vigencia del empleador.
 *  - Coherencia de fechas: ningún antecedente termina antes de comenzar.
 *  - Antecedentes del contrato dentro de la vigencia del contrato.
 *  - Licencias médicas del colaborador sin traslapo entre sí.
 *  - Declaraciones de asistencia e indicadores por mes calendario completo.
 *  - Descuentos de terceros y de la empresa con su información requerida (cuota y tipo).
 *  - BIE-005: experiencia (Clase BIE) solo reconocida, coherente y acreditada.
 * (Vigencias traslapadas, duplicados y valores fuera de regla los valida planReconcile.)
 */
import type { Prisma } from '../generated/prisma/client.js';
import { isValidRut } from '../common/validators/rut.util.js';
import { dayOf, subjectKey, type PlannedSegment, type ReconcilePlan } from './timeline.js';
import { bienniumIssues } from '../bienniums/biennium-policy.js';

type Db = Prisma.TransactionClient;
type Conflict = ReconcilePlan['conflicts'][number];

const DELEGATES: Record<string, keyof Db> = {
  LegalEntity: 'legalEntity', LaborRegime: 'laborRegime', ContractType: 'contractType', StaffCategory: 'staffCategory',
  Position: 'position', CostCenter: 'costCenter', Department: 'department', AfpEntity: 'afpEntity',
  HealthInstitution: 'healthInstitution', EmployeeBankAccount: 'employeeBankAccount',
};

export async function consistencyConflicts(db: Db, planned: PlannedSegment[], referenceOf: Record<string, string | null>): Promise<Conflict[]> {
  const out: Conflict[] = [];
  const push = (p: PlannedSegment, message: string) => {
    if (!out.some((c) => c.itemCode === p.itemCode && c.subject === subjectKey(p) && c.message === message)) out.push({ itemCode: p.itemCode, subject: subjectKey(p), message });
  };

  for (const p of planned.filter((x) => x.itemCode === 'TRI.RUT')) {
    if (!isValidRut(String(p.value.value))) push(p, `Identidad inválida: el RUT del trabajador (${p.sourceTable} ${p.sourceId}) no tiene un dígito verificador válido`);
  }

  // Integridad referencial por entidad referida (una consulta por entidad).
  const byEntity = new Map<string, PlannedSegment[]>();
  for (const p of planned) {
    const entity = p.value.kind === 'ref' ? referenceOf[p.itemCode] : null;
    if (entity && DELEGATES[entity]) byEntity.set(entity, [...(byEntity.get(entity) ?? []), p]);
  }
  const found = new Map<string, Set<string>>();
  for (const [entity, segs] of byEntity) {
    const delegate = db[DELEGATES[entity]] as unknown as { findMany: (a: unknown) => Promise<Array<{ id: string }>> };
    const ids = [...new Set(segs.map((s) => String(s.value.value)))];
    const rows = await delegate.findMany({ where: { id: { in: ids } }, select: { id: true } });
    found.set(entity, new Set(rows.map((r) => r.id)));
    for (const s of segs) {
      if (!found.get(entity)!.has(String(s.value.value))) push(s, `Referencia inválida: ${s.itemCode} apunta a ${entity} ${String(s.value.value)}, que no existe (${s.sourceTable} ${s.sourceId})`);
    }
  }

  // Coherencia contractual por contrato.
  const byContract = new Map<string, PlannedSegment[]>();
  for (const p of planned.filter((x) => x.contractId)) byContract.set(p.contractId!, [...(byContract.get(p.contractId!) ?? []), p]);
  for (const segs of byContract.values()) {
    const get = (code: string) => segs.find((s) => s.itemCode === code);
    const regime = get('CTR.REGIMEN'), category = get('CTR.ESTAMENTO'), employer = get('CTR.EMPLEADOR');
    if (regime && category) {
      const sc = await db.staffCategory.findUnique({ where: { id: String(category.value.value) }, select: { laborRegimeId: true, code: true } });
      if (sc && sc.laborRegimeId !== regime.value.value) push(category, `Estamento incoherente: ${sc.code} no pertenece al régimen jurídico del contrato ${category.contractId}`);
    }
    if (employer) {
      const le = await db.legalEntity.findUnique({ where: { id: String(employer.value.value) }, select: { name: true, effectiveFrom: true, effectiveTo: true } });
      if (le) {
        const from = dayOf(le.effectiveFrom), to = le.effectiveTo ? dayOf(le.effectiveTo) : null;
        const outside = employer.validFrom < from || (to !== null && (employer.validTo === null || employer.validTo > to));
        if (outside) push(employer, `Empleador fuera de vigencia: el contrato ${employer.contractId} [${employer.validFrom} a ${employer.validTo ?? 'vigente'}] excede la vigencia de ${le.name} [${from} a ${to ?? 'vigente'}]`);
      }
    }
  }
  // Coherencia de fechas.
  for (const p of planned) {
    if (p.validTo !== null && p.validTo < p.validFrom) push(p, `Fechas incoherentes: ${p.itemCode} termina el ${p.validTo} antes de comenzar el ${p.validFrom} (${p.sourceTable} ${p.sourceId})`);
  }

  // Antecedentes complementarios del contrato dentro de la vigencia del contrato.
  for (const segs of byContract.values()) {
    const start = segs.find((s) => s.itemCode === 'CTR.FECHA_INICIO')?.value.value as string | undefined;
    const end = segs.find((s) => s.itemCode === 'CTR.FECHA_TERMINO')?.value.value as string | undefined;
    for (const p of segs.filter((x) => x.origin === 'SUPPLEMENTAL')) {
      // Las declaraciones mensuales de asistencia basta con que intersecten el contrato (ingreso o
      // término dentro del mes); el resto debe quedar dentro de su vigencia.
      const outside = p.itemCode.startsWith('ASI.')
        ? (start && p.validTo !== null && p.validTo < start) || (end && p.validFrom > end)
        : (start && p.validFrom < start) || (end && (p.validTo === null || p.validTo > end));
      if (outside) push(p, `Antecedente fuera de la vigencia del contrato: ${p.itemCode} [${p.validFrom} a ${p.validTo ?? 'vigente'}] y contrato [${start ?? '?'} a ${end ?? 'vigente'}] (${p.sourceTable} ${p.sourceId})`);
    }
  }

  // Licencias médicas sin traslapo (cada licencia es una instancia propia).
  const lic = planned.filter((p) => p.itemCode === 'LIC.LICENCIA_MEDICA').sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1));
  for (let i = 0; i < lic.length; i++) {
    for (let j = i + 1; j < lic.length; j++) {
      const a = lic[i], b = lic[j];
      if (b.validFrom <= (a.validTo ?? '9999-12-31')) {
        const msg = `Licencias médicas traslapadas: ${a.sourceTable} ${a.sourceId} [${a.validFrom} a ${a.validTo}] y ${b.sourceTable} ${b.sourceId} [${b.validFrom} a ${b.validTo}]`;
        push(a, msg);
        push(b, msg);
      }
    }
  }

  // Declaraciones por período: mes calendario completo.
  const monthEnd = (d: string) => { const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
  for (const p of planned.filter((x) => x.itemCode.startsWith('ASI.') || x.itemCode.startsWith('IND.'))) {
    if (!p.validFrom.endsWith('-01') || p.validTo !== monthEnd(p.validFrom)) {
      push(p, `Período incoherente: ${p.itemCode} se declara por mes calendario completo y se informó [${p.validFrom} a ${p.validTo ?? 'vigente'}] (${p.sourceTable} ${p.sourceId})`);
    }
  }

  // Descuentos de terceros y de la empresa: cuota y tipo de la misma instancia.
  for (const cls of ['DTE', 'DEM']) {
    for (const cuota of planned.filter((p) => p.itemCode === `${cls}.CUOTA`)) {
      const typed = planned.some((p) => p.itemCode === `${cls}.TIPO` && p.instanceKey === cuota.instanceKey && p.validFrom <= cuota.validFrom && (p.validTo === null || (cuota.validTo !== null && p.validTo >= cuota.validTo)));
      if (!typed) push(cuota, `Información incompleta: la cuota ${cuota.instanceKey} (${cls}) no tiene su tipo de descuento vigente en el mismo período (${cuota.sourceTable} ${cuota.sourceId})`);
    }
  }
  // BIE-005: experiencia coherente y acreditada (retiene la Clase BIE del colaborador).
  const bie = planned.filter((p) => p.sourceTable === 'BienniumConsolidation');
  for (const employeeId of [...new Set(bie.map((p) => p.sourceId))]) {
    const issues = await bienniumIssues(db, employeeId);
    const firstByItem = [...new Map(bie.filter((p) => p.sourceId === employeeId).map((p) => [p.itemCode, p] as const)).values()];
    for (const msg of issues) for (const p of firstByItem) push(p, msg);
  }
  return out;
}
