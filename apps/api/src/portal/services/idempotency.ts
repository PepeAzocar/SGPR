/**
 * ARQ-PORTAL-02 · E-4: reglas de la clave de idempotencia de una solicitud.
 *
 * Una clave identifica UNA operación de UN usuario. Si se repite (reintento, doble clic, reenvío tras
 * una caída o dos peticiones simultáneas), se devuelve el resultado de la operación original; si la misma
 * clave llega con otro usuario, otro colaborador u otros datos, se rechaza sin revelar la solicitud previa.
 */
export interface IdemPrior { employeeId: string; requestedByUserId: string | null; typeCode: string; startDate: string; endDate: string; legalEntityId: string }
export interface IdemIncoming { employeeId: string; userId: string; typeCode: string; startDate: string; endDate: string; legalEntityId?: string | null }

export const IDEMPOTENCY_CONFLICT = 'La clave de idempotencia ya fue utilizada para otra operación. Genera una nueva solicitud.';

export function sameOperation(prior: IdemPrior, incoming: IdemIncoming): boolean {
  return prior.employeeId === incoming.employeeId
    && prior.requestedByUserId === incoming.userId
    && prior.typeCode === incoming.typeCode
    && prior.startDate === incoming.startDate
    && prior.endDate === incoming.endDate
    && (!incoming.legalEntityId || prior.legalEntityId === incoming.legalEntityId);
}

/** Clave admitida: imprimible, sin espacios, entre 8 y 80 caracteres (p. ej. un UUID generado por el cliente). */
export function validKey(key: string | undefined | null): boolean {
  return !!key && /^[A-Za-z0-9._:-]{8,80}$/.test(key);
}
