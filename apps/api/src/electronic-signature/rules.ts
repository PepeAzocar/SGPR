import { createHash } from 'node:crypto';

/**
 * GPR-FE — reglas puras de la firma electrónica (sin base de datos ni proveedor). Se prueban en
 * electronic-signature.spec.ts.
 */
export const ACTIVE_STATUSES = ['BORRADOR', 'PENDIENTE_APROBACION', 'APROBADA', 'EN_FIRMA'] as const;
export const FINAL_STATUSES = ['COMPLETADA', 'RECHAZADA', 'VENCIDA', 'ANULADA'] as const;
export const SIGNER_ROLES = ['COLABORADOR', 'REPRESENTANTE_LEGAL', 'RRHH', 'OTRO'] as const;
export const GENESIS_HASH = '0'.repeat(64);

export interface CircuitScope { id: string; code: string; legalEntityId: string | null; laborRegimeId: string | null; categoryId: string | null; documentKind: string | null; active: boolean }

/** Circuito aplicable: categoría > clase documental; empresa y régimen más específicos primero. */
export function resolveCircuit<T extends CircuitScope>(circuits: T[], doc: { categoryId: string; documentKind: string; legalEntityId: string; laborRegimeId: string | null }): T | null {
  const score = (c: T) => {
    if (!c.active) return -1;
    if (c.legalEntityId && c.legalEntityId !== doc.legalEntityId) return -1;
    if (c.laborRegimeId && c.laborRegimeId !== doc.laborRegimeId) return -1;
    let s: number;
    if (c.categoryId) { if (c.categoryId !== doc.categoryId) return -1; s = 4; }
    else if (c.documentKind) { if (c.documentKind !== doc.documentKind) return -1; s = 0; }
    else return -1;
    return s + (c.legalEntityId ? 2 : 0) + (c.laborRegimeId ? 1 : 0);
  };
  return circuits.map((c) => ({ c, s: score(c) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s || a.c.code.localeCompare(b.c.code))[0]?.c ?? null;
}

export interface Signer { id: string; stepOrder: number; required: boolean; status: string }

/**
 * Firmantes que se habilitan: en PARALELO todos los pendientes; en SECUENCIAL los del menor orden
 * cuyos firmantes obligatorios previos ya firmaron.
 */
export function signersToEnable(mode: string, signers: Signer[]): string[] {
  const pending = signers.filter((s) => s.status === 'PENDIENTE');
  if (mode === 'PARALELO') return pending.map((s) => s.id);
  // Los firmantes opcionales se habilitan en su turno pero no bloquean a los siguientes.
  const orders = [...new Set(signers.map((s) => s.stepOrder))].sort((a, b) => a - b);
  const out: string[] = [];
  for (const order of orders) {
    const group = signers.filter((s) => s.stepOrder === order);
    out.push(...group.filter((s) => s.status === 'PENDIENTE').map((s) => s.id));
    const done = group.every((s) => !s.required || s.status === 'FIRMADO');
    if (!done) break;
  }
  return out;
}

/** La solicitud se completa cuando todos los firmantes obligatorios firmaron. */
export function isComplete(signers: Signer[]) {
  return signers.length > 0 && signers.every((s) => !s.required || s.status === 'FIRMADO');
}

/** Transiciones de la solicitud (el estado del documento y el de su entrega son independientes). */
const TRANSITIONS: Record<string, string[]> = {
  BORRADOR: ['PENDIENTE_APROBACION', 'APROBADA', 'ANULADA'],
  PENDIENTE_APROBACION: ['APROBADA', 'RECHAZADA', 'ANULADA'],
  APROBADA: ['EN_FIRMA', 'ANULADA', 'ERROR'],
  EN_FIRMA: ['COMPLETADA', 'RECHAZADA', 'VENCIDA', 'ANULADA', 'ERROR'],
  ERROR: ['APROBADA', 'ANULADA'],
};
export function canTransition(from: string, to: string) {
  return (TRANSITIONS[from] ?? []).includes(to);
}

/** JSON canónico (claves ordenadas) para que el hash sea reproducible. */
export function canonical(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object') return `{${Object.keys(value as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

export interface ChainEvent { requestId: string; seq: number; eventType: string; occurredAt: Date; actor: string | null; source: string; participantId: string | null; detail: unknown }

/** hash(n) = SHA-256(hash(n-1) | evento canónico): alterar o quitar un evento rompe la cadena. */
export function chainHash(prevHash: string, e: ChainEvent) {
  const content = { requestId: e.requestId, seq: e.seq, eventType: e.eventType, occurredAt: e.occurredAt.toISOString(), actor: e.actor ?? null, source: e.source, participantId: e.participantId ?? null, detail: e.detail ?? null };
  return createHash('sha256').update(`${prevHash}|${canonical(content)}`).digest('hex');
}

/** Verifica la cadena completa de eventos de una solicitud. */
export function verifyChain(events: Array<ChainEvent & { prevHash: string; hash: string }>) {
  let prev = GENESIS_HASH;
  for (const [i, e] of [...events].sort((a, b) => a.seq - b.seq).entries()) {
    if (e.seq !== i + 1) return { ok: false, at: e.seq, reason: 'secuencia de eventos incompleta' };
    if (e.prevHash !== prev) return { ok: false, at: e.seq, reason: 'enlace con el evento anterior roto' };
    const expected = chainHash(prev, e);
    if (expected !== e.hash) return { ok: false, at: e.seq, reason: 'contenido del evento alterado' };
    prev = e.hash;
  }
  return { ok: true, lastHash: prev, events: events.length };
}
