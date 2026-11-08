import { civil } from './AfpTab';

export interface AuditRow { id: string; action: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null; reason: string | null; performedBy: string; performedAt: string }

const ACTION: Record<string, string> = { ALTA: 'Alta', CIERRE_AUTOMATICO: 'Cierre automático', CORRECCION: 'Corrección', ANULACION: 'Anulación', ELIMINACION: 'Eliminación', SUSPENSION: 'Suspensión', REACTIVACION: 'Reactivación', SIMULACION: 'Simulación (sin efecto)', CREACION: 'Creación', MODIFICACION: 'Modificación', DESACTIVACION: 'Desactivación' };

const show = (k: string, v: unknown, names: Record<string, string>) => {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'string' && names[v]) return names[v];
  if (/^effective|Date$/.test(k) && typeof v === 'string') return civil(v.slice(0, 10));
  if (typeof v === 'boolean') return v ? 'Sí' : 'No';
  return String(v);
};

function changes(a: AuditRow, fields: Record<string, string>, names: Record<string, string>) {
  const before = a.before, after = a.after;
  const source = after ?? before;
  if (!source) return '—';
  const keys = Object.keys(fields).filter((k) => (before && after ? JSON.stringify(before[k]) !== JSON.stringify(after[k]) : source[k] !== null && source[k] !== undefined));
  if (!keys.length) return '—';
  return <ul className="compact">{keys.map((k) => <li key={k}>{fields[k]}: {before && after ? `${show(k, before[k], names)} → ` : ''}{show(k, source[k], names)}</li>)}</ul>;
}

/** Bitácora de un registro: usuario, fecha, operación, motivo y valores anteriores y nuevos. */
export function MaintainerAuditPanel({ title, items, fields, names = {}, onClose }: { title: string; items: AuditRow[]; fields: Record<string, string>; names?: Record<string, string>; onClose: () => void }) {
  return (
    <div className="card">
      <div className="page-header"><h3>Historial · {title}</h3><button type="button" className="secondary" onClick={onClose}>Cerrar</button></div>
      {items.length === 0 ? <p className="hint">Registro anterior a la bitácora: sin movimientos registrados.</p> : (
        <table className="table">
          <thead><tr><th>Fecha y hora</th><th>Operación</th><th>Usuario</th><th>Motivo</th><th>Cambios</th></tr></thead>
          <tbody>{items.map((a) => <tr key={a.id}><td>{new Date(a.performedAt).toLocaleString('es-CL')}</td><td>{ACTION[a.action] ?? a.action}</td><td>{a.performedBy}</td><td>{a.reason ?? '—'}</td><td>{changes(a, fields, names)}</td></tr>)}</tbody>
        </table>
      )}
    </div>
  );
}
