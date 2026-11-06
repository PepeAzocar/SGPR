import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { days, fmtDateTime, fmtDay, portalApi, errorText, type RequestDetail } from './portalApi';

export function PageHead({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return <div className="pp-head"><div><h1>{title}</h1>{subtitle && <p className="pp-muted">{subtitle}</p>}</div>{actions && <div className="pp-head-actions">{actions}</div>}</div>;
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: string; tone?: 'primary' | 'ok' | 'warn' | 'muted' }) {
  return <div className={`pp-stat ${tone ?? ''}`}><span className="pp-stat-label">{label}</span><strong className="pp-stat-value">{value}</strong>{hint && <span className="pp-stat-hint">{hint}</span>}</div>;
}

export function Card({ title, children, actions, className }: { title?: string; children: ReactNode; actions?: ReactNode; className?: string }) {
  return <section className={`pp-card ${className ?? ''}`}>{(title || actions) && <div className="pp-card-head">{title && <h2>{title}</h2>}{actions}</div>}{children}</section>;
}

export function Alert({ kind, children }: { kind: 'ok' | 'error' | 'warn' | 'info'; children: ReactNode }) {
  return <div className={`pp-alert ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>;
}

const STATUS_TONE: Record<string, string> = { ENVIADA: 'info', OBSERVADA: 'warn', APROBADA: 'ok', RECHAZADA: 'error', DESISTIDA: 'muted', ANULADA: 'muted', EMITIDO: 'ok', ANULADO: 'muted' };
export function Badge({ status, label }: { status: string; label?: string }) {
  return <span className={`pp-badge ${STATUS_TONE[status] ?? 'muted'}`}>{label ?? status}</span>;
}

const ACTION: Record<string, string> = { ENVIO: 'Enviada', APROBACION: 'Aprobada', RECHAZO: 'Rechazada', OBSERVACION: 'Observada', RESPUESTA: 'Respuesta', DESISTIMIENTO: 'Desistimiento', ANULACION: 'Anulada', OMITIDO: 'Etapa omitida' };

/** Tarjeta de una solicitud con su historial completo (sin modificaciones silenciosas). */
export function RequestCard({ r, children }: { r: RequestDetail; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <article className="pp-req">
      <div className="pp-req-main">
        <div>
          <div className="pp-req-title"><strong>{r.typeName}</strong><Badge status={r.status} label={r.statusLabel} /></div>
          <div className="pp-muted pp-small">{r.number}{r.employeeName ? ` · ${r.employeeName}` : ''}</div>
        </div>
        <div className="pp-req-dates"><span>{fmtDay(r.startDate)} → {fmtDay(r.endDate)}</span><span className="pp-muted pp-small">{days(r.businessDays)} hábiles · {r.calendarDays} corridos</span></div>
      </div>
      {r.status === 'ENVIADA' && r.currentStepLabel && <p className="pp-small pp-muted">En revisión: {r.currentStepLabel}</p>}
      {r.requiresSplitAgreement && <p className="pp-small pp-warn-text">Fraccionamiento: requiere acuerdo con el empleador (art. 70).</p>}
      {children}
      <button className="pp-link" onClick={() => setOpen((o) => !o)}>{open ? 'Ocultar detalle' : 'Ver detalle e historial'}</button>
      {open && (
        <div className="pp-req-detail">
          {r.balanceBefore !== null && <p className="pp-small">Saldo al solicitar: {days(r.balanceBefore)} · saldo resultante: {days(r.balanceAfter)}</p>}
          {r.excluded.length > 0 && <p className="pp-small pp-muted">No hábiles en el período: {r.excluded.map((e) => `${fmtDay(e.date)}${e.name ? ` (${e.name})` : ''}`).join(', ')}</p>}
          <ol className="pp-timeline">
            {r.steps.map((s, i) => <li key={i}><span className="pp-tl-dot" /><div><strong>{ACTION[s.action] ?? s.action}</strong>{s.label ? ` · ${s.label}` : ''}<div className="pp-small pp-muted">{fmtDateTime(s.at)} · {s.actorEmail}</div>{s.comment && <div className="pp-quote">{s.comment}</div>}</div></li>)}
          </ol>
          {r.documents.length > 0 && <div className="pp-docs">{r.documents.map((d) => <DocButton key={d.id} id={d.id} label={`${d.kind === 'SOLICITUD' ? 'Comprobante de solicitud' : 'Resolución'} (${d.number}, v${d.version})`} sha={d.sha256} />)}</div>}
        </div>
      )}
    </article>
  );
}

export function DocButton({ id, label, sha }: { id: string; label: string; sha?: string | null }) {
  const [err, setErr] = useState('');
  return <div className="pp-docbtn"><button className="pp-btn pp-btn-sm" onClick={() => portalApi.download(`/portal/documents/${id}/download`, `${label}.pdf`).catch((e) => setErr(errorText(e)))}>⬇ {label}</button>{sha && <span className="pp-mono pp-tiny" title="Huella SHA-256 registrada">SHA-256 {sha.slice(0, 16)}…</span>}{err && <span className="pp-error-text">{err}</span>}</div>;
}

/** Calendario mensual: feriados, fines de semana y el rango elegido. */
export function MonthCalendar({ month, holidays, start, end, onPick }: { month: string; holidays: Array<{ date: string; name: string }>; start?: string; end?: string; onPick?: (d: string) => void }) {
  const cells = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1));
    const lead = (first.getUTCDay() + 6) % 7; // semana desde lunes
    const total = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const out: Array<string | null> = Array.from({ length: lead }, () => null);
    for (let d = 1; d <= total; d++) out.push(`${month}-${String(d).padStart(2, '0')}`);
    return out;
  }, [month]);
  const hmap = new Map(holidays.map((h) => [h.date, h.name]));
  const label = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('es-CL', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (
    <div className="pp-cal">
      <div className="pp-cal-title">{label}</div>
      <div className="pp-cal-grid">
        {['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d, i) => <span key={i} className="pp-cal-dow">{d}</span>)}
        {cells.map((d, i) => {
          if (!d) return <span key={i} />;
          const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
          const inRange = start && end && d >= start && d <= end;
          const cls = ['pp-cal-day', dow === 0 || dow === 6 ? 'weekend' : '', hmap.has(d) ? 'holiday' : '', inRange ? 'range' : '', d === start || d === end ? 'edge' : ''].join(' ');
          return <button type="button" key={i} className={cls} title={hmap.get(d) ?? ''} onClick={() => onPick?.(d)} disabled={!onPick}>{Number(d.slice(8))}</button>;
        })}
      </div>
    </div>
  );
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setData(await fn()); } catch (e) { setError(errorText(e)); } finally { setLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { void load(); }, [load]);
  return { data, error, loading, reload: load };
}
