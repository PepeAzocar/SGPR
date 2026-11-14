import { useState } from 'react';
import { api, ApiError } from '../api/client';
import { downloadBase64, fileToBase64, type MdMaintainer } from '../api/masterData';
import { Modal } from './Modal';

/**
 * MNT-01 — Importación masiva desde Excel: 1) plantilla oficial, 2) archivo, 3) lectura y validación en la API
 * (duplicados, referencias por código, obligatorios, vigencias, alcance por empresa), 4) vista previa con errores
 * por fila, 5) confirmación explícita, 6) proceso controlado fila a fila por el endpoint OFICIAL del mantenedor
 * (mismas validaciones, permisos y bitácora), 7) informe de resultados registrado en la bitácora.
 * Nunca se sobrescribe un código existente salvo en la modalidad explícita «Crear y actualizar».
 */
type Row = { fila: number; accion: 'CREAR' | 'ACTUALIZAR' | 'ERROR'; codigo: string | null; id: string | null; payload: Record<string, unknown>; errores: string[] };
type Preview = { token: string; huella: string; mantenedor: string; recurso: string; modalidad: string; columnasNoReconocidas: string[]; columnasObligatoriasFaltantes: string[]; resumen: { filas: number; crear: number; actualizar: number; errores: number }; filas: Row[] };
type Result = { fila: number; ok: boolean; accion: string; id?: string | null; error?: string | null };
const errText = (e: unknown) => (e instanceof ApiError ? [e.message, ...e.details].join(' · ') : (e as Error).message);

export function MasterDataImportModal({ def, onClose, onDone }: { def: MdMaintainer; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<'CREATE' | 'UPSERT'>('CREATE');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<Result[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyErrors, setOnlyErrors] = useState(false);

  async function template() {
    setError(null);
    try { const r = await api.get<{ fileName: string; mime: string; base64: string }>(`/master-data/${encodeURIComponent(def.key)}/template`); downloadBase64(r.base64, r.fileName, r.mime); }
    catch (e) { setError(errText(e)); }
  }
  async function validate() {
    if (!file) return;
    setBusy(true); setError(null); setPreview(null); setConfirmed(false); setResults(null);
    try { setPreview(await api.post<Preview>(`/master-data/${encodeURIComponent(def.key)}/import/preview`, { fileBase64: await fileToBase64(file), mode })); }
    catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  }
  async function run() {
    if (!preview) return;
    const valid = preview.filas.filter((r) => r.accion !== 'ERROR');
    setBusy(true); setError(null); setProgress({ done: 0, total: valid.length });
    const out: Result[] = [];
    const reason = { 'X-Change-Reason': encodeURIComponent(`Importación masiva desde Excel (huella ${preview.huella})`) };
    for (const r of valid) {
      try {
        if (r.accion === 'CREAR') { const created = await api.post<{ id?: string }>(preview.recurso, r.payload); out.push({ fila: r.fila, ok: true, accion: r.accion, id: created?.id ?? null }); }
        else { await api.patch(`${preview.recurso}/${r.id}`, r.payload, reason); out.push({ fila: r.fila, ok: true, accion: r.accion, id: r.id }); }
      } catch (e) { out.push({ fila: r.fila, ok: false, accion: r.accion, error: errText(e) }); }
      setProgress({ done: out.length, total: valid.length });
    }
    try { await api.post(`/master-data/${encodeURIComponent(def.key)}/import/report`, { token: preview.token, results: out }); }
    catch (e) { setError(`La importación se procesó, pero no se pudo registrar el informe: ${errText(e)}`); }
    setResults(out); setBusy(false); onDone();
  }

  const shown = preview ? (onlyErrors ? preview.filas.filter((r) => r.accion === 'ERROR') : preview.filas) : [];
  const valid = preview ? preview.resumen.crear + preview.resumen.actualizar : 0;
  return (
    <Modal title={`Importar desde Excel · ${def.label}`} subtitle="plantilla, validación, vista previa y confirmación" onClose={busy ? () => undefined : onClose}>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {!results && (
        <div style={{ display: 'grid', gap: 10 }}>
          <div className="row-actions">
            <button type="button" onClick={template}>1. Descargar plantilla oficial</button>
            <small className="hint">Incluye instrucciones y hojas con los códigos válidos de cada catálogo de referencia.</small>
          </div>
          <label>2. Archivo Excel (.xlsx)
            <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPreview(null); }} />
          </label>
          <fieldset style={{ border: '1px solid var(--border, #ddd)', borderRadius: 6, padding: 8 }}>
            <legend>Modalidad</legend>
            <label style={{ display: 'block' }}><input type="radio" name="mode" checked={mode === 'CREATE'} onChange={() => { setMode('CREATE'); setPreview(null); }} /> Crear (un código existente se informa como error; nunca se sobrescribe)</label>
            {def.can.update && <label style={{ display: 'block' }}><input type="radio" name="mode" checked={mode === 'UPSERT'} onChange={() => { setMode('UPSERT'); setPreview(null); }} /> Crear y actualizar (un código existente se actualiza; celda vacía = sin cambio)</label>}
          </fieldset>
          <div><button type="button" className="btn btn-primary" disabled={!file || busy} onClick={validate}>{busy && !progress ? 'Validando…' : '3. Leer y validar'}</button></div>
          {preview && (
            <>
              <p><strong>4. Vista previa:</strong> {preview.resumen.filas} fila(s) · crear {preview.resumen.crear} · actualizar {preview.resumen.actualizar} · con errores {preview.resumen.errores} <small className="hint">(huella {preview.huella})</small></p>
              {preview.columnasObligatoriasFaltantes.length > 0 && <div className="alert alert-error">Faltan columnas obligatorias: {preview.columnasObligatoriasFaltantes.join(', ')}</div>}
              {preview.columnasNoReconocidas.length > 0 && <div className="alert">Columnas no reconocidas (se ignoran): {preview.columnasNoReconocidas.join(', ')}</div>}
              <label><input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} /> Mostrar solo filas con errores</label>
              <div style={{ maxHeight: 300, overflow: 'auto' }}>
                <table className="table">
                  <thead><tr><th>Fila</th><th>Acción</th><th>Código</th><th>Errores</th></tr></thead>
                  <tbody>{shown.map((r) => (
                    <tr key={r.fila}><td>{r.fila}</td><td>{r.accion === 'CREAR' ? 'Crear' : r.accion === 'ACTUALIZAR' ? 'Actualizar' : <strong>Error</strong>}</td><td>{r.codigo ?? '—'}</td><td><small>{r.errores.join(' · ') || '—'}</small></td></tr>
                  ))}{!shown.length && <tr><td colSpan={4} className="empty">Sin filas.</td></tr>}</tbody>
                </table>
              </div>
              {valid > 0 ? (
                <>
                  <label><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> 5. Confirmo que deseo {preview.resumen.crear ? `crear ${preview.resumen.crear}` : ''}{preview.resumen.crear && preview.resumen.actualizar ? ' y ' : ''}{preview.resumen.actualizar ? `actualizar ${preview.resumen.actualizar}` : ''} registro(s){preview.resumen.errores ? `; las ${preview.resumen.errores} fila(s) con errores se omiten` : ''}.</label>
                  <div><button type="button" className="btn btn-primary" disabled={!confirmed || busy} onClick={run}>{progress ? `Procesando ${progress.done}/${progress.total}…` : '6. Importar'}</button></div>
                </>
              ) : <p><strong>No hay filas válidas para importar.</strong> Corrija el archivo y vuelva a validarlo.</p>}
            </>
          )}
        </div>
      )}
      {results && (
        <div style={{ display: 'grid', gap: 8 }}>
          <p><strong>7. Informe:</strong> {results.filter((r) => r.ok).length} registro(s) procesados correctamente · {results.filter((r) => !r.ok).length} con error. El detalle quedó en la bitácora del mantenedor.</p>
          {results.some((r) => !r.ok) && (
            <table className="table"><thead><tr><th>Fila</th><th>Error</th></tr></thead><tbody>{results.filter((r) => !r.ok).map((r) => <tr key={r.fila}><td>{r.fila}</td><td><small>{r.error}</small></td></tr>)}</tbody></table>
          )}
          <div><button type="button" onClick={onClose}>Cerrar</button></div>
        </div>
      )}
    </Modal>
  );
}
