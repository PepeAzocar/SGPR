import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api/client';

export interface PersonHit { id: string; fullName: string; rut: string | null; situation: 'ACTIVO' | 'FUTURO_INGRESO' | 'DESVINCULADO' | 'SIN_CONTRATO'; companies: string[]; establishments: string[]; similarName: boolean }
const SITUATION: Record<PersonHit['situation'], string> = { ACTIVO: 'Activo', FUTURO_INGRESO: 'Futuro ingreso', DESVINCULADO: 'Desvinculado', SIN_CONTRATO: 'Sin contrato' };

/** Índice siguiente al navegar con flechas (circular); -1 sin resultados. */
export function moveIndex(current: number, delta: number, size: number) {
  if (!size) return -1;
  return (current + delta + size) % size;
}

/**
 * Buscador único de colaboradores (RUT parcial o nombres, sin distinguir tildes), con resultados
 * mientras se escribe, teclado y paginación. Entrega el identificador interno: el texto escrito
 * nunca se guarda. `name` agrega un campo oculto para formularios que leen FormData.
 */
export function PersonSearch({ label = 'Colaborador', value, onChange, name, legalEntityId, onlyActive = false, required = false, disabled = false, bare = false, includeUnassigned = false }: {
  /** bare: sin rótulo propio, para usarlo dentro de un <label> existente. */
  bare?: boolean;
  /** MREG-01: incluir personas aún sin relaciones laborales ni de honorarios (nueva contratación). */
  includeUnassigned?: boolean;
  label?: string; value: PersonHit | null; onChange: (p: PersonHit | null) => void; name?: string; legalEntityId?: string; onlyActive?: boolean; required?: boolean; disabled?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [items, setItems] = useState<PersonHit[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const seq = useRef(0);

  useEffect(() => {
    if (value) return;
    const q = text.trim();
    if (q.length < 2) { setItems([]); setHasMore(false); setState('idle'); return; }
    const mine = ++seq.current;
    setState('loading');
    const t = setTimeout(() => {
      const params = new URLSearchParams({ q, page: String(page), ...(legalEntityId ? { legalEntityId } : {}), ...(onlyActive ? { situation: 'ACTIVO' } : {}), ...(includeUnassigned ? { unassigned: 'true' } : {}) });
      api.get<{ items: PersonHit[]; hasMore: boolean }>(`/people/search?${params}`).then((r) => {
        if (mine !== seq.current) return;
        setItems((prev) => (page ? [...prev, ...r.items] : r.items)); setHasMore(r.hasMore); setState('idle'); setOpen(true); setActive((a) => (page ? a : r.items.length ? 0 : -1));
      }).catch(() => { if (mine === seq.current) setState('error'); });
    }, 250);
    return () => clearTimeout(t);
  }, [text, page, legalEntityId, onlyActive, value, includeUnassigned]);

  const pick = (p: PersonHit) => { onChange(p); setOpen(false); setText(''); setItems([]); setPage(0); };
  const listId = `${id}-lista`;
  const optionId = (i: number) => `${id}-op-${i}`;

  if (value) {
    return <div className="person-search">{!bare && <span className="person-search-label">{label}</span>}
      <div className="person-search-selected" role="status" aria-label={`${label} seleccionado`}>
        <strong>{value.fullName}</strong> · {value.rut ?? 'sin RUT'} · {SITUATION[value.situation]}{value.companies.length ? ` · ${value.companies.join(', ')}` : ''}
        {!disabled && <button type="button" className="btn" onClick={() => onChange(null)}>Cambiar</button>}
      </div>
      {name && <input type="hidden" name={name} value={value.id} />}
    </div>;
  }
  return <div className="person-search" style={{ position: 'relative' }}>
    {!bare && <label htmlFor={id}>{label}</label>}
    <input id={id} aria-label={bare ? label : undefined} type="search" autoComplete="off" disabled={disabled} required={required} placeholder="Buscar por RUT o nombre…" value={text}
      role="combobox" aria-expanded={open && items.length > 0} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={active >= 0 ? optionId(active) : undefined}
      onChange={(e) => { setText(e.target.value); setPage(0); }} onFocus={() => items.length && setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => moveIndex(a, 1, items.length)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => moveIndex(a, -1, items.length)); }
        else if (e.key === 'Enter') { if (open && active >= 0 && items[active]) { e.preventDefault(); pick(items[active]); } }
        else if (e.key === 'Escape') setOpen(false);
      }} />
    {state === 'loading' && <small className="hint" aria-live="polite"> Buscando…</small>}
    {state === 'error' && <small className="error" role="alert"> No fue posible buscar</small>}
    {text.trim().length >= 2 && state === 'idle' && open && !items.length && <small className="hint" role="status"> Sin coincidencias en los registros</small>}
    {open && items.length > 0 && <ul id={listId} role="listbox" className="person-search-results" style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, maxHeight: 280, overflowY: 'auto', background: 'var(--surface, #fff)', border: '1px solid #ccc', listStyle: 'none', margin: 0, padding: 0 }}>
      {items.map((p, i) => <li key={p.id} id={optionId(i)} role="option" aria-selected={i === active} onMouseDown={(e) => { e.preventDefault(); pick(p); }} onMouseEnter={() => setActive(i)}
        style={{ padding: '6px 8px', cursor: 'pointer', background: i === active ? 'rgba(0,0,0,0.08)' : undefined }}>
        <strong>{p.fullName}</strong> — {p.rut ?? 'sin RUT'} — {SITUATION[p.situation]}
        <div className="hint">{[p.companies.join(', '), p.establishments.join(', ')].filter(Boolean).join(' · ')}{p.similarName ? ' · Nombre similar: verifique el RUT' : ''}</div>
      </li>)}
      {hasMore && <li role="option" aria-selected={false} onMouseDown={(e) => { e.preventDefault(); setPage((n) => n + 1); }} style={{ padding: '6px 8px', cursor: 'pointer' }}>Ver más resultados…</li>}
    </ul>}
    {required && name && <input type="hidden" name={name} value="" />}
  </div>;
}

const UNKNOWN = (id: string): PersonHit => ({ id, fullName: 'Persona fuera de su alcance', rut: null, situation: 'SIN_CONTRATO', companies: [], establishments: [], similarName: false });

/**
 * Reemplazo directo de un <select> de colaboradores: guarda el identificador interno y entrega a
 * onChange un objeto con target.value, igual que el <select> que sustituye. Busca en el servidor con
 * alcance por empresa; emptyLabel indica qué significa dejarlo vacío (p. ej. «Todos»).
 */
export function PersonField({ value, onChange, emptyLabel, required = false, disabled = false, onlyActive = false, legalEntityId, label = 'Colaborador', includeUnassigned = false }: {
  value: string | null | undefined; onChange: (e: { target: { value: string } }) => void; emptyLabel?: string; required?: boolean; disabled?: boolean; onlyActive?: boolean; legalEntityId?: string; label?: string; includeUnassigned?: boolean;
}) {
  const [hit, setHit] = useState<PersonHit | null>(null);
  useEffect(() => {
    if (!value) { setHit(null); return; }
    if (hit?.id === value) return;
    api.get<PersonHit[]>(`/people/brief?ids=${encodeURIComponent(value)}${includeUnassigned ? '&unassigned=true' : ''}`).then((r) => setHit(r[0] ?? UNKNOWN(value))).catch(() => setHit(UNKNOWN(value)));
  }, [value, hit?.id, includeUnassigned]);
  return <span style={{ display: 'block' }}>
    <PersonSearch bare label={label} value={value ? hit : null} required={required} disabled={disabled} onlyActive={onlyActive} legalEntityId={legalEntityId} includeUnassigned={includeUnassigned} onChange={(p) => { setHit(p); onChange({ target: { value: p?.id ?? '' } }); }} />
    {!value && emptyLabel && <small className="hint">Vacío: {emptyLabel}</small>}
  </span>;
}
