import type { PrismaService } from '../prisma/prisma.service.js';
import type { PayrollConcept } from '../generated/prisma/client.js';

export const SYSTEM_CONCEPT_CODES = [
  'SUELDO_BASE', 'GRATIFICACION', 'AFP', 'AFP_COMISION', 'SALUD', 'SALUD_ADICIONAL', 'AFC', 'IMPUESTO_UNICO', 'APV_A', 'APV_B', 'AHORRO_VOLUNTARIO',
  'AFC_EMPLEADOR', 'SIS_EMPLEADOR', 'APORTE_21735_CCI', 'APORTE_21735_CEV', 'APORTE_21735_CRP', 'MUTUAL_BASICA', 'MUTUAL_EXTRAORDINARIA', 'MUTUAL_SANNA', 'MUTUAL_ADICIONAL',
  'LICENCIA_MEDICA_DIAS', 'LICENCIA_MEDICA_AJUSTE', 'LICENCIA_MEDICA_CARENCIA', 'LICENCIA_MEDICA_APORTE_EMPLEADOR', 'LICENCIA_MEDICA_SUBSIDIO_REFERENCIAL',
  'ASIGNACION_FAMILIAR', 'ASIGNACION_FAMILIAR_RETROACTIVA',
  // CT-02: remuneraciones con regla legal propia (CT-02 v2), no fórmulas genéricas.
  'HORAS_EXTRAORDINARIAS', 'SEMANA_CORRIDA',
] as const;
/**
 * LM-5: conceptos que genera el motor pero cuya naturaleza previsional/tributaria configura el
 * mantenedor (no son legales protegidos): el motor toma sus marcas del concepto.
 */
export const ENGINE_CONFIGURABLE_CODES = ['LICENCIA_MEDICA_COMPLEMENTO_TOPE', 'LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO'] as const;
export type SystemConceptCode = (typeof SYSTEM_CONCEPT_CODES)[number];

const DEFAULTS: Record<SystemConceptCode, { name: string; type: 'EARNING' | 'DEDUCTION'; category: 'TAXABLE' | 'NON_TAXABLE' | 'LEGAL_DEDUCTION' | 'OTHER_DEDUCTION' }> = {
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
  // LM-5: licencias médicas (los informativos no integran haberes, descuentos ni líquido).
  LICENCIA_MEDICA_DIAS: { name: 'Días de licencia médica', type: 'EARNING', category: 'NON_TAXABLE' },
  LICENCIA_MEDICA_AJUSTE: { name: 'Ajuste de remuneración por licencia médica', type: 'EARNING', category: 'TAXABLE' },
  LICENCIA_MEDICA_CARENCIA: { name: 'Remuneración de días de carencia (empleador)', type: 'EARNING', category: 'TAXABLE' },
  LICENCIA_MEDICA_APORTE_EMPLEADOR: { name: 'Aporte empresarial por licencia médica', type: 'EARNING', category: 'NON_TAXABLE' },
  LICENCIA_MEDICA_SUBSIDIO_REFERENCIAL: { name: 'Subsidio por incapacidad laboral (referencial)', type: 'EARNING', category: 'NON_TAXABLE' },
  // ASF-01: haber no imponible ni tributable (DFL 150 de 1981); solo montos oficiales aprobados.
  ASIGNACION_FAMILIAR: { name: 'Asignación familiar', type: 'EARNING', category: 'NON_TAXABLE' },
  ASIGNACION_FAMILIAR_RETROACTIVA: { name: 'Asignación familiar retroactiva', type: 'EARNING', category: 'NON_TAXABLE' },
  // CT-02 v2: remuneración (art. 42 CT), imponible y tributable.
  HORAS_EXTRAORDINARIAS: { name: 'Horas extraordinarias (art. 32)', type: 'EARNING', category: 'TAXABLE' },
  SEMANA_CORRIDA: { name: 'Semana corrida (art. 45)', type: 'EARNING', category: 'TAXABLE' },
};

/** Cotizaciones legales de cargo del empleador (líneas employerCost) e informativos de licencias (no suman). */
export const EMPLOYER_LEGAL_CODES = new Set<string>(['AFC_EMPLEADOR', 'SIS_EMPLEADOR', 'APORTE_21735_CCI', 'APORTE_21735_CEV', 'APORTE_21735_CRP', 'MUTUAL_BASICA', 'MUTUAL_EXTRAORDINARIA', 'MUTUAL_SANNA', 'MUTUAL_ADICIONAL']);
export const INFORMATIVE_LEGAL_CODES = new Set<string>(['LICENCIA_MEDICA_DIAS', 'LICENCIA_MEDICA_SUBSIDIO_REFERENCIAL']);
/** Clasificación con que el motor emite las líneas de un concepto legal (sus marcas no se leen del mantenedor). */
export const systemConceptCategory = (code: string) => DEFAULTS[code as SystemConceptCode]?.category ?? null;

/** Conceptos del sistema que usa el cálculo (se crean una vez si faltan). */
export async function ensureSystemConcepts(prisma: PrismaService): Promise<Record<SystemConceptCode, PayrollConcept>> {
  const existing = await prisma.payrollConcept.findMany({ where: { code: { in: [...SYSTEM_CONCEPT_CODES] } } });
  const byCode = new Map(existing.map((c) => [c.code, c]));
  for (const code of SYSTEM_CONCEPT_CODES) {
    if (!byCode.has(code)) byCode.set(code, await prisma.payrollConcept.create({ data: { code, ...DEFAULTS[code], isSystem: true } }));
  }
  // Conceptos del motor configurables en el mantenedor (los crea la migración LM-5).
  for (const c of await prisma.payrollConcept.findMany({ where: { code: { in: [...ENGINE_CONFIGURABLE_CODES] } } })) byCode.set(c.code, c);
  return Object.fromEntries(byCode) as Record<SystemConceptCode, PayrollConcept>;
}
