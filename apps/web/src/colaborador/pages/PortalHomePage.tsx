import { Link } from 'react-router-dom';
import { Alert, Badge, Card, PageHead, Stat, useAsync } from '../components';
import { useState } from 'react';
import { days, errorText, fmtDateTime, fmtDay, portalApi, type Home } from '../portalApi';
import { usePortalMode, usePortalPath } from '../portalMode';

export function PortalHomePage() {
  const { data: h, error, loading } = useAsync(() => portalApi.get<Home>('/portal/home'));
  const [dlErr, setDlErr] = useState('');
  const { readOnly } = usePortalMode();
  const to = usePortalPath();
  if (loading) return <p className="pp-muted">Cargando tu información…</p>;
  if (error || !h) return <Alert kind="error">{error || 'No fue posible cargar tu información'}</Alert>;
  const v = h.vacation;
  return (
    <>
      <PageHead title={`Hola, ${h.employee.fullName.split(' ')[0]}`} subtitle={`${h.legalEntity.name} · ${h.contract.position}`} />
      {h.regimeNotice && <Alert kind="info">{h.regimeNotice}</Alert>}
      <div className="pp-stats">
        <Stat label="Vacaciones disponibles" value={v ? days(Math.max(v.available, 0)) : '—'} hint={v ? `${days(v.accrued)} en camino (anualidad en curso)` : undefined} tone="primary" />
        <Stat label="Descanso compensatorio" value={h.compensatory.hasPact || h.compensatory.totalMinutes ? `${h.compensatory.availableDays} jornadas` : 'Sin pacto'} hint={h.compensatory.expiredDays ? `${h.compensatory.expiredDays} vencidas: deben pagarse` : 'No se descuenta de tus vacaciones'} tone="ok" />
        <Stat label="Días libres de la empresa" value={days(h.companyDays.available)} hint={h.companyDays.granted ? `${days(h.companyDays.granted)} otorgados` : 'Sin días otorgados'} />
        <Stat label="Trámites en curso" value={h.pendingRequests.length} hint={h.unreadNotifications ? `${h.unreadNotifications} notificaciones sin leer` : 'Al día'} tone="muted" />
      </div>
      <div className="pp-grid2">
        <Card title="Mi contrato">
          <dl className="pp-dl">
            <dt>Empresa</dt><dd>{h.legalEntity.name}</dd>
            <dt>Cargo</dt><dd>{h.contract.position}</dd>
            <dt>Contrato</dt><dd>N° {h.contract.number} · {h.contract.typeName}</dd>
            <dt>Ingreso</dt><dd>{fmtDay(h.referenceDate)}</dd>
            <dt>Jornada</dt><dd>{h.contract.weeklyHours} horas semanales</dd>
            {h.contract.endDate && <><dt>Término</dt><dd>{fmtDay(h.contract.endDate)}</dd></>}
            {h.nextAnniversary && <><dt>Próxima anualidad</dt><dd>{fmtDay(h.nextAnniversary)}</dd></>}
          </dl>
        </Card>
        <Card title="Trámites en curso" actions={readOnly ? undefined : <Link className="pp-btn pp-btn-sm pp-btn-primary" to={to('/vacaciones')}>Solicitar vacaciones</Link>}>
          {h.pendingRequests.length === 0 ? <p className="pp-muted">No tienes trámites pendientes.</p> : (
            <ul className="pp-list">{h.pendingRequests.map((r) => <li key={r.id}><div><strong>{r.typeName}</strong><div className="pp-small pp-muted">{fmtDay(r.startDate)} → {fmtDay(r.endDate)} · {days(r.businessDays)}</div></div><Badge status={r.status} label={r.statusLabel} /></li>)}</ul>
          )}
          <Link className="pp-link" to={to('/solicitudes')}>Ver todas mis solicitudes</Link>
        </Card>
        <Card title="Última liquidación" actions={<Link className="pp-btn pp-btn-sm" to={to('/liquidaciones')}>Ver todas</Link>}>
          {h.payslips.length === 0 ? <p className="pp-muted">Aún no hay liquidaciones definitivas disponibles.</p> : (
            <div className="pp-btns" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
              <div><strong>Período {h.payslips[0].period}</strong><div className="pp-small pp-muted">Líquido ${Math.round(h.payslips[0].netAmount).toLocaleString('es-CL')}</div></div>
              <button className="pp-btn pp-btn-sm pp-btn-primary" onClick={() => portalApi.download(`/portal/payslips/${h.payslips[0].id}/pdf`, `Liquidacion_${h.payslips[0].period}.pdf`).catch((e) => setDlErr(errorText(e)))}>Descargar PDF</button>
            </div>
          )}
          {dlErr && <Alert kind="error">{dlErr}</Alert>}
        </Card>
        <Card title="Licencias médicas recientes" actions={<Link className="pp-btn pp-btn-sm" to={to('/licencias')}>Ver todas</Link>}>
          {h.recentLeaves.length === 0 ? <p className="pp-muted">No tienes licencias registradas.</p> : <ul className="pp-list">{h.recentLeaves.map((l) => <li key={l.id}><div><strong>N° {l.number}</strong><div className="pp-small pp-muted">{fmtDay(l.startDate)} → {fmtDay(l.endDate)} · {days(l.days)}</div></div><Badge status={l.status === 'AUTORIZADA' ? 'APROBADA' : l.status === 'ANULADA' ? 'ANULADA' : 'ENVIADA'} label={l.status === 'REGISTRADA' ? 'En tramitación' : l.status.charAt(0) + l.status.slice(1).toLowerCase()} /></li>)}</ul>}
        </Card>
        <Card title="Certificados" actions={<Link className="pp-btn pp-btn-sm" to={to('/certificados')}>{readOnly ? 'Ver certificados' : 'Emitir certificado'}</Link>}>
          {h.certificates.length === 0 ? <p className="pp-muted">Aún no has emitido certificados.</p> : <ul className="pp-list">{h.certificates.map((c) => <li key={c.id}><div><strong>{c.typeName}</strong><div className="pp-small pp-muted">{c.number} · {fmtDateTime(c.issuedAt)}</div></div><Badge status={c.status} /></li>)}</ul>}
        </Card>
        {!readOnly && <Card title="Notificaciones" className="pp-span2">
          {h.notifications.length === 0 ? <p className="pp-muted">No tienes notificaciones.</p> : <ul className="pp-list">{h.notifications.map((n) => <li key={n.id} className={n.readAt ? '' : 'unread'}><div><strong>{n.title}</strong><div className="pp-small pp-muted">{n.body}</div></div><span className="pp-small pp-muted">{fmtDateTime(n.createdAt)}</span></li>)}</ul>}
          <Link className="pp-link" to={to('/notificaciones')}>Ver todas</Link>
        </Card>}
      </div>
    </>
  );
}
