/**
 * Motor parametrizable — constructor de criterios sobre Clases de Datos: grupos AND/OR anidados
 * y condiciones { elemento, operador, valor }. Nunca SQL ni código: solo elementos del catálogo.
 */
export interface CatalogItem { code: string; name: string; valueType: string; dataClass: string; dataClassName: string; derived?: boolean; referenceEntity?: string | null; allowedValues?: string[] }
export interface Leaf { item: string; operator: string; value?: string | number | null; value2?: string | number | null; values?: string[]; label?: string }
export interface Group { op: 'AND' | 'OR'; items: Array<Leaf | Group> }
export type Node = Leaf | Group;
export const isGroup = (n: Node): n is Group => (n as Group).op === 'AND' || (n as Group).op === 'OR';
export const emptyGroup = (): Group => ({ op: 'AND', items: [] });

const NUMERIC = ['DECIMAL', 'INTEGER'];
const operatorsFor = (t?: string) => (NUMERIC.includes(t ?? '') || t === 'DATE' ? ['=', '!=', '>', '<', '>=', '<=', 'ENTRE', 'EN', 'NO EN', 'EXISTE', 'NO EXISTE'] : t === 'BOOLEAN' ? ['=', 'EXISTE', 'NO EXISTE'] : ['=', '!=', 'EN', 'NO EN', 'EXISTE', 'NO EXISTE']);

export interface RefOption { id: string; label: string }

function LeafEditor({ leaf, items, refs, onChange, onRemove }: { leaf: Leaf; items: CatalogItem[]; refs: Record<string, RefOption[]>; onChange: (l: Leaf) => void; onRemove: () => void }) {
  const meta = items.find((i) => i.code === leaf.item);
  const ops = operatorsFor(meta?.valueType);
  const options = meta?.referenceEntity ? refs[meta.referenceEntity] : meta?.code.startsWith('DER.UNIDAD') ? refs.Department : undefined;
  const input = (value: string | number | null | undefined, set: (v: string) => void) => (
    options ? (
      <select value={String(value ?? '')} onChange={(e) => set(e.target.value)}><option value="">—</option>{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
    ) : meta?.valueType === 'BOOLEAN' ? (
      <select value={String(value ?? '')} onChange={(e) => set(e.target.value)}><option value="">—</option><option value="true">Sí</option><option value="false">No</option></select>
    ) : (
      <input type={meta?.valueType === 'DATE' ? 'date' : NUMERIC.includes(meta?.valueType ?? '') ? 'number' : 'text'} value={String(value ?? '')} onChange={(e) => set(e.target.value)} />
    )
  );
  return (
    <div className="form-grid" style={{ alignItems: 'end' }}>
      <label>Elemento
        <select value={leaf.item} onChange={(e) => onChange({ item: e.target.value, operator: '=', value: '' })}>
          <option value="">Seleccionar…</option>
          {[...new Set(items.map((i) => i.dataClass))].map((dc) => (
            <optgroup key={dc} label={`${dc} — ${items.find((i) => i.dataClass === dc)?.dataClassName}`}>
              {items.filter((i) => i.dataClass === dc).map((i) => <option key={i.code} value={i.code}>{i.code} · {i.name}</option>)}
            </optgroup>
          ))}
        </select>
      </label>
      <label>Operador
        <select value={leaf.operator} onChange={(e) => onChange({ ...leaf, operator: e.target.value })}>{ops.map((o) => <option key={o} value={o}>{o}</option>)}</select>
      </label>
      {['EXISTE', 'NO EXISTE'].includes(leaf.operator) ? <span className="hint">sin valor</span>
        : leaf.operator === 'EN' || leaf.operator === 'NO EN' ? (
          options ? (
            <label>Valores<select multiple size={4} value={leaf.values ?? []} onChange={(e) => onChange({ ...leaf, values: [...e.target.selectedOptions].map((o) => o.value) })}>{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
          ) : <label>Valores (separados por coma)<input value={(leaf.values ?? []).join(',')} onChange={(e) => onChange({ ...leaf, values: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /></label>
        ) : leaf.operator === 'ENTRE' ? (
          <><label>Desde{input(leaf.value, (v) => onChange({ ...leaf, value: v }))}</label><label>Hasta{input(leaf.value2, (v) => onChange({ ...leaf, value2: v }))}</label></>
        ) : <label>Valor{input(leaf.value, (v) => onChange({ ...leaf, value: v }))}</label>}
      <div className="form-actions"><button type="button" className="secondary" onClick={onRemove}>Quitar</button></div>
    </div>
  );
}

export function CriteriaBuilder({ node, items, refs, onChange, onRemove, depth = 0 }: { node: Group; items: CatalogItem[]; refs: Record<string, RefOption[]>; onChange: (g: Group) => void; onRemove?: () => void; depth?: number }) {
  const set = (i: number, n: Node | null) => onChange({ ...node, items: n ? node.items.map((x, j) => (j === i ? n : x)) : node.items.filter((_, j) => j !== i) });
  return (
    <div className="card" style={{ borderLeft: `3px solid ${node.op === 'AND' ? '#1f4e9c' : '#9a5b00'}`, marginLeft: depth ? 12 : 0 }}>
      <div className="row-actions">
        <label>Se cumple si
          <select value={node.op} onChange={(e) => onChange({ ...node, op: e.target.value as 'AND' | 'OR' })}>
            <option value="AND">todas las condiciones (AND)</option><option value="OR">alguna condición (OR)</option>
          </select>
        </label>
        <button type="button" onClick={() => onChange({ ...node, items: [...node.items, { item: '', operator: '=', value: '' }] })}>Agregar condición</button>
        {depth < 4 && <button type="button" onClick={() => onChange({ ...node, items: [...node.items, { op: node.op === 'AND' ? 'OR' : 'AND', items: [] }] })}>Agregar grupo</button>}
        {onRemove && <button type="button" className="secondary" onClick={onRemove}>Quitar grupo</button>}
      </div>
      {!node.items.length && <p className="hint">Sin condiciones.</p>}
      {node.items.map((n, i) => isGroup(n)
        ? <CriteriaBuilder key={i} node={n} items={items} refs={refs} depth={depth + 1} onChange={(g) => set(i, g)} onRemove={() => set(i, null)} />
        : <LeafEditor key={i} leaf={n} items={items} refs={refs} onChange={(l) => set(i, l)} onRemove={() => set(i, null)} />)}
    </div>
  );
}

/** Texto legible de un árbol de criterios. */
export function describeCriteria(n: Node | null | undefined): string {
  if (!n) return '—';
  if (isGroup(n)) return n.items.length ? `(${n.items.map(describeCriteria).join(n.op === 'AND' ? ' Y ' : ' O ')})` : '(sin condiciones)';
  const v = n.operator === 'ENTRE' ? `${n.value} y ${n.value2}` : n.operator === 'EN' || n.operator === 'NO EN' ? `[${(n.values ?? []).join(', ')}]` : n.operator === 'EXISTE' || n.operator === 'NO EXISTE' ? '' : String(n.value ?? '');
  return `${n.item} ${n.operator} ${v}`.trim();
}
