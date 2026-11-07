import { Link } from 'react-router-dom';
import { Alert, Card, PageHead, Stat, useAsync } from '../components';
import { fmtDay, portalApi } from '../portalApi';
import { usePortalPath } from '../portalMode';

interface Comp {
  availableDays: number; availableDaysExact: number; availableMinutes: number; pendingMinutes: number; expiredDays: number; dailyMinutes: number; totalMinutes: number; usedMinutes: number;
  pact: { agreedAt: string; validFrom: string; validTo: string | null } | null; pacts: Array<{ id: string; agreedAt: string; validFrom: string; validTo: string | null; status: string }>;
  credits: Array<{ workDate: string; restMinutes: number; remainingMinutes: number; expiresAt: string | null; expired: boolean }>;
  norms: Array<{ code: string; version: number; value: number | null; status: string; article: string }>;
  legalEntity: string;
}
const h = (m: number) => `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;

export function MyCompensatoryPage() {
  const { data: c, error, loading } = useAsync(() => portalApi.get<Comp>('/portal/compensatory'));
  const to = usePortalPath();
  if (loading) return <p className="pp-muted">Cargando…</p>;
  if (error || !c) return <Alert kind="error">{error}</Alert>;
  const factor = c.norms.find((n) => n.code === 'DC_FACTOR_DESCANSO');
  const max = c.norms.find((n) => n.code === 'DC_MAX_DIAS_ANUALIDAD');
  return (
    <>
      <PageHead title="Mis descansos compensatorios" subtitle="Días de descanso por horas extraordinarias pactadas. No se descuentan de tus vacaciones legales." />
      {!c.pact && <Alert kind="info">No tienes un pacto escrito vigente de compensación de horas extraordinarias. Sin pacto, tus horas extraordinarias se pagan en tu liquidación.</Alert>}
      <div className="pp-stats">
        <Stat label="Jornadas disponibles" value={c.availableDays} hint={`${h(c.availableMinutes)} de descanso`} tone="primary" />
        <Stat label="En solicitudes" value={h(c.pendingMinutes)} />
        <Stat label="Usado" value={h(c.usedMinutes)} />
        {c.expiredDays > 0 && <Stat label="No usadas a tiempo" value={`${c.expiredDays} jornadas`} hint="Deben pagarse como horas extraordinarias" tone="warn" />}
      </div>
      <Card title="Cómo funciona">
        <ul className="pp-bullets">
          <li>Por cada hora extraordinaria pactada recibes {factor?.value ?? '—'} horas de descanso.{factor?.status === 'POR_VALIDAR' && ' (valor en validación jurídica)'}</li>
          <li>El máximo es de {max?.value ?? '—'} días hábiles por cada año de contrato; las horas que lo superen se pagan.</li>
          <li>El descanso se toma en jornadas completas de {h(c.dailyMinutes)}.</li>
          <li>Para solicitarlo, elige «Descanso compensatorio» en <Link to={to('/vacaciones')}>Mis vacaciones</Link>.</li>
        </ul>
        {c.pact && <p className="pp-small pp-muted">Pacto vigente desde {fmtDay(c.pact.validFrom)}{c.pact.validTo ? ` hasta ${fmtDay(c.pact.validTo)}` : ''} (suscrito el {fmtDay(c.pact.agreedAt)}).</p>}
      </Card>
      <Card title="Horas acreditadas">
        {c.credits.length === 0 ? <p className="pp-muted">Aún no tienes horas acreditadas.</p> : (
          <div className="pp-table-wrap"><table className="pp-table"><thead><tr><th>Horas extraordinarias del</th><th>Descanso acreditado</th><th>Saldo</th><th>Usar antes del</th></tr></thead>
            <tbody>{c.credits.map((x, i) => <tr key={i}><td>{fmtDay(x.workDate)}</td><td>{h(x.restMinutes)}</td><td>{h(x.remainingMinutes)}</td><td>{x.expiresAt ? fmtDay(x.expiresAt) : '—'}{x.expired && x.remainingMinutes > 0 ? ' · vencido (a pago)' : ''}</td></tr>)}</tbody></table></div>
        )}
      </Card>
    </>
  );
}
