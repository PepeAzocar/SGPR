import { Fragment, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { FichaAccessProps } from './FichaAccesses';
import { historyQuery, INTEGRATION_LABEL, statusLabel, type HistoryFilterState, type HistoryResponse, type Movement, type Reconciliation, type Situation } from '../../lib/laborHistory';
import { todayCivil } from '../../lib/datetime';

/**
 * MOV-01: Historial Laboral del colaborador. Solo consulta: los movimientos se registran, anulan o
 * terminan en sus módulos de origen (Eventos, Contratos, Anexos, Sindicatos, Antecedentes…).
 */
const day = (v?: string | null) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
// Instantes (registro, integración) en hora local del operador; las Fechas Efectivas son días sin hora.
const stamp = (v?: string | null) => {
  if (!v) return '—';
  const d = new Date(v);
  const p = (n: number) => String(n).padStart(2, '0');
  return Number.isNaN(d.getTime()) ? v : `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const errText = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const BADGE: Record<string, string> = { INTEGRATED: 'active', NOT_APPLICABLE: 'historic', OBSERVED: 'open', PENDING: 'open', HELD: 'open', RETRY: 'open', FAILED: 'inactive' };

export function LaborHistoryAccess({ employeeId, context }: FichaAccessProps) {
  const [tab, setTab] = useState<'mov' | 'sit' | 'rec'>('mov');
  const rut = context?.person.rut ?? '';
  return (
    <div>
      <p className="hint">Movimientos registrados en los módulos de origen, con su Fecha Efectiva, fecha de registro, valores anterior y nuevo, y su integración con Nómina. Esta vista no modifica datos.</p>
      <div className="tabs">
        <button className={tab === 'mov' ? 'active' : ''} onClick={() => setTab('mov')}>Movimientos</button>
        <button className={tab === 'sit' ? 'active' : ''} onClick={() => setTab('sit')}>Situación a fecha</button>
        <button className={tab === 'rec' ? 'active' : ''} onClick={() => setTab('rec')}>Conciliación con Nómina</button>
      </div>
      {tab === 'mov' && <Movements employeeId={employeeId} rut={rut} />}
      {tab === 'sit' && <SituationView employeeId={employeeId} rut={rut} />}
      {tab === 'rec' && <ReconciliationView employeeId={employeeId} rut={rut} />}
    </div>
  );
}

function Movements({ employeeId, rut }: { employeeId: string; rut: string }) {
  const [f, setF] = useState<HistoryFilterState>({ dateMode: 'effective' });
  const [applied, setApplied] = useState<HistoryFilterState>({ dateMode: 'effective' });
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setError(null);
    api.get<HistoryResponse>(`/employees/${encodeURIComponent(employeeId)}/labor-history${historyQuery(applied, rut)}`)
      .then((d) => { if (alive) setData(d.employeeId === employeeId ? d : null); })
      .catch((e) => { if (alive) { setData(null); setError(errText(e, 'No se pudo cargar el historial')); } });
    return () => { alive = false; };
  }, [employeeId, rut, applied]);
  const set = (k: keyof HistoryFilterState) => (e: { target: { value: string; checked?: boolean; type?: string } }) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const fc = data?.facets;
  return (
    <div>
      <form className="card form-grid" onSubmit={(e) => { e.preventDefault(); setApplied(f); }}>
        <label>Consultar por<select value={f.dateMode} onChange={set('dateMode')}><option value="effective">Fecha Efectiva</option><option value="registered">Fecha de registro</option></select></label>
        <label>Desde<input type="date" value={f.from ?? ''} onChange={set('from')} /></label>
        <label>Hasta<input type="date" value={f.to ?? ''} onChange={set('to')} /></label>
        <label>Clase de información<select value={f.category ?? ''} onChange={set('category')}><option value="">Todas</option>{fc?.categories.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
        <label>Evento<select value={f.event ?? ''} onChange={set('event')}><option value="">Todos</option>{fc?.events.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
        <label>Motivo<select value={f.reason ?? ''} onChange={set('reason')}><option value="">Todos</option>{fc?.reasons.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
        <label>Contrato<select value={f.contractId ?? ''} onChange={set('contractId')}><option value="">Todos</option>{fc?.contracts.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
        <label>Centro de costo<select value={f.costCenterId ?? ''} onChange={set('costCenterId')}><option value="">Todos</option>{fc?.costCenters.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
        <label className="inline-check"><input type="checkbox" checked={!!f.onlyFuture} onChange={set('onlyFuture')} /> Solo futuros</label>
        <label className="inline-check"><input type="checkbox" checked={!!f.onlyPayroll} onChange={set('onlyPayroll')} /> Solo con impacto en Nómina</label>
        <label className="inline-check"><input type="checkbox" checked={!!f.onlyRectifications} onChange={set('onlyRectifications')} /> Solo rectificaciones y anulaciones</label>
        <div className="form-actions row-actions"><button type="submit">Filtrar</button><button type="button" className="secondary" onClick={() => { setF({ dateMode: 'effective' }); setApplied({ dateMode: 'effective' }); }}>Limpiar</button></div>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {!data && !error && <p>Cargando…</p>}
      {data && (
        <>
          <p className="hint">{data.count} de {data.total} movimiento(s). Orden: Fecha Efectiva descendente; ante la misma fecha, la secuencia del origen.</p>
          <table className="table">
            <thead><tr><th>Fecha Efectiva</th><th>Registro</th><th>Evento / motivo</th><th>Contrato</th><th>Cambio</th><th>Estado</th><th>Nómina</th></tr></thead>
            <tbody>
              {data.movements.map((m) => (
                <Fragment key={m.id}>
                  <tr onClick={() => setOpen(open === m.id ? null : m.id)} style={{ cursor: 'pointer', opacity: m.active ? 1 : 0.65 }}>
                    <td>{day(m.effectiveFrom)}{m.effectiveTo ? <div className="hint">hasta {day(m.effectiveTo)}</div> : null}<Flags m={m} /></td>
                    <td>{stamp(m.registeredAt)}<div className="hint">{m.registeredBy ?? '—'}</div></td>
                    <td>{m.event?.name ?? '—'}<div className="hint">{m.reason?.name ?? 'sin motivo registrado'} · {m.sourceLabel}</div></td>
                    <td>{m.contractNumber ?? (m.contractId ? m.contractId : 'Colaborador')}<div className="hint">{m.legalEntityName ?? ''}</div></td>
                    <td>{m.changes.map((c, i) => <div key={i}>{c.label}: <span className="hint">{c.before ?? '—'}</span> → <strong>{c.after ?? '—'}</strong></div>)}</td>
                    <td>{statusLabel(m.status)}</td>
                    <td>{m.integration ? <span className={`badge ${BADGE[m.integration.status] ?? ''}`}>{INTEGRATION_LABEL[m.integration.status] ?? m.integration.status}</span> : <span className="hint">{m.integrationNote}</span>}</td>
                  </tr>
                  {open === m.id && (
                    <tr><td colSpan={7}>
                      <dl className="detail-grid">
                        <dt>Origen</dt><dd>{m.sourceLabel} ({m.sourceTable} {m.sourceId})</dd>
                        <dt>Clase de información</dt><dd>{m.category}</dd>
                        {m.description && <><dt>Descripción</dt><dd>{m.description}</dd></>}
                        {m.document && <><dt>Documento de respaldo</dt><dd>{m.document}</dd></>}
                        {m.rectifiesId && <><dt>Rectifica a</dt><dd>{m.rectifiesId}</dd></>}
                        {m.integration && <><dt>Integración</dt><dd>{m.integration.operation} · {INTEGRATION_LABEL[m.integration.status] ?? m.integration.status} · registrado {stamp(m.integration.occurredAt)} · procesado {stamp(m.integration.processedAt)} · {m.integration.attempts} intento(s) · {m.integration.records} registro(s) en la Clase de Datos{m.integration.statusReason ? ` · ${m.integration.statusReason}` : ''}{m.integration.lastError ? ` · error: ${m.integration.lastError}` : ''}</dd></>}
                        {m.retroactivity.length > 0 && <><dt>Corrección de nómina</dt><dd>{m.retroactivity.map((r) => <div key={r.id}>Período {r.period ?? '—'} ({r.processStatus}) · {r.itemCode} desde {day(r.impactFrom)} · {r.status === 'PENDING_CORRECTION' ? 'pendiente de nómina de corrección' : r.status}</div>)}</dd></>}
                      </dl>
                    </td></tr>
                  )}
                </Fragment>
              ))}
              {!data.movements.length && <tr><td colSpan={7} className="empty">Sin movimientos para los criterios indicados.</td></tr>}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function Flags({ m }: { m: Movement }) {
  return (
    <div>
      {m.flags.future && <span className="badge open">Futuro</span>}{' '}
      {m.flags.registeredAfterEffective && <span className="badge historic" title="Registrado después de su Fecha Efectiva">Retroactivo</span>}{' '}
      {m.flags.closedPeriodImpact && <span className="badge inactive" title="Alcanza una nómina cerrada">Corrección</span>}{' '}
      {m.flags.rectification && <span className="badge historic">{m.active ? 'Rectificación' : 'Anulado'}</span>}
    </div>
  );
}

function SituationView({ employeeId, rut }: { employeeId: string; rut: string }) {
  const today = todayCivil();
  const [date, setDate] = useState(today);
  const [asOf, setAsOf] = useState('');
  const [q, setQ] = useState({ date: today, asOf: '' });
  const [data, setData] = useState<Situation | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setError(null); setData(null);
    // «Según lo conocido al» un día = hasta el final de ese día en la hora local del operador.
    const p = new URLSearchParams({ date: q.date, ...(q.asOf ? { asOf: new Date(`${q.asOf}T23:59:59.999`).toISOString() } : {}), ...(rut ? { rut } : {}) });
    api.get<Situation>(`/employees/${encodeURIComponent(employeeId)}/situation?${p}`).then((d) => { if (alive) setData(d); }).catch((e) => { if (alive) setError(errText(e, 'No se pudo consultar la situación')); });
    return () => { alive = false; };
  }, [employeeId, rut, q]);
  const KIND = { VIGENTE: 'Situación vigente (hoy)', HISTORICA: 'Situación histórica', FUTURA: 'Situación futura (movimientos programados)' } as const;
  const rows = useMemo(() => data ? [...data.contracts.map((c) => ({ title: `Contrato ${c.contractNumber} · ${c.legalEntityName}`, items: c.items })), ...(data.employee.length ? [{ title: 'Antecedentes del colaborador', items: data.employee }] : [])] : [], [data]);
  return (
    <div>
      <form className="card form-grid" onSubmit={(e) => { e.preventDefault(); setQ({ date, asOf }); }}>
        <label>Situación al<input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></label>
        <label>Según lo conocido al (opcional)<input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></label>
        <div className="form-actions"><button type="submit">Consultar</button></div>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {data && (
        <>
          <p><span className="badge open">{KIND[data.kind]}</span> {data.reconstructed && <span className="badge historic">Reconstruida con registros posteriores</span>}</p>
          {data.note && <p className="hint">{data.note}</p>}
          <p className="hint">Antecedentes vigentes al {day(data.date)} en la Clase de Datos de Nómina (lo que usa el cálculo).{data.asOf ? ` Columna «Conocido entonces»: valor registrado al ${stamp(data.asOf)}.` : ''}{data.hiddenContracts ? ` ${data.hiddenContracts} contrato(s) fuera de su alcance no se muestran.` : ''}</p>
          {rows.map((g) => (
            <div key={g.title} className="card">
              <h3 className="person-section-title">{g.title}</h3>
              <table className="table">
                <thead><tr><th>Dato</th><th>Valor</th><th>Vigencia</th><th>Origen</th><th>Registrado</th>{data.asOf && <th>Conocido entonces</th>}</tr></thead>
                <tbody>{g.items.map((i) => (
                  <tr key={i.itemCode}>
                    <td>{i.name}<div className="hint">{i.itemCode}</div></td><td>{i.value.startsWith('9999-12-31') ? 'Indefinida' : i.value}</td>
                    <td>{day(i.validFrom)} – {i.validTo ? day(i.validTo) : 'vigente'}</td><td>{i.origin}</td>
                    <td>{stamp(i.recordedAt)}{i.knownLater && <div><span className="badge historic">Registrado después</span></div>}</td>
                    {data.asOf && <td>{i.knownThen === 'IGUAL' ? 'Igual' : i.knownThen === 'NO_REGISTRADO' ? 'No registrado aún' : i.knownThen}</td>}
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ))}
          {!rows.length && <p className="empty">Sin antecedentes laborales vigentes a esa fecha.</p>}
        </>
      )}
    </div>
  );
}

function ReconciliationView({ employeeId, rut }: { employeeId: string; rut: string }) {
  const [data, setData] = useState<Reconciliation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    setError(null); setData(null);
    api.get<Reconciliation>(`/employees/${encodeURIComponent(employeeId)}/reconciliation${rut ? `?rut=${encodeURIComponent(rut)}` : ''}`).then((d) => { if (alive) setData(d); }).catch((e) => { if (alive) setError(errText(e, 'No se pudo conciliar')); });
    return () => { alive = false; };
  }, [employeeId, rut, n]);
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p>Conciliando…</p>;
  const List = ({ title, rows, render }: { title: string; rows: unknown[]; render: (r: never, i: number) => React.ReactNode }) => rows.length ? <div className="card"><h3 className="person-section-title">{title} ({rows.length})</h3><ul>{rows.map((r, i) => <li key={i}>{render(r as never, i)}</li>)}</ul></div> : null;
  return (
    <div>
      <p><span className={`badge ${data.status === 'CONCILIADO' ? 'active' : 'inactive'}`}>{data.status === 'CONCILIADO' ? 'Conciliado' : 'Con diferencias'}</span> <span className="hint">Comparación de Gestión de Personas con la Clase de Datos de Nómina al {stamp(data.checkedAt)} · {data.kept} registro(s) coinciden.</span> <button type="button" className="secondary" onClick={() => setN(n + 1)}>Volver a conciliar</button></p>
      <p className="hint">Diagnóstico de solo lectura: las diferencias se resuelven en el módulo de origen o con el Monitor de Integración (reintento o reproceso), nunca desde aquí.</p>
      <List title="Pendientes en la cola de integración" rows={data.pendingIntegration} render={(r: Reconciliation['pendingIntegration'][number]) => <>{r.sourceType} {r.operation} · <strong>{r.statusLabel}</strong>{r.statusReason ? ` · ${r.statusReason}` : ''}{r.lastError ? ` · error: ${r.lastError}` : ''}</>} />
      <List title="Movimientos aplicados sin evento de integración" rows={data.eventsWithoutIntegration} render={(r: Reconciliation['eventsWithoutIntegration'][number]) => <>Evento N° {r.sequence} con Fecha Efectiva {day(r.effectiveDate)}</>} />
      <List title="Antecedentes de Gestión de Personas que faltan o difieren en Nómina" rows={data.missingInPayroll} render={(r: Reconciliation['missingInPayroll'][number]) => <>{r.itemCode} · {r.subject} · {day(r.validFrom)} – {r.validTo ? day(r.validTo) : 'vigente'}: <strong>{r.value}</strong>{r.replaces ? <span className="hint"> (en Nómina: {r.replaces.value})</span> : null}</>} />
      <List title="Registros de Nómina que ya no corresponden al origen" rows={data.staleInPayroll} render={(r: Reconciliation['staleInPayroll'][number]) => <>{r.itemCode} · {r.subject} · {day(r.validFrom)} – {r.validTo ? day(r.validTo) : 'vigente'}: {r.value} · {r.reason}</>} />
      <List title="Inconsistencias del origen" rows={data.conflicts} render={(r: Reconciliation['conflicts'][number]) => <>{r.itemCode}: {r.message}</>} />
      <List title="Incidencias abiertas" rows={data.openExceptions} render={(r: Reconciliation['openExceptions'][number]) => <>{r.itemCode}: {r.message} ({r.occurrences} vez/veces)</>} />
      <List title="Correcciones de nómina pendientes" rows={data.pendingCorrections} render={(r: Reconciliation['pendingCorrections'][number]) => <>Período {r.period ?? '—'} ({r.processStatus}) · {r.itemCode} desde {day(r.impactFrom)}</>} />
      {data.status === 'CONCILIADO' && <p className="empty">Gestión de Personas y la Clase de Datos de Nómina coinciden para esta persona.</p>}
    </div>
  );
}
