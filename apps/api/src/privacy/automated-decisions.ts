import type { Prisma } from '../generated/prisma/client.js';

/**
 * Ley 21.719 art. 8° bis: registra una decisión automatizada relevante (p. ej. una liquidación que el
 * motor bloquea) con su explicación legible, para que el titular pueda conocerla y pedir revisión humana.
 * No cambia el resultado del cálculo: solo deja constancia.
 */
export function recordAutomatedDecision(tx: Pick<Prisma.TransactionClient, 'dpAutomatedDecision'>, d: { employeeId: string; kind: string; referenceId: string; reasons: string[]; legalEntityId?: string | null }) {
  if (!d.reasons.length) return Promise.resolve(null);
  return tx.dpAutomatedDecision.create({ data: { employeeId: d.employeeId, legalEntityId: d.legalEntityId ?? null, kind: d.kind, referenceId: d.referenceId, explanation: d.reasons.join(' · ').slice(0, 4000) } });
}
