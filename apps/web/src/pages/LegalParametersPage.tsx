import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Modal } from '../components/Modal';
import type {
  IuscMonthlyTable,
  LegalParameterCatalog,
  LegalParameterCatalogEntry,
  LegalParameterChange,
  LegalParameterNature,
  LegalParameterStatus,
  LegalParameterVersion,
  TaxBracketRow,
} from '../api/types';

const STATUS: Record<LegalParameterStatus, { label: string; badge: string }> = {
  DRAFT: { label: 'Borrador', badge: 'open' },
  APPROVED: { label: 'Aprobado', badge: 'active' },
  ANNULLED: { label: 'Anulado', badge: 'inactive' },
};

const PERIODICITY: Record<string, string> = { DAILY: 'Diaria', MONTHLY: 'Mensual', RANGE: 'Por rango' };
const NATURE_SHORT: Record<LegalParameterNature, string> = { PERIODICO: 'A · Periódico', PROLONGADO: 'B · Vigencia prolongada', ANUAL: 'C · Anual / resolución', GRADUAL: 'D · Gradualidad programada' };

const UNIT: Record<string, string> = { CLP: '$', UF: 'UF', UTM: 'UTM', PCT: '%', IMM: 'IMM', INDICE: 'índice' };

function todayChile(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
}

const day = (v?: string | null) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : 'abierta');

function fmtValue(value: string | null | undefined, unit: string): string {
  if (value == null) return '—';
  const n = Number(value);
  const text = n.toLocaleString('es-CL', { maximumFractionDigits: 6 });
  return unit === 'CLP' ? `$${text}` : `${text} ${UNIT[unit] ?? unit}`;
}

const SII_TABLE_TEMPLATE: TaxBracketRow[] = [
  { fromUtm: '0', toUtm: '13.5', factor: '0', deductionUtm: '0' },
  { fromUtm: '13.5', toUtm: '30', factor: '', deductionUtm: '' },
  { fromUtm: '30', toUtm: '50', factor: '', deductionUtm: '' },
  { fromUtm: '50', toUtm: '70', factor: '', deductionUtm: '' },
  { fromUtm: '70', toUtm: '90', factor: '', deductionUtm: '' },
  { fromUtm: '90', toUtm: '120', factor: '', deductionUtm: '' },
  { fromUtm: '120', toUtm: '310', factor: '', deductionUtm: '' },
  { fromUtm: '310', toUtm: null, factor: '', deductionUtm: '' },
];

const emptyForm = {
  scopeRef: '',
  numericValue: '',
  effectiveFrom: '',
  effectiveTo: '',
  legalReference: '',
  articleNumber: '',
  sourceName: '',
  sourceUrl: '',
  sourceDocument: '',
  sourcePublishedAt: '',
  verificationNotes: '',
};

/** Formulario de una nueva versión (borrador) de un parámetro del catálogo. */
function NewVersionForm({ entry, initialBrackets, onSaved, onCancel }: { entry: LegalParameterCatalogEntry; initialBrackets?: TaxBracketRow[]; onSaved: () => void; onCancel: () => void }) {
  const [form, setForm] = useState(emptyForm);
  // Tabla: se precarga con los tramos de la versión normativa vigente (solo se editan los que cambian).
  const [brackets, setBrackets] = useState<TaxBracketRow[]>(
    initialBrackets?.length
      ? initialBrackets.map((b) => ({ fromUtm: String(Number(b.fromUtm)), toUtm: b.toUtm == null ? null : String(Number(b.toUtm)), factor: String(Number(b.factor)), deductionUtm: String(Number(b.deductionUtm)) }))
      : SII_TABLE_TEMPLATE,
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const isTable = entry.valueType === 'TABLE';
  const set = (key: keyof typeof emptyForm, value: string) => setForm((f) => ({ ...f, [key]: value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    const opt = (v: string) => (v.trim() ? v.trim() : undefined);
    try {
      const created = await api.post<LegalParameterVersion>('/legal-parameters', {
        parameterCode: entry.code,
        scopeRef: opt(form.scopeRef),
        numericValue: isTable ? undefined : form.numericValue.trim(),
        effectiveFrom: form.effectiveFrom,
        effectiveTo: entry.periodicity === 'RANGE' ? opt(form.effectiveTo) : undefined,
        legalReference: opt(form.legalReference),
        articleNumber: opt(form.articleNumber),
        sourceName: opt(form.sourceName),
        sourceUrl: opt(form.sourceUrl),
        sourceDocument: opt(form.sourceDocument),
        sourcePublishedAt: opt(form.sourcePublishedAt),
        verificationNotes: opt(form.verificationNotes),
      });
      if (isTable) await api.put(`/legal-parameters/${created.id}/tax-brackets`, { brackets });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo registrar la versión');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="card form-grid" onSubmit={submit}>
      <h3 className="person-section-title">Nueva versión — {entry.name}</h3>
      <p className="hint" style={{ gridColumn: '1 / -1' }}>
        La versión se registra en borrador. Para aprobarla debe tener fuente oficial ({entry.officialSource}). Una versión
        aprobada no se edita: los cambios se registran como una nueva versión.
      </p>
      {error && <p className="error" style={{ gridColumn: '1 / -1' }}>{error}</p>}
      {entry.scope !== 'GLOBAL' && (
        <label>
          {entry.scope === 'AFP' ? 'AFP' : 'Entidad empleadora'}
          <select value={form.scopeRef} onChange={(e) => set('scopeRef', e.target.value)} required>
            <option value="">Seleccionar...</option>
            {entry.scopes.map((s) => (
              <option key={s.scopeRef ?? 'g'} value={s.scopeRef ?? ''}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {!isTable && (
        <label>
          Valor ({UNIT[entry.unit] ?? entry.unit}, hasta {entry.decimals} decimales, con punto)
          <input value={form.numericValue} onChange={(e) => set('numericValue', e.target.value)} inputMode="decimal" required />
        </label>
      )}
      <label>
        {entry.periodicity === 'DAILY' ? 'Fecha' : entry.periodicity === 'MONTHLY' ? 'Mes (día 1)' : 'Vigente desde'}
        <input type="date" value={form.effectiveFrom} onChange={(e) => set('effectiveFrom', e.target.value)} required />
      </label>
      {entry.periodicity === 'RANGE' && (
        <label>
          Vigente hasta (vacío = abierta)
          <input type="date" value={form.effectiveTo} onChange={(e) => set('effectiveTo', e.target.value)} />
        </label>
      )}
      {entry.autoSource && (
        <p className="hint" style={{ gridColumn: '1 / -1' }}>
          Fuente asignada automáticamente: {entry.autoSource.name.replace('{year}', (form.effectiveFrom || todayChile()).slice(0, 4))}.
        </p>
      )}
      {!entry.autoSource && <>
      <label>
        Referencia normativa
        <input value={form.legalReference} onChange={(e) => set('legalReference', e.target.value)} placeholder={entry.legalBasisHint} maxLength={200} />
      </label>
      <label>
        Artículo
        <input value={form.articleNumber} onChange={(e) => set('articleNumber', e.target.value)} maxLength={20} />
      </label>
      <label>
        Fuente oficial (organismo / publicación)
        <input value={form.sourceName} onChange={(e) => set('sourceName', e.target.value)} maxLength={150} />
      </label>
      <label>
        URL de la fuente
        <input type="url" value={form.sourceUrl} onChange={(e) => set('sourceUrl', e.target.value)} maxLength={500} placeholder="https://" />
      </label>
      <label>
        Documento (resolución, oficio, ley)
        <input value={form.sourceDocument} onChange={(e) => set('sourceDocument', e.target.value)} maxLength={300} />
      </label>
      <label>
        Fecha de publicación
        <input type="date" value={form.sourcePublishedAt} onChange={(e) => set('sourcePublishedAt', e.target.value)} />
      </label>
      <label style={{ gridColumn: '1 / -1' }}>
        Notas de verificación
        <textarea value={form.verificationNotes} onChange={(e) => set('verificationNotes', e.target.value)} maxLength={1000} rows={2} />
      </label>
      </>}
      {isTable && (
        <div style={{ gridColumn: '1 / -1' }}>
          <p className="hint">
            Tramos en UTM: el último tramo no tiene tope. El sistema verifica la continuidad del impuesto en cada límite.
            Registre una versión nueva <strong>solo cuando cambie la normativa tributaria</strong> (tramos, factores o rebajas):
            si solo cambia la UTM, apruebe la UTM del mes y la tabla en pesos se genera automáticamente. Deje «Vigente hasta»
            vacío para una tabla permanente.
          </p>
          <table className="table">
            <thead>
              <tr><th>Desde (UTM)</th><th>Hasta (UTM)</th><th>Factor</th><th>Rebaja (UTM)</th></tr>
            </thead>
            <tbody>
              {brackets.map((b, i) => (
                <tr key={i}>
                  {(['fromUtm', 'toUtm', 'factor', 'deductionUtm'] as const).map((k) => (
                    <td key={k}>
                      <input
                        value={b[k] ?? ''}
                        disabled={k === 'toUtm' && i === brackets.length - 1}
                        placeholder={k === 'toUtm' && i === brackets.length - 1 ? 'y más' : ''}
                        onChange={(e) => setBrackets((rows) => rows.map((r, j) => (j === i ? { ...r, [k]: e.target.value } : r)))}
                        inputMode="decimal"
                        required={!(k === 'toUtm' && i === brackets.length - 1)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="form-actions row-actions">
        <button type="submit" disabled={saving}>{saving ? 'Guardando...' : 'Registrar borrador'}</button>
        <button type="button" onClick={onCancel}>Cancelar</button>
      </div>
    </form>
  );
}

const money = (v: string | null) =>
  v == null ? 'Y MÁS' : '$ ' + Number(v).toLocaleString('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nextCent = (v: string) => (Number(v) + 0.01).toFixed(2);

/** Versión normativa aprobada vigente hoy (o, si no hay, la aprobada más reciente). */
function currentNormative(versions: LegalParameterVersion[]): LegalParameterVersion | undefined {
  const today = todayChile();
  const approved = versions.filter((v) => v.status === 'APPROVED' && !v.isExample);
  return (
    approved.find((v) => v.effectiveFrom.slice(0, 10) <= today && (!v.effectiveTo || v.effectiveTo.slice(0, 10) >= today)) ??
    [...approved].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]
  );
}

/** Tabla normativa vigente (tramos en UTM), independiente de la UTM mensual. */
function NormativeTable({ versions }: { versions: LegalParameterVersion[] }) {
  const v = currentNormative(versions);
  if (!v) return <p className="hint">No hay una tabla normativa aprobada.</p>;
  return (
    <div>
      <p className="hint">
        Versión v{v.version}, vigente {day(v.effectiveFrom)} → {day(v.effectiveTo)}
        {v.periodicity === 'MONTHLY' ? ' (versión mensual histórica; las versiones nuevas son normativas, por rango de vigencia)' : ''}. Fuente:{' '}
        {v.sourceUrl ? <a href={v.sourceUrl} target="_blank" rel="noreferrer">{v.sourceName ?? 'SII'}</a> : (v.sourceName ?? 'sin fuente')}.
      </p>
      <table className="table">
        <thead><tr><th>Tramo</th><th>Desde (UTM)</th><th>Hasta (UTM)</th><th>Factor</th><th>Rebaja (UTM)</th></tr></thead>
        <tbody>
          {v.taxBrackets?.map((b, i) => (
            <tr key={b.id ?? i}>
              <td>{i + 1}</td>
              <td>{Number(b.fromUtm)}</td>
              <td>{b.toUtm == null ? 'y más' : Number(b.toUtm)}</td>
              <td>{Number(b.factor) === 0 ? 'Exento' : Number(b.factor)}</td>
              <td>{Number(b.deductionUtm)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Tabla mensual en pesos generada (UTM del mes × tabla normativa), para contrastar con el SII. */
function MonthlyTable() {
  const [period, setPeriod] = useState(todayChile().slice(0, 7));
  const [data, setData] = useState<IuscMonthlyTable | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    setData(null);
    api
      .get<IuscMonthlyTable>('/legal-parameters/iusc/monthly-table?period=' + period)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudo generar la tabla'));
  }, [period]);
  return (
    <div>
      <label>
        Período <input type="month" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} />
      </label>
      {error && <p className="error">{error}</p>}
      {data && (
        <>
          <p className="hint">
            UTM {data.period}: {'$'}{Number(data.utm.value).toLocaleString('es-CL')} (v{data.utm.version}) · tabla normativa v{data.normative.version} (
            {day(data.normative.effectiveFrom)} → {day(data.normative.effectiveTo)}). {data.rounding}. Generada automáticamente, sin digitación.
            {data.normative.sourceUrl && (
              <> Contraste con la <a href={data.normative.sourceUrl} target="_blank" rel="noreferrer">publicación del SII</a>.</>
            )}
          </p>
          <table className="table">
            <thead><tr><th>Renta líquida imponible desde</th><th>Hasta</th><th>Factor</th><th>Cantidad a rebajar</th></tr></thead>
            <tbody>
              {data.rows.map((r, i) => (
                <tr key={r.order}>
                  <td>{i === 0 ? '-.-' : money(nextCent(r.fromClp))}</td>
                  <td>{money(r.toClp)}</td>
                  <td>{r.exempt ? 'Exento' : Number(r.factor).toLocaleString('es-CL', { maximumFractionDigits: 4 })}</td>
                  <td>{r.exempt ? '-.-' : money(r.deductionClp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

/** Historial de versiones de un parámetro, con aprobación y anulación. */
function HistoryModal({ entry, canWrite, onClose, onChanged }: { entry: LegalParameterCatalogEntry; canWrite: boolean; onClose: () => void; onChanged: () => void }) {
  const [versions, setVersions] = useState<LegalParameterVersion[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const isTable = entry.valueType === 'TABLE';
  const [tab, setTab] = useState<'normative' | 'monthly' | 'history'>(isTable ? 'normative' : 'history');
  const scopeLabel = useMemo(() => Object.fromEntries(entry.scopes.map((s) => [`${entry.scope}:${s.scopeRef}`, s.label])), [entry]);

  async function load() {
    setVersions(await api.get<LegalParameterVersion[]>(`/legal-parameters?code=${entry.code}`));
  }
  useEffect(() => {
    load().catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar el historial'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.code]);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo completar la acción');
    }
  }

  const approve = (v: LegalParameterVersion) => {
    if (window.confirm(`¿Aprobar ${v.parameterCode} v${v.version}? Una versión aprobada no puede editarse.`)) act(() => api.post(`/legal-parameters/${v.id}/approve`));
  };
  const annul = (v: LegalParameterVersion) => {
    const reason = window.prompt(`Motivo de anulación de ${v.parameterCode} v${v.version}:`);
    if (reason?.trim()) act(() => api.post(`/legal-parameters/${v.id}/annul`, { reason: reason.trim() }));
  };
  const verify = (v: LegalParameterVersion) => {
    // Sin cuadro de notas: basta confirmar; el sistema registra quién verificó y cuándo.
    if (window.confirm(`¿Confirma que el valor y la vigencia de ${v.parameterCode} v${v.version} coinciden con la fuente oficial registrada?`)) {
      act(() => api.post(`/legal-parameters/${v.id}/verify`, {}));
    }
  };
  const ratify = (v: LegalParameterVersion) => {
    if (window.confirm(`¿Ratificar como acto administrativo propio la aprobación de ${v.parameterCode} v${v.version} hecha en la carga de implementación (${v.loadBatch})?`)) {
      act(() => api.post(`/legal-parameters/${v.id}/ratify`));
    }
  };
  const [changes, setChanges] = useState<Record<string, LegalParameterChange[]>>({});
  const toggleChanges = async (v: LegalParameterVersion) => {
    if (changes[v.id]) { setChanges(({ [v.id]: _, ...rest }) => rest); return; }
    try { const list = await api.get<LegalParameterChange[]>(`/legal-parameters/${v.id}/changes`); setChanges((c) => ({ ...c, [v.id]: list })); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'No se pudo cargar la bitácora'); }
  };
  const setEnd = (v: LegalParameterVersion) => {
    const to = window.prompt(`Término de vigencia de ${v.parameterCode} v${v.version} (AAAA-MM-DD). Déjelo vacío para que rija hasta que lo reemplace una nueva versión:`, v.effectiveTo?.slice(0, 10) ?? '');
    if (to === null) return;
    const reason = window.prompt('Motivo del cambio (queda en la bitácora):');
    if (reason?.trim()) act(() => api.post(`/legal-parameters/${v.id}/validity-end`, { effectiveTo: to.trim() || null, reason: reason.trim() }));
  };
  const today = todayChile();
  const phase = (v: LegalParameterVersion) =>
    v.status !== 'APPROVED' ? null : v.effectiveFrom.slice(0, 10) > today ? 'Futura' : v.effectiveTo && v.effectiveTo.slice(0, 10) < today ? 'Histórica' : 'Vigente';
  const remove = (v: LegalParameterVersion) => {
    if (window.confirm(`¿Eliminar el borrador v${v.version}?`)) act(() => api.delete(`/legal-parameters/${v.id}`));
  };

  return (
    <Modal title={entry.name} subtitle={`${entry.code} · ${PERIODICITY[entry.periodicity]} · ${entry.officialSource}`} onClose={onClose}>
      {error && <p className="error">{error}</p>}
      <p className="hint">{entry.description} Referencia: {entry.legalBasisHint}.</p>
      <p className="hint">
        Naturaleza: <strong>{NATURE_SHORT[entry.nature]}</strong>.{' '}
        {entry.nature === 'PERIODICO'
          ? 'Se registra un valor por cada día o mes.'
          : entry.nature === 'GRADUAL'
            ? 'Cada escalón legal es una versión con su inicio; al aprobarla cierra la anterior el día previo.'
            : 'Se registra una sola vez y rige mientras no se apruebe una nueva vigencia (no requiere fecha de término ni registros mensuales).'}
        {entry.reviewAfterMonths ? ` Aviso de revisión a los ${entry.reviewAfterMonths} meses.` : ''}
      </p>
      {entry.role === 'CONTROL_TOTAL' && (
        <p className="hint">Total de control: no se aplica en cálculos; se aplican sus componentes y su suma debe igualarlo (se valida al aprobar).</p>
      )}
      {entry.role === 'DEPRECATED' && <p className="error">Código obsoleto: no admite versiones nuevas.</p>}
      {isTable && (
        <div className="tabs">
          <button className={tab === 'normative' ? 'active' : ''} onClick={() => setTab('normative')}>Tabla normativa de tramos</button>
          <button className={tab === 'monthly' ? 'active' : ''} onClick={() => setTab('monthly')}>Valores mensuales generados</button>
          <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>Historial de versiones y aprobaciones</button>
        </div>
      )}
      {isTable && tab === 'normative' && <NormativeTable versions={versions} />}
      {isTable && tab === 'monthly' && <MonthlyTable />}
      {canWrite && !adding && entry.role !== 'DEPRECATED' && tab !== 'monthly' && (
        <div className="row-actions">
          <button onClick={() => setAdding(true)}>{entry.periodicity === 'RANGE' ? 'Registrar nueva vigencia' : 'Nueva versión'}</button>
        </div>
      )}
      {adding && (
        <NewVersionForm
          entry={entry}
          initialBrackets={isTable ? currentNormative(versions)?.taxBrackets : undefined}
          onCancel={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            load().catch(() => undefined);
            onChanged();
          }}
        />
      )}
      {tab === 'history' && <table className="table">
        <thead>
          <tr>
            <th>Versión</th>
            {entry.scope !== 'GLOBAL' && <th>Ámbito</th>}
            <th>Vigencia</th>
            <th>Valor</th>
            <th>Estado</th>
            <th>Fuente</th>
            {canWrite && <th>Acciones</th>}
          </tr>
        </thead>
        <tbody>
          {versions.length === 0 && (
            <tr><td colSpan={7} className="empty">Sin versiones registradas.</td></tr>
          )}
          {versions.map((v) => (
            <tr key={v.id}>
              <td>v{v.version}{v.isExample && <div className="hint">ejemplo</div>}</td>
              {entry.scope !== 'GLOBAL' && <td>{scopeLabel[v.scopeKey] ?? v.scopeKey}</td>}
              <td>
                {v.periodicity === 'DAILY' ? day(v.effectiveFrom) : `${day(v.effectiveFrom)} → ${day(v.effectiveTo)}`}
                {phase(v) && <div><span className={`badge ${phase(v) === 'Vigente' ? 'active' : phase(v) === 'Futura' ? 'open' : 'inactive'}`}>{phase(v)}</span></div>}
                {changes[v.id] && (
                  <table className="table nested">
                    <tbody>
                      {changes[v.id].length === 0 && <tr><td className="hint">Sin cambios registrados.</td></tr>}
                      {changes[v.id].map((c) => (
                        <tr key={c.id}><td className="hint">{c.changedAt.slice(0, 10)} · {c.field === 'effectiveTo' ? 'término' : 'estado'}: {c.oldValue} → {c.newValue}{c.reason ? ` — ${c.reason}` : ''}{c.changedBy ? ` (${c.changedBy})` : ''}</td></tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </td>
              <td>
                {entry.valueType === 'TABLE' ? (
                  <button type="button" onClick={() => setExpanded(expanded === v.id ? null : v.id)}>
                    {v.taxBrackets?.length ?? 0} tramos {expanded === v.id ? '▲' : '▼'}
                  </button>
                ) : (
                  fmtValue(v.numericValue, entry.unit)
                )}
                {expanded === v.id && (
                  <table className="table nested">
                    <tbody>
                      {v.taxBrackets?.map((b) => (
                        <tr key={b.id}>
                          <td>{Number(b.fromUtm)} – {b.toUtm == null ? 'y más' : Number(b.toUtm)} UTM</td>
                          <td>factor {Number(b.factor)}</td>
                          <td>rebaja {Number(b.deductionUtm)} UTM</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </td>
              <td>
                <span className={`badge ${STATUS[v.status].badge}`}>{STATUS[v.status].label}</span>
                {v.lockedAt && <div className="hint">Bloqueado hasta {day(v.lockedThrough)}</div>}
                {v.status === 'APPROVED' && (
                  <div className="hint">
                    {v.approvalOrigin === 'IMPLEMENTATION_LOAD' ? `Carga de implementación (${v.loadBatch}), sesión ${v.approvedBy}` : `Aprobación administrativa por ${v.approvedBy}`}
                  </div>
                )}
                {v.approvalOrigin === 'IMPLEMENTATION_LOAD' && (
                  v.ratifiedAt ? <div className="hint">Ratificada por {v.ratifiedBy}</div> : <span className="badge open">Pendiente de ratificación</span>
                )}
                <div className="hint">
                  {v.normativeStatus === 'VERIFIED' ? `Verificación normativa: ${v.verifiedBy ?? ''}` : 'Sin verificación normativa'}
                </div>
                {v.status === 'ANNULLED' && <div className="hint">{v.annulReason}</div>}
              </td>
              <td>
                {v.sourceUrl ? <a href={v.sourceUrl} target="_blank" rel="noreferrer">{v.sourceName ?? 'Fuente'}</a> : (v.sourceName ?? <span className="legacy-debt">Sin fuente</span>)}
                {v.legalReference && <div className="hint">{v.legalReference}{v.articleNumber ? `, ${v.articleNumber}` : ''}</div>}
                {v.verificationNotes && <div className="hint">{v.verificationNotes}</div>}
              </td>
              {canWrite && (
                <td className="row-actions">
                  {v.status === 'DRAFT' && !v.isExample && v.normativeStatus !== 'VERIFIED' && <button onClick={() => verify(v)}>Verificar</button>}
                  {v.status === 'DRAFT' && !v.isExample && v.normativeStatus === 'VERIFIED' && <button onClick={() => approve(v)}>Aprobar</button>}
                  {v.status === 'APPROVED' && v.approvalOrigin === 'IMPLEMENTATION_LOAD' && !v.ratifiedAt && <button onClick={() => ratify(v)}>Ratificar</button>}
                  {v.status === 'APPROVED' && v.periodicity === 'RANGE' && <button onClick={() => setEnd(v)}>Término de vigencia</button>}
                  <button onClick={() => toggleChanges(v)}>{changes[v.id] ? 'Ocultar bitácora' : 'Bitácora'}</button>
                  {v.status === 'DRAFT' && <button onClick={() => remove(v)}>Eliminar</button>}
                  {v.status !== 'ANNULLED' && !v.lockedAt && <button onClick={() => annul(v)}>Anular</button>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>}
    </Modal>
  );
}

/**
 * Parámetros legales y económicos (D11): catálogo con el valor aprobado vigente a
 * la fecha consultada, los parámetros pendientes y el historial de versiones.
 */
export function LegalParametersPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'ADMIN';
  const [asOf, setAsOf] = useState(todayChile());
  const [catalog, setCatalog] = useState<LegalParameterCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyPending, setOnlyPending] = useState(false);
  const [nature, setNature] = useState<'' | LegalParameterNature>('');
  const [selected, setSelected] = useState<LegalParameterCatalogEntry | null>(null);

  async function load(date = asOf) {
    setCatalog(await api.get<LegalParameterCatalog>(`/legal-parameters/catalog?asOf=${date}`));
  }
  useEffect(() => {
    load().catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar el catálogo'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asOf]);

  // Un código obsoleto nunca tendrá valor vigente: no se cuenta ni se muestra como pendiente.
  const isPending = (p: LegalParameterCatalogEntry) => p.role !== 'DEPRECATED' && p.scopes.some((s) => !s.current || s.needsUpdate?.some((n) => n.reason !== 'BORRADORES'));
  const pendingCount = catalog?.parameters.filter(isPending).length ?? 0;
  const groups = useMemo(() => {
    const list = (catalog?.parameters ?? []).filter((p) => (!onlyPending || isPending(p)) && (!nature || p.nature === nature));
    return Object.entries(catalog?.categories ?? {})
      .map(([key, label]) => ({ key, label, items: list.filter((p) => p.category === key) }))
      .filter((g) => g.items.length);
  }, [catalog, onlyPending, nature]);

  return (
    <div>
      <div className="page-header">
        <h1>Parámetros legales</h1>
      </div>
      <p className="hint">
        Valores legales y económicos usados por el cálculo de remuneraciones. El cálculo solo utiliza versiones aprobadas,
        con fuente oficial y vigentes en la fecha; los valores de ejemplo, los borradores y los vencidos no se utilizan.
        Solo los valores periódicos (UF, UTM, IPC) se registran por día o mes: las tasas y topes se registran una vez y
        rigen hasta que se apruebe una nueva vigencia, que cierra la anterior el día previo.
      </p>
      {error && <p className="error">{error}</p>}
      <div className="contract-filter">
        <label>
          Vigencia al
          <input type="date" value={asOf} onChange={(e) => e.target.value && setAsOf(e.target.value)} />
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} /> Solo los que requieren actualización ({pendingCount})
        </label>
        <label>
          Naturaleza
          <select value={nature} onChange={(e) => setNature(e.target.value as '' | LegalParameterNature)}>
            <option value="">Todas</option>
            {(Object.keys(NATURE_SHORT) as LegalParameterNature[]).map((k) => <option key={k} value={k}>{NATURE_SHORT[k]}</option>)}
          </select>
        </label>
      </div>

      {groups.map((g) => (
        <div key={g.key}>
          <h3 className="section-title">{g.label}</h3>
          <table className="table">
            <thead>
              <tr>
                <th>Parámetro</th>
                <th>Naturaleza</th>
                <th>Valor vigente al {day(catalog?.asOf)}</th>
                <th>Fuente</th>
                <th>Borradores</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {g.items.map((p) => (
                <tr key={p.code}>
                  <td>
                    <strong>{p.name}</strong>
                    <div className="hint">{p.code}{p.role === 'CONTROL_TOTAL' ? ' · total de control (no se aplica)' : p.role === 'DEPRECATED' ? ' · obsoleto' : ''}</div>
                  </td>
                  <td>{NATURE_SHORT[p.nature]}<div className="hint">{PERIODICITY[p.periodicity]}</div></td>
                  <td>
                    {p.scopes.map((s) => (
                      <div key={s.scopeRef ?? 'g'}>
                        {p.scope !== 'GLOBAL' && <span className="hint">{s.label}: </span>}
                        {s.current ? (
                          <>
                            {p.valueType === 'TABLE' ? `Tabla v${s.current.version}` : fmtValue(s.current.numericValue, p.unit)}{' '}
                            <span className="hint">v{s.current.version} · {day(s.current.effectiveFrom)} → {day(s.current.effectiveTo)}</span>
                            {s.current.approvalOrigin === 'IMPLEMENTATION_LOAD' && !s.current.ratifiedAt && (
                              <span className="hint"> · carga de implementación, sin ratificar</span>
                            )}
                          </>
                        ) : (
                          <span className="badge open" title={s.failureMessage ?? ''}>Pendiente: {s.failureMessage}</span>
                        )}
                        {s.future?.map((f) => (
                          <div key={f.id} className="hint">Futura: {p.valueType === 'TABLE' ? `tabla v${f.version}` : fmtValue(f.numericValue, p.unit)} desde {day(f.effectiveFrom)} (v{f.version})</div>
                        ))}
                        {p.periodicity === 'RANGE' && (s.history?.length ?? 0) > 0 && <div className="hint">{s.history.length} versión(es) histórica(s)</div>}
                        {s.needsUpdate?.filter((n) => n.reason !== 'SIN_VIGENTE').map((n) => (
                          <div key={n.reason + n.message}><span className={`badge ${n.blocking ? 'inactive' : 'open'}`}>Requiere actualización</span> <span className="hint">{n.message}</span></div>
                        ))}
                      </div>
                    ))}
                  </td>
                  <td>{p.scopes.find((s) => s.current)?.current?.sourceName ?? <span className="hint">{p.officialSource}</span>}</td>
                  <td>{p.drafts || '—'}</td>
                  <td>
                    <button onClick={() => setSelected(p)}>Historial</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}

      {selected && (
        <HistoryModal entry={selected} canWrite={canWrite} onClose={() => setSelected(null)} onChanged={() => load().catch(() => undefined)} />
      )}
    </div>
  );
}
