import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';

/**
 * CONTAB-01 · Sección «Contabilización» del Maestro de conceptos: asociación versionada del concepto a una cuenta del
 * Plan de Cuentas en Tránsito (y su contrapartida). Es independiente del guardado del concepto: no cambia su
 * fórmula, cálculo, clasificación ni historial de liquidaciones. Sin asociación, el concepto se sigue calculando y
 * queda «pendiente de configuración contable».
 */
interface Acc { id: string; code: string; name: string; accountClass: string; status: string }
interface Rule { id: string; validFrom: string; validTo: string | null; status: string; notes: string | null; createdBy: string | null; transitAccount: { code: string; name: string } | null; counterpartAccount: { code: string; name: string } | null }
interface Info { accountable: boolean; employerContribution: boolean; ownSide: 'DEBE' | 'HABER'; defaultCounterpart: { code: string; name: string } | null; rules: Rule[] }
const dmy = (v: string | null) => (v ? v.split('-').reverse().join('-') : 'Sin término');
const today = () => new Date().toISOString().slice(0, 10);

export function ConceptAccountingSection({ conceptId, conceptCode }: { conceptId: string; conceptCode: string }) {
  const { user } = useAuth();
  const canEdit = user?.role === 'ADMIN' || (user?.permissions ?? []).includes('accounting.transit.manage');
  const [info, setInfo] = useState<Info | null>(null);
  const [accounts, setAccounts] = useState<Acc[]>([]);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [form, setForm] = useState({ transitAccountId: '', counterpartAccountId: '', validFrom: '2026-01-01', validTo: '9999-12-31', notes: '' });
  const load = async () => {
    try {
      const [i, a] = await Promise.all([api.get<Info>(`/payroll-accounting/concepts/${conceptId}/rules`), api.get<Acc[]>('/payroll-accounting/transit-accounts?status=ACTIVE')]);
      setInfo(i); setAccounts(a); setUnavailable(null);
    } catch (e) {
      setUnavailable(e instanceof ApiError && e.routeMissing ? 'La API en ejecución aún no publica la contabilización de conceptos.' : e instanceof ApiError && e.status === 403 ? 'Sin permiso para consultar la contabilización de conceptos.' : 'No se pudo cargar la contabilización del concepto.');
    }
  };
  useEffect(() => { setError(null); setOk(null); load(); }, [conceptId]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = info?.rules.find((r) => r.status === 'ACTIVE' && r.validFrom <= today() && (!r.validTo || r.validTo >= today()));
  async function save() {
    setError(null); setOk(null);
    try {
      await api.post('/payroll-accounting/concept-rules', { conceptId, transitAccountId: form.transitAccountId, counterpartAccountId: form.counterpartAccountId || null, validFrom: form.validFrom, validTo: form.validTo || null, notes: form.notes || null });
      setOk(`Asociación contable de ${conceptCode} registrada.`); setForm({ ...form, notes: '' }); load();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'No se pudo registrar la asociación'); }
  }
  async function close(r: Rule) {
    const to = window.prompt('Cerrar la vigencia de esta asociación al (AAAA-MM-DD)', today());
    if (!to) return;
    setError(null); setOk(null);
    try { await api.patch(`/payroll-accounting/concept-rules/${r.id}`, { validTo: to }); setOk('Vigencia cerrada.'); load(); } catch (e) { setError(e instanceof ApiError ? e.message : 'No se pudo cerrar la vigencia'); }
  }
  return (
    <div data-testid="concept-accounting-section">
      <h3>Contabilización</h3>
      {unavailable ? <p className="hint">{unavailable}</p> : !info ? <p className="hint">Cargando…</p> : !info.accountable ? (
        <p className="hint"><span className="badge inactive">No contabilizable</span> Línea informativa o modelo de la biblioteca: no genera preasiento.</p>
      ) : <>
        <p className="hint">
          Estado: {current ? <span className="badge active">Configurado</span> : <span className="badge open">Pendiente de configuración contable</span>}{' '}
          {current ? <>Cuenta en tránsito <strong>{current.transitAccount?.code}</strong> ({info.ownSide === 'DEBE' ? 'Debe' : 'Haber'}) · contrapartida <strong>{current.counterpartAccount?.code ?? `${info.defaultCounterpart?.code ?? '—'} (líquidos por pagar, por defecto)`}</strong></> : 'El concepto se sigue calculando; su línea de preasiento queda pendiente de mapeo.'}
        </p>
        {error && <p className="error" role="alert">{error}</p>}
        {ok && <p className="hint" role="status">{ok}</p>}
        {canEdit && (
          <div className="form-grid">
            <label>Cuenta en tránsito ({info.ownSide === 'DEBE' ? 'Debe' : 'Haber'})
              <select value={form.transitAccountId} onChange={(e) => setForm({ ...form, transitAccountId: e.target.value })} data-testid="concept-transit-account">
                <option value="">Seleccionar…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
              </select>
            </label>
            <label>Contrapartida ({info.ownSide === 'DEBE' ? 'Haber' : 'Debe'}){info.employerContribution ? ' — obligatoria' : ''}
              <select value={form.counterpartAccountId} onChange={(e) => setForm({ ...form, counterpartAccountId: e.target.value })}>
                <option value="">{info.employerContribution ? 'Seleccionar…' : `Por defecto: ${info.defaultCounterpart ? `${info.defaultCounterpart.code} · ${info.defaultCounterpart.name}` : 'cuenta de líquidos por pagar (no definida)'}`}</option>
                {accounts.filter((a) => a.id !== form.transitAccountId).map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
              </select>
            </label>
            <label>Vigente desde<input type="date" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} /></label>
            <label>Vigente hasta<input type="date" value={form.validTo} onChange={(e) => setForm({ ...form, validTo: e.target.value })} /></label>
            <label style={{ gridColumn: '1 / -1' }}>Notas<input value={form.notes} maxLength={300} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
            <div className="form-actions"><button type="button" onClick={save} disabled={!form.transitAccountId}>Registrar asociación contable</button></div>
            <p className="hint" style={{ gridColumn: '1 / -1' }}>Una asociación nueva desde una fecha cierra la anterior el día previo. Las asociaciones no se editan ni se borran: se cierran y se versionan.</p>
          </div>
        )}
        <table className="table nested" data-testid="concept-accounting-rules">
          <thead><tr><th>Cuenta en tránsito</th><th>Contrapartida</th><th>Vigencia</th><th>Estado</th><th>Registrada por</th><th /></tr></thead>
          <tbody>{info.rules.length ? info.rules.map((r) => (
            <tr key={r.id}>
              <td>{r.transitAccount ? `${r.transitAccount.code} · ${r.transitAccount.name}` : '—'}</td>
              <td>{r.counterpartAccount ? `${r.counterpartAccount.code} · ${r.counterpartAccount.name}` : 'Líquidos por pagar (por defecto)'}</td>
              <td>{dmy(r.validFrom)} → {dmy(r.validTo)}</td>
              <td><span className={`badge ${r.status === 'ACTIVE' ? 'active' : 'inactive'}`}>{r.status === 'ACTIVE' ? 'Activo' : 'Inactivo'}</span></td>
              <td>{r.createdBy ?? '—'}</td>
              <td>{canEdit && r.status === 'ACTIVE' && <button type="button" className="secondary" onClick={() => close(r)}>Cerrar vigencia</button>}</td>
            </tr>
          )) : <tr><td colSpan={6} className="empty">Sin asociación contable.</td></tr>}</tbody>
        </table>
      </>}
    </div>
  );
}
