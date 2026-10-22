import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Nombres legibles de los registros referidos por las Clases de Datos (AFP, institución de
 * salud, tipo de contrato, estamento, centro de costo…). Los datos bancarios se enmascaran.
 * Clave del resultado: `${entidad}|${id}`.
 */
export async function referenceNames(prisma: PrismaService, refs: Array<{ entity: string; id: string }>) {
  const ids = (e: string) => [...new Set(refs.filter((r) => r.entity === e).map((r) => r.id))];
  const out = new Map<string, string>();
  const put = (e: string, rows: Array<{ id: string; label: string }>) => rows.forEach((r) => out.set(`${e}|${r.id}`, r.label));
  const named = async (e: string, q: (i: string[]) => Promise<Array<{ id: string; name: string }>>) => { const i = ids(e); if (i.length) put(e, (await q(i)).map((r) => ({ id: r.id, label: r.name }))); };
  const w = (i: string[]) => ({ where: { id: { in: i } }, select: { id: true, name: true } });
  await Promise.all([
    named('AfpEntity', (i) => prisma.afpEntity.findMany(w(i))),
    named('HealthInstitution', (i) => prisma.healthInstitution.findMany(w(i))),
    named('ContractType', (i) => prisma.contractType.findMany(w(i))),
    named('StaffCategory', (i) => prisma.staffCategory.findMany(w(i))),
    named('LegalEntity', (i) => prisma.legalEntity.findMany(w(i))),
    named('LaborRegime', (i) => prisma.laborRegime.findMany(w(i))),
    named('CostCenter', (i) => prisma.costCenter.findMany(w(i))),
    named('Department', (i) => prisma.department.findMany(w(i))),
    (async () => { const i = ids('Position'); if (i.length) put('Position', (await prisma.position.findMany({ where: { id: { in: i } }, select: { id: true, title: true } })).map((p) => ({ id: p.id, label: p.title }))); })(),
    (async () => { const i = ids('EmployeeBankAccount'); if (i.length) put('EmployeeBankAccount', (await prisma.employeeBankAccount.findMany({ where: { id: { in: i } }, select: { id: true, accountNumber: true } })).map((b) => ({ id: b.id, label: `Cuenta ••••${b.accountNumber.slice(-4)}` }))); })(),
    (async () => { const i = ids('EmployeePensionSaving'); if (i.length) put('EmployeePensionSaving', (await prisma.employeePensionSaving.findMany({ where: { id: { in: i } }, select: { id: true, productType: true, taxRegime: true } })).map((p) => ({ id: p.id, label: `${p.productType}${p.taxRegime ? ` régimen ${p.taxRegime}` : ''}` }))); })(),
  ]);
  return out;
}
