/**
 * REG-POS — Selección múltiple con casillas de verificación: cada opción se marca y desmarca con un clic (sin Ctrl),
 * y el operador ve siempre qué quedó seleccionado. Las opciones bloqueadas se muestran marcadas y deshabilitadas
 * con su motivo; «Quitar selección» vacía la lista (lo que cada formulario interprete como «sin selección»).
 */
export type CheckOption = { value: string; label: string; note?: string };

export function CheckList({ legend, options, selected, onChange, onToggle, locked = [], lockedNote, emptyText = 'Sin selección', hint }: {
  legend: string;
  options: CheckOption[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
  /** Regla propia al marcar/desmarcar (por defecto, alterna la opción). */
  onToggle?: (value: string) => string[];
  locked?: readonly string[];
  lockedNote?: string;
  emptyText?: string;
  hint?: string;
}) {
  const toggle = (v: string) => onChange(onToggle ? onToggle(v) : selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  const names = options.filter((o) => selected.includes(o.value)).map((o) => o.label);
  const clearable = selected.length > 0;
  return (
    <fieldset className="check-list" style={{ gridColumn: '1 / -1', border: '1px solid var(--border)', borderRadius: 8, padding: '0.6rem 0.8rem', margin: 0, minWidth: 0 }}>
      <legend style={{ fontSize: '0.875rem', fontWeight: 500, color: 'var(--text-muted)', padding: '0 0.3rem' }}>{legend}</legend>
      {hint && <p className="hint" style={{ margin: '0 0 0.4rem' }}>{hint}</p>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '0.3rem 1rem' }}>
        {options.map((o) => {
          const isLocked = locked.includes(o.value) && selected.includes(o.value);
          return (
            <label key={o.value} title={isLocked ? lockedNote : undefined} style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-start', gap: '0.45rem', fontWeight: 400, cursor: isLocked ? 'not-allowed' : 'pointer' }}>
              <input type="checkbox" checked={selected.includes(o.value)} disabled={isLocked} onChange={() => toggle(o.value)} style={{ marginTop: 2 }} />
              <span>{o.label}{o.note && <small style={{ color: 'var(--text-muted)' }}> · {o.note}</small>}{isLocked && lockedNote && <small style={{ color: 'var(--text-muted)' }}> · {lockedNote}</small>}</span>
            </label>
          );
        })}
        {!options.length && <small className="empty">No hay opciones disponibles</small>}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'center', marginTop: '0.5rem' }}>
        <small aria-live="polite"><strong>{names.length ? `Seleccionados (${names.length}):` : emptyText}</strong>{names.length ? ` ${names.join(', ')}` : ''}</small>
        {clearable && <button type="button" className="btn" style={{ flex: 'none' }} onClick={() => onChange([])}>Quitar selección</button>}
      </div>
    </fieldset>
  );
}
