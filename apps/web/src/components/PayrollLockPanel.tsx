import { Link } from 'react-router-dom';
import { useCan } from '../lib/documentFiles';
import { useAuth } from '../auth/AuthContext';

export interface PayrollLock {
  year: number; month: number; period: string; processId: string | null; processType: string | null; correctionNumber: number | null;
  nomina: string; state: 'CALCULATED' | 'APPROVED' | 'CLOSED'; stateLabel: string; paymentLocked: boolean; blocking: boolean;
}

const EFFECT: Record<PayrollLock['state'], string> = {
  CLOSED: 'Liquidación definitiva: no admite modificación directa.',
  APPROVED: 'Aprobada y aún sin cerrar: cambiar el antecedente la dejaría desalineada.',
  CALCULATED: 'No impide modificar: si cambia el antecedente, esta nómina debe recalcularse.',
};
const BADGE: Record<PayrollLock['state'], string> = { CLOSED: 'finished', APPROVED: 'pending', CALCULATED: 'active' };

/** Primer día del mes siguiente a la última nómina que bloquea (AAAA-MM-DD). */
export function firstOpenDay(locks: PayrollLock[]) {
  const last = locks.filter((l) => l.blocking).reduce((m, l) => (l.period > m ? l.period : m), '');
  if (!last) return '';
  const [y, m] = last.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

/** Candado de la fila: abre el detalle. Sin bloqueo real se muestra como aviso, no como candado. */
export function LockButton({ locks, onOpen }: { locks: PayrollLock[]; onOpen: () => void }) {
  if (!locks.length) return null;
  const blocking = locks.some((l) => l.blocking);
  const text = locks.map((l) => `${l.nomina} ${l.period}: ${l.stateLabel}`).join(' · ');
  return <button type="button" className="secondary" aria-label={`${blocking ? 'Registro protegido' : 'Usado en cálculo'}. ${text}`} title={text} onClick={onOpen}>{blocking ? '🔒' : 'ℹ️'} {blocking ? 'Protegido' : 'Calculado'}</button>;
}

/**
 * Motivo del bloqueo: período, nómina y estado real, con solo las acciones que existen para este registro.
 * «Crear nueva vigencia» y «Simular» aparecen únicamente si la pantalla entrega la acción.
 */
export function PayrollLockPanel({ subject, locks, regularize, onSimulate, onNewValidity, onClose }: { subject: string; locks: PayrollLock[]; regularize?: { type: string; id: string }; onSimulate?: () => void; onNewValidity?: (day: string) => void; onClose?: () => void }) {
  const can = useCan();
  // El permiso se exige sin excepción por rol: se muestra solo a quien realmente puede solicitar.
  const canRegularize = !!regularize && locks.some((l) => l.blocking) && (useAuth().user?.permissions ?? []).includes('payroll.regularization.request');
  const firstBlocking = locks.filter((l) => l.blocking).map((l) => l.period).sort()[0];
  const canView = can('payroll.view') || can('payroll.manage');
  const blocking = locks.some((l) => l.blocking);
  const closed = locks.some((l) => l.state === 'CLOSED');
  const day = firstOpenDay(locks);
  const link = (l: PayrollLock) => (l.processType === 'CORRECTION' && l.processId ? `/payroll-corrections/${l.processId}` : '/payroll-processes');
  return (
    <section className="card" style={{ gridColumn: '1 / -1' }} aria-label="Detalle del bloqueo">
      <div className="page-header">
        <h3>{blocking ? 'Registro protegido' : 'Registro usado en un cálculo'} · {subject}</h3>
        {onClose && <button type="button" className="secondary" onClick={onClose}>Cerrar detalle</button>}
      </div>
      <p>{blocking ? 'Este antecedente se usó en las nóminas indicadas. Sus datos que afectan el cálculo no se pueden modificar; las observaciones sí.' : 'Este antecedente se usó en un cálculo que todavía no se aprueba. Se puede modificar.'}</p>
      <table className="table">
        <thead><tr><th>Período</th><th>Nómina</th><th>Estado</th><th>Efecto</th>{canView && <th>Consultar</th>}</tr></thead>
        <tbody>
          {locks.map((l) => (
            <tr key={`${l.processId ?? l.period}`}>
              <td>{l.period}</td><td>{l.nomina}</td>
              <td><span className={`badge ${BADGE[l.state]}`}>{l.stateLabel}</span>{l.paymentLocked && ' · con pagos autorizados'}</td>
              <td>{EFFECT[l.state]}</td>
              {canView && <td><Link to={link(l)}>Ver nómina</Link></td>}
            </tr>
          ))}
        </tbody>
      </table>
      {closed && <p className="hint">Un período cerrado no admite modificación directa: el cambio exige una regularización autorizada en dos niveles y una nómina de corrección nueva.{!canRegularize && ' Su cuenta no tiene permiso para solicitarla.'}</p>}
      {locks.some((l) => l.state === 'APPROVED' && l.processType === 'CORRECTION') && <p className="hint">Una corrección aprobada solo puede cerrarse: no admite anulación ni vuelta a revisión.</p>}
      {(onSimulate || (onNewValidity && day) || canRegularize) && (
        <div className="row-actions">
          {onSimulate && <button type="button" className="secondary" onClick={onSimulate}>Simular</button>}
          {canRegularize && <Link className="btn" to={`/payroll-regularizations/new?type=${regularize!.type}&id=${regularize!.id}&period=${firstBlocking}`}>Regularizar</Link>}
          {onNewValidity && day && <button type="button" onClick={() => onNewValidity(day)}>Crear nueva vigencia desde {day.split('-').reverse().join('-')}</button>}
        </div>
      )}
    </section>
  );
}
