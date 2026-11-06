import { useState } from 'react';
import { Alert, Badge, Card, DocButton, PageHead, Stat, useAsync } from '../components';
import { days, errorText, fmtDateTime, fmtDay, portalApi } from '../portalApi';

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
interface PayslipRow { id: string; period: string; periodLabel: string; year: number; month: number; kind: string; correctionNumber: number | null; paymentDate: string | null; company: string; legalEntityId: string; totalEarnings: number; totalDeductions: number; netAmount: number }
type Line = { code: string; name: string; quantity: number | null; amount: number };
interface PayslipDetail extends PayslipRow { earnings: { taxable: Line[]; nonTaxable: Line[] }; deductions: { legal: Line[]; tax: Line[]; thirdParty: Line[] }; bases: { pensionable: number; taxable: number; health: number; nonTaxableEarnings: number }; totals: { earnings: number; legalDeductions: number; otherDeductions: number; deductions: number; net: number }; informative: Array<{ name: string; quantity: number | null; amount: number }> }

export function MyPayslipsPage() {
  const [year, setYear] = useState('');
  const [month, setMonth] = useState('');
  const [company, setCompany] = useState('');
  const list = useAsync(() => portalApi.get<PayslipRow[]>(`/portal/payslips?${new URLSearchParams({ ...(year ? { year } : {}), ...(month ? { month } : {}), ...(company ? { legalEntityId: company } : {}) })}`), [year, month, company]);
  const all = useAsync(() => portalApi.get<PayslipRow[]>('/portal/payslips'));
  const [open, setOpen] = useState<PayslipDetail | null>(null);
  const [err, setErr] = useState('');
  const thisYear = new Date().getFullYear();
  const [from, setFrom] = useState(`${thisYear}-01`);
  const [to, setTo] = useState(`${thisYear}-12`);
  const years = [...new Set((all.data ?? []).map((r) => r.year))].sort((a, b) => b - a);
  const companies = [...new Map((all.data ?? []).map((r) => [r.legalEntityId, r.company])).entries()];
  const show = (id: string) => portalApi.get<PayslipDetail>(`/portal/payslips/${id}`).then(setOpen).catch((e) => setErr(errorText(e)));
  const pdf = (id: string, name: string) => portalApi.download(`/portal/payslips/${id}/pdf`, name).catch((e) => setErr(errorText(e)));
  return (
    <>
      <PageHead title="Mis liquidaciones" subtitle="Liquidaciones de remuneraciones definitivas emitidas por tu empleador." />
      <Card>
        <div className="pp-form pp-form-inline">
          <label>Año<select value={year} onChange={(e) => setYear(e.target.value)}><option value="">Todos</option>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select></label>
          <label>Mes<select value={month} onChange={(e) => setMonth(e.target.value)}><option value="">Todos</option>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></label>
          {companies.length > 1 && <label>Empresa<select value={company} onChange={(e) => setCompany(e.target.value)}><option value="">Todas</option>{companies.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></label>}
        </div>
        {err && <Alert kind="error">{err}</Alert>}
        {list.loading ? <p className="pp-muted">Cargando…</p> : !list.data?.length ? <p className="pp-muted">No hay liquidaciones definitivas para mostrar. Las liquidaciones aparecen aquí cuando el proceso de remuneraciones queda cerrado.</p> : (
          <div className="pp-table-wrap"><table className="pp-table"><thead><tr><th>Período</th><th>Tipo</th><th>Empresa</th><th>Pago</th><th>Líquido</th><th /></tr></thead>
            <tbody>{list.data.map((r) => <tr key={r.id}><td style={{ textTransform: 'capitalize' }}>{r.periodLabel}</td><td>{r.kind === 'REGULAR' ? 'Regular' : `Corrección ${r.correctionNumber ?? ''}`}</td><td>{r.company}</td><td>{fmtDay(r.paymentDate)}</td><td><strong>{clp(r.netAmount)}</strong></td>
              <td><div className="pp-btns"><button className="pp-btn pp-btn-sm" onClick={() => void show(r.id)}>Ver detalle</button><button className="pp-btn pp-btn-sm" onClick={() => void pdf(r.id, `Liquidacion_${r.period}.pdf`)}>PDF</button></div></td></tr>)}</tbody></table></div>
        )}
      </Card>
      {open && (
        <Card title={`Liquidación ${open.periodLabel}${open.kind === 'REGULAR' ? '' : ` · corrección ${open.correctionNumber ?? ''}`}`} actions={<button className="pp-btn pp-btn-sm pp-btn-ghost" onClick={() => setOpen(null)}>Cerrar</button>}>
          <p className="pp-small pp-muted">{open.company} · período de remuneración {open.period}{open.paymentDate ? ` · fecha de pago ${fmtDay(open.paymentDate)}` : ''}</p>
          <div className="pp-stats"><Stat label="Total haberes" value={clp(open.totals.earnings)} /><Stat label="Total descuentos" value={clp(open.totals.deductions)} /><Stat label="Líquido a pagar" value={clp(open.totals.net)} tone="primary" /></div>
          <div className="pp-grid2">
            <LinesBlock title="Haberes imponibles y tributables" lines={open.earnings.taxable} />
            <LinesBlock title="Haberes no imponibles" lines={open.earnings.nonTaxable} />
            <LinesBlock title="Descuentos legales (previsión y salud)" lines={open.deductions.legal} />
            <LinesBlock title="Impuesto único" lines={open.deductions.tax} />
            <LinesBlock title="Otros descuentos (terceros y convenidos)" lines={open.deductions.thirdParty} />
            <div><h3 className="pp-h3">Bases</h3><dl className="pp-dl"><dt>Imponible previsional</dt><dd>{clp(open.bases.pensionable)}</dd><dt>Base de salud</dt><dd>{clp(open.bases.health)}</dd><dt>Base tributable</dt><dd>{clp(open.bases.taxable)}</dd></dl></div>
          </div>
          {open.informative.length > 0 && <p className="pp-small pp-muted">Información adicional: {open.informative.map((i) => `${i.name}${i.quantity !== null ? ` ${i.quantity}` : ''}`).join(' · ')}</p>}
          <button className="pp-btn pp-btn-primary" onClick={() => void pdf(open.id, `Liquidacion_${open.period}.pdf`)}>Descargar PDF</button>
        </Card>
      )}
      <Card title="Reporte histórico">
        <div className="pp-form pp-form-inline">
          <label>Desde<input type="month" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>Hasta<input type="month" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <button className="pp-btn" onClick={() => portalApi.download(`/portal/payslips/report?from=${from}&to=${to}`, `Reporte_liquidaciones_${from}_${to}.pdf`).catch((e) => setErr(errorText(e)))}>Descargar reporte PDF</button>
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
interface Leave { id: string; number: string; type: string; company: string; issueDate: string; startDate: string; endDate: string; registeredDays: number; authorizedDays: number | null; status: string; statusLabel: string; payerStatusLabel: string; payer: string | null; subsidizedDays: number | null; carenciaDays: number | null; resolutionNumber: string | null; resolutionDate: string | null; continuationOf: string | null; documents: number }
interface LeaveDetail extends Leave { history: Array<{ at: string; event: string }>; notices: Array<{ message: string; at: string }>; documentsNotice: string | null }
const LEAVE_TONE: Record<string, string> = { AUTORIZADA: 'APROBADA', REDUCIDA: 'OBSERVADA', RECHAZADA: 'RECHAZADA', ANULADA: 'ANULADA', REGISTRADA: 'ENVIADA' };

export function MyMedicalLeavesPage() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [status, setStatus] = useState('');
  const list = useAsync(() => portalApi.get<Leave[]>(`/portal/medical-leaves?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(status ? { status } : {}) })}`), [from, to, status]);
  const [open, setOpen] = useState<LeaveDetail | null>(null);
  const [err, setErr] = useState('');
  const y = new Date().getFullYear();
  const [rFrom, setRFrom] = useState(`${y}-01-01`);
  const [rTo, setRTo] = useState(`${y}-12-31`);
  return (
    <>
      <PageHead title="Mis licencias médicas" subtitle="Consulta de tus licencias registradas. Por tu privacidad no se muestran diagnósticos ni antecedentes clínicos." />
      <Card>
        <div className="pp-form pp-form-inline">
          <label>Desde<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>Hasta<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label>Estado<select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todos</option><option value="REGISTRADA">En tramitación</option><option value="AUTORIZADA">Autorizada</option><option value="ANULADA">Anulada</option></select></label>
        </div>
        {err && <Alert kind="error">{err}</Alert>}
        {list.loading ? <p className="pp-muted">Cargando…</p> : !list.data?.length ? <p className="pp-muted">No hay licencias registradas para los filtros elegidos.</p> : (
          <ul className="pp-list">{list.data.map((l) => <li key={l.id}>
            <div><strong>Licencia N° {l.number}</strong> <Badge status={LEAVE_TONE[l.status] ?? 'DESISTIDA'} label={l.statusLabel} /><div className="pp-small pp-muted">{fmtDay(l.startDate)} → {fmtDay(l.endDate)} · {days(l.registeredDays)} · {l.type}</div></div>
            <div className="pp-btns"><button className="pp-btn pp-btn-sm" onClick={() => portalApi.get<LeaveDetail>(`/portal/medical-leaves/${l.id}`).then(setOpen).catch((e) => setErr(errorText(e)))}>Ver detalle</button><button className="pp-btn pp-btn-sm" onClick={() => portalApi.download(`/portal/medical-leaves/${l.id}/pdf`, `Licencia_${l.number}.pdf`).catch((e) => setErr(errorText(e)))}>Comprobante PDF</button></div>
          </li>)}</ul>
        )}
      </Card>
      {open && (
        <Card title={`Licencia N° ${open.number}`} actions={<button className="pp-btn pp-btn-sm pp-btn-ghost" onClick={() => setOpen(null)}>Cerrar</button>}>
          <dl className="pp-dl">
            <dt>Tipo</dt><dd>{open.type}</dd><dt>Empresa</dt><dd>{open.company}</dd><dt>Período</dt><dd>{fmtDay(open.startDate)} al {fmtDay(open.endDate)}</dd>
            <dt>Días registrados</dt><dd>{open.registeredDays}</dd>{open.authorizedDays !== null && <><dt>Días autorizados</dt><dd>{open.authorizedDays}</dd></>}
            <dt>Estado</dt><dd>{open.statusLabel}</dd><dt>Entidad pagadora</dt><dd>{open.payer ?? '—'} · {open.payerStatusLabel}</dd>
            {open.subsidizedDays !== null && <><dt>Días subsidiados</dt><dd>{open.subsidizedDays}</dd><dt>Días de carencia</dt><dd>{open.carenciaDays}</dd></>}
            {open.resolutionNumber && <><dt>Resolución</dt><dd>N° {open.resolutionNumber} {open.resolutionDate ? `del ${fmtDay(open.resolutionDate)}` : ''}</dd></>}
            {open.continuationOf && <><dt>Continuación de</dt><dd>N° {open.continuationOf}</dd></>}
          </dl>
          {open.notices.map((n, i) => <Alert key={i} kind="info">Aviso de Recursos Humanos ({fmtDateTime(n.at)}): {n.message}</Alert>)}
          {open.history.length > 0 && <><h3 className="pp-h3">Historial</h3><ol className="pp-timeline">{open.history.map((h, i) => <li key={i}><span className="pp-tl-dot" /><div>{h.event}<div className="pp-small pp-muted">{fmtDateTime(h.at)}</div></div></li>)}</ol></>}
          {open.documentsNotice && <p className="pp-small pp-muted">{open.documentsNotice}</p>}
        </Card>
      )}
      <Card title="Reporte histórico">
        <div className="pp-form pp-form-inline">
          <label>Desde<input type="date" value={rFrom} onChange={(e) => setRFrom(e.target.value)} /></label>
          <label>Hasta<input type="date" value={rTo} onChange={(e) => setRTo(e.target.value)} /></label>
          <button className="pp-btn" onClick={() => portalApi.download(`/portal/medical-leaves/report?from=${rFrom}&to=${rTo}`, `Reporte_licencias_${rFrom}_${rTo}.pdf`).catch((e) => setErr(errorText(e)))}>Descargar reporte PDF</button>
        </div>
      </Card>
    </>
  );
}
