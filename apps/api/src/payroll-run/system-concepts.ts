import type { PrismaService } from '../prisma/prisma.service.js';
import type { PayrollConcept } from '../generated/prisma/client.js';

export const SYSTEM_CONCEPT_CODES = ['SUELDO_BASE', 'GRATIFICACION', 'AFP', 'SALUD', 'AFC', 'IMPUESTO_UNICO'] as const;
export type SystemConceptCode = (typeof SYSTEM_CONCEPT_CODES)[number];

const DEFAULTS: Record<SystemConceptCode, { name: string; type: 'EARNING' | 'DEDUCTION'; category: 'TAXABLE' | 'LEGAL_DEDUCTION' }> = {
  SUELDO_BASE: { name: 'Sueldo base', type: 'EARNING', category: 'TAXABLE' },
  GRATIFICACION: { name: 'Gratificación legal', type: 'EARNING', category: 'TAXABLE' },
  AFP: { name: 'Cotización AFP', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  SALUD: { name: 'Cotización salud', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  AFC: { name: 'Seguro de cesantía', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  IMPUESTO_UNICO: { name: 'Impuesto único', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
};

/** Conceptos del sistema que usa el cálculo (se crean una vez si faltan). */
export async function ensureSystemConcepts(prisma: PrismaService): Promise<Record<SystemConceptCode, PayrollConcept>> {
  const existing = await prisma.payrollConcept.findMany({ where: { code: { in: [...SYSTEM_CONCEPT_CODES] } } });
  const byCode = new Map(existing.map((c) => [c.code, c]));
  for (const code of SYSTEM_CONCEPT_CODES) {
    if (!byCode.has(code)) byCode.set(code, await prisma.payrollConcept.create({ data: { code, ...DEFAULTS[code], isSystem: true } }));
  }
  return Object.fromEntries(byCode) as Record<SystemConceptCode, PayrollConcept>;
}
