import type { EventReason } from '../../api/types';

/** Motivo del evento desde el catálogo existente EventType/EventReason, agrupado por tipo de evento. */
export function ReasonSelect({
  reasons,
  value,
  onChange,
  disabled,
}: {
  reasons: EventReason[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const groups = new Map<string, EventReason[]>();
  for (const r of reasons) {
    const key = r.eventType?.name ?? 'Otros';
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return (
    <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <option value="">-- Sin motivo --</option>
      {[...groups.entries()].map(([group, items]) => (
        <optgroup key={group} label={group}>
          {items.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
