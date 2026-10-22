import type { Prisma } from '../generated/prisma/client.js';
import { bienniumSegments, type Policy, type ServicePeriod } from './biennium-consolidation.js';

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
