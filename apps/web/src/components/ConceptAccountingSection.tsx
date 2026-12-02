import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { todayCivil } from '../lib/datetime';

/**
 * CONTAB-01/02 · Sección «Contabilización» del Maestro de conceptos: reglas versionadas del concepto con LADO DE
 * IMPUTACIÓN CONTABLE (Debe / Haber / Según operación), cuenta en tránsito, contrapartida (solo aportes del empleador),
 * tipo de operación, regla de importe, prioridad y condiciones. Es independiente del guardado del concepto: no cambia
 * su fórmula, cálculo, clasificación ni historial de liquidaciones.
 */
interface Acc { id: string; code: string; name: string; accountClass: string; economicClass: string | null; status: string }
interface Rule { id: string; side: string; operationType: string | null; amountRule: string; amountPercent: number; priority: number; conditions: Record<string, unknown>; validFrom: string; validTo: string | null; status: string; notes: string | null; createdBy: string | null; replacesRuleId: string | null; transitAccount: { code: string; name: string } | null; counterpartAccount: { code: string; name: string } | null }
interface Info { accountable: boolean; employerContribution: boolean; group: string; requiredLegs: string[]; ownSide: 'DEBE' | 'HABER'; allowedOperations: string[]; defaultCounterpart: { code: string; name: string } | null; coverage: { DEBE: number; HABER: number }; complete: boolean; pendingDecision: string | null; legacy: { debitAccount: string | null; creditAccount: string | null; clearingAccount: string | null }; rules: Rule[] }
const SIDE: Record<string, string> = { DEBE: 'Debe', HABER: 'Haber', SEGUN_OPERACION: 'Según operación' };
const OPERATION_LABEL: Record<string, string> = { DEVENGO: 'Devengo de remuneraciones', AJUSTE_REGULARIZACION: 'Ajuste o regularización', COMPENSACION: 'Compensación o recuperación', DESCUENTO_LEGAL: 'Descuento legal', RETENCION_VOLUNTARIA: 'Retención voluntaria', DESCUENTO_JUDICIAL: 'Descuento judicial', APORTE_EMPLEADOR: 'Aporte del empleador', ANTICIPO: 'Anticipo', OBLIGACION_POR_PAGAR: 'Obligación por pagar' };
const dmy = (v: string | null) => (v ? v.split('-').reverse().join('-') : 'Sin término');
const today = () => todayCivil();
const empty = { transitAccountId: '', counterpartAccountId: '', side: 'SEGUN_OPERACION', operationType: '', amountRule: 'TOTAL', amountPercent: '100', priority: '100', regimeIds: [] as string[], processType: '', sign: '', validFrom: '2026-01-01', validTo: '9999-12-31', notes: '', replacesRuleId: '' };
const condText = (c: Record<string, unknown>, regimes: Array<{ id: string; name: string }>) => {
  const parts: string[] = [];
  if (Array.isArray(c.laborRegimeIds)) parts.push(`Régimen: ${(c.laborRegimeIds as string[]).map((id) => regimes.find((r) => r.id === id)?.name ?? id).join(', ')}`);
  if (Array.isArray(c.processTypes)) parts.push(`Proceso: ${(c.processTypes as string[]).map((t) => (t === 'CORRECTION' ? 'Corrección' : 'Regular')).join(', ')}`);
  if (c.sign) parts.push(c.sign === 'POSITIVO' ? 'Solo montos positivos' : 'Solo montos negativos');
  if (Array.isArray(c.legalEntityIds)) parts.push(`${(c.legalEntityIds as string[]).length} empleador(es)`);
  return parts.join(' · ') || 'General';
};

export function ConceptAccountingSection({ conceptId, conceptCode }: { conceptId: string; conceptCode: string }) {
  const { user } = useAuth();
  const canEdit = user?.role === 'ADMIN' || (user?.permissions ?? []).includes('accounting.transit.manage');
  const [info, setInfo] = useState<Info | null>(null);
  const [accounts, setAccounts] = useState<Acc[]>([]);
  const [regimes, setRegimes] = useState<Array<{ id: string; name: string }>>([]);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [form, setForm] = useState(empty);
  const load = async () => {
    try {
      const [i, a] = await Promise.all([api.get<Info>(`/payroll-accounting/concepts/${conceptId}/rules`), api.get<Acc[]>('/payroll-accounting/transit-accounts?status=ACTIVE')]);
      setInfo(i); setAccounts(a); setUnavailable(null);
      setForm((f) => ({ ...f, operationType: f.operationType || i.allowedOperations[0] || '' }));
    } catch (e) {
      setUnavailable(e instanceof ApiError && e.routeMissing ? 'La API en ejecución aún no publica la contabilización de conceptos.' : e instanceof ApiError && e.status === 403 ? 'Sin permiso para consultar la contabilización de conceptos.' : 'No se pudo cargar la contabilización del concepto.');
    }
  };
  useEffect(() => { setError(null); setOk(null); setForm(empty); load(); api.get<Array<{ id: string; name: string }>>('/labor-regimes').then(setRegimes).catch(() => setRegimes([])); }, [conceptId]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = (info?.rules ?? []).filter((r) => r.status === 'ACTIVE' && r.validFrom <= today() && (!r.validTo || r.validTo >= today()));
  async function save() {
    setError(null); setOk(null);
    const conditions: Record<string, unknown> = {};
    if (form.regimeIds.length) conditions.laborRegimeIds = form.regimeIds;
    if (form.processType) conditions.processTypes = [form.processType];
    if (form.sign) conditions.sign = form.sign;
    try {
      await api.post('/payroll-accounting/concept-rules', { conceptId, transitAccountId: form.transitAccountId, counterpartAccountId: form.counterpartAccountId || null, side: form.side, operationType: form.operationType || undefined, amountRule: form.amountRule, amountPercent: Number(form.amountPercent), priority: Number(form.priority), conditions, validFrom: form.validFrom, validTo: form.validTo || null, notes: form.notes || null, replacesRuleId: form.replacesRuleId || null });
      setOk(`Regla contable de ${conceptCode} registrada.`); setForm({ ...empty, operationType: form.operationType }); load();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'No se pudo registrar la regla'); }
  }
  async function close(r: Rule) {
    const to = window.prompt('Cerrar la vigencia de esta regla al (AAAA-MM-DD)', today());
    if (!to) return;
    setError(null); setOk(null);
    try { await api.patch(`/payroll-accounting/concept-rules/${r.id}`, { validTo: to }); setOk('Vigencia cerrada.'); load(); } catch (e) { setError(e instanceof ApiError ? e.message : 'No se pudo cerrar la vigencia'); }
  }
  function newVersion(r: Rule) {
    setForm({ ...empty, side: r.side, operationType: r.operationType ?? '', amountRule: r.amountRule, amountPercent: String(r.amountPercent), priority: String(r.priority), regimeIds: (r.conditions.laborRegimeIds as string[]) ?? [], processType: ((r.conditions.processTypes as string[]) ?? [])[0] ?? '', sign: (r.conditions.sign as string) ?? '', validFrom: today(), replacesRuleId: r.id });
    setOk(`Nueva versión de la regla ${r.transitAccount?.code ?? ''}: elija la cuenta y la fecha desde la que rige (la vigente se cerrará el día previo).`);
  }
  const statusBadge = !info ? null : !current.length ? <span className="badge open">Pendiente de configuración contable</span> : info.complete ? <span className="badge active">Configurado</span> : <span className="badge open">Incompleto (cobertura Debe {info.coverage.DEBE}% · Haber {info.coverage.HABER}%)</span>;
  return (
    <div data-testid="concept-accounting-section">
      <h3>Contabilización</h3>
      {unavailable ? <p className="hint">{unavailable}</p> : !info ? <p className="hint">Cargando…</p> : !info.accountable ? (
        <p className="hint"><span className="badge inactive">No contabilizable</span> Línea informativa o modelo de la biblioteca: no genera preasiento.</p>
      ) : <>
        <p className="hint">
          Estado: {statusBadge}{' '}
          {info.employerContribution ? 'Aporte del empleador: debe cubrir el Debe (gasto patronal) y el Haber (obligación) al 100 %, con contrapartida o con dos reglas.' : `Concepto del trabajador: un único movimiento al ${info.ownSide === 'DEBE' ? 'Debe' : 'Haber'}; la contrapartida es la línea de remuneraciones líquidas por pagar de cada liquidación${info.defaultCounterpart ? ` (${info.defaultCounterpart.code})` : ''}.`}
        </p>
        {info.pendingDecision && <p className="hint" data-testid="pending-decision"><strong>Decisión pendiente:</strong> {info.pendingDecision}</p>}
        {(info.legacy.debitAccount || info.legacy.creditAccount || info.legacy.clearingAccount) && <p className="hint">Campos contables anteriores (texto libre, solo referencia histórica; no generan movimientos): {[info.legacy.debitAccount && `debe ${info.legacy.debitAccount}`, info.legacy.creditAccount && `haber ${info.legacy.creditAccount}`, info.legacy.clearingAccount && `simbólica ${info.legacy.clearingAccount}`].filter(Boolean).join(' · ')}.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {ok && <p className="hint" role="status">{ok}</p>}
        {canEdit && (
          <div className="form-grid">
            <label>Lado de imputación contable
              <select value={form.side} onChange={(e) => setForm({ ...form, side: e.target.value })} data-testid="rule-side">
                {Object.entries(SIDE).map(([k, v]) => <option key={k} value={k}>{v}{k === 'SEGUN_OPERACION' ? ` (${info.ownSide === 'DEBE' ? 'Debe' : 'Haber'}; se invierte si el monto es negativo)` : ''}</option>)}
              </select>
            </label>
            <label>Cuenta en tránsito
              <select value={form.transitAccountId} onChange={(e) => setForm({ ...form, transitAccountId: e.target.value })} data-testid="concept-transit-account">
                <option value="">Seleccionar…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
              </select>
            </label>
            {info.employerContribution && <label>Cuenta de contrapartida (lado opuesto)
              <select value={form.counterpartAccountId} onChange={(e) => setForm({ ...form, counterpartAccountId: e.target.value })}>
                <option value="">Sin contrapartida (otra regla cubre el lado opuesto)</option>
                {accounts.filter((a) => a.id !== form.transitAccountId).map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
              </select>
            </label>}
            <label>Tipo de operación económica
              <select value={form.operationType} onChange={(e) => setForm({ ...form, operationType: e.target.value })}>{info.allowedOperations.map((o) => <option key={o} value={o}>{OPERATION_LABEL[o] ?? o}</option>)}</select>
            </label>
            <label>Regla de cálculo del importe
              <select value={form.amountRule} onChange={(e) => setForm({ ...form, amountRule: e.target.value, amountPercent: e.target.value === 'TOTAL' ? '100' : form.amountPercent })}><option value="TOTAL">Total del monto de la liquidación</option><option value="PORCENTAJE">Porcentaje del monto (líneas múltiples)</option></select>
            </label>
            {form.amountRule === 'PORCENTAJE' && <label>Porcentaje<input type="number" min="0.01" max="100" step="0.01" value={form.amountPercent} onChange={(e) => setForm({ ...form, amountPercent: e.target.value })} /></label>}
            <label>Prioridad (menor número, mayor precedencia)<input type="number" min="1" max="999" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} /></label>
            <label>Condición: régimen
              <select multiple value={form.regimeIds} onChange={(e) => setForm({ ...form, regimeIds: [...e.target.selectedOptions].map((o) => o.value) })}>{regimes.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
            </label>
            <label>Condición: tipo de proceso<select value={form.processType} onChange={(e) => setForm({ ...form, processType: e.target.value })}><option value="">Todos</option><option value="REGULAR">Regular</option><option value="CORRECTION">Corrección</option></select></label>
            <label>Condición: signo del monto<select value={form.sign} onChange={(e) => setForm({ ...form, sign: e.target.value })}><option value="">Cualquiera</option><option value="POSITIVO">Solo positivos</option><option value="NEGATIVO">Solo negativos</option></select></label>
            <label>Vigente desde<input type="date" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} /></label>
            <label>Vigente hasta<input type="date" value={form.validTo} onChange={(e) => setForm({ ...form, validTo: e.target.value })} /></label>
            <label style={{ gridColumn: '1 / -1' }}>Notas<input value={form.notes} maxLength={300} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
            <div className="form-actions">
              <button type="button" onClick={save} disabled={!form.transitAccountId}>{form.replacesRuleId ? 'Registrar nueva versión' : 'Registrar regla contable'}</button>
              {form.replacesRuleId && <button type="button" className="secondary" onClick={() => { setForm(empty); setOk(null); }}>Cancelar nueva versión</button>}
            </div>
            <p className="hint" style={{ gridColumn: '1 / -1' }}>Las reglas no se editan ni se borran: se cierran o se reemplazan por una nueva versión. Entre las reglas que cumplen sus condiciones se aplica el nivel de menor prioridad; varias reglas del mismo nivel reparten el monto por porcentaje (cada lado debe sumar 100 %).</p>
          </div>
        )}
        <table className="table nested" data-testid="concept-accounting-rules">
          <thead><tr><th>Lado</th><th>Cuenta en tránsito</th><th>Contrapartida</th><th>Operación</th><th>Importe</th><th>Prioridad · condiciones</th><th>Vigencia</th><th>Estado</th><th /></tr></thead>
          <tbody>{info.rules.length ? info.rules.map((r) => (
            <tr key={r.id}>
              <td>{SIDE[r.side] ?? r.side}</td>
              <td>{r.transitAccount ? `${r.transitAccount.code} · ${r.transitAccount.name}` : '—'}</td>
              <td>{r.counterpartAccount ? `${r.counterpartAccount.code}` : info.employerContribution ? '—' : 'Líquido por pagar'}</td>
              <td>{OPERATION_LABEL[r.operationType ?? ''] ?? '—'}</td>
              <td>{r.amountRule === 'TOTAL' ? 'Total' : `${r.amountPercent}%`}</td>
              <td>{r.priority} · {condText(r.conditions ?? {}, regimes)}</td>
              <td>{dmy(r.validFrom)} → {dmy(r.validTo)}</td>
              <td><span className={`badge ${r.status === 'ACTIVE' ? 'active' : 'inactive'}`}>{r.status === 'ACTIVE' ? 'Activo' : 'Inactivo'}</span><small style={{ display: 'block' }}>{r.createdBy}</small></td>
              <td className="row-actions">{canEdit && r.status === 'ACTIVE' && <><button type="button" className="secondary" onClick={() => newVersion(r)}>Nueva versión</button><button type="button" className="secondary" onClick={() => close(r)}>Cerrar vigencia</button></>}</td>
            </tr>
          )) : <tr><td colSpan={9} className="empty">Sin reglas contables.</td></tr>}</tbody>
        </table>
      </>}
    </div>
  );
}
