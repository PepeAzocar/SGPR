/**
 * Relación laboral de un contrato (PROC-002, casos de borde del Seguro de cesantía).
 *
 * Una relación laboral es la secuencia de contratos del trabajador con el MISMO empleador
 * sin interrupción y con continuidad acreditada. Antecedentes verificables en GPR:
 *  - motivo del contrato: INGRESO / REINGRESO (HIRE, REHIRE) inicia una relación nueva;
 *    RENOVACIÓN / CONVERSIÓN A INDEFINIDO (CONTRACT_RENEWAL) la continúa;
 *  - contigüidad: el contrato anterior del mismo empleador termina el día previo (o se
 *    superpone) al inicio del nuevo;
 *  - término del contrato anterior: un término por renuncia, despido, mutuo acuerdo u otro
 *    distinto del vencimiento del plazo o la conclusión de la obra contradice la continuidad.
 * Sin antecedente suficiente la continuidad es NO_ACREDITADA (no se supone) y el inicio es
 * el más antiguo plausible (como si la relación fuera continua): el consumidor decide si la
 * diferencia con el inicio del contrato cambia el resultado (y entonces no se supone).
 * La antigüedad reconocida (bienios) y la historia con otros empleadores no forman parte de
 * la relación.
 */
export type Day = string;
export type Continuity = 'NUEVA' | 'CONTINUA' | 'NO_ACREDITADA';

export interface RelationshipContract {
  id: string; legalEntityId: string; start: Day; end: Day | null;
  /** Tipo y motivo del evento de alta del contrato (p. ej. HIRE/INGRESO, CONTRACT_RENEWAL/CONVERSION_A_INDEFINIDO). */
  eventType: string | null; eventReason: string | null;
  /** Motivo del término registrado para el contrato (evento TERMINATION), si existe. */
  terminationReason: string | null;
}
export interface Relationship { start: Day; continuity: Continuity; chain: string[]; detail: string }

const OPEN = '9999-01-01';
const next = (d: Day) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** Términos compatibles con la continuación de la relación (renovación o conversión del contrato). */
const CONTINUABLE_TERMINATIONS = new Set(['VENCIMIENTO_DE_PLAZO', 'CONCLUSION_DE_OBRA_O_FAENA']);

export function employmentRelationship(target: RelationshipContract, all: RelationshipContract[], seen = new Set<string>()): Relationship {
  seen.add(target.id);
  const own = { start: target.start, chain: [target.id] };
  if (target.eventType === 'HIRE' || target.eventType === 'REHIRE') {
    return { ...own, continuity: 'NUEVA', detail: `Contrato con motivo ${target.eventType}/${target.eventReason ?? '—'}: inicia una relación laboral` };
  }
  // Contrato anterior del mismo empleador, contiguo o superpuesto al inicio.
  const prev = all
    .filter((p) => !seen.has(p.id) && p.legalEntityId === target.legalEntityId && p.start < target.start && p.end !== null && p.end < OPEN && next(p.end) >= target.start)
    .sort((a, b) => (a.end! < b.end! ? 1 : -1))[0];
  if (target.eventType !== 'CONTRACT_RENEWAL') {
    return prev
      ? { start: employmentRelationship(prev, all, seen).start, chain: [target.id], continuity: 'NO_ACREDITADA', detail: `Existe un contrato anterior contiguo del mismo empleador pero el contrato no registra motivo de renovación o conversión (${target.eventType ?? 'sin motivo'})` }
      : { ...own, continuity: 'NUEVA', detail: 'Sin contrato anterior contiguo del mismo empleador registrado en GPR' };
  }
  if (!prev) return { ...own, continuity: 'NO_ACREDITADA', detail: 'Renovación o conversión sin contrato anterior contiguo del mismo empleador registrado en GPR' };
  if (prev.terminationReason && !CONTINUABLE_TERMINATIONS.has(prev.terminationReason)) {
    return { start: employmentRelationship(prev, all, seen).start, chain: [target.id], continuity: 'NO_ACREDITADA', detail: `Antecedentes contradictorios: renovación tras un término por ${prev.terminationReason} del contrato anterior` };
  }
  const before = employmentRelationship(prev, all, seen);
  return {
    start: before.start, chain: [...before.chain, target.id],
    continuity: before.continuity === 'NO_ACREDITADA' ? 'NO_ACREDITADA' : 'CONTINUA',
    detail: before.continuity === 'NO_ACREDITADA' ? `Continúa una relación cuyo origen no está acreditado: ${before.detail}` : `Continúa la relación iniciada el ${before.start} (${target.eventReason ?? 'renovación'})`,
  };
}
