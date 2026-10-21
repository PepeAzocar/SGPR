import type { PrismaService } from '../prisma/prisma.service.js';
import type { PayrollConcept } from '../generated/prisma/client.js';

export const SYSTEM_CONCEPT_CODES = [
  'SUELDO_BASE', 'GRATIFICACION', 'AFP', 'AFP_COMISION', 'SALUD', 'SALUD_ADICIONAL', 'AFC', 'IMPUESTO_UNICO', 'APV_A', 'APV_B', 'AHORRO_VOLUNTARIO',
  'AFC_EMPLEADOR', 'SIS_EMPLEADOR', 'APORTE_21735_CCI', 'APORTE_21735_CEV', 'APORTE_21735_CRP', 'MUTUAL_BASICA', 'MUTUAL_EXTRAORDINARIA', 'MUTUAL_SANNA', 'MUTUAL_ADICIONAL',
] as const;
export type SystemConceptCode = (typeof SYSTEM_CONCEPT_CODES)[number];

const DEFAULTS: Record<SystemConceptCode, { name: string; type: 'EARNING' | 'DEDUCTION'; category: 'TAXABLE' | 'LEGAL_DEDUCTION' | 'OTHER_DEDUCTION' }> = {
  SUELDO_BASE: { name: 'Sueldo base', type: 'EARNING', category: 'TAXABLE' },
  GRATIFICACION: { name: 'Gratificación legal', type: 'EARNING', category: 'TAXABLE' },
  AFP: { name: 'Cotización AFP', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  SALUD: { name: 'Cotización salud', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  AFC: { name: 'Seguro de cesantía', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  IMPUESTO_UNICO: { name: 'Impuesto único', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  AFP_COMISION: { name: 'Comisión AFP', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  SALUD_ADICIONAL: { name: 'Salud adicional (plan Isapre)', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  APV_A: { name: 'APV régimen A', type: 'DEDUCTION', category: 'OTHER_DEDUCTION' },
  APV_B: { name: 'APV régimen B', type: 'DEDUCTION', category: 'OTHER_DEDUCTION' },
  AHORRO_VOLUNTARIO: { name: 'Ahorro voluntario (cuenta 2)', type: 'DEDUCTION', category: 'OTHER_DEDUCTION' },
  // Cotizaciones de cargo del empleador: el detalle las marca employerCost (no afectan el líquido).
  AFC_EMPLEADOR: { name: 'Seguro de cesantía (empleador)', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  SIS_EMPLEADOR: { name: 'SIS (empleador)', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  APORTE_21735_CCI: { name: 'Ley 21.735 cuenta individual (empleador)', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  APORTE_21735_CEV: { name: 'Ley 21.735 compensación expectativa de vida (empleador)', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  APORTE_21735_CRP: { name: 'Ley 21.735 rentabilidad protegida (empleador)', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  MUTUAL_BASICA: { name: 'Ley 16.744 cotización básica (empleador)', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  MUTUAL_EXTRAORDINARIA: { name: 'Ley 16.744 cotización extraordinaria (empleador)', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  MUTUAL_SANNA: { name: 'Seguro SANNA (empleador)', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
  MUTUAL_ADICIONAL: { name: 'Ley 16.744 cotización adicional (empleador)', type: 'DEDUCTION', category: 'LEGAL_DEDUCTION' },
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
