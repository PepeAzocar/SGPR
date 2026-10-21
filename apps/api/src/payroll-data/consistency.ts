/**
 * Test de consistencia previo a la integración (B5, corrección): validaciones que no
 * dependen solo de las reglas del elemento. Un antecedente inconsistente NO se integra a
 * las Clases de Datos (su grupo elemento + sujeto queda retenido) y abre una incidencia.
 *  - Identidad: RUT del trabajador con dígito verificador válido.
 *  - Integridad referencial: cada referencia apunta a un registro existente.
 *  - Coherencia contractual: el estamento pertenece al régimen del contrato; el contrato
 *    rige dentro de la vigencia del empleador.
 * (Vigencias traslapadas, duplicados y valores fuera de regla los valida planReconcile.)
 */
import type { Prisma } from '../generated/prisma/client.js';
import { isValidRut } from '../common/validators/rut.util.js';
import { dayOf, subjectKey, type PlannedSegment, type ReconcilePlan } from './timeline.js';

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
  return out;
}
