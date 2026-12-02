/**
 * Vigencia de acuerdos contractuales (contratos y anexos), derivada de las
 * fechas y no solo del booleano isActive. Es la única regla de vigencia: el
 * frontend muestra el valor calculado aquí.
 *
 * Las fechas se comparan como días calendario (YYYY-MM-DD) contra "hoy" en la
 * zona horaria de operación (Chile).
 */
export type AgreementValidity = 'VIGENTE' | 'FUTURO' | 'FINALIZADO' | 'NO_VIGENTE' | 'ANULADO';

const OPERATION_TIME_ZONE = 'America/Santiago';

export function todayDay(now = new Date()): string { // TZ-01: equivale a todayCivil(DEFAULT_TIME_ZONE)
  return new Intl.DateTimeFormat('en-CA', { timeZone: OPERATION_TIME_ZONE }).format(now);
}

/** Día calendario de una fecha almacenada (medianoche UTC o local de Chile). */
export function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function contractValidity(
  contract: { startDate: Date; endDate: Date | null; isActive: boolean },
  today = todayDay(),
): AgreementValidity {
  if (dayOf(contract.startDate) > today) return 'FUTURO';
  if (contract.endDate && dayOf(contract.endDate) < today) return 'FINALIZADO';
  if (!contract.isActive) return 'NO_VIGENTE';
  return 'VIGENTE';
}

export function annexValidity(
  annex: { effectiveFrom: Date; effectiveTo: Date | null; status: string },
  today = todayDay(),
): AgreementValidity {
  if (annex.status !== 'ACTIVE') return 'ANULADO';
  if (dayOf(annex.effectiveFrom) > today) return 'FUTURO';
  if (annex.effectiveTo && dayOf(annex.effectiveTo) < today) return 'FINALIZADO';
  return 'VIGENTE';
}
