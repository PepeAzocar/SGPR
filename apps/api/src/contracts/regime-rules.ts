/**
 * GPR-C01 — Reglas por régimen sobre el núcleo contractual común (jornada, gratificación,
 * tipo de contrato según la naturaleza del empleador). Solo reglas con respaldo normativo:
 * - Código del Trabajo: jornada ordinaria máxima de la Ley 21.561 (44 h desde 26-04-2024,
 *   42 h desde 26-04-2026, 40 h desde 26-04-2028; 45 h antes), salvo trabajadores excluidos
 *   de la limitación de jornada (art. 22 inc. 2°). La ley no aplica a otros regímenes.
 * - Estatuto Docente (Ley 19.070): hasta 44 horas cronológicas semanales por empleador;
 *   docencia de aula hasta 28 h 30 min en 44 h (art. 69, Ley 20.903), proporcional si es menor.
 * - Atención Primaria (Ley 19.378, art. 15): jornada ordinaria de 44 horas semanales; en
 *   jornada parcial, las categorías d), e) y f) no menos de 22 (MREG-03: antes incluía la C, que la ley no menciona).
 * - Honorarios: prestación de servicios sin relación laboral: sin gratificación ni exclusión de
 *   jornada del Código del Trabajo; las horas registradas solo describen el servicio convenido.
 */
export const CT_WORKDAY_LIMITS: ReadonlyArray<{ from: string; max: number }> = [
  { from: '2028-04-26', max: 40 }, { from: '2026-04-26', max: 42 }, { from: '2024-04-26', max: 44 }, { from: '0000-01-01', max: 45 },
];
export const ctMaxWeeklyHours = (day: string) => CT_WORKDAY_LIMITS.find((l) => day >= l.from)!.max;
export const STATUTE_MAX_WEEKLY_HOURS = 44;
/** Docencia de aula máxima por hora contratada: 28,5 h por cada 44 h (art. 69 Estatuto Docente). */
export const TEACHING_RATIO = 28.5 / 44;
export const APS_PART_TIME_MIN_HOURS = 22;
export const APS_PART_TIME_MIN_CATEGORIES = ['D', 'E', 'F'];
const PUBLIC_EDUCATION = ['MUNICIPALIDAD', 'CORPORACION_MUNICIPAL', 'SLEP'];

export type RegimeTermsInput = {
  regimeCode: string;
  engineRegime: string | null;
  contractTypeCode: string;
  weeklyHours: number | null | undefined;
  startDay: string;
  gratificationMode: string | null | undefined;
  workdayExemption: string | null | undefined;
  employerNature: string | null;
};

/** Devuelve los incumplimientos (vacío si el contrato cumple las reglas de su régimen). */
export function regimeTermsErrors(i: RegimeTermsInput): string[] {
  const errors: string[] = [];
  const hours = i.weeklyHours ?? 0;
  const honorarios = i.engineRegime === 'HONORARIOS' || i.contractTypeCode === 'HONORARIOS';
  if (honorarios) {
    // Las horas, si se registran, describen el servicio convenido: no constituyen jornada laboral.
    if (i.gratificationMode) errors.push('Honorarios: no procede gratificación legal');
    if (i.workdayExemption) errors.push('Honorarios: la exclusión de jornada del art. 22 es propia del Código del Trabajo');
    return errors;
  }
  if (i.workdayExemption && i.regimeCode !== 'CODIGO_TRABAJO') errors.push('La exclusión de la limitación de jornada (art. 22 inc. 2°) solo aplica al Código del Trabajo');
  if (['CODIGO_TRABAJO', 'LEY_19070', 'LEY_19378'].includes(i.regimeCode) && hours <= 0) errors.push('Indique la jornada semanal del contrato');
  if (i.regimeCode === 'CODIGO_TRABAJO' && !i.workdayExemption) {
    const max = ctMaxWeeklyHours(i.startDay);
    if (hours > max) errors.push(`Código del Trabajo: la jornada ordinaria máxima al ${i.startDay} es de ${max} horas semanales (Ley 21.561); registre ${max} o menos, o la exclusión del art. 22 inc. 2°`);
  }
  if (i.regimeCode === 'LEY_19070') {
    if (hours > STATUTE_MAX_WEEKLY_HOURS) errors.push(`Estatuto Docente: hasta ${STATUTE_MAX_WEEKLY_HOURS} horas cronológicas semanales por empleador`);
    if (!i.employerNature) errors.push('Estatuto Docente: informe la naturaleza jurídica del empleador (determina el tipo de contrato y la gratificación)');
    else {
      const isPublic = PUBLIC_EDUCATION.includes(i.employerNature), isPrivate = i.employerNature === 'PARTICULAR_SUBVENCIONADO';
      if (['TITULAR', 'CONTRATA'].includes(i.contractTypeCode) && !isPublic) errors.push('Estatuto Docente: la titularidad y la contrata corresponden al sector municipal o a un SLEP');
      if (['INDEFINIDO', 'PLAZO_FIJO'].includes(i.contractTypeCode) && !isPrivate) errors.push('Estatuto Docente: el contrato indefinido o a plazo fijo corresponde al sector particular subvencionado');
      if (i.gratificationMode && !isPrivate) errors.push('Estatuto Docente: la gratificación legal solo procede con empleador particular subvencionado');
    }
  }
  if (i.regimeCode === 'LEY_19378') {
    if (hours > STATUTE_MAX_WEEKLY_HOURS) errors.push(`Atención Primaria (Ley 19.378, art. 15): la jornada ordinaria es de ${STATUTE_MAX_WEEKLY_HOURS} horas semanales`);
    if (i.gratificationMode) errors.push('Atención Primaria: no procede la gratificación del Código del Trabajo');
  }
  return errors;
}

/** Docencia de aula máxima para la jornada contratada (función docente). */
export const maxTeachingHours = (weeklyHours: number) => Math.round(weeklyHours * TEACHING_RATIO * 100) / 100;
