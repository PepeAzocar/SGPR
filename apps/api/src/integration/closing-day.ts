const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Fecha de término de una vigencia que se reemplaza (B5): el día previo al inicio de
 * la nueva, según la convención de vigencias inclusivas del proyecto. Si la nueva
 * vigencia parte el mismo día o antes que la anterior, se conserva el criterio previo
 * (termina el día de inicio de la nueva): ese caso no se resuelve arbitrariamente y
 * queda visible como incidencia de integración para su regularización.
 */
export function closingDayFor(previousFrom: Date, newFrom: Date | string): Date {
  const next = new Date(typeof newFrom === 'string' ? `${newFrom.slice(0, 10)}T00:00:00.000Z` : newFrom);
  const dayBefore = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate()) - DAY_MS);
  return dayBefore.getTime() >= previousFrom.getTime() ? dayBefore : next;
}
