import { useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Card, DataGrid, DocButton, PageHead, Stat, useAsync, type GridCol } from '../components';
import { errorText, fmtDateTime, fmtDay, portalApi } from '../portalApi';

const clp = (n?: number | null) => (n === null || n === undefined ? '—' : `$${Math.round(n).toLocaleString('es-CL')}`);
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// ── Mis datos personales ────────────────────────────────────────────────────────────────────────
interface Personal { rut: string | null; firstName: string; lastName: string; secondLastName: string | null; birthDate: string | null; nationality: string | null; maritalStatus: string | null; email: string | null; phone: string | null; address: string | null; commune: string | null; region: string | null; bankName: string | null; bankAccountType: string | null; bankAccountNumber: string | null; notice: string }
export function MyPersonalDataPage() {
  const { data: d, error, loading } = useAsync(() => portalApi.get<Personal>('/portal/me/personal'));
  if (loading) return <p className="pp-muted">Cargando…</p>;
  if (error || !d) return <Alert kind="error">{error}</Alert>;
  return (
    <>
      <PageHead title="Mis datos personales" subtitle="Datos registrados por tu empleador. Solo tú los ves en el portal." />
      <div className="pp-grid2">
        <Card title="Identificación"><dl className="pp-dl"><dt>Nombre</dt><dd>{[d.firstName, d.lastName, d.secondLastName].filter(Boolean).join(' ')}</dd><dt>RUT</dt><dd>{d.rut ?? '—'}</dd><dt>Nacimiento</dt><dd>{fmtDay(d.birthDate)}</dd><dt>Nacionalidad</dt><dd>{d.nationality ?? '—'}</dd></dl></Card>
        <Card title="Contacto"><dl className="pp-dl"><dt>Correo</dt><dd>{d.email ?? '—'}</dd><dt>Teléfono</dt><dd>{d.phone ?? '—'}</dd><dt>Dirección</dt><dd>{[d.address, d.commune, d.region].filter(Boolean).join(', ') || '—'}</dd></dl></Card>
        <Card title="Pago de remuneraciones"><dl className="pp-dl"><dt>Banco</dt><dd>{d.bankName ?? '—'}</dd><dt>Cuenta</dt><dd>{[d.bankAccountType, d.bankAccountNumber].filter(Boolean).join(' ') || '—'}</dd></dl></Card>
      </div>
      <Alert kind="info">{d.notice}</Alert>
    </>
  );
}

// ── Mi contrato ─────────────────────────────────────────────────────────────────────────────────
interface Contract { id: string; number: string; company: string; companyRut: string | null; type: string; regime: string; position: string; staffCategory: string; startDate: string; endDate: string | null; weeklyHours: number; baseSalary: number; status: string; documents: Array<{ id: string; number: string; title: string; status: string; version: number }> }
export function MyContractPage() {
  const { data, error, loading } = useAsync(() => portalApi.get<Contract[]>('/portal/me/contracts'));
  if (loading) return <p className="pp-muted">Cargando…</p>;
  if (error) return <Alert kind="error">{error}</Alert>;
  return (
    <>
      <PageHead title="Mi contrato" subtitle="Contratos registrados con tus empleadores y sus documentos." />
      {!data?.length ? <Card><p className="pp-muted">No hay contratos registrados.</p></Card> : data.map((c) => (
        <Card key={c.id} title={`Contrato N° ${c.number} · ${c.company}`} actions={<Badge status={c.status === 'Vigente' ? 'APROBADA' : 'DESISTIDA'} label={c.status} />}>
          <dl className="pp-dl">
            <dt>Cargo</dt><dd>{c.position}</dd><dt>Tipo</dt><dd>{c.type} · {c.regime}</dd><dt>Estamento</dt><dd>{c.staffCategory}</dd>
            <dt>Vigencia</dt><dd>{fmtDay(c.startDate)} {c.endDate ? `al ${fmtDay(c.endDate)}` : '(indefinido)'}</dd><dt>Jornada</dt><dd>{c.weeklyHours} horas semanales</dd><dt>Sueldo base</dt><dd>{clp(c.baseSalary)}</dd>
          </dl>
          {c.documents.length > 0 && <div className="pp-docs">{c.documents.map((d) => <DocButton key={d.id} id={d.id} label={`${d.title} (${d.number}, v${d.version})`} />)}</div>}
        </Card>
      ))}
    </>
  );
}

// ── Mis liquidaciones ───────────────────────────────────────────────────────────────────────────
interface PayslipRow { id: string; period: string; periodLabel: string; year: number; month: number; kind: string; correctionNumber: number | null; paymentDate: string | null; company: string; legalEntityId: string; contractNumber: string; totalEarnings: number; totalDeductions: number; netAmount: number }
type Line = { code: string; name: string; quantity: number | null; amount: number };
interface PayslipDetail extends PayslipRow { earnings: { taxable: Line[]; nonTaxable: Line[] }; deductions: { legal: Line[]; tax: Line[]; thirdParty: Line[] }; bases: { pensionable: number; taxable: number; health: number; nonTaxableEarnings: number }; totals: { earnings: number; legalDeductions: number; otherDeductions: number; deductions: number; net: number }; informative: Array<{ name: string; quantity: number | null; amount: number }> }
const kindLabel = (r: PayslipRow) => (r.kind === 'REGULAR' ? 'Ordinaria' : `Corrección ${r.correctionNumber ?? ''}`.trim());

/**
 * Liquidaciones emitidas (definitivas): selector de año y mes con los períodos que tienen
 * liquidación, documento del período (ordinaria y correcciones por separado) e historial completo,
 * incluidos contratos anteriores. Nada se recalcula: el PDF es el documento oficial registrado.
 */
export function MyPayslipsPage() {
  const all = useAsync(() => portalApi.get<PayslipRow[]>('/portal/payslips'));
  const [company, setCompany] = useState('');
  const [year, setYear] = useState<number | null>(null);
  const [month, setMonth] = useState<number | null>(null);
  const [open, setOpen] = useState<PayslipDetail | null>(null);
  const [err, setErr] = useState('');
  const rows = useMemo(() => (all.data ?? []).filter((r) => !company || r.legalEntityId === company), [all.data, company]);
  const years = useMemo(() => [...new Set(rows.map((r) => r.year))].sort((a, b) => b - a), [rows]);
  const monthsOf = (y: number | null) => new Set(rows.filter((r) => r.year === y).map((r) => r.month));
  const companies = [...new Map((all.data ?? []).map((r) => [r.legalEntityId, r.company])).entries()];
  // Período inicial: el más reciente con liquidación.
  useEffect(() => {
    if (!rows.length) { setYear(null); setMonth(null); return; }
    if (year === null || !years.includes(year)) { setYear(rows[0].year); setMonth(rows[0].month); }
  }, [rows, years, year]);
  const selected = rows.filter((r) => r.year === year && r.month === month).sort((a, b) => (a.kind === 'REGULAR' ? -1 : b.kind === 'REGULAR' ? 1 : (a.correctionNumber ?? 0) - (b.correctionNumber ?? 0)));
  const show = (id: string) => { setErr(''); portalApi.get<PayslipDetail>(`/portal/payslips/${id}`).then(setOpen).catch((e) => setErr(errorText(e))); };
  const pdf = (r: PayslipRow) => portalApi.download(`/portal/payslips/${r.id}/pdf`, `Liquidacion_${r.period}.pdf`).catch((e) => setErr(errorText(e)));
  const thisYear = new Date().getFullYear();
  const [from, setFrom] = useState(`${thisYear}-01`);
  const [to, setTo] = useState(`${thisYear}-12`);
  const actions = (r: PayslipRow) => <div className="pp-btns"><button className="pp-btn pp-btn-sm" onClick={() => show(r.id)}>Ver liquidación</button><button className="pp-btn pp-btn-sm" onClick={() => void pdf(r)}>Descargar PDF</button></div>;
  const cols: Array<GridCol<PayslipRow>> = [
    { key: 'period', label: 'Período', render: (r) => <span style={{ textTransform: 'capitalize' }}>{r.periodLabel}</span>, sort: (r) => `${r.period}-${String(r.correctionNumber ?? 0).padStart(3, '0')}` },
    { key: 'kind', label: 'Tipo', render: kindLabel, sort: (r) => r.kind },
    { key: 'contract', label: 'Contrato', render: (r) => r.contractNumber ?? '—', sort: (r) => r.contractNumber },
    { key: 'company', label: 'Empresa', render: (r) => r.company, sort: (r) => r.company },
    { key: 'pay', label: 'Fecha de pago', render: (r) => fmtDay(r.paymentDate), sort: (r) => r.paymentDate },
    { key: 'earn', label: 'Haberes', render: (r) => clp(r.totalEarnings), sort: (r) => r.totalEarnings, align: 'right' },
    { key: 'ded', label: 'Descuentos', render: (r) => clp(r.totalDeductions), sort: (r) => r.totalDeductions, align: 'right' },
    { key: 'net', label: 'Líquido', render: (r) => <strong>{clp(r.netAmount)}</strong>, sort: (r) => r.netAmount, align: 'right' },
    { key: 'actions', label: 'Acciones', render: actions },
  ];
  return (
    <>
      <PageHead title="Mis liquidaciones" subtitle="Liquidaciones de remuneraciones definitivas emitidas por tu empleador, con todo su historial." />
      {err && <Alert kind="error">{err}</Alert>}
      {all.loading ? <p className="pp-muted">Cargando…</p> : all.error ? <Alert kind="error">{all.error}</Alert> : !rows.length ? <Card><p className="pp-muted">No hay liquidaciones definitivas para mostrar. Las liquidaciones aparecen aquí cuando el proceso de remuneraciones queda cerrado.</p></Card> : (
        <Card title="Consultar por período">
          <div className="pp-form pp-form-inline">
            <label>Año<select value={year ?? ''} onChange={(e) => { const y = Number(e.target.value); setYear(y); const ms = [...monthsOf(y)].sort((a, b) => b - a); setMonth(ms[0] ?? null); setOpen(null); }}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select></label>
            {companies.length > 1 && <label>Empresa<select value={company} onChange={(e) => { setCompany(e.target.value); setYear(null); setOpen(null); }}><option value="">Todas</option>{companies.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></label>}
          </div>
          <div className="pp-period-picker" role="group" aria-label="Mes">
            {MONTHS.map((m, i) => { const has = monthsOf(year).has(i + 1); return <button key={m} type="button" className={`pp-chip ${month === i + 1 ? 'active' : ''}`} disabled={!has} aria-pressed={month === i + 1} title={has ? '' : 'Sin liquidación emitida'} onClick={() => { setMonth(i + 1); setOpen(null); }}>{m.slice(0, 3)}</button>; })}
          </div>
          {selected.length === 0 ? <p className="pp-muted">No hay liquidación emitida para el período elegido.</p> : (
            <ul className="pp-list">{selected.map((r) => <li key={r.id}>
              <div><strong style={{ textTransform: 'capitalize' }}>{r.periodLabel}</strong> <Badge status={r.kind === 'REGULAR' ? 'APROBADA' : 'OBSERVADA'} label={kindLabel(r)} /><div className="pp-small pp-muted">{r.company} · contrato {r.contractNumber} · pago {fmtDay(r.paymentDate)} · líquido <strong>{clp(r.netAmount)}</strong></div></div>
              {actions(r)}
            </li>)}</ul>
          )}
        </Card>
      )}
      {open && (
        <Card title={`Liquidación ${open.periodLabel} · ${kindLabel(open)}`} actions={<button className="pp-btn pp-btn-sm pp-btn-ghost" onClick={() => setOpen(null)}>Cerrar</button>}>
          <p className="pp-small pp-muted">{open.company} · contrato {open.contractNumber} · período de remuneración {open.period}{open.paymentDate ? ` · fecha de pago ${fmtDay(open.paymentDate)}` : ''}</p>
          <div className="pp-stats"><Stat label="Total haberes" value={clp(open.totals.earnings)} /><Stat label="Total descuentos" value={clp(open.totals.deductions)} /><Stat label="Líquido a pagar" value={clp(open.totals.net)} tone="primary" /></div>
          <div className="pp-grid2">
            <LinesBlock title="Haberes imponibles y tributables" lines={open.earnings.taxable} />
            <LinesBlock title="Haberes no imponibles" lines={open.earnings.nonTaxable} />
            <LinesBlock title="Descuentos legales (previsión y salud)" lines={open.deductions.legal} />
            <LinesBlock title="Impuesto único" lines={open.deductions.tax} />
            <LinesBlock title="Otros descuentos (terceros y convenidos)" lines={open.deductions.thirdParty} />
            <div><h3 className="pp-h3">Bases y totales</h3><dl className="pp-dl"><dt>Imponible previsional</dt><dd>{clp(open.bases.pensionable)}</dd><dt>Base de salud</dt><dd>{clp(open.bases.health)}</dd><dt>Base tributable</dt><dd>{clp(open.bases.taxable)}</dd><dt>Haberes no imponibles</dt><dd>{clp(open.bases.nonTaxableEarnings)}</dd><dt>Descuentos legales</dt><dd>{clp(open.totals.legalDeductions)}</dd><dt>Otros descuentos</dt><dd>{clp(open.totals.otherDeductions)}</dd></dl></div>
          </div>
          {open.informative.length > 0 && <p className="pp-small pp-muted">Información adicional: {open.informative.map((i) => `${i.name}${i.quantity !== null ? ` ${i.quantity}` : ''}`).join(' · ')}</p>}
          <button className="pp-btn pp-btn-primary" onClick={() => void pdf(open)}>Descargar PDF</button>
        </Card>
      )}
      {rows.length > 0 && <Card title="Historial de liquidaciones"><DataGrid rows={rows} cols={cols} rowKey={(r) => r.id} initialSort={{ key: 'period', dir: 'desc' }} caption="Historial de liquidaciones" /></Card>}
      <Card title="Reporte histórico">
        <div className="pp-form pp-form-inline">
          <label>Desde<input type="month" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>Hasta<input type="month" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <button className="pp-btn" onClick={() => portalApi.download(`/portal/payslips/report?from=${from}&to=${to}${company ? `&legalEntityId=${company}` : ''}`, `Reporte_liquidaciones_${from}_${to}.pdf`).catch((e) => setErr(errorText(e)))}>Descargar reporte PDF</button>
        </div>
      </Card>
    </>
  );
}
function LinesBlock({ title, lines }: { title: string; lines: Line[] }) {
  if (!lines.length) return null;
  return <div><h3 className="pp-h3">{title}</h3><table className="pp-table"><tbody>{lines.map((l, i) => <tr key={i}><td>{l.name}{l.quantity !== null && l.quantity !== 1 ? <span className="pp-muted pp-tiny"> ({l.quantity})</span> : null}</td><td style={{ textAlign: 'right' }}>{clp(l.amount)}</td></tr>)}</tbody></table></div>;
}

// ── Mis licencias médicas ───────────────────────────────────────────────────────────────────────
interface Leave {
  id: string; number: string; type: string; company: string; issueDate: string; receivedDate: string; startDate: string; endDate: string; registeredDays: number; requestedDays: number;
  authorizedDays: number | null; reducedDays: number | null; rejectedDays: number | null; status: string; statusLabel: string; outcome: string; resolvingEntity: string | null;
  payerStatusLabel: string; payer: string | null; subsidizedDays: number | null; carenciaDays: number | null; resolutionNumber: string | null; resolutionDate: string | null; continuationOf: string | null; documents: number;
}
interface LeaveDetail extends Leave { history: Array<{ at: string; event: string }>; notices: Array<{ message: string; at: string }>; documentsNotice: string | null }
const LEAVE_TONE: Record<string, string> = { AUTORIZADA: 'APROBADA', REDUCIDA: 'OBSERVADA', RECHAZADA: 'RECHAZADA', ANULADA: 'ANULADA', REGISTRADA: 'ENVIADA' };
const LEAVE_STATES: Array<[string, string]> = [['REGISTRADA', 'En tramitación'], ['AUTORIZADA', 'Autorizada'], ['REDUCIDA', 'Autorizada con reducción'], ['RECHAZADA', 'Rechazada'], ['ANULADA', 'Anulada']];

/**
 * Grilla histórica de licencias médicas: solo datos administrativos. El servidor no consulta ni
 * entrega diagnósticos, profesional tratante, observaciones clínicas ni documentos de respaldo.
 */
export function MyMedicalLeavesPage() {
  const [year, setYear] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const everything = useAsync(() => portalApi.get<Leave[]>('/portal/medical-leaves'));
  const list = useAsync(() => portalApi.get<Leave[]>(`/portal/medical-leaves?${new URLSearchParams({ ...(year ? { year } : {}), ...(status ? { status } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) })}`), [year, status, from, to]);
  const [open, setOpen] = useState<LeaveDetail | null>(null);
  const [err, setErr] = useState('');
  const years = [...new Set((everything.data ?? []).flatMap((l) => [Number(l.startDate.slice(0, 4)), Number(l.endDate.slice(0, 4))]))].sort((a, b) => b - a);
  const rFrom = from || (year ? `${year}-01-01` : years.length ? `${years[years.length - 1]}-01-01` : `${new Date().getFullYear()}-01-01`);
  const rTo = to || (year ? `${year}-12-31` : years.length ? `${years[0]}-12-31` : `${new Date().getFullYear()}-12-31`);
  const rows = list.data ?? [];
  const sum = (f: (l: Leave) => number | null) => rows.reduce((s, l) => s + (f(l) ?? 0), 0);
  const cols: Array<GridCol<Leave>> = [
    { key: 'number', label: 'Folio', render: (l) => <strong>{l.number}</strong>, sort: (l) => l.number },
    { key: 'issue', label: 'Emisión', render: (l) => fmtDay(l.issueDate), sort: (l) => l.issueDate },
    { key: 'received', label: 'Recepción', render: (l) => fmtDay(l.receivedDate), sort: (l) => l.receivedDate },
    { key: 'start', label: 'Inicio reposo', render: (l) => fmtDay(l.startDate), sort: (l) => l.startDate },
    { key: 'end', label: 'Término reposo', render: (l) => fmtDay(l.endDate), sort: (l) => l.endDate },
    { key: 'req', label: 'Días solicitados', render: (l) => l.requestedDays, sort: (l) => l.requestedDays, align: 'right' },
    { key: 'auth', label: 'Días autorizados', render: (l) => l.authorizedDays ?? '—', sort: (l) => l.authorizedDays, align: 'right' },
    { key: 'cut', label: 'Reducidos / rechazados', render: (l) => (l.reducedDays ? `${l.reducedDays} reducidos` : l.rejectedDays ? `${l.rejectedDays} rechazados` : '—'), sort: (l) => l.reducedDays ?? l.rejectedDays, align: 'right' },
    { key: 'type', label: 'Tipo', render: (l) => l.type, sort: (l) => l.type },
    { key: 'status', label: 'Estado', render: (l) => <Badge status={LEAVE_TONE[l.status] ?? 'DESISTIDA'} label={l.statusLabel} />, sort: (l) => l.status },
    { key: 'entity', label: 'Entidad que resuelve', render: (l) => l.resolvingEntity ?? '—', sort: (l) => l.resolvingEntity },
    { key: 'outcome', label: 'Pronunciamiento', render: (l) => l.outcome, sort: (l) => l.outcome },
    { key: 'res', label: 'Resolución', render: (l) => (l.resolutionNumber || l.resolutionDate ? `${l.resolutionNumber ? `N° ${l.resolutionNumber}` : ''}${l.resolutionDate ? ` ${fmtDay(l.resolutionDate)}` : ''}`.trim() : '—'), sort: (l) => l.resolutionDate },
    { key: 'actions', label: 'Acciones', render: (l) => <div className="pp-btns"><button className="pp-btn pp-btn-sm" onClick={() => portalApi.get<LeaveDetail>(`/portal/medical-leaves/${l.id}`).then(setOpen).catch((e) => setErr(errorText(e)))}>Ver detalle</button><button className="pp-btn pp-btn-sm" onClick={() => portalApi.download(`/portal/medical-leaves/${l.id}/pdf`, `Licencia_${l.number}.pdf`).catch((e) => setErr(errorText(e)))}>PDF</button></div> },
  ];
  return (
    <>
      <PageHead title="Mis licencias médicas" subtitle="Historial administrativo de tus licencias. Por tu privacidad no se muestran diagnósticos, tratamientos ni antecedentes clínicos." />
      <Card>
        <div className="pp-form pp-form-inline">
          <label>Año<select value={year} onChange={(e) => setYear(e.target.value)}><option value="">Todos</option>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select></label>
          <label>Estado<select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todos</option>{LEAVE_STATES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label>Desde<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>Hasta<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <button className="pp-btn" onClick={() => portalApi.download(`/portal/medical-leaves/report?from=${rFrom}&to=${rTo}${status ? `&status=${status}` : ''}`, `Reporte_licencias_${rFrom}_${rTo}.pdf`).catch((e) => setErr(errorText(e)))}>Descargar reporte PDF</button>
        </div>
        {err && <Alert kind="error">{err}</Alert>}
        {list.loading ? <p className="pp-muted">Cargando…</p> : list.error ? <Alert kind="error">{list.error}</Alert> : (
          <DataGrid rows={rows} cols={cols} rowKey={(l) => l.id} initialSort={{ key: 'start', dir: 'desc' }} caption="Historial de licencias médicas" empty="No hay licencias registradas para los filtros elegidos."
            footer={<tr><td colSpan={5}>Totales ({rows.length})</td><td style={{ textAlign: 'right' }}>{sum((l) => l.requestedDays)}</td><td style={{ textAlign: 'right' }}>{sum((l) => l.authorizedDays)}</td><td style={{ textAlign: 'right' }}>{sum((l) => l.reducedDays ?? l.rejectedDays) || '—'}</td><td colSpan={6} /></tr>} />
        )}
      </Card>
      {open && (
        <Card title={`Licencia N° ${open.number}`} actions={<button className="pp-btn pp-btn-sm pp-btn-ghost" onClick={() => setOpen(null)}>Cerrar</button>}>
          <dl className="pp-dl">
            <dt>Tipo</dt><dd>{open.type}</dd><dt>Empresa</dt><dd>{open.company}</dd><dt>Emisión / recepción</dt><dd>{fmtDay(open.issueDate)} / {fmtDay(open.receivedDate)}</dd><dt>Reposo</dt><dd>{fmtDay(open.startDate)} al {fmtDay(open.endDate)}</dd>
            <dt>Días solicitados</dt><dd>{open.requestedDays}</dd>{open.authorizedDays !== null && <><dt>Días autorizados</dt><dd>{open.authorizedDays}</dd></>}
            {open.reducedDays ? <><dt>Días reducidos</dt><dd>{open.reducedDays}</dd></> : null}{open.rejectedDays ? <><dt>Días rechazados</dt><dd>{open.rejectedDays}</dd></> : null}
            <dt>Estado</dt><dd>{open.statusLabel}</dd><dt>Pronunciamiento</dt><dd>{open.outcome}{open.resolvingEntity ? ` · ${open.resolvingEntity}` : ''}</dd><dt>Entidad pagadora</dt><dd>{open.payer ?? '—'} · {open.payerStatusLabel}</dd>
            {open.subsidizedDays !== null && <><dt>Días subsidiados</dt><dd>{open.subsidizedDays}</dd><dt>Días de carencia</dt><dd>{open.carenciaDays}</dd></>}
            {open.resolutionNumber && <><dt>Resolución</dt><dd>N° {open.resolutionNumber} {open.resolutionDate ? `del ${fmtDay(open.resolutionDate)}` : ''}</dd></>}
            {open.continuationOf && <><dt>Continuación de</dt><dd>N° {open.continuationOf}</dd></>}
          </dl>
          {open.notices.map((n, i) => <Alert key={i} kind="info">Observación administrativa de Recursos Humanos ({fmtDateTime(n.at)}): {n.message}</Alert>)}
          {open.history.length > 0 && <><h3 className="pp-h3">Historial</h3><ol className="pp-timeline">{open.history.map((h, i) => <li key={i}><span className="pp-tl-dot" /><div>{h.event}<div className="pp-small pp-muted">{fmtDateTime(h.at)}</div></div></li>)}</ol></>}
          {open.documentsNotice && <p className="pp-small pp-muted">{open.documentsNotice}</p>}
        </Card>
      )}
    </>
  );
}
