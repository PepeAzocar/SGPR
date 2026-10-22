import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';

interface Regime { id: string; code: string; name: string; engineRegime: string | null }
interface FactorTable {
  id: string; laborRegimeId: string; version: number; effectiveFrom: string; effectiveTo: string | null; status: 'DRAFT' | 'ACTIVE' | 'INACTIVE';
  source: string | null; notes: string | null; createdBy: string | null; activatedBy: string | null; activatedAt: string | null;
  laborRegime: { code: string; name: string }; factors: Array<{ bienniumNumber: number; factor: string }>;
}

const POSITIONS = Array.from({ length: 16 }, (_, i) => i);
const STATUS: Record<FactorTable['status'], string> = { DRAFT: 'Borrador', ACTIVE: 'Activa', INACTIVE: 'Inactiva' };
const day = (v: string | null) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : 'vigente');
const empty = () => ({ effectiveFrom: '', effectiveTo: '', source: '', notes: '', factors: POSITIONS.map(() => '') });

/**
 * BIE-001 — Factores de bienios por régimen jurídico: 16 posiciones (0 a 15 bienios), factor
 * decimal (3 enteros, 4 decimales), versiones con vigencia sin superposiciones. Los factores
 * los ingresa el operador desde el instrumento que corresponda.
 */
export function BienniumFactorsPage() {
  const [regimes, setRegimes] = useState<Regime[]>([]);
  const [regimeId, setRegimeId] = useState('');
  const [tables, setTables] = useState<FactorTable[]>([]);
  const [form, setForm] = useState(empty());
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    api.get<Regime[]>('/biennium-factor-tables/regimes').then((r) => { setRegimes(r); setRegimeId(r[0]?.id ?? ''); })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los regímenes'));
  }, []);
  async function load() {
    if (regimeId) setTables(await api.get<FactorTable[]>(`/biennium-factor-tables?laborRegimeId=${regimeId}`));
  }
  useEffect(() => { void load().catch(() => undefined); setForm(empty()); setEditing(null); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [regimeId]);

  async function save() {
    setError(null); setInfo(null);
    const body = { laborRegimeId: regimeId, effectiveFrom: form.effectiveFrom, effectiveTo: form.effectiveTo || null, source: form.source || undefined, notes: form.notes || undefined, factors: POSITIONS.map((n) => ({ bienniumNumber: n, factor: form.factors[n].trim().replace(',', '.') })) };
    try {
      if (editing) await api.patch(`/biennium-factor-tables/${editing}`, body);
      else await api.post('/biennium-factor-tables', body);
      setInfo('Versión guardada como borrador. Actívela para que rija.');
      setForm(empty()); setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar');
    }
  }

  async function act(t: FactorTable, action: 'activate' | 'deactivate' | 'delete') {
    setError(null); setInfo(null);
    try {
      if (action === 'delete') await api.delete(`/biennium-factor-tables/${t.id}`);
      else await api.post(`/biennium-factor-tables/${t.id}/${action}`, {});
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Acción no permitida');
    }
  }

  function edit(t: FactorTable) {
    setEditing(t.id);
    setForm({ effectiveFrom: t.effectiveFrom.slice(0, 10), effectiveTo: t.effectiveTo?.slice(0, 10) ?? '', source: t.source ?? '', notes: t.notes ?? '', factors: POSITIONS.map((n) => t.factors.find((f) => f.bienniumNumber === n)?.factor ?? '') });
  }
  const regime = regimes.find((r) => r.id === regimeId);

  return (
    <div>
      <h1>Factores de bienios</h1>
      <p className="hint">
        Factor por régimen jurídico y número de bienios (0 a 15), con versiones y vigencias. El sistema no propone valores: se ingresan
        desde el instrumento legal o institucional que corresponda. Los regímenes distintos del Código del Trabajo pueden registrar
        factores, pero su motor legal aún no está implementado.
      </p>
      {error && <p className="error">{error}</p>}
      {info && <p className="hint">{info}</p>}
      <div className="tabs">
        {regimes.map((r) => <button key={r.id} className={r.id === regimeId ? 'active' : ''} onClick={() => setRegimeId(r.id)}>{r.name}</button>)}
      </div>

      <table className="table">
        <thead><tr><th>Versión</th><th>Vigencia</th><th>Factores (bienios 0 → 15)</th><th>Fuente</th><th>Estado</th><th></th></tr></thead>
        <tbody>
          {tables.map((t) => (
            <tr key={t.id}>
              <td>v{t.version}</td>
              <td>{day(t.effectiveFrom)} a {day(t.effectiveTo)}</td>
              <td style={{ fontFamily: 'monospace', maxWidth: 420 }}>{t.factors.map((f) => `${f.bienniumNumber}: ${f.factor}`).join(' · ')}</td>
              <td>{t.source ?? '—'}</td>
              <td>{STATUS[t.status]}{t.activatedBy ? <div className="hint">Activada por {t.activatedBy}</div> : null}</td>
              <td className="row-actions">
                {t.status === 'DRAFT' && <><button type="button" onClick={() => edit(t)}>Editar</button><button type="button" onClick={() => act(t, 'activate')}>Activar</button><button type="button" onClick={() => act(t, 'delete')}>Eliminar borrador</button></>}
                {t.status === 'ACTIVE' && <button type="button" onClick={() => act(t, 'deactivate')}>Desactivar</button>}
              </td>
            </tr>
          ))}
          {tables.length === 0 && <tr><td colSpan={6} className="empty">Sin versiones para {regime?.name ?? 'el régimen'}.</td></tr>}
        </tbody>
      </table>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>{editing ? 'Editar borrador' : `Nueva versión — ${regime?.name ?? ''}`}</h3>
        <div className="form-grid">
          <label>Vigente desde<input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} /></label>
          <label>Vigente hasta (vacío = vigente)<input type="date" value={form.effectiveTo} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} /></label>
          <label>Fuente o instrumento<input value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} maxLength={300} /></label>
          <label>Observaciones<input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={500} /></label>
        </div>
        <div className="form-grid">
          {POSITIONS.map((n) => (
            <label key={n}>
              {n} bienio{n === 1 ? '' : 's'}
              <input value={form.factors[n]} inputMode="decimal" placeholder="0,0000" onChange={(e) => { const f = [...form.factors]; f[n] = e.target.value; setForm({ ...form, factors: f }); }} />
            </label>
          ))}
        </div>
        <div className="row-actions">
          <button type="button" onClick={save} disabled={!form.effectiveFrom || form.factors.some((f) => !f.trim())}>{editing ? 'Guardar borrador' : 'Crear borrador'}</button>
          {editing && <button type="button" onClick={() => { setEditing(null); setForm(empty()); }}>Cancelar</button>}
        </div>
      </div>
    </div>
  );
}
