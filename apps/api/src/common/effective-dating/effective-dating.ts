import { BadRequestException, ConflictException } from '@nestjs/common';

/**
 * Patrón común para registros asociados a Persona con vigencia temporal
 * (domicilios, teléfonos y los mantenedores que se agreguen después).
 *
 * - Las fechas son días calendario: se guardan como medianoche UTC.
 * - effectiveTo = null significa vigencia abierta; ambos extremos son inclusivos.
 * - Nunca se reemplaza un registro: un cambio normal cierra el anterior el día
 *   previo al inicio del nuevo y conserva la historia.
 */
export interface EffectivePeriod {
  id: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function toDay(value: string | Date): Date {
  const date = typeof value === 'string' ? new Date(value.slice(0, 10)) : value;
  if (Number.isNaN(date.getTime())) throw new BadRequestException('Fecha inválida');
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function formatDay(date: Date | null): string {
  if (!date) return 'vigente';
  const iso = date.toISOString().slice(0, 10);
  return `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
}

export function assertValidRange(from: Date, to: Date | null): void {
  if (to && to.getTime() < from.getTime()) {
    throw new BadRequestException('La fecha "vigente hasta" no puede ser anterior a la fecha "vigente desde"');
  }
}

export function periodsOverlap(a: Pick<EffectivePeriod, 'effectiveFrom' | 'effectiveTo'>, b: Pick<EffectivePeriod, 'effectiveFrom' | 'effectiveTo'>): boolean {
  const aEnd = a.effectiveTo?.getTime() ?? Infinity;
  const bEnd = b.effectiveTo?.getTime() ?? Infinity;
  return a.effectiveFrom.getTime() <= bEnd && b.effectiveFrom.getTime() <= aEnd;
}

export function isEffectiveOn(period: Pick<EffectivePeriod, 'effectiveFrom' | 'effectiveTo'>, day: Date): boolean {
  return periodsOverlap(period, { effectiveFrom: day, effectiveTo: day });
}

/**
 * Valida un registro nuevo o corregido frente a los demás registros activos del
 * mismo ámbito (misma persona y mismo tipo).
 *
 * Solo para altas (allowCloseOpen): si existe un registro abierto que comenzó
 * antes, se propone cerrarlo el día anterior al inicio del nuevo (cambio normal).
 * Cualquier otro solapamiento es incompatible y se rechaza.
 */
export function planEffectiveChange(
  siblings: EffectivePeriod[],
  candidate: Omit<EffectivePeriod, 'id'> & { id?: string },
  options: { allowCloseOpen: boolean; label: string },
): { close?: { id: string; effectiveTo: Date } } {
  assertValidRange(candidate.effectiveFrom, candidate.effectiveTo);
  const others = siblings.filter((s) => s.id !== candidate.id);

  let close: { id: string; effectiveTo: Date } | undefined;
  if (options.allowCloseOpen) {
    const open = others.find((s) => s.effectiveTo === null && s.effectiveFrom.getTime() < candidate.effectiveFrom.getTime());
    if (open) close = { id: open.id, effectiveTo: new Date(candidate.effectiveFrom.getTime() - DAY_MS) };
  }

  const conflict = others
    .map((s) => (close && s.id === close.id ? { ...s, effectiveTo: close.effectiveTo } : s))
    .find((s) => periodsOverlap(s, candidate));
  if (conflict) {
    throw new ConflictException(
      `El período ${formatDay(candidate.effectiveFrom)} → ${formatDay(candidate.effectiveTo)} se superpone con otro ${options.label} ` +
        `del mismo tipo (${formatDay(conflict.effectiveFrom)} → ${formatDay(conflict.effectiveTo)}). Ajuste las fechas de vigencia.`,
    );
  }
  return { close };
}

/** Filtro Prisma: registros activos vigentes en un día dado. */
export function effectiveOnWhere(day: Date) {
  return {
    status: 'ACTIVE' as const,
    effectiveFrom: { lte: day },
    OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }],
  };
}
