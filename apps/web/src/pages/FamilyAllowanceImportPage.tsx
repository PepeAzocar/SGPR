import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { CLASS_BADGE, clp, currentPeriod, downloadFile, errText, qs, upload } from './familyAllowanceShared';

interface Template { id: string; code: string; name: string; layout: string; sheet: number; headerRow: number; columns: Record<string, string | string[]>; isActive: boolean }
interface Batch { id: string; fileName: string; payPeriod: string; status: string; createdAt: string; createdBy: string | null; approvedBy: string | null; layout: string; fileSha256: string; template: { code: string; name: string }; summary: Record<string, number> | null }
interface Issue { code: string; severity: string; message: string }
interface Row {
  id: string; rowNumber: number; employeeRun: string | null; employeeName: string | null; employeeId: string | null; chargeRun: string | null; chargeName: string | null; chargeType: string | null; chargesCount: number | null;
  tramo: string | null; unitAmount: string | null; totalAmount: string | null; monthAmount: string | null; retroAmount: string | null; folio: string | null; payer: string | null; causanteTypeCode: string | null; valuationType: string | null; originPeriod: string | null; payPeriod: string | null; movementType: string; classification: string; issues: Issue[];
  approvalStatus: string; approvedBy: string | null; approvalReason: string | null; raw: Record<string, unknown>; prepared: Record<string, unknown> | null;
}
interface Review { batch: Batch; summary: Record<string, number> & { issues: Record<string, number> }; total: number; page: number; pageSize: number; rows: Row[]; issueLabels: Record<string, string> }
interface LegalEntity { id: string; name: string }
interface Ccaf { id: string; legalName: string; tradeName: string | null }

const SEV: Record<string, string> = { RECHAZO: 'error', OBSERVACION: 'hint', INFO: 'hint' };

/**
 * Gestión de Personas → Asignación Familiar → Importación Masiva (ASF-01). El archivo de la
 * entidad pasa a una instancia temporal de validación; solo lo aprobado se paga en remuneraciones.
 */
export function FamilyAllowanceImportPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const [templates, setTemplates] = useState<Template[]>([]);
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [ccafs, setCcafs] = useState<Ccaf[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [up, setUp] = useState({ templateId: '', payPeriod: currentPeriod(), legalEntityId: '', ccafId: '', employerRut: '', observations: '', file: null as File | null });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [rev, setRev] = useState<Review | null>(null);
  const [f, setF] = useState({ q: '', classification: '', issue: '', approvalStatus: '', page: '1' });
  const [prep, setPrep] = useState<Row | null>(null);
  const [prepForm, setPrepForm] = useState({ employeeRun: '', originPeriod: '', payPeriod: '', chargeType: '', chargesCount: '', movementType: '', reason: '' });
  const [tpl, setTpl] = useState<string | null>(null);

  const loadBase = async () => {
    const [t, b] = await Promise.all([api.get<Template[]>('/family-allowance/templates'), api.get<Batch[]>('/family-allowance/imports')]);
    setTemplates(t); setBatches(b);
    setUp((u) => (u.templateId || !t.length ? u : { ...u, templateId: t[0].id }));
  };
  useEffect(() => { loadBase().catch((e) => setMsg({ ok: false, text: errText(e, 'No se pudo cargar') })); api.get<LegalEntity[]>('/legal-entities').then(setEntities).catch(() => undefined); api.get<Ccaf[]>('/ccafs').then(setCcafs).catch(() => undefined); }, []);
  const loadReview = async (id = sel) => { if (id) setRev(await api.get<Review>(`/family-allowance/imports/${id}?${qs(f)}`)); };
  useEffect(() => { loadReview().catch((e) => setMsg({ ok: false, text: errText(e, 'No se pudo cargar el lote') })); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [sel, f]);

  const doUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (!up.file) return setMsg({ ok: false, text: 'Seleccione el archivo Excel (.xlsx)' });
    setBusy(true);
    try {
      const fd = new FormData(); fd.append('file', up.file); fd.append('templateId', up.templateId); fd.append('payPeriod', up.payPeriod); for (const k of ['legalEntityId', 'ccafId', 'employerRut', 'observations'] as const) if (up[k]) fd.append(k, up[k]);
      const r = await upload<{ batchId: string; received: number; VALIDO: number; OBSERVADO: number; RECHAZADO: number; repeatedFileOf: { batchId: string } | null }>('/family-allowance/imports', fd);
      setMsg({ ok: true, text: `Archivo validado: ${r.received} registros — ${r.VALIDO} válidos, ${r.OBSERVADO} observados, ${r.RECHAZADO} rechazados.${r.repeatedFileOf ? ' El mismo archivo ya se había importado: sus registros ya aprobados quedan rechazados por duplicidad.' : ''}` });
      await loadBase(); setSel(r.batchId);
    } catch (x) { setMsg({ ok: false, text: errText(x, 'No se pudo importar') }); } finally { setBusy(false); }
  };
  const act = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); setMsg({ ok: true, text: ok }); await Promise.all([loadReview(), loadBase()]); } catch (x) { setMsg({ ok: false, text: errText(x, 'No se pudo completar') }); } };
  const approveValid = () => { if (rev && window.confirm(`¿Aprobar para pago los ${rev.summary.VALIDO - (rev.rows.filter((r) => r.classification === 'VALIDO' && r.approvalStatus !== 'PENDIENTE').length)} registros válidos pendientes? Los observados y rechazados no se incorporan.`)) act(async () => { const r = await api.post<{ approved: number; amount: number; skippedDuplicates: number; notApprovable?: Array<{ rowNumber: number; reason: string }> }>(`/family-allowance/imports/${sel}/approve-valid`); const na = r.notApprovable ?? []; setMsg({ ok: na.length === 0, text: `Aprobados ${r.approved} registros por ${clp(r.amount)}${r.skippedDuplicates ? `; ${r.skippedDuplicates} omitidos por duplicidad` : ''}${na.length ? `; ${na.length} quedan pendientes por la fuente de pago: ${[...new Set(na.map((x) => x.reason))].join(' · ')} (filas ${na.map((x) => x.rowNumber).join(', ')})` : ''}` }); }, 'Aprobación registrada'); };
  const exception = (r: Row) => {
    const reason = window.prompt(`Justificación para aprobar la excepción de la fila ${r.rowNumber} (${r.issues.filter((i) => i.severity !== 'INFO').map((i) => i.message).join('; ')}):`);
    if (!reason?.trim()) return;
    let payer: string | undefined;
    if (r.issues.some((i) => i.code === 'DESVINCULADO_RETROACTIVO')) {
      const p = window.prompt('Excolaborador: ¿quién debe pagar legalmente? Escriba EMPLEADOR (se imputa en su liquidación o finiquito) o ENTIDAD (lo paga la entidad; no se imputa):', '');
      payer = p?.trim().toUpperCase();
      if (payer !== 'EMPLEADOR' && payer !== 'ENTIDAD') { setMsg({ ok: false, text: 'Indique EMPLEADOR o ENTIDAD para aprobar el pago de un excolaborador' }); return; }
    }
    let authorizationRef: string | undefined;
    if (payer === 'EMPLEADOR' || r.movementType !== 'NORMAL' || r.issues.some((i) => i.code === 'RETRO_PERIODO_YA_PAGADO')) {
      authorizationRef = window.prompt('Respaldo de la autorización (folio, resolución o documento de la entidad):', r.folio ?? '')?.trim() || undefined;
      if (!authorizationRef) { setMsg({ ok: false, text: 'Registre el respaldo de la autorización para aprobar esta excepción' }); return; }
    }
    act(() => api.post(`/family-allowance/rows/${r.id}/approve-exception`, { reason, payer, authorizationRef }), `Excepción de la fila ${r.rowNumber} aprobada`);
  };
  const exclude = (r: Row) => { const reason = window.prompt(`Motivo para excluir la fila ${r.rowNumber}:`); if (reason?.trim()) act(() => api.post(`/family-allowance/rows/${r.id}/exclude`, { reason }), `Fila ${r.rowNumber} excluida`); };
  const openPrep = (r: Row) => { setPrep(r); setPrepForm({ employeeRun: r.employeeRun ?? '', originPeriod: r.originPeriod ?? '', payPeriod: r.payPeriod ?? '', chargeType: r.valuationType ?? '', chargesCount: r.chargesCount === null ? '' : String(r.chargesCount), movementType: r.movementType, reason: '' }); };
  const savePrep = (e: FormEvent) => {
    e.preventDefault();
    if (!prep) return;
    const changed: Record<string, unknown> = { reason: prepForm.reason };
    if (prepForm.employeeRun !== (prep.employeeRun ?? '')) changed.employeeRun = prepForm.employeeRun;
    if (prepForm.originPeriod !== (prep.originPeriod ?? '')) changed.originPeriod = prepForm.originPeriod;
    if (prepForm.payPeriod !== (prep.payPeriod ?? '')) changed.payPeriod = prepForm.payPeriod;
    if (prepForm.chargeType && prepForm.chargeType !== (prep.valuationType ?? '')) changed.valuationType = prepForm.chargeType;
    if (prepForm.chargesCount !== '' && Number(prepForm.chargesCount) !== prep.chargesCount) changed.chargesCount = Number(prepForm.chargesCount);
    if (prepForm.movementType !== prep.movementType) changed.movementType = prepForm.movementType;
    act(() => api.patch(`/family-allowance/rows/${prep.id}`, changed), `Fila ${prep.rowNumber} corregida y revalidada (el archivo original no cambia)`).then(() => setPrep(null));
  };
  const s = rev?.summary;
  const editTpl = templates.find((t) => t.id === tpl);

  return (
    <div>
      <div className="page-header"><h1>Asignación Familiar — Importación Masiva</h1></div>
      <p className="hint">Importe el Excel de la Caja de Compensación o entidad competente. Los registros quedan en una instancia temporal de validación; solo los aprobados se incorporan a remuneraciones y no se duplican al reimportar.</p>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <form className="card form-grid" onSubmit={doUpload}>
        <label>Plantilla del archivo<select value={up.templateId} onChange={(e) => setUp({ ...up, templateId: e.target.value })} required>{templates.filter((t) => t.isActive).map((t) => <option key={t.id} value={t.id}>{t.name} ({t.layout === 'DETALLE' ? 'detalle por carga' : 'consolidado por trabajador'})</option>)}</select></label>
        <label>Período de pago<input type="month" value={up.payPeriod} onChange={(e) => setUp({ ...up, payPeriod: e.target.value })} required /></label>
        <label>Empleador (opcional)<select value={up.legalEntityId} onChange={(e) => setUp({ ...up, legalEntityId: e.target.value })}><option value="">Según contrato del colaborador</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Entidad administradora<select value={up.ccafId} onChange={(e) => setUp({ ...up, ccafId: e.target.value })}><option value="">—</option>{ccafs.map((c) => <option key={c.id} value={c.id}>{c.tradeName ?? c.legalName}</option>)}</select></label>
        <label>RUT del empleador (archivo)<input value={up.employerRut} onChange={(e) => setUp({ ...up, employerRut: e.target.value })} placeholder="opcional" /></label>
        <label>Observaciones<input value={up.observations} onChange={(e) => setUp({ ...up, observations: e.target.value })} /></label>
        <label>Archivo Excel (.xlsx)<input type="file" accept=".xlsx" onChange={(e) => setUp({ ...up, file: e.target.files?.[0] ?? null })} required /></label>
        <div className="form-actions row-actions"><button type="submit" disabled={busy}>{busy ? 'Validando…' : 'Importar y validar'}</button>{isAdmin && <button type="button" onClick={() => setTpl(tpl ? null : templates[0]?.id ?? 'nuevo')}>Plantillas</button>}</div>
      </form>

      {tpl && isAdmin && <TemplateEditor key={tpl} template={editTpl} onSaved={() => { setTpl(null); loadBase().catch(() => undefined); setMsg({ ok: true, text: 'Plantilla guardada' }); }} onPick={setTpl} templates={templates} onError={(t) => setMsg({ ok: false, text: t })} />}

      <h3 className="section-title">Lotes importados</h3>
      <table className="table">
        <thead><tr><th>Fecha</th><th>Archivo</th><th>Plantilla</th><th>Período pago</th><th>Registros</th><th>Válidos / Observados / Rechazados</th><th>Estado</th><th></th></tr></thead>
        <tbody>
          {batches.length === 0 && <tr><td colSpan={8} className="empty">Sin importaciones.</td></tr>}
          {batches.map((b) => (
            <tr key={b.id} className={sel === b.id ? 'selected' : ''}>
              <td>{b.createdAt.slice(0, 16).replace('T', ' ')}<div className="hint">{b.createdBy}</div></td>
              <td>{b.fileName}<div className="hint">SHA-256 {b.fileSha256.slice(0, 12)}…</div></td>
              <td>{b.template.code}</td><td>{b.payPeriod}</td><td>{b.summary?.received}</td>
              <td>{b.summary?.VALIDO} / {b.summary?.OBSERVADO} / {b.summary?.RECHAZADO}</td>
              <td>{b.status}{b.approvedBy && <div className="hint">{b.approvedBy}</div>}</td>
              <td><button onClick={() => { setSel(b.id); setF({ q: '', classification: '', issue: '', approvalStatus: '', page: '1' }); }}>Revisar</button></td>
            </tr>
          ))}
        </tbody>
      </table>

      {rev && s && (
        <div className="card">
          <div className="row-actions" style={{ justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0 }}>Revisión — {rev.batch.fileName} <span className="hint">({rev.batch.payPeriod})</span></h2>
            <div className="row-actions">
              {isAdmin && <button onClick={approveValid} disabled={!s.VALIDO}>Aprobar válidos</button>}
              <button onClick={() => downloadFile(`/family-allowance/imports/${rev.batch.id}?format=xlsx`, 'validacion.xlsx').catch(() => undefined)}>Exportar informe</button>
              <button onClick={() => downloadFile(`/family-allowance/imports/${rev.batch.id}/original`, rev.batch.fileName).catch(() => undefined)}>Archivo original</button>
            </div>
          </div>
          <div className="row-actions" style={{ flexWrap: 'wrap', margin: '8px 0' }}>
            <div className="card"><strong>{s.received}</strong> recibidos</div>
            {(['VALIDO', 'OBSERVADO', 'RECHAZADO'] as const).map((k) => (
              <button key={k} type="button" className="card" onClick={() => setF({ ...f, classification: f.classification === k ? '' : k, page: '1' })}>
                <span className={`badge ${CLASS_BADGE[k]}`}>{k === 'VALIDO' ? 'Válidos' : k === 'OBSERVADO' ? 'Observados' : 'Rechazados'}</span> <strong>{s[k]}</strong> · {clp(s[`amount${k}`])}
              </button>
            ))}
            <div className="card"><strong>{s.approved}</strong> aprobados · <strong>{s.excluded}</strong> excluidos</div>
          </div>
          {Object.keys(s.issues).length > 0 && <p className="hint">Inconsistencias: {Object.entries(s.issues).map(([k, v]) => <button key={k} type="button" className={f.issue === k ? 'active' : ''} onClick={() => setF({ ...f, issue: f.issue === k ? '' : k, page: '1' })} style={{ margin: 2 }}>{rev.issueLabels[k] ?? k} ({v})</button>)}</p>}
          <div className="contract-filter">
            <label>RUN o nombre<input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value, page: '1' })} /></label>
            <label>Estado<select value={f.classification} onChange={(e) => setF({ ...f, classification: e.target.value, page: '1' })}><option value="">Todos</option><option value="VALIDO">Válido</option><option value="OBSERVADO">Observado</option><option value="RECHAZADO">Rechazado</option></select></label>
            <label>Aprobación<select value={f.approvalStatus} onChange={(e) => setF({ ...f, approvalStatus: e.target.value, page: '1' })}><option value="">Todas</option><option value="PENDIENTE">Pendiente</option><option value="APROBADO">Aprobado</option><option value="EXCLUIDO">Excluido</option></select></label>
            <span className="hint">{rev.total} registro(s)</span>
          </div>
          {prep && (
            <form className="card form-grid" onSubmit={savePrep}>
              <h3 className="person-section-title" style={{ gridColumn: '1 / -1' }}>Corregir preparación — fila {prep.rowNumber} (el Excel original no se altera)</h3>
              <label>RUN colaborador<input value={prepForm.employeeRun} onChange={(e) => setPrepForm({ ...prepForm, employeeRun: e.target.value })} /></label>
              <label>Período de origen<input type="month" value={prepForm.originPeriod} onChange={(e) => setPrepForm({ ...prepForm, originPeriod: e.target.value })} /></label>
              <label>Período de pago<input type="month" value={prepForm.payPeriod} onChange={(e) => setPrepForm({ ...prepForm, payPeriod: e.target.value })} /></label>
              <label>Movimiento<select value={prepForm.movementType} onChange={(e) => setPrepForm({ ...prepForm, movementType: e.target.value })}><option value="NORMAL">Normal</option><option value="RETROACTIVO">Retroactivo</option><option value="REGULARIZACION">Regularización</option></select></label>
              {rev.batch.layout === 'DETALLE' ? <label>Tipo de carga<select value={prepForm.chargeType} onChange={(e) => setPrepForm({ ...prepForm, chargeType: e.target.value })}><option value="">—</option><option value="SIMPLE">Simple</option><option value="DUPLO">Duplo</option><option value="MATERNAL">Maternal</option></select></label>
                : <label>N° de cargas<input type="number" min={0} value={prepForm.chargesCount} onChange={(e) => setPrepForm({ ...prepForm, chargesCount: e.target.value })} /></label>}
              <label style={{ gridColumn: '1 / -1' }}>Motivo<input value={prepForm.reason} onChange={(e) => setPrepForm({ ...prepForm, reason: e.target.value })} required /></label>
              <div className="form-actions row-actions"><button type="submit">Guardar y revalidar</button><button type="button" onClick={() => setPrep(null)}>Cancelar</button></div>
            </form>
          )}
          <table className="table">
            <thead><tr><th>Fila</th><th>Colaborador</th>{rev.batch.layout === 'DETALLE' && <th>Carga</th>}<th>Cargas</th><th>Monto</th><th>Origen → pago</th><th>Clasificación</th><th>Inconsistencias</th><th></th></tr></thead>
            <tbody>
              {rev.rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.rowNumber}</td>
                  <td>{r.employeeRun}<div className="hint">{r.employeeName}{!r.employeeId && r.employeeRun ? ' · no asociado' : ''}</div></td>
                  {rev.batch.layout === 'DETALLE' && <td>{r.chargeRun}<div className="hint">{r.chargeName} · {r.causanteTypeCode ?? 's/c'} · {r.valuationType ?? 's/v'}</div></td>}
                  <td>{r.chargesCount ?? '—'}{r.tramo && <div className="hint">tramo {r.tramo}</div>}</td>
                  <td>{clp(r.totalAmount)}<div className="hint">mes {clp(r.monthAmount)} · retro {clp(r.retroAmount)}{r.unitAmount ? ` · unit. ${clp(r.unitAmount)}` : ''}{r.folio ? ` · folio ${r.folio}` : ''}</div></td>
                  <td>{r.originPeriod ?? '—'} → {r.payPeriod ?? '—'}<div className="hint">{r.movementType.toLowerCase()}</div></td>
                  <td><span className={`badge ${CLASS_BADGE[r.classification]}`}>{r.classification}</span><div className="hint">{r.approvalStatus}{r.payer ? ` · pagador ${r.payer}` : ''}{r.approvalReason ? `: ${r.approvalReason}` : ''}</div></td>
                  <td>{r.issues.map((i, k) => <div key={k} className={SEV[i.severity]}>{i.severity === 'INFO' ? 'ⓘ ' : ''}{i.message}</div>)}</td>
                  <td className="row-actions">
                    {r.approvalStatus === 'PENDIENTE' && <button onClick={() => openPrep(r)}>Corregir</button>}
                    {r.approvalStatus === 'PENDIENTE' && (r.classification === 'OBSERVADO' || r.movementType === 'REGULARIZACION') && isAdmin && <button onClick={() => exception(r)}>{r.classification === 'OBSERVADO' ? 'Aprobar excepción' : 'Aprobar con respaldo'}</button>}
                    {r.approvalStatus === 'PENDIENTE' && <button onClick={() => exclude(r)}>Excluir</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rev.total > rev.pageSize && (
            <div className="row-actions">
              <button disabled={rev.page <= 1} onClick={() => setF({ ...f, page: String(rev.page - 1) })}>Anterior</button>
              <span className="hint">Página {rev.page} de {Math.ceil(rev.total / rev.pageSize)}</span>
              <button disabled={rev.page * rev.pageSize >= rev.total} onClick={() => setF({ ...f, page: String(rev.page + 1) })}>Siguiente</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const FIELD_LABELS: Record<string, string> = {
  employeeRun: 'RUN del colaborador *', employeeName: 'Nombre del colaborador', chargeRun: 'RUN del causante', chargeName: 'Nombre del causante', relationship: 'Parentesco', chargeType: 'Tipo de carga',
  chargesCount: 'N° de cargas', chargesSimple: 'Cargas simples', chargesDouble: 'Cargas duplas (invalidez)', chargesMaternal: 'Cargas maternales', tramo: 'Tramo', unitAmount: 'Valor unitario', totalAmount: 'Monto total * (o mes/retroactivo)',
  originPeriod: 'Período de origen', payPeriod: 'Período de pago', movementType: 'Tipo de movimiento', entity: 'Entidad administradora',
  employerRut: 'RUT del empleador', chargesWithoutPay: 'Cargas sin pago', monthAmount: 'Monto asignación del mes', retroAmount: 'Monto retroactivo', folio: 'Folio de la Caja',
  causanteTypeCode: 'Código tipo de causante', chargeBirthDate: 'Fecha de nacimiento del causante', valuationType: 'Tipo de valorización', chargeValidFrom: 'Vigencia desde', chargeValidTo: 'Vigencia hasta',
};

/** Plantillas configurables: cada campo se asocia a uno o más nombres de columna del Excel (separados por «;»). */
function TemplateEditor({ template, templates, onSaved, onPick, onError }: { template?: Template; templates: Template[]; onSaved: () => void; onPick: (id: string) => void; onError: (t: string) => void }) {
  const [t, setT] = useState({ code: template?.code ?? '', name: template?.name ?? '', layout: template?.layout ?? 'CONSOLIDADO', sheet: String(template?.sheet ?? 1), headerRow: String(template?.headerRow ?? 1), isActive: template?.isActive ?? true,
    columns: Object.fromEntries(Object.keys(FIELD_LABELS).map((k) => { const v = template?.columns[k]; return [k, Array.isArray(v) ? v.join('; ') : v ?? '']; })) as Record<string, string> });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const columns = Object.fromEntries(Object.entries(t.columns).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.split(';').map((x) => x.trim()).filter(Boolean)]));
      await api.post('/family-allowance/templates', { code: t.code, name: t.name, layout: t.layout, sheet: Number(t.sheet), headerRow: Number(t.headerRow), isActive: t.isActive, columns });
      onSaved();
    } catch (x) { onError(errText(x, 'No se pudo guardar la plantilla')); }
  };
  return (
    <form className="card form-grid" onSubmit={save}>
      <h3 className="person-section-title" style={{ gridColumn: '1 / -1' }}>Plantilla de importación</h3>
      <label>Plantilla<select value={template?.id ?? 'nuevo'} onChange={(e) => onPick(e.target.value)}>{templates.map((x) => <option key={x.id} value={x.id}>{x.code}</option>)}<option value="nuevo">Nueva plantilla…</option></select></label>
      <label>Código<input value={t.code} onChange={(e) => setT({ ...t, code: e.target.value.toUpperCase() })} required disabled={!!template} /></label>
      <label>Nombre<input value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} required /></label>
      <label>Formato<select value={t.layout} onChange={(e) => setT({ ...t, layout: e.target.value })}><option value="CONSOLIDADO">Consolidado por trabajador</option><option value="DETALLE">Detalle por carga</option></select></label>
      <label>Hoja N°<input type="number" min={1} value={t.sheet} onChange={(e) => setT({ ...t, sheet: e.target.value })} /></label>
      <label>Fila de encabezados<input type="number" min={1} value={t.headerRow} onChange={(e) => setT({ ...t, headerRow: e.target.value })} /></label>
      <label className="inline-check"><input type="checkbox" checked={t.isActive} onChange={(e) => setT({ ...t, isActive: e.target.checked })} /> Activa</label>
      <p className="hint" style={{ gridColumn: '1 / -1' }}>Nombre de la columna en el Excel para cada dato (varios nombres separados por «;»; no distingue tildes ni mayúsculas). Deje vacío lo que el archivo no trae: no se inventa.</p>
      {Object.entries(FIELD_LABELS).map(([k, label]) => <label key={k}>{label}<input value={t.columns[k]} onChange={(e) => setT({ ...t, columns: { ...t.columns, [k]: e.target.value } })} /></label>)}
      <div className="form-actions row-actions"><button type="submit">Guardar plantilla</button></div>
    </form>
  );
}
