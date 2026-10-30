import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { RefOption } from './CriteriaBuilder';

type Row = { id: string; name?: string; title?: string; code?: string | null; firstName?: string; lastName?: string };
const label = (r: Row) => [r.code, r.name ?? r.title].filter(Boolean).join(' — ') || r.id;

/** Reemplaza en un texto (criterios o explicación) los identificadores de referencia por su código y nombre. */
export function withRefLabels(text: string, refs: Record<string, RefOption[]>): string {
  let out = text;
  for (const opts of Object.values(refs)) for (const o of opts) if (o.id.length > 6 && out.includes(o.id)) out = out.split(o.id).join(o.label);
  return out;
}

/** Opciones de las entidades referidas por las Clases de Datos (clave = referenceEntity del catálogo). */
export function useReferenceOptions() {
  const [refs, setRefs] = useState<Record<string, RefOption[]>>({});
  useEffect(() => {
    const sources: Array<[string, string]> = [
      ['LegalEntity', '/legal-entities'], ['LaborRegime', '/labor-regimes'], ['ContractType', '/contract-types'], ['StaffCategory', '/staff-categories'],
      ['Department', '/departments'], ['Position', '/positions'], ['CostCenter', '/cost-centers'], ['AfpEntity', '/afp-entities'], ['HealthInstitution', '/health-institutions'],
    ];
    Promise.all(sources.map(([key, path]) => api.get<Row[]>(path).then((rows) => [key, rows.map((r) => ({ id: r.id, label: label(r) }))] as const).catch(() => [key, []] as const)))
      .then((pairs) => setRefs(Object.fromEntries(pairs)));
  }, []);
  return refs;
}
