import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { Contract, GeneratedDocument } from '../../api/types';

/**
 * Documento del contrato: vista previa personalizada con la matriz del propio
 * contrato, emisión definitiva (motor documental existente) y acceso a la
 * única representación imprimible (/contract-documents/:id/preview → Imprimir / PDF).
 */
export function ContractDocumentPanel({
  contract,
  canManage,
  onChange,
}: {
  contract: Contract;
  canManage: boolean;
  onChange: () => Promise<void>;
}) {
  const [preview, setPreview] = useState<{ content: string; missingTokens: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const documents = contract.generatedDocuments ?? [];

  async function handlePreview() {
    setError(null);
    setBusy(true);
    try {
      setPreview(await api.post(`/contracts/${contract.id}/document/preview`, {}));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo generar la vista previa');
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerate() {
    if (!window.confirm('¿Emitir el documento definitivo? Su contenido quedará congelado.')) return;
    setError(null);
    setBusy(true);
    try {
      const doc = await api.post<GeneratedDocument>(`/contracts/${contract.id}/document`, {});
      setPreview(null);
      await onChange();
      window.open(`/contract-documents/${doc.id}/preview`, '_blank', 'noopener');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo emitir el documento');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {error && <p className="error">{error}</p>}
      <p className="hint">
        Matriz contractual:{' '}
        {contract.matrix ? (
          <strong>
            {contract.matrix.code} — {contract.matrix.name}
          </strong>
        ) : (
          <strong>sin matriz asociada (contrato anterior a la regla; asígnela editando el contrato)</strong>
        )}
      </p>

      <table className="table">
        <thead>
          <tr>
            <th>Documento</th>
            <th>Matriz</th>
            <th>Emitido</th>
            <th>Estado</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {documents.map((d) => (
            <tr key={d.id}>
              <td>{d.documentNumber}</td>
              <td>{d.matrixCodeSnapshot ?? '-'}</td>
              <td>{new Date(d.generatedAt).toLocaleString('es-CL')}</td>
              <td>
                <span className={`badge ${d.status === 'GENERATED' ? 'active' : 'cancelled'}`}>
                  {d.status === 'GENERATED' ? 'Emitido' : 'Anulado'}
                </span>
              </td>
              <td className="row-actions">
                <Link to={`/contract-documents/${d.id}/preview`} target="_blank" rel="noopener">
                  Ver / Imprimir / PDF
                </Link>
              </td>
            </tr>
          ))}
          {documents.length === 0 && (
            <tr>
              <td colSpan={5} className="empty">
                Este contrato aún no tiene documento emitido.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {canManage && contract.matrix && (
        <div className="row-actions" style={{ margin: '0.9rem 0' }}>
          <button type="button" disabled={busy} onClick={handlePreview}>
            Vista previa personalizada
          </button>
          {preview && (
            <button type="button" disabled={busy} onClick={handleGenerate}>
              Emitir documento definitivo
            </button>
          )}
        </div>
      )}

      {preview && (
        <div className="card">
          <p className="hint">Revisión previa a la emisión: este documento todavía no se ha guardado.</p>
          {preview.missingTokens.length > 0 && <p className="error">Datos no disponibles: {preview.missingTokens.join(', ')}</p>}
          <div className="document-preview" dangerouslySetInnerHTML={{ __html: preview.content }} />
        </div>
      )}
    </div>
  );
}
