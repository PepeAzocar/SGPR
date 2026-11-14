import { vigentes } from '../../lib/vigentes';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { Contract, ContractAnnex, ContractAnnexType, ContractMatrix, CostCenter, EventReason } from '../../api/types';
import { AGREEMENT_VALIDITY, periodLabel } from '../../lib/effectiveRecords';
import { ReasonSelect } from './ReasonSelect';

const emptyForm = {
  annexTypeId: '',
  matrixId: '',
  costCenterId: '',
  eventReasonId: '',
  description: '',
  effectiveFrom: '',
  effectiveTo: '',
};

/**
 * Mantenedor de Anexos de un contrato. Los tipos administrados por otro módulo
 * (ej. Extensión Horaria) se muestran en SOLO LECTURA: el backend rechaza su
 * creación, corrección, anulación y emisión documental desde aquí.
 */
export function ContractAnnexesMaintainer({ contract, canManage }: { contract: Contract; canManage: boolean }) {
  const [annexes, setAnnexes] = useState<ContractAnnex[]>([]);
  const [types, setTypes] = useState<ContractAnnexType[]>([]);
  const [matrices, setMatrices] = useState<ContractMatrix[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [reasons, setReasons] = useState<EventReason[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [preview, setPreview] = useState<{ annexId: string; content: string; missingTokens: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setAnnexes(await api.get<ContractAnnex[]>(`/contracts/${contract.id}/annexes`));
  }

  useEffect(() => {
    load().catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los anexos'));
    Promise.all([
      api.get<ContractAnnexType[]>('/contract-annex-types'),
      api.get<ContractMatrix[]>('/contract-matrices?documentType=ANEXO&status=ACTIVE'),
      api.get<CostCenter[]>('/cost-centers'),
      api.get<EventReason[]>('/event-reasons'),
    ])
      .then(([t, m, cc, r]) => {
        setTypes(t);
        setMatrices(m);
        setCostCenters(cc.filter((c) => c.status === 'ACTIVE'));
        setReasons(r.filter((x) => x.isActive));
      })
      .catch(() => setError('No se pudieron cargar los catálogos de anexos'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contract.id]);

  // Solo los tipos administrados por este mantenedor pueden crearse aquí.
  const creatableTypes = types.filter((t) => t.isActive && t.managementMode === 'ANNEX_MAINTAINER');
  const selectedType = types.find((t) => t.id === form.annexTypeId);

  function startCreate() {
    setEditingId(null);
    setForm(emptyForm);
    setShowForm(true);
  }

  function startEdit(a: ContractAnnex) {
    setEditingId(a.id);
    setForm({
      annexTypeId: a.annexTypeId,
      matrixId: a.matrixId ?? '',
      costCenterId: a.costCenterId ?? '',
      eventReasonId: a.eventReasonId ?? '',
      description: a.description ?? '',
      effectiveFrom: a.effectiveFrom.slice(0, 10),
      effectiveTo: a.effectiveTo?.slice(0, 10) ?? '',
    });
    setShowForm(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const payload = {
      matrixId: form.matrixId || undefined,
      costCenterId: form.costCenterId || undefined,
      eventReasonId: form.eventReasonId || undefined,
      description: form.description || undefined,
      effectiveFrom: form.effectiveFrom,
      effectiveTo: form.effectiveTo || null,
    };
    try {
      if (editingId) await api.patch(`/contracts/${contract.id}/annexes/${editingId}`, payload);
      else await api.post(`/contracts/${contract.id}/annexes`, { ...payload, annexTypeId: form.annexTypeId });
      setShowForm(false);
      setEditingId(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el anexo');
    }
  }

  async function run(action: () => Promise<unknown>, fallback: string) {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fallback);
    }
  }

  const previewDoc = (a: ContractAnnex) =>
    run(async () => {
      const res = await api.post<{ content: string; missingTokens: string[] }>(`/contracts/${contract.id}/annexes/${a.id}/document/preview`, {});
      setPreview({ annexId: a.id, ...res });
    }, 'No se pudo generar la vista previa');

  const emitDoc = (a: ContractAnnex) =>
    run(async () => {
      if (!window.confirm('¿Emitir el documento definitivo del anexo? Su contenido quedará congelado.')) return;
      const updated = await api.post<ContractAnnex>(`/contracts/${contract.id}/annexes/${a.id}/document`, {});
      setPreview(null);
      await load();
      if (updated.generatedDocumentId) window.open(`/contract-documents/${updated.generatedDocumentId}/preview`, '_blank', 'noopener');
    }, 'No se pudo emitir el documento');

  const annul = (a: ContractAnnex) =>
    run(async () => {
      if (!window.confirm('¿Anular este anexo? Quedará en el historial como anulado (no se borra).')) return;
      await api.patch(`/contracts/${contract.id}/annexes/${a.id}/annul`);
      await load();
    }, 'No se pudo anular el anexo');

  return (
    <div>
      {error && <p className="error">{error}</p>}
      <div className="page-header">
        <p className="hint">
          Anexos del contrato {contract.contractNumber}. Los anexos no se sobrescriben: una vez emitido su documento, se anulan y se
          registra uno nuevo.
        </p>
        {canManage && !showForm && creatableTypes.length > 0 && <button onClick={startCreate}>Nuevo anexo</button>}
      </div>

      {showForm && (
        <form className="card form-grid" onSubmit={handleSubmit}>
          <label>
            Tipo de anexo
            <select
              value={form.annexTypeId}
              disabled={!!editingId}
              onChange={(e) => setForm({ ...form, annexTypeId: e.target.value })}
              required
            >
              <option value="">Seleccionar...</option>
              {(editingId ? types : creatableTypes).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Matriz del anexo
            <select value={form.matrixId} onChange={(e) => setForm({ ...form, matrixId: e.target.value })}>
              <option value="">{matrices.length ? '-- Seleccionar (requerida para emitir) --' : '-- No hay matrices ANEXO activas --'}</option>
              {matrices.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.code} — {m.name}
                </option>
              ))}
            </select>
          </label>
          {selectedType?.requiresCostCenter && (
            <label>
              Centro de costo
              <select value={form.costCenterId} onChange={(e) => setForm({ ...form, costCenterId: e.target.value })} required>
                <option value="">Seleccionar...</option>
                {vigentes(costCenters, form.costCenterId).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} — {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Motivo del evento
            <ReasonSelect reasons={reasons} value={form.eventReasonId} onChange={(v) => setForm({ ...form, eventReasonId: v })} />
          </label>
          <label>
            Vigente desde
            <input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} required />
          </label>
          <label>
            Vigente hasta
            <input
              type="date"
              value={form.effectiveTo}
              min={form.effectiveFrom || undefined}
              onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })}
            />
          </label>
          <label>
            Descripción
            <input value={form.description} maxLength={500} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </label>
          <div className="form-actions row-actions">
            <button type="submit">{editingId ? 'Guardar corrección' : 'Guardar anexo'}</button>
            <button type="button" className="secondary" onClick={() => setShowForm(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      <table className="table">
        <thead>
          <tr>
            <th>Tipo</th>
            <th>Estado</th>
            <th>Período de vigencia</th>
            <th>Motivo</th>
            <th>Documento</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {annexes.map((a) => {
            const v = AGREEMENT_VALIDITY[a.validity] ?? { label: a.validity, badge: '' };
            const editable = canManage && !a.readOnlyReason && a.status === 'ACTIVE';
            return (
              <tr key={a.id} className={a.readOnlyReason ? 'readonly-row' : undefined}>
                <td>
                  <strong>{a.annexType.name}</strong>
                  {a.readOnlyReason && <div className="readonly-tag">{a.readOnlyReason}</div>}
                  {a.description && <div className="hint">{a.description}</div>}
                </td>
                <td>
                  <span className={`badge ${v.badge}`}>{v.label}</span>
                </td>
                <td>{periodLabel(a.effectiveFrom, a.effectiveTo)}</td>
                <td>{a.eventReason ? `${a.eventReason.eventType?.name ?? ''} · ${a.eventReason.name}` : '-'}</td>
                <td>
                  {a.generatedDocument ? (
                    <Link to={`/contract-documents/${a.generatedDocument.id}/preview`} target="_blank" rel="noopener">
                      {a.generatedDocument.documentNumber} · Ver / Imprimir / PDF
                    </Link>
                  ) : (
                    <span className="hint">{a.matrix ? `Sin emitir (${a.matrix.code})` : 'Sin documento'}</span>
                  )}
                </td>
                <td className="row-actions">
                  {editable && !a.generatedDocumentId && <button onClick={() => startEdit(a)}>Corregir</button>}
                  {editable && !a.generatedDocumentId && a.matrixId && <button onClick={() => previewDoc(a)}>Vista previa</button>}
                  {editable && !a.generatedDocumentId && a.matrixId && preview?.annexId === a.id && (
                    <button onClick={() => emitDoc(a)}>Emitir documento</button>
                  )}
                  {editable && <button onClick={() => annul(a)}>Anular</button>}
                </td>
              </tr>
            );
          })}
          {annexes.length === 0 && (
            <tr>
              <td colSpan={6} className="empty">
                Este contrato no tiene anexos registrados.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {preview && (
        <div className="card" style={{ marginTop: '1rem' }}>
          <p className="hint">Revisión previa a la emisión: este documento todavía no se ha guardado.</p>
          {preview.missingTokens.length > 0 && <p className="error">Datos no disponibles: {preview.missingTokens.join(', ')}</p>}
          <div className="document-preview" dangerouslySetInnerHTML={{ __html: preview.content }} />
        </div>
      )}
    </div>
  );
}
