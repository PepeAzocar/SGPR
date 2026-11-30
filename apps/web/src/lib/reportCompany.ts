import { api } from '../api/client';

type Named = { id: string; name?: string | null };
let cached: Named[] | null = null;

/**
 * Nombre de la empresa activa para el membrete de los informes (id en localStorage «gpr_company»). Se busca
 * primero en las listas que la pantalla ya tiene; solo si no aparece se consulta una vez /me/companies
 * (las empresas autorizadas del usuario) y el resultado queda en memoria.
 */
export async function activeCompanyName(...known: Array<Named[] | undefined>): Promise<string | null> {
  let id = '';
  try { id = localStorage.getItem('gpr_company') ?? ''; } catch { /* preferencia opcional */ }
  if (!id) return null;
  for (const list of known) {
    const hit = list?.find((c) => c.id === id);
    if (hit?.name) return hit.name;
  }
  try { cached ??= await api.get<Named[]>('/me/companies'); } catch { return null; }
  return cached.find((c) => c.id === id)?.name ?? null;
}
