import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Card, MonthCalendar, PageHead, Stat, useAsync } from '../components';
import { days, errorText, fmtDay, portalApi, type AbsenceType, type Simulation, type Summary } from '../portalApi';

const addMonth = (m: string, n: number) => { const d = new Date(`${m}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

export function MyVacationsPage() {
  const sum = useAsync(() => portalApi.get<Summary>('/portal/vacations'));
  const mov = useAsync(() => portalApi.get<{ items: Array<{ date: string; kind: string; description: string; days: number | null; reference: string | null }> }>('/portal/vacations/movements'));
  const types = useAsync(() => portalApi.get<AbsenceType[]>('/portal/absence-types'));
  const preview = useAsync(() => portalApi.get<{ pendingLegalDays: number | null; proportionalDays: number | null; totalBusinessDays: number | null; calendarDays: number | null; notice: string }>('/portal/vacations/settlement-preview'));
  const s = sum.data;
  const v = s?.vacation;
  // Solo la primera carga muestra el aviso: al refrescar tras una solicitud se conserva el formulario y su mensaje.
  if (sum.loading && !s) return <p className="pp-muted">Cargando tus vacaciones…</p>;
  if (sum.error || !s) return <Alert kind="error">{sum.error}</Alert>;
  return (
    <>
      <PageHead title="Mis vacaciones" subtitle={`${s.legalEntity.name} · ingreso de referencia ${fmtDay(s.referenceDate)}`} />
      {s.regimeNotice && <Alert kind="info">{s.regimeNotice}</Alert>}
      {v && (
        <>
          <div className="pp-stats">
            <Stat label="Disponibles para solicitar" value={days(Math.max(v.available, 0))} tone="primary" hint="Derecho adquirido menos lo usado, comprometido y en revisión" />
            <Stat label="Derecho adquirido" value={days(v.acquired)} hint={v.progressiveAcquired ? `Incluye ${days(v.progressiveAcquired)} de feriado progresivo` : 'Anualidades cumplidas'} />
            <Stat label="Devengado (en camino)" value={days(v.accrued)} hint={v.nextAnniversary ? `Se adquieren al ${fmtDay(v.nextAnniversary)}` : undefined} tone="muted" />
            <Stat label="Disfrutados" value={days(v.enjoyed)} />
            <Stat label="Comprometidos" value={days(v.committed)} hint="Aprobados, aún no tomados" />
            <Stat label="En revisión" value={days(v.inRequest)} />
            {v.advanced > 0 && <Stat label="Anticipados" value={days(v.advanced)} tone="warn" hint="Se descuentan de tu próxima anualidad" />}
          </div>
          {v.warnings.map((w, i) => <Alert key={i} kind="warn">{w}</Alert>)}
        </>
      )}
      <RequestForm types={types.data ?? []} summary={s} onDone={() => { void sum.reload(); void mov.reload(); }} />
      {v && (
        <Card title="Días por anualidad">
          <div className="pp-table-wrap"><table className="pp-table">
            <thead><tr><th>Anualidad</th><th>Período</th><th>Base</th><th>Progresivo</th><th>Total</th><th>Usados</th><th>Saldo</th><th>Estado</th></tr></thead>
            <tbody>{v.annualities.map((a) => <tr key={a.index}><td>{a.index}</td><td>{fmtDay(a.from)} al {fmtDay(a.to)}</td><td>{a.baseDays}</td><td>{a.progressiveDays}</td><td>{a.totalDays}</td><td>{a.status === 'ADQUIRIDA' ? a.usedDays : '—'}</td><td>{a.status === 'ADQUIRIDA' ? a.remainingDays : '—'}</td><td>{a.status === 'ADQUIRIDA' ? 'Adquirida' : `En curso (devengado ${v.accrued})`}</td></tr>)}</tbody>
          </table></div>
          <p className="pp-small pp-muted">El feriado se cuenta en días hábiles: el sábado siempre es inhábil (art. 69 del Código del Trabajo). Puedes acumular hasta dos períodos; tus días no se pierden.{s.previousYears ? ` Se reconocen ${s.previousYears} años con empleadores anteriores para el feriado progresivo.` : ''}</p>
        </Card>
      )}
      <Card title="Historial de movimientos">
        {mov.data?.items.length ? (
          <div className="pp-table-wrap"><table className="pp-table"><thead><tr><th>Fecha</th><th>Movimiento</th><th>Días</th></tr></thead>
            <tbody>{mov.data.items.slice().reverse().map((m, i) => <tr key={i}><td>{fmtDay(m.date)}</td><td>{m.description}</td><td>{m.days === null ? '—' : m.days > 0 ? `+${m.days}` : m.days}</td></tr>)}</tbody></table></div>
        ) : <p className="pp-muted">Sin movimientos.</p>}
      </Card>
      {preview.data && preview.data.totalBusinessDays !== null && (
        <Card title="Si tu contrato terminara hoy">
          <p>Te corresponderían <strong>{days(preview.data.totalBusinessDays)}</strong> hábiles de feriado ({days(preview.data.pendingLegalDays)} pendientes y {days(preview.data.proportionalDays)} proporcionales), equivalentes a {days(preview.data.calendarDays)} corridos.</p>
          <p className="pp-small pp-muted">{preview.data.notice}</p>
        </Card>
      )}
    </>
  );
}

function RequestForm({ types, summary, onDone }: { types: AbsenceType[]; summary: Summary; onDone: () => void }) {
  const [typeCode, setTypeCode] = useState('FERIADO_LEGAL');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [comment, setComment] = useState('');
  const [sim, setSim] = useState<Simulation | null>(null);
  const [simErr, setSimErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [month, setMonth] = useState(summary.today.slice(0, 7));
  const [holidays, setHolidays] = useState<Array<{ date: string; name: string }>>([]);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const available = useMemo(() => types.filter((t) => t.code !== 'DESC_COMPENSATORIO_HE' || summary.compensatory.hasPact), [types, summary]);

  useEffect(() => {
    const to = new Date(`${addMonth(month, 2)}-01T00:00:00Z`); to.setUTCDate(0);
    portalApi.get<{ holidays: Array<{ date: string; name: string }> }>(`/portal/calendar?from=${month}-01&to=${to.toISOString().slice(0, 10)}`).then((r) => setHolidays(r.holidays)).catch(() => setHolidays([]));
  }, [month]);
  useEffect(() => {
    setSim(null); setSimErr('');
    if (!start || !end) return;
    const t = setTimeout(() => {
      portalApi.post<Simulation>('/portal/absences/simulate', { typeCode, startDate: start, endDate: end }).then(setSim).catch((e) => setSimErr(errorText(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [typeCode, start, end]);

  function pick(d: string) {
    if (!start || (start && end) || d < start) { setStart(d); setEnd(''); }
    else setEnd(d);
  }
  async function submit(e: FormEvent) {
    e.preventDefault(); setMsg(''); setBusy(true);
    try {
      const r = await portalApi.post<{ number: string }>('/portal/absences', { typeCode, startDate: start, endDate: end, comment: comment || undefined, idempotencyKey: key });
      setMsg(`Solicitud ${r.number} enviada. Te avisaremos cuando sea resuelta.`);
      setStart(''); setEnd(''); setComment(''); setKey(crypto.randomUUID()); onDone();
    } catch (err) { setSimErr(errorText(err)); }
    finally { setBusy(false); }
  }
  const selected = types.find((t) => t.code === typeCode);
  return (
    <Card title="Solicitar vacaciones, descanso o permiso">
      {msg && <Alert kind="ok">{msg} <Link to="/colaborador/solicitudes">Ver mis trámites</Link></Alert>}
      <div className="pp-req-form">
        <div className="pp-cal-wrap">
          <div className="pp-cal-nav"><button type="button" className="pp-btn pp-btn-sm" onClick={() => setMonth(addMonth(month, -1))} aria-label="Mes anterior">‹</button><span className="pp-small pp-muted">Elige el primer y el último día</span><button type="button" className="pp-btn pp-btn-sm" onClick={() => setMonth(addMonth(month, 1))} aria-label="Mes siguiente">›</button></div>
          <div className="pp-cals"><MonthCalendar month={month} holidays={holidays} start={start} end={end || start} onPick={pick} /><MonthCalendar month={addMonth(month, 1)} holidays={holidays} start={start} end={end || start} onPick={pick} /></div>
          <div className="pp-legend"><span className="lg-range" /> Período elegido <span className="lg-holiday" /> Feriado <span className="lg-weekend" /> Fin de semana</div>
        </div>
        <form className="pp-form" onSubmit={submit}>
          <label>¿Qué quieres solicitar?<select value={typeCode} onChange={(e) => setTypeCode(e.target.value)}>{available.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</select></label>
          {selected?.description && <p className="pp-small pp-muted">{selected.description}</p>}
          <div className="pp-row2">
            <label>Desde<input type="date" required value={start} min={summary.today} onChange={(e) => setStart(e.target.value)} /></label>
            <label>Hasta<input type="date" required value={end} min={start || summary.today} onChange={(e) => setEnd(e.target.value)} /></label>
          </div>
          <label>Comentario (opcional)<textarea rows={2} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} /></label>
          {sim && (
            <div className="pp-sim">
              <div><span className="pp-muted pp-small">Días hábiles</span><strong>{sim.businessDays}</strong></div>
              <div><span className="pp-muted pp-small">Días corridos</span><strong>{sim.calendarDays}</strong></div>
              {sim.balanceBefore !== null && <div><span className="pp-muted pp-small">Saldo resultante</span><strong className={sim.balanceAfter !== null && sim.balanceAfter < 0 ? 'neg' : ''}>{sim.balanceAfter}</strong></div>}
            </div>
          )}
          {sim?.excluded.length ? <p className="pp-small pp-muted">No se descuentan: {sim.excluded.map((x) => `${fmtDay(x.date)}${x.name ? ` (${x.name})` : ''}`).join(', ')}</p> : null}
          {sim?.errors.map((e, i) => <Alert key={i} kind="error">{e}</Alert>)}
          {sim?.warnings.map((w, i) => <Alert key={`w${i}`} kind="warn">{w}</Alert>)}
          {simErr && <Alert kind="error">{simErr}</Alert>}
          {sim?.circuit.length ? <p className="pp-small pp-muted">Será revisada por: {sim.circuit.join(' → ')}</p> : null}
          <button className="pp-btn pp-btn-primary" disabled={busy || !sim?.ok}>{busy ? 'Enviando…' : 'Enviar solicitud'}</button>
        </form>
      </div>
    </Card>
  );
}
