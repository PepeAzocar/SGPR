import type { Prisma } from '../generated/prisma/client.js';
import { bienniumSegments, type Policy, type ServicePeriod } from './biennium-consolidation.js';
import { todayDay } from '../contracts/agreement-validity.js';

type Db = Prisma.TransactionClient;
const day = (d: Date) => d.toISOString().slice(0, 10);

/** Política aplicable: la del régimen, o la general. */
export async function resolvePolicy(db: Db, laborRegimeId: string | null): Promise<Policy & { id: string | null; scope: string }> {
  const rows = await db.bienniumPolicy.findMany({ where: { OR: [{ laborRegimeId }, { laborRegimeId: null }] } });
  const p = rows.find((r) => r.laborRegimeId === laborRegimeId) ?? rows.find((r) => r.laborRegimeId === null);
  return p ? { id: p.id, scope: p.laborRegimeId ? 'Régimen' : 'General', maxBienniums: p.maxBienniums, daysPerBiennium: p.daysPerBiennium } : { id: null, scope: 'Sin política', maxBienniums: 15, daysPerBiennium: 730 };
}

/**
 * Períodos de servicio reconocibles de un colaborador: contratos de la empresa (históricos y
 * vigentes, automáticos) y antecedentes de experiencia APROBADOS no eliminados.
 */
export async function servicePeriods(db: Db, employeeId: string) {
  const [contracts, records] = await Promise.all([
    db.contract.findMany({ where: { employeeId }, select: { id: true, contractNumber: true, startDate: true, endDate: true, laborRegimeId: true, legalEntity: { select: { name: true } } }, orderBy: { startDate: 'asc' } }),
    db.employeeExperienceRecord.findMany({ where: { employeeId, status: 'APPROVED', deletedAt: null }, include: { institution: { select: { name: true } } }, orderBy: { startDate: 'asc' } }),
  ]);
  const periods: ServicePeriod[] = [
    ...contracts.map((c) => ({ from: day(c.startDate), to: c.endDate ? day(c.endDate) : null, source: 'CONTRATO' as const, ref: c.id, label: `Contrato ${c.contractNumber} — ${c.legalEntity.name}` })),
    ...records.map((r) => ({ from: day(r.startDate), to: day(r.endDate), source: 'ANTECEDENTE' as const, ref: r.id, label: r.institution.name })),
  ];
  const regimeId = contracts.length ? contracts[contracts.length - 1].laborRegimeId : null;
  return { periods, regimeId, contracts, records };
}

/** Tramos de bienios reconocidos a integrar (Clase BIE). */
export async function bienniumPlan(db: Db, employeeId: string) {
  const { periods, regimeId } = await servicePeriods(db, employeeId);
  const policy = await resolvePolicy(db, regimeId);
  return { segments: bienniumSegments(periods, policy), policy };
}

/**
 * BIE-005 — Test de consistencia de la experiencia (común a la integración automática y
 * manual): solo se transfiere a BIE experiencia reconocida, consistente y aprobada.
 *  - Fechas incoherentes de contratos o antecedentes (término anterior al inicio).
 *  - Antecedente con término futuro o inicio anterior al nacimiento del colaborador.
 *  - Antecedente aprobado sin documento de respaldo revisado ni decisión registrada.
 * Una incoherencia retiene la Clase BIE del colaborador (la experiencia anterior integrada
 * se conserva) hasta corregirla en el Control de Bienios.
 */
export async function bienniumIssues(db: Db, employeeId: string, today = todayDay()): Promise<string[]> {
  const [emp, { contracts, records }] = await Promise.all([
    db.employee.findUnique({ where: { id: employeeId }, select: { birthDate: true } }),
    servicePeriods(db, employeeId),
  ]);
  const issues: string[] = [];
  const birth = emp?.birthDate ? day(emp.birthDate) : null;
  for (const c of contracts) {
    if (c.endDate && day(c.endDate) < day(c.startDate)) issues.push(`Experiencia incoherente: el contrato ${c.contractNumber} termina el ${day(c.endDate)} antes de comenzar el ${day(c.startDate)}`);
    if (birth && day(c.startDate) < birth) issues.push(`Experiencia incoherente: el contrato ${c.contractNumber} comienza antes del nacimiento del colaborador`);
  }
  const approvals = records.length ? await db.employeeExperienceReview.findMany({ where: { recordId: { in: records.map((r) => r.id) }, action: 'APPROVE', decision: 'APROBADO', documentId: { not: null } }, select: { recordId: true } }) : [];
  for (const r of records) {
    const label = `${r.institution.name} [${day(r.startDate)} a ${day(r.endDate)}]`;
    if (day(r.endDate) < day(r.startDate)) issues.push(`Experiencia incoherente: el antecedente ${label} termina antes de comenzar`);
    if (day(r.endDate) > today) issues.push(`Experiencia incoherente: el antecedente ${label} termina en una fecha futura`);
    if (birth && day(r.startDate) < birth) issues.push(`Experiencia incoherente: el antecedente ${label} comienza antes del nacimiento del colaborador`);
    if (!r.approvalDocumentId || !approvals.some((a) => a.recordId === r.id)) issues.push(`Experiencia sin acreditación: el antecedente ${label} está aprobado sin documento de respaldo revisado ni decisión registrada`);
  }
  return issues;
}
