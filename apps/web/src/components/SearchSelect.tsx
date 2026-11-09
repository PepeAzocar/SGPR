import { Children, isValidElement, useId, useMemo, useState, type ReactElement, type ReactNode } from 'react';

const FROM = 'áàäâãéèëêíìïîóòöôõúùüûñç', TO = 'aaaaaeeeeiiiiooooouuuunc';
/** Igual que el buscador del servidor: sin mayúsculas ni tildes. */
export const normalizeText = (v: string) => [...v.toLowerCase()].map((c) => { const i = FROM.indexOf(c); return i >= 0 ? TO[i] : c; }).join('').replace(/\s+/g, ' ').trim();
/** Coincide si cada palabra escrita aparece en la etiqueta (RUT sin puntos ni guion también). */
export function matches(label: string, query: string) {
  const text = normalizeText(label), compact = text.replace(/[.\-]/g, '');
  return normalizeText(query).split(' ').filter(Boolean).every((w) => text.includes(w) || compact.includes(w.replace(/[.\-]/g, '')));
}

export interface Opt { value: string; label: string }
type OptionProps = { value?: string | number; children?: ReactNode };
const textOf = (n: ReactNode): string => (typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(textOf).join('') : isValidElement<{ children?: ReactNode }>(n) ? textOf(n.props.children) : '');
/** Lee las <option> hijas (también dentro de fragmentos y arreglos), como lo haría un <select>. */
export function optionsOf(children: ReactNode): Opt[] {
  const out: Opt[] = [];
  const walk = (n: ReactNode) => Children.forEach(n, (c) => {
    if (!isValidElement(c)) return;
    const el = c as ReactElement<OptionProps & { children?: ReactNode }>;
    if (el.type === 'option') out.push({ value: String(el.props.value ?? textOf(el.props.children)), label: textOf(el.props.children) });
    else walk(el.props.children);
  });
  walk(children);
  return out;
}

type ChangeLike = { target: { value: string; selectedOptions: Array<{ value: string }> } };
const LIMIT = 50;

/**
 * Reemplazo directo de <select> con búsqueda mientras se escribe y teclado, para listas ya acotadas
 * (colaboradores de un proceso, establecimientos, centros de costos, usuarios). Entrega a onChange un
 * objeto con target.value y target.selectedOptions, igual que un <select>: la lógica existente no cambia.
 */
export function SearchSelect({ value, onChange, multiple = false, required = false, disabled = false, name, children, placeholder = 'Escriba para buscar…', 'aria-label': ariaLabel }: {
  value: string | string[] | undefined; onChange: (e: ChangeLike) => void; multiple?: boolean; required?: boolean; disabled?: boolean; name?: string; size?: number; children: ReactNode; placeholder?: string; 'aria-label'?: string;
}) {
  const id = useId();
  const all = useMemo(() => optionsOf(children), [children]);
  const empty = all.find((o) => o.value === '');
  const options = all.filter((o) => o.value !== '');
  const selected = multiple ? (Array.isArray(value) ? value : []) : value ? [String(value)] : [];
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const found = options.filter((o) => !text.trim() || matches(o.label, text));
  const shown = found.slice(0, LIMIT);
  const emit = (values: string[]) => onChange({ target: { value: values[0] ?? '', selectedOptions: values.map((v) => ({ value: v })) } });
  const pick = (o: Opt) => { if (multiple) emit(selected.includes(o.value) ? selected.filter((v) => v !== o.value) : [...selected, o.value]); else { emit([o.value]); setOpen(false); } setText(''); };
  const label = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  const listId = `${id}-lista`;
  return <span className="search-select" style={{ position: 'relative', display: 'block' }}>
    {multiple && selected.length > 0 && <span style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 4 }}>{selected.map((v) => <span key={v} className="badge">{label(v)} {!disabled && <button type="button" aria-label={`Quitar ${label(v)}`} onClick={() => emit(selected.filter((x) => x !== v))}>×</button>}</span>)}</span>}
    {!multiple && selected.length > 0 && !open ? <span role="status" style={{ display: 'flex', gap: 6, alignItems: 'center' }}><strong>{label(selected[0])}</strong>{!disabled && <button type="button" className="btn" onClick={() => { setOpen(true); }}>Cambiar</button>}{!disabled && !required && <button type="button" className="btn" onClick={() => emit([])}>{empty?.label || 'Quitar'}</button>}</span> :
      <input type="search" autoComplete="off" disabled={disabled} required={required && selected.length === 0} placeholder={!multiple && empty?.label ? `${empty.label} · ${placeholder}` : placeholder} value={text} aria-label={ariaLabel}
        role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={open && shown[active] ? `${id}-op-${active}` : undefined}
        onChange={(e) => { setText(e.target.value); setOpen(true); setActive(0); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => (shown.length ? (a + 1) % shown.length : 0)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (shown.length ? (a - 1 + shown.length) % shown.length : 0)); }
          else if (e.key === 'Enter') { if (open && shown[active]) { e.preventDefault(); pick(shown[active]); } }
          else if (e.key === 'Escape') setOpen(false);
        }} />}
    {open && !disabled && <ul id={listId} role="listbox" aria-multiselectable={multiple || undefined} style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, maxHeight: 260, overflowY: 'auto', background: 'var(--surface, #fff)', border: '1px solid #ccc', listStyle: 'none', margin: 0, padding: 0 }}>
      {shown.map((o, i) => <li key={o.value} id={`${id}-op-${i}`} role="option" aria-selected={selected.includes(o.value)} onMouseDown={(e) => { e.preventDefault(); pick(o); }} onMouseEnter={() => setActive(i)} style={{ padding: '5px 8px', cursor: 'pointer', background: i === active ? 'rgba(0,0,0,0.08)' : undefined, fontWeight: selected.includes(o.value) ? 600 : undefined }}>{multiple ? (selected.includes(o.value) ? '✓ ' : '') : ''}{o.label}</li>)}
      {!found.length && <li role="option" aria-selected={false} aria-disabled style={{ padding: '5px 8px' }} className="hint">Sin coincidencias</li>}
      {found.length > LIMIT && <li role="option" aria-selected={false} aria-disabled style={{ padding: '5px 8px' }} className="hint">{found.length - LIMIT} más: siga escribiendo para acotar</li>}
    </ul>}
    {name && selected.map((v) => <input key={v} type="hidden" name={name} value={v} />)}
  </span>;
}
