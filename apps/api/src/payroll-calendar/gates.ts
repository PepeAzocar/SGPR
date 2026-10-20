/**
 * Reglas del calendario y de las puertas de nómina (B3). Funciones puras: la fecha
 * de "hoy" es un día calendario de America/Santiago (todayDay) que se recibe como
 * parámetro para poder probarlas. PostgreSQL aplica las mismas reglas estructurales
 * (unicidad, transiciones, estados terminales, protección de resultados).
 */
export type ProcessType = 'REGULAR' | 'CORRECTION';
export type ProcessStatus = 'PLANNED' | 'INTEGRATION_OPEN' | 'CALCULATION_OPEN' | 'CALCULATED' | 'DRAFT' | 'APPROVED' | 'CLOSED' | 'CANCELLED';

export const dayOf = (d: Date) => d.toISOString().slice(0, 10);

export interface CalendarRow {
  id: string;
  legalEntityId: string | null;
  laborRegimeId: string | null;
  integrationFrom: Date;
  integrationTo: Date;
  regularFrom: Date;
  regularTo: Date;
  correctionFrom: Date;
  correctionTo: Date;
}

/**
 * Programación aplicable a un proceso: la específica de empleador y régimen prevalece
 * sobre la de solo empleador, luego la de solo régimen y por último la común.
 */
export function resolveCalendar<T extends CalendarRow>(calendars: T[], legalEntityId: string, laborRegimeId: string): T | null {
  const rank = (c: T) =>
    c.legalEntityId === legalEntityId && c.laborRegimeId === laborRegimeId ? 4
      : c.legalEntityId === legalEntityId && c.laborRegimeId === null ? 3
        : c.legalEntityId === null && c.laborRegimeId === laborRegimeId ? 2
          : c.legalEntityId === null && c.laborRegimeId === null ? 1 : 0;
  return calendars.filter((c) => rank(c) > 0).sort((a, b) => rank(b) - rank(a))[0] ?? null;
}

export interface WindowInput {
  integrationFrom: string;
  integrationTo: string;
  regularFrom: string;
  regularTo: string;
  correctionFrom: string;
  correctionTo: string;
}

/** Errores de coherencia de las tres ventanas (vacío si son válidas). */
export function windowErrors(w: WindowInput): string[] {
  const errors: string[] = [];
  const pairs: Array<[keyof WindowInput, keyof WindowInput, string]> = [
    ['integrationFrom', 'integrationTo', 'Integración de novedades'],
    ['regularFrom', 'regularTo', 'Cálculo de nómina regular'],
    ['correctionFrom', 'correctionTo', 'Nómina de corrección'],
  ];
  for (const [from, to, label] of pairs) {
    if (w[to].slice(0, 10) < w[from].slice(0, 10)) errors.push(`${label}: la fecha hasta no puede ser anterior a la fecha desde`);
  }
  if (w.correctionFrom.slice(0, 10) < w.regularFrom.slice(0, 10)) errors.push('La ventana de corrección no puede comenzar antes que la ventana de cálculo regular');
  return errors;
}

export const TRANSITIONS: Record<ProcessType, Partial<Record<ProcessStatus, ProcessStatus[]>>> = {
  REGULAR: {
    PLANNED: ['INTEGRATION_OPEN'],
    INTEGRATION_OPEN: ['CALCULATION_OPEN'],
    CALCULATION_OPEN: ['CALCULATED'],
    CALCULATED: ['CLOSED'],
  },
  CORRECTION: {
    DRAFT: ['CALCULATED', 'CANCELLED'],
    CALCULATED: ['APPROVED', 'CANCELLED'],
    APPROVED: ['CLOSED'],
  },
};

export function canTransition(type: ProcessType, from: ProcessStatus, to: ProcessStatus): boolean {
  return TRANSITIONS[type][from]?.includes(to) ?? false;
}

export const STATUS_LABELS: Record<ProcessStatus, string> = {
  PLANNED: 'Programado',
  INTEGRATION_OPEN: 'Integración abierta',
  CALCULATION_OPEN: 'Cálculo abierto',
  CALCULATED: 'Calculado',
  DRAFT: 'Borrador',
  APPROVED: 'Aprobado',
  CLOSED: 'Cerrado definitivo',
  CANCELLED: 'Anulado',
};

export interface Gate {
  allowed: boolean;
  reasons: string[];
}

export interface ProcessForGates {
  type: ProcessType;
  status: ProcessStatus;
  activeRunId: string | null;
  paymentLockedAt: Date | null;
}

export interface ProcessGates {
  integration: Gate;
  regularCalculation: Gate;
  close: Gate;
  /** Proceso regular: crear una corrección. Proceso de corrección: calcularla. */
  correction: Gate;
}

function gate(reasons: string[]): Gate {
  return { allowed: reasons.length === 0, reasons };
}

function windowReason(label: string, from: Date, to: Date, today: string): string | null {
  if (today < dayOf(from)) return `${label}: la ventana abre el ${dayOf(from)}`;
  if (today > dayOf(to)) return `${label}: la ventana cerró el ${dayOf(to)}`;
  return null;
}

/**
 * Puertas de un proceso para el día indicado. Cada puerta exige el estado
 * administrativo Y la ventana del calendario; un proceso cerrado, anulado o con
 * pagos autorizados no reabre ninguna puerta aunque cambien las fechas.
 */
export function evaluateGates(process: ProcessForGates, calendar: CalendarRow | null, today: string, regularOfCorrection?: { status: ProcessStatus }): ProcessGates {
  const terminal = process.status === 'CLOSED' || process.status === 'CANCELLED';
  const common: string[] = [];
  if (terminal) common.push(process.status === 'CLOSED' ? 'El proceso está cerrado definitivamente' : 'El proceso está anulado');
  if (process.paymentLockedAt) common.push('El proceso tiene pagos autorizados o enviados');
  const noCalendar = calendar ? [] : ['El período no tiene calendario de nómina para este empleador y régimen'];

  if (process.type === 'CORRECTION') {
    const reasons = [...common, ...noCalendar];
    if (!terminal && !['DRAFT', 'CALCULATED'].includes(process.status)) reasons.push(`Estado ${STATUS_LABELS[process.status]}: la corrección ya no admite cálculo`);
    if (regularOfCorrection && regularOfCorrection.status !== 'CLOSED') reasons.push('La nómina regular asociada no está cerrada');
    if (calendar) { const w = windowReason('Corrección', calendar.correctionFrom, calendar.correctionTo, today); if (w) reasons.push(w); }
    const notApplicable = ['No aplica a un proceso de corrección'];
    return { integration: gate(notApplicable), regularCalculation: gate(notApplicable), close: gate(notApplicable), correction: gate(reasons) };
  }

  const integration = [...common, ...noCalendar];
  if (!terminal && !['INTEGRATION_OPEN', 'CALCULATION_OPEN', 'CALCULATED'].includes(process.status)) {
    integration.push(`Estado ${STATUS_LABELS[process.status]}: la integración aún no se ha abierto`);
  }
  if (calendar) { const w = windowReason('Integración', calendar.integrationFrom, calendar.integrationTo, today); if (w) integration.push(w); }

  const calculation = [...common, ...noCalendar];
  if (!terminal && !['CALCULATION_OPEN', 'CALCULATED'].includes(process.status)) {
    calculation.push(`Estado ${STATUS_LABELS[process.status]}: el cálculo regular aún no se ha abierto`);
  }
  if (process.activeRunId) calculation.push('Hay una ejecución de cálculo en curso para este proceso');
  if (calendar) { const w = windowReason('Cálculo regular', calendar.regularFrom, calendar.regularTo, today); if (w) calculation.push(w); }

  const close = [...(terminal ? common.slice(0, 1) : []), ...noCalendar];
  if (!terminal && process.status !== 'CALCULATED') close.push(`Estado ${STATUS_LABELS[process.status]}: solo se cierra una nómina calculada`);
  if (process.activeRunId) close.push('Hay una ejecución de cálculo en curso para este proceso');
  if (calendar && today < dayOf(calendar.regularFrom)) close.push(`Cierre: la ventana de cálculo regular abre el ${dayOf(calendar.regularFrom)}`);

  const correction = [...noCalendar];
  if (process.status !== 'CLOSED') correction.push('Las correcciones requieren una nómina regular cerrada definitivamente');
  if (calendar) { const w = windowReason('Corrección', calendar.correctionFrom, calendar.correctionTo, today); if (w) correction.push(w); }

  return { integration: gate(integration), regularCalculation: gate(calculation), close: gate(close), correction: gate(correction) };
}
