import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { Employee, HealthInstitution, LegalEntity } from '../api/types';
import { useAuth } from '../auth/AuthContext';

interface LeaveType { code: string; name: string }
interface Row {
  id: string; leaveNumber: string; leaveTypeCode: string; modality: string; issueDate: string; startDate: string; endDate: string; days: number;
  adminStatus: string; financialStatus: string; payerType: string | null; payerName: string | null; annulledAt: string | null; employeeId: string; legalEntityId: string;
  employee: { firstName: string; lastName: string; rut: string }; legalEntity: { name: string }; leaveType: { name: string }; healthInstitution: { name: string } | null;
  laborRegime: { name: string } | null; _count: { documents: number };
}
interface Doc { id: string; documentType: string; originalName: string; mimeType: string; sizeBytes: number; status: string; replacedById: string | null; uploadedBy: string | null; uploadedAt: string }
interface Detail extends Row {
  contractId: string; contract: { contractNumber: string; startDate: string; endDate: string | null } | null; healthInstitutionId: string | null;
  professionalName: string | null; professionalProfession: string | null; professionalIdentification: string | null; professionalRegistry: string | null;
  processingInstitutionType: string | null; processingInstitutionName: string | null; resolutionNumber: string | null; resolutionDate: string | null; resolutionNotes: string | null;
  observations: string | null; overlapResolution: string | null; annulReason: string | null; annulledBy: string | null; createdBy: string | null; documents: Doc[];
}
interface Audit { id: string; action: string; detail: Record<string, unknown> | null; performedBy: string | null; performedAt: string }

const ADMIN_STATUS: Record<string, string> = { REGISTRADA: 'Registrada', RECIBIDA: 'Recibida', EN_REVISION: 'En revisión', TRAMITADA: 'Tramitada', PENDIENTE_RESOLUCION: 'Pendiente de resolución', AUTORIZADA: 'Autorizada', REDUCIDA: 'Reducida', RECHAZADA: 'Rechazada', EN_APELACION: 'En apelación', ANULADA: 'Anulada' };
const FIN_STATUS: Record<string, string> = { SIN_DERECHO: 'Sin derecho', PENDIENTE_VALORIZACION: 'Pendiente de valorización', PROYECTADA: 'Proyectada', PENDIENTE_COBRO: 'Pendiente de cobro', PARCIALMENTE_RECUPERADA: 'Parcialmente recuperada', TOTALMENTE_RECUPERADA: 'Totalmente recuperada', PAGADA_TRABAJADOR: 'Pagada al trabajador', OBSERVADA: 'Observada', INCOBRABLE: 'Incobrable' };
const PAYERS = ['FONASA', 'ISAPRE', 'CCAF', 'COMPIN', 'MUTUAL', 'EMPLEADOR', 'OTRA'];
const PROCESSING = ['COMPIN', 'ISAPRE', 'MUTUAL', 'CCAF', 'OTRA'];
const DOC_TYPES: Array<[string, string]> = [['LICENCIA', 'Licencia médica'], ['RESOLUCION', 'Resolución'], ['COMPROBANTE_TRAMITACION', 'Comprobante de tramitación'], ['LIQUIDACION', 'Liquidación'], ['COMPROBANTE_PAGO', 'Comprobante de pago'], ['OTRO', 'Otro']];
const AUDIT_ACTIONS: Record<string, string> = { CREATE: 'Registro', UPDATE: 'Modificación', ANNUL: 'Anulación', DOC_UPLOAD: 'Documento incorporado', DOC_REPLACE: 'Documento reemplazado', DOC_VIEW: 'Documento visualizado', DOC_DOWNLOAD: 'Documento descargado' };
const day = (v: string | null | undefined) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
const iso = (v: string | null | undefined) => (v ? v.slice(0, 10) : '');
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';

const emptyForm = () => ({
  legalEntityId: '', employeeId: '', leaveNumber: '', leaveTypeCode: '', modality: 'ELECTRONICA', issueDate: '', startDate: '', endDate: '',
  professionalName: '', professionalProfession: '', professionalIdentification: '', professionalRegistry: '', healthInstitutionId: '',
  processingInstitutionType: '', processingInstitutionName: '', payerType: '', payerName: '', resolutionNumber: '', resolutionDate: '', resolutionNotes: '', observations: '', overlapResolution: '',
});
type Form = ReturnType<typeof emptyForm>;
const inclusiveDays = (a: string, b: string) => (a && b && b >= a ? Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1 : null);

/**
 * LM-1 — Licencias médicas: registro, consulta, edición con motivo, anulación lógica y documentos
 * de respaldo en almacenamiento privado (acceso auditado). Los documentos y la auditoría solo se
 * muestran a perfiles con el permiso correspondiente.
 */
export function MedicalLeavesPage() {
  const { user } = useAuth();
  const can = (p: string) => user?.role === 'ADMIN' || (user?.permissions ?? []).includes(p);
  const [types, setTypes] = useState<LeaveType[]>([]);
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [institutions, setInstitutions] = useState<HealthInstitution[]>([]);
  const [filters, setFilters] = useState({ q: '', legalEntityId: '', payerType: '', adminStatus: '', financialStatus: '', from: '', to: '', includeAnnulled: false });
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'startDate', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ items: Row[]; total: number; page: number; pageSize: number }>({ items: [], total: 0, page: 1, pageSize: 20 });
  const [form, setForm] = useState<Form | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [audit, setAudit] = useState<Audit[] | null>(null);
  const [upload, setUpload] = useState<{ documentType: string; file: File | null; replaceId: string | null }>({ documentType: 'LICENCIA', file: null, replaceId: null });
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const fail = (err: unknown, msg: string) => setError(err instanceof ApiError ? err.message : msg);
  const safe = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);

  useEffect(() => {
    Promise.all([api.get<LeaveType[]>('/medical-leaves/catalogs'), safe(api.get<LegalEntity[]>('/legal-entities'), []), safe(api.get<Employee[]>('/employees'), []), safe(api.get<HealthInstitution[]>('/health-institutions'), [])])
      .then(([t, e, emp, h]) => { setTypes(t); setEntities(e); setEmployees(emp); setInstitutions(h); })
      .catch((err) => fail(err, 'No se pudieron cargar los catálogos'));
  }, []);

  async function load(p = page) {
    const params = new URLSearchParams({ page: String(p), pageSize: '20', sort: sort.key, dir: sort.dir });
    Object.entries(filters).forEach(([k, v]) => { if (v) params.set(k, String(v)); });
    setResult(await api.get(`/medical-leaves?${params.toString()}`));
  }
  useEffect(() => { void load().catch((err) => fail(err, 'No se pudo cargar el listado')); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [page, sort]);

  async function open(id: string) {
    setError(null); setInfo(null); setAudit(null); setForm(null);
    try { setDetail(await api.get<Detail>(`/medical-leaves/${id}`)); } catch (err) { fail(err, 'No se pudo abrir la licencia'); }
  }

  async function run(action: () => Promise<unknown>, ok: string, reopen?: string) {
    setError(null); setInfo(null);
    try { await action(); setInfo(ok); await load(); if (reopen) await open(reopen); } catch (err) { fail(err, 'Acción no permitida'); }
  }

  const startCreate = () => { setDetail(null); setEditing(null); setForm(emptyForm()); setError(null); setInfo(null); };
  const startEdit = (d: Detail) => {
    setEditing(d.id);
    setForm({
      legalEntityId: d.legalEntityId, employeeId: d.employeeId, leaveNumber: d.leaveNumber, leaveTypeCode: d.leaveTypeCode, modality: d.modality, issueDate: iso(d.issueDate), startDate: iso(d.startDate), endDate: iso(d.endDate),
      professionalName: d.professionalName ?? '', professionalProfession: d.professionalProfession ?? '', professionalIdentification: d.professionalIdentification ?? '', professionalRegistry: d.professionalRegistry ?? '',
      healthInstitutionId: d.healthInstitutionId ?? '', processingInstitutionType: d.processingInstitutionType ?? '', processingInstitutionName: d.processingInstitutionName ?? '', payerType: d.payerType ?? '', payerName: d.payerName ?? '',
      resolutionNumber: d.resolutionNumber ?? '', resolutionDate: iso(d.resolutionDate), resolutionNotes: d.resolutionNotes ?? '', observations: d.observations ?? '', overlapResolution: d.overlapResolution ?? '',
    });
  };

  const save = () => run(async () => {
    if (!form) return;
    const body: Record<string, string> = {};
    Object.entries(form).forEach(([k, v]) => { if (v !== '' || editing) body[k] = v; });
    ['resolutionDate', 'healthInstitutionId', 'processingInstitutionType', 'payerType'].forEach((k) => { if (body[k] === '') delete body[k]; });
    if (editing) {
      const reason = window.prompt('Motivo de la modificación (queda en la auditoría con los valores anteriores):');
      if (!reason) throw new ApiError(400, 'La modificación requiere un motivo');
      delete body.legalEntityId; delete body.employeeId;
      await api.patch(`/medical-leaves/${editing}`, { ...body, reason });
      setForm(null); await open(editing);
    } else {
      const created = await api.post<Detail>('/medical-leaves', body);
      setForm(null); await open(created.id);
    }
  }, editing ? 'Licencia modificada' : 'Licencia registrada');

  const annul = (d: Detail) => {
    const reason = window.prompt(`Motivo de la anulación de la licencia ${d.leaveNumber} (el registro y sus documentos se conservan):`);
    if (!reason) return;
    void run(() => api.post(`/medical-leaves/${d.id}/annul`, { reason }), 'Licencia anulada', d.id);
  };

  const sendFile = (d: Detail) => run(async () => {
    if (!upload.file) throw new ApiError(400, 'Seleccione un archivo PDF, JPG o PNG');
    const fd = new FormData(); fd.append('documentType', upload.documentType); fd.append('file', upload.file);
    const path = upload.replaceId ? `/medical-leaves/${d.id}/documents/${upload.replaceId}/replace` : `/medical-leaves/${d.id}/documents`;
    const res = await fetch(`${API_URL}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${localStorage.getItem('gpr_token') ?? ''}` }, body: fd });
    if (!res.ok) { let m = `Error ${res.status}`; try { const b = await res.json(); m = Array.isArray(b.message) ? b.message.join(', ') : b.message ?? m; } catch { /* */ } throw new ApiError(res.status, m); }
    setUpload({ documentType: 'LICENCIA', file: null, replaceId: null });
  }, upload.replaceId ? 'Documento reemplazado (el anterior se conserva)' : 'Documento incorporado', d.id);

  async function openDoc(doc: Doc, mode: 'view' | 'download') {
    setError(null);
    try {
      const res = await fetch(`${API_URL}/medical-leaves/documents/${doc.id}/${mode}`, { headers: { Authorization: `Bearer ${localStorage.getItem('gpr_token') ?? ''}` } });
      if (!res.ok) throw new ApiError(res.status, res.status === 403 ? 'Sin permiso para acceder a documentos clínicos' : `Error ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      if (mode === 'view') window.open(url, '_blank', 'noopener');
      else { const a = document.createElement('a'); a.href = url; a.download = doc.originalName; a.click(); }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) { fail(err, 'No se pudo abrir el documento'); }
  }

  const sortBy = (key: string) => { setSort((s) => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' })); setPage(1); };
  const arrow = (key: string) => (sort.key === key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '');
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm((f) => (f ? { ...f, [k]: e.target.value } : f));

  return (
    <div className="page">
      <div className="page-header">
        <h1>Licencias Médicas</h1>
        {can('medical_leaves.manage') && <button className="btn btn-primary" onClick={startCreate}>Registrar licencia</button>}
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {info && <div className="alert alert-success">{info}</div>}

      <div className="card">
        <div className="form-grid">
          <label>Buscar<input placeholder="RUT, nombre o N° de licencia" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} /></label>
          <label>Empresa<select value={filters.legalEntityId} onChange={(e) => setFilters({ ...filters, legalEntityId: e.target.value })}><option value="">Todas</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Pagador<select value={filters.payerType} onChange={(e) => setFilters({ ...filters, payerType: e.target.value })}><option value="">Todos</option>{PAYERS.map((p) => <option key={p}>{p}</option>)}</select></label>
          <label>Estado administrativo<select value={filters.adminStatus} onChange={(e) => setFilters({ ...filters, adminStatus: e.target.value })}><option value="">Todos</option>{Object.entries(ADMIN_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Estado financiero<select value={filters.financialStatus} onChange={(e) => setFilters({ ...filters, financialStatus: e.target.value })}><option value="">Todos</option>{Object.entries(FIN_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Reposo desde<input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></label>
          <label>Reposo hasta<input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></label>
          <label className="checkbox"><input type="checkbox" checked={filters.includeAnnulled} onChange={(e) => setFilters({ ...filters, includeAnnulled: e.target.checked })} /> Incluir anuladas</label>
        </div>
        <button className="btn" onClick={() => { setPage(1); void load(1).catch((err) => fail(err, 'No se pudo filtrar')); }}>Filtrar</button>
      </div>

      <table className="table">
        <thead><tr>
          <th onClick={() => sortBy('leaveNumber')} style={{ cursor: 'pointer' }}>N° licencia{arrow('leaveNumber')}</th><th>Colaborador</th><th>Empresa</th><th>Tipo</th>
          <th onClick={() => sortBy('startDate')} style={{ cursor: 'pointer' }}>Inicio{arrow('startDate')}</th><th onClick={() => sortBy('endDate')} style={{ cursor: 'pointer' }}>Término{arrow('endDate')}</th>
          <th onClick={() => sortBy('days')} style={{ cursor: 'pointer' }}>Días{arrow('days')}</th><th>Pagador</th><th>Estado adm.</th><th>Estado fin.</th><th>Docs</th>
        </tr></thead>
        <tbody>
          {result.items.map((r) => (
            <tr key={r.id} onClick={() => void open(r.id)} style={{ cursor: 'pointer', opacity: r.annulledAt ? 0.6 : 1 }} className={detail?.id === r.id ? 'selected' : ''}>
              <td>{r.leaveNumber}</td><td>{r.employee.firstName} {r.employee.lastName}<br /><small>{r.employee.rut}</small></td><td>{r.legalEntity.name}</td><td>{r.leaveType.name}</td>
              <td>{day(r.startDate)}</td><td>{day(r.endDate)}</td><td>{r.days}</td><td>{r.payerName ?? r.payerType ?? '—'}</td>
              <td>{ADMIN_STATUS[r.adminStatus] ?? r.adminStatus}</td><td>{FIN_STATUS[r.financialStatus] ?? r.financialStatus}</td><td>{r._count.documents}</td>
            </tr>
          ))}
          {!result.items.length && <tr><td colSpan={11}>Sin licencias para los criterios indicados</td></tr>}
        </tbody>
      </table>
      <div className="pagination">
        <button className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</button>
        <span> Página {result.page} de {pages} · {result.total} licencia(s) </span>
        <button className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>Siguiente</button>
      </div>

      {form && (
        <div className="card">
          <h2>{editing ? `Modificar licencia ${form.leaveNumber}` : 'Registrar licencia médica'}</h2>
          <div className="form-grid">
            <label>Empresa *<select disabled={!!editing} value={form.legalEntityId} onChange={set('legalEntityId')}><option value="">Seleccione</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
            <label>Colaborador *<select disabled={!!editing} value={form.employeeId} onChange={set('employeeId')}><option value="">Seleccione</option>{employees.map((x) => <option key={x.id} value={x.id}>{x.rut} · {x.firstName} {x.lastName}</option>)}</select></label>
            <label>N° de licencia *<input value={form.leaveNumber} onChange={set('leaveNumber')} /></label>
            <label>Tipo *<select value={form.leaveTypeCode} onChange={set('leaveTypeCode')}><option value="">Seleccione</option>{types.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</select></label>
            <label>Modalidad *<select value={form.modality} onChange={set('modality')}><option value="ELECTRONICA">Electrónica</option><option value="PAPEL">Papel</option></select></label>
            <label>Fecha de emisión *<input type="date" value={form.issueDate} onChange={set('issueDate')} /></label>
            <label>Inicio del reposo *<input type="date" value={form.startDate} onChange={set('startDate')} /></label>
            <label>Término del reposo *<input type="date" value={form.endDate} onChange={set('endDate')} /></label>
            <label>Días corridos<input readOnly value={inclusiveDays(form.startDate, form.endDate) ?? ''} /></label>
            <label>Profesional<input value={form.professionalName} onChange={set('professionalName')} /></label>
            <label>Profesión<input value={form.professionalProfession} onChange={set('professionalProfession')} /></label>
            <label>RUT / identificación profesional<input value={form.professionalIdentification} onChange={set('professionalIdentification')} /></label>
            <label>Registro profesional<input value={form.professionalRegistry} onChange={set('professionalRegistry')} /></label>
            <label>Institución de salud<select value={form.healthInstitutionId} onChange={set('healthInstitutionId')}><option value="">—</option>{institutions.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
            <label>Tramitación ante<select value={form.processingInstitutionType} onChange={set('processingInstitutionType')}><option value="">—</option>{PROCESSING.map((p) => <option key={p}>{p}</option>)}</select></label>
            <label>Institución tramitadora<input value={form.processingInstitutionName} onChange={set('processingInstitutionName')} /></label>
            <label>Tipo de pagador<select value={form.payerType} onChange={set('payerType')}><option value="">—</option>{PAYERS.map((p) => <option key={p}>{p}</option>)}</select></label>
            <label>Pagador<input value={form.payerName} onChange={set('payerName')} /></label>
            <label>N° resolución<input value={form.resolutionNumber} onChange={set('resolutionNumber')} /></label>
            <label>Fecha resolución<input type="date" value={form.resolutionDate} onChange={set('resolutionDate')} /></label>
            <label>Notas de resolución<input value={form.resolutionNotes} onChange={set('resolutionNotes')} /></label>
            <label>Observaciones<input value={form.observations} onChange={set('observations')} /></label>
            <label>Resolución de superposición<input placeholder="Solo si se superpone con otra licencia" value={form.overlapResolution} onChange={set('overlapResolution')} /></label>
          </div>
          <button className="btn btn-primary" onClick={() => void save()}>Guardar</button> <button className="btn" onClick={() => setForm(null)}>Cancelar</button>
        </div>
      )}

      {detail && !form && (
        <div className="card">
          <div className="page-header">
            <h2>Licencia {detail.leaveNumber} {detail.annulledAt && <span className="badge">ANULADA</span>}</h2>
            <div>
              {!detail.annulledAt && can('medical_leaves.manage') && <button className="btn" onClick={() => startEdit(detail)}>Modificar</button>}{' '}
              {!detail.annulledAt && can('medical_leaves.annul') && <button className="btn btn-danger" onClick={() => annul(detail)}>Anular</button>}{' '}
              {can('medical_leaves.audit') && <button className="btn" onClick={() => void api.get<Audit[]>(`/medical-leaves/${detail.id}/audit`).then(setAudit).catch((err) => fail(err, 'Sin acceso a la auditoría'))}>Auditoría</button>}{' '}
              <button className="btn" onClick={() => setDetail(null)}>Cerrar</button>
            </div>
          </div>
          <dl className="detail-grid">
            <dt>Colaborador</dt><dd>{detail.employee.rut} · {detail.employee.firstName} {detail.employee.lastName}</dd>
            <dt>Empresa / contrato</dt><dd>{detail.legalEntity.name} · {detail.contract?.contractNumber ?? '—'} ({day(detail.contract?.startDate)} a {detail.contract?.endDate ? day(detail.contract.endDate) : 'vigente'})</dd>
            <dt>Régimen laboral</dt><dd>{detail.laborRegime?.name ?? '—'}</dd>
            <dt>Tipo / modalidad</dt><dd>{detail.leaveType.name} · {detail.modality === 'PAPEL' ? 'Papel' : 'Electrónica'}</dd>
            <dt>Emisión / reposo</dt><dd>{day(detail.issueDate)} · {day(detail.startDate)} a {day(detail.endDate)} ({detail.days} días corridos)</dd>
            <dt>Profesional</dt><dd>{[detail.professionalName, detail.professionalProfession, detail.professionalRegistry].filter(Boolean).join(' · ') || '—'}</dd>
            <dt>Institución de salud</dt><dd>{detail.healthInstitution?.name ?? '—'}</dd>
            <dt>Tramitación / pagador</dt><dd>{detail.processingInstitutionType ?? '—'} {detail.processingInstitutionName ?? ''} · {detail.payerType ?? '—'} {detail.payerName ?? ''}</dd>
            <dt>Resolución</dt><dd>{detail.resolutionNumber ? `${detail.resolutionNumber} (${day(detail.resolutionDate)}) ${detail.resolutionNotes ?? ''}` : '—'}</dd>
            <dt>Estados</dt><dd>{ADMIN_STATUS[detail.adminStatus]} · {FIN_STATUS[detail.financialStatus]}</dd>
            {detail.overlapResolution && <><dt>Superposición</dt><dd>{detail.overlapResolution}</dd></>}
            {detail.observations && <><dt>Observaciones</dt><dd>{detail.observations}</dd></>}
            {detail.annulledAt && <><dt>Anulación</dt><dd>{day(detail.annulledAt)} por {detail.annulledBy}: {detail.annulReason}</dd></>}
          </dl>

          <h3>Documentos de respaldo</h3>
          {can('medical_leaves.documents.view') ? (
            <table className="table">
              <thead><tr><th>Tipo</th><th>Archivo</th><th>Tamaño</th><th>Estado</th><th>Incorporado</th><th /></tr></thead>
              <tbody>
                {detail.documents.map((d) => (
                  <tr key={d.id} style={{ opacity: d.status === 'REPLACED' ? 0.6 : 1 }}>
                    <td>{DOC_TYPES.find(([k]) => k === d.documentType)?.[1] ?? d.documentType}</td><td>{d.originalName}</td><td>{(d.sizeBytes / 1024).toFixed(0)} KB</td>
                    <td>{d.status === 'REPLACED' ? 'Reemplazado' : 'Vigente'}</td><td>{day(d.uploadedAt)} · {d.uploadedBy}</td>
                    <td>
                      <button className="btn btn-sm" onClick={() => void openDoc(d, 'view')}>Ver</button>{' '}
                      <button className="btn btn-sm" onClick={() => void openDoc(d, 'download')}>Descargar</button>{' '}
                      {d.status === 'ACTIVE' && !detail.annulledAt && can('medical_leaves.documents.manage') && <button className="btn btn-sm" onClick={() => setUpload({ documentType: d.documentType, file: null, replaceId: d.id })}>Reemplazar</button>}
                    </td>
                  </tr>
                ))}
                {!detail.documents.length && <tr><td colSpan={6}>Sin documentos</td></tr>}
              </tbody>
            </table>
          ) : <p>{detail._count?.documents ?? detail.documents?.length ?? 0} documento(s). Su perfil no tiene acceso a documentos clínicos.</p>}
          {!detail.annulledAt && can('medical_leaves.documents.manage') && (
            <div className="form-grid">
              <label>{upload.replaceId ? 'Reemplazar documento' : 'Tipo de documento'}<select value={upload.documentType} onChange={(e) => setUpload({ ...upload, documentType: e.target.value })}>{DOC_TYPES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label>Archivo (PDF, JPG o PNG; máx. 10 MB)<input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setUpload({ ...upload, file: e.target.files?.[0] ?? null })} /></label>
              <div><button className="btn btn-primary" onClick={() => void sendFile(detail)}>{upload.replaceId ? 'Reemplazar' : 'Incorporar'}</button>{upload.replaceId && <> <button className="btn" onClick={() => setUpload({ documentType: 'LICENCIA', file: null, replaceId: null })}>Cancelar</button></>}</div>
            </div>
          )}

          {audit && (
            <>
              <h3>Auditoría</h3>
              <table className="table">
                <thead><tr><th>Fecha</th><th>Acción</th><th>Usuario</th><th>Detalle</th></tr></thead>
                <tbody>{audit.map((a) => (
                  <tr key={a.id}><td>{new Date(a.performedAt).toLocaleString('es-CL')}</td><td>{AUDIT_ACTIONS[a.action] ?? a.action}</td><td>{a.performedBy}</td>
                    <td><small>{a.detail && 'changes' in a.detail
                      ? Object.entries(a.detail.changes as Record<string, { prev: unknown; next: unknown }>).map(([k, c]) => `${k}: ${String(c.prev ?? '—')} → ${String(c.next ?? '—')}`).join('; ') + (a.detail.reason ? ` · Motivo: ${String(a.detail.reason)}` : '')
                      : a.detail ? Object.entries(a.detail).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join('; ') : ''}</small></td></tr>
                ))}</tbody>
              </table>
            </>
          )}
        </div>
      )}
    </div>
  );
}
