import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, saveBase64 } from '../api/client';

const msg = (e: unknown) => (e instanceof ApiError ? e.message : 'No se pudo completar la operación');
const clp = (n: string | number) => `$${Math.round(Number(n)).toLocaleString('es-CL')}`;
const BATCH: Record<string, string> = { BORRADOR: 'Borrador', PENDIENTE_N1: 'Pendiente nivel 1', PENDIENTE_N2: 'Pendiente nivel 2', APROBADO: 'Aprobado', ARCHIVO_GENERADO: 'Archivo generado', CARGADO: 'Cargado al banco', EN_BANCO: 'Con respuesta del banco', CONCILIADO: 'Conciliado', RECHAZADO: 'Rechazado', ANULADO: 'Anulado' };
const TRANSFER: Record<string, string> = { PENDIENTE: 'Pendiente', EN_ARCHIVO: 'En archivo', CARGADA: 'Cargada', ACEPTADA: 'Aceptada por el banco', RECHAZADA: 'Rechazada', EJECUTADA: 'Ejecutada', DEVUELTA: 'Devuelta', CONCILIADA: 'Conciliada', DISCREPANCIA: 'Discrepancia', ANULADA: 'Anulada' };

interface Named { id: string; name: string }
interface BatchRow { id: string; number: number; sourceType: string; paymentDate: string; status: string; totalAmount: string; transferCount: number; createdBy: string }
interface Transfer { id: string; name: string; holderName: string; holderRut: string; bankCode: string; accountTypeCode: string; accountNumber: string; amount: string; status: string; confirmedAmount: string | null; bankReference: string | null; retryOfId: string | null }
interface Batch extends BatchRow { fileName: string | null; fileHash: string | null; excluded: Array<{ employeeId: string; name: string; reason: string }>; transfers: Transfer[]; approvals: Array<{ id: string; level: number; decision: string; userEmail: string; comment: string | null; decidedAt: string }>; events: Array<{ id: string; kind: string; evidence: string | null; performedBy: string; performedAt: string }>; retryOfBatchId: string | null; paymentsBlocked?: boolean; can: { approve?: boolean;  submit: boolean; decide: boolean; decideReasons: string[]; file: boolean; download: boolean; upload: boolean; respond: boolean; retry: boolean; cancel: boolean } }

export function BankPaymentsPage() {
  const { id } = useParams<{ id: string }>();
  return id ? <Detail id={id} /> : <List />;
}

function List() {
  const [rows, setRows] = useState<BatchRow[]>([]);
  const [formats, setFormats] = useState<Array<{ id: string; name: string; versions: Array<{ status: string }> }>>([]);
  const [processes, setProcesses] = useState<Array<{ id: string; type: string; status: string; correctionNumber: number | null; payrollPeriod?: { code: string }; legalEntity?: { name: string } }>>([]);
  const [extras, setExtras] = useState<Array<{ id: string; number: number; status: string; description: string }>>([]);
  const [f, setF] = useState({ source: '', formatId: '', paymentDate: '' });
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api.get<BatchRow[]>('/bank-payments/batches').then(setRows).catch((e) => setError(msg(e))); }, []);
  useEffect(() => { load(); api.get<typeof formats>('/bank-payments/formats').then(setFormats).catch(() => setFormats([])); api.get<typeof processes>('/payroll-processes').then(setProcesses).catch(() => setProcesses([])); api.get<typeof extras>('/extra-payments').then(setExtras).catch(() => setExtras([])); }, [load]);
  const create = async () => {
    setError(null);
    const [sourceType, sourceId] = f.source.split('|');
    try { const b = await api.post<Batch>('/bank-payments/batches', { sourceType, sourceId, formatId: f.formatId, paymentDate: f.paymentDate }); window.location.assign(`/bank-payments/${b.id}`); } catch (e) { setError(msg(e)); }
  };
  const payable = processes.filter((p) => (p.type === 'REGULAR' ? ['CALCULATED', 'CLOSED'] : ['APPROVED', 'CLOSED']).includes(p.status));
  return (
    <div>
      <div className="page-header"><h1>Lotes bancarios</h1><Link to="/bank-formats">Formatos bancarios</Link></div>
      <p className="hint">GPR prepara, aprueba y da seguimiento a los pagos. La transferencia la ejecuta el banco y su estado se registra con la evidencia que el banco entrega.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card form-grid">
        <label>Origen<select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}><option value="">Seleccione</option>
          {payable.map((p) => <option key={p.id} value={`${p.type === 'REGULAR' ? 'NOMINA' : 'CORRECCION'}|${p.id}`}>{p.payrollPeriod?.code} · {p.type === 'REGULAR' ? 'Nómina regular' : `Corrección N° ${p.correctionNumber}`} · {p.legalEntity?.name}</option>)}
          {extras.filter((x) => x.status === 'APROBADO').map((x) => <option key={x.id} value={`EXTRAORDINARIO|${x.id}`}>Pago extraordinario N° {x.number} · {x.description}</option>)}
        </select></label>
        <label>Formato del banco pagador<select value={f.formatId} onChange={(e) => setF({ ...f, formatId: e.target.value })}><option value="">Seleccione</option>{formats.filter((x) => x.versions.some((v) => v.status === 'VIGENTE')).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Fecha de pago<input type="date" value={f.paymentDate} onChange={(e) => setF({ ...f, paymentDate: e.target.value })} /></label>
        <div className="form-actions"><button disabled={!f.source || !f.formatId || !f.paymentDate} onClick={create}>Generar lote</button></div>
      </div>
      <table className="table"><thead><tr><th>N°</th><th>Origen</th><th>Fecha</th><th>Pagos</th><th>Total</th><th>Estado</th><th>Generó</th><th></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td>{r.number}</td><td>{r.sourceType}</td><td>{r.paymentDate.slice(0, 10)}</td><td>{r.transferCount}</td><td>{clp(r.totalAmount)}</td><td>{BATCH[r.status]}</td><td>{r.createdBy}</td><td><Link to={`/bank-payments/${r.id}`}>Abrir</Link></td></tr>)}{!rows.length && <tr><td colSpan={8} className="empty">Sin lotes.</td></tr>}</tbody></table>
    </div>
  );
}

function Detail({ id }: { id: string }) {
  const [b, setB] = useState<Batch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [evidence, setEvidence] = useState('');
  const [outcome, setOutcome] = useState<Record<string, { outcome: string; amount: string; reference: string; executedOn: string }>>({});
  const load = useCallback(() => { api.get<Batch>(`/bank-payments/batches/${id}`).then(setB).catch((e) => setError(msg(e))); }, [id]);
  useEffect(load, [load]);
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); load(); } catch (e) { setError(msg(e)); } };
  if (!b) return <p>{error ?? 'Cargando…'}</p>;
  const url = `/bank-payments/batches/${id}`;
  const lines = Object.entries(outcome).filter(([, v]) => v.outcome).map(([transferId, v]) => ({ transferId, outcome: v.outcome, confirmedAmount: v.amount || undefined, bankReference: v.reference || undefined, executedOn: v.executedOn || undefined }));
  const setLine = (t: Transfer, patch: Partial<{ outcome: string; amount: string; reference: string; executedOn: string }>) => setOutcome((o) => ({ ...o, [t.id]: { ...(o[t.id] ?? { outcome: '', amount: t.amount, reference: '', executedOn: '' }), ...patch } }));
  return (
    <div>
      <div className="page-header"><h1>Lote N° {b.number}</h1><Link to="/bank-payments">Volver</Link></div>
      {error && <p className="error" role="alert">{error}</p>}
      {b.paymentsBlocked && <div className="card" role="status"><p>Las transferencias bancarias reales de Honorarios están deshabilitadas: este lote no puede enviarse, aprobarse, generar o descargar su archivo, cargarse al banco ni reintentarse. Puede consultarlo, rechazarlo o anularlo.</p><Link to="/honorarios/preparacion-pagos">Ver causa y requisitos pendientes</Link></div>}
      <div className="card"><p><strong>{BATCH[b.status]}</strong> · {b.sourceType} · pago {b.paymentDate.slice(0, 10)} · {b.transferCount} transferencias · {clp(b.totalAmount)}</p>
        <p className="hint">Generó {b.createdBy}{b.retryOfBatchId ? ' · reintento de pagos rechazados' : ''}{b.fileHash ? ` · archivo ${b.fileName} · SHA-256 ${b.fileHash}` : ''}</p>
        <div className="row-actions">
          {b.can.submit && <button onClick={() => act(() => api.post(`${url}/submit`))}>Enviar a aprobación</button>}
          {b.can.file && <button onClick={() => act(() => api.post(`${url}/file`))}>Generar archivo</button>}
          {b.can.download && <button className="secondary" onClick={() => act(async () => { const r = await api.get<{ base64: string; fileName: string }>(`${url}/download`); saveBase64(r.base64, r.fileName); })}>Descargar archivo</button>}
          {b.can.retry && <button className="secondary" onClick={() => { const paymentDate = window.prompt('Fecha de pago del reintento (AAAA-MM-DD)'); if (paymentDate) act(() => api.post(`${url}/retry`, { paymentDate })); }}>Reintentar rechazados</button>}
          {b.can.cancel && <button className="secondary" onClick={() => { const reason = window.prompt('Motivo de la anulación'); if (reason) act(() => api.post(`${url}/cancel`, { reason })); }}>Anular</button>}
        </div>
      </div>
      {['PENDIENTE_N1', 'PENDIENTE_N2'].includes(b.status) && <div className="card"><h3>Aprobación nivel {b.status.slice(-1)}</h3>
        {b.can.decide ? <><label>Comentario<textarea value={comment} onChange={(e) => setComment(e.target.value)} /></label><div className="row-actions">{b.can.approve !== false && <button onClick={() => act(() => api.post(`${url}/decision`, { decision: 'APROBAR', comment }))}>Aprobar</button>}<button className="secondary" onClick={() => act(() => api.post(`${url}/decision`, { decision: 'RECHAZAR', comment }))}>Rechazar</button></div></> : <p className="hint">No puede decidir: {b.can.decideReasons.join('; ')}</p>}
      </div>}
      {(b.can.upload || b.can.respond) && <div className="card"><label>Evidencia bancaria (comprobante, cartola o número de carga)<input value={evidence} onChange={(e) => setEvidence(e.target.value)} /></label>
        <div className="row-actions">{b.can.upload && <button disabled={evidence.length < 5} onClick={() => act(() => api.post(`${url}/uploaded`, { evidence }))}>Registrar carga al banco</button>}
          {b.can.respond && <button disabled={evidence.length < 5 || !lines.length} onClick={() => act(async () => { await api.post(`${url}/response`, { evidence, lines }); setOutcome({}); })}>Registrar respuesta</button>}
          {b.status === 'EN_BANCO' && <button className="secondary" disabled={evidence.length < 5} onClick={() => act(() => api.post(`${url}/reconcile`, { evidence }))}>Conciliar</button>}</div></div>}
      <table className="table"><thead><tr><th>Beneficiario</th><th>RUN</th><th>Banco</th><th>Tipo</th><th>Cuenta</th><th>Monto</th><th>Estado</th><th>Referencia</th>{b.can.respond && <th>Respuesta</th>}</tr></thead>
        <tbody>{b.transfers.map((t) => <tr key={t.id}><td>{t.holderName}</td><td>{t.holderRut}</td><td>{t.bankCode}</td><td>{t.accountTypeCode}</td><td>{t.accountNumber}</td><td>{clp(t.amount)}</td><td>{TRANSFER[t.status]}</td><td>{t.bankReference}</td>
          {b.can.respond && <td><select aria-label={`Respuesta de ${t.holderName}`} value={outcome[t.id]?.outcome ?? ''} onChange={(e) => setLine(t, { outcome: e.target.value })}><option value="">—</option><option value="ACEPTADA">Aceptada</option><option value="RECHAZADA">Rechazada</option><option value="EJECUTADA">Ejecutada</option><option value="DEVUELTA">Devuelta</option></select>{outcome[t.id]?.outcome === 'EJECUTADA' && <input aria-label="Monto informado" value={outcome[t.id].amount} onChange={(e) => setLine(t, { amount: e.target.value })} />}{outcome[t.id]?.outcome === 'EJECUTADA' && <input aria-label="Fecha de ejecución" type="date" value={outcome[t.id].executedOn} onChange={(e) => setLine(t, { executedOn: e.target.value })} />}</td>}</tr>)}</tbody></table>
      {!!b.excluded.length && <div className="card"><h3>Excluidos</h3><ul>{b.excluded.map((e) => <li key={e.employeeId}>{e.name}: {e.reason}</li>)}</ul></div>}
      <div className="card"><h3>Aprobaciones</h3><ul>{b.approvals.map((a) => <li key={a.id}>Nivel {a.level}: {a.decision} por {a.userEmail} ({new Date(a.decidedAt).toLocaleString('es-CL')}) {a.comment}</li>)}{!b.approvals.length && <li>Sin decisiones.</li>}</ul>
        <h3>Historial</h3><ul>{b.events.map((e) => <li key={e.id}>{new Date(e.performedAt).toLocaleString('es-CL')} · {e.kind} · {e.performedBy}{e.evidence ? ` · ${e.evidence}` : ''}</li>)}</ul></div>
    </div>
  );
}

// ── Formatos ───────────────────────────────────────────────────────────────
interface Field { name: string; source?: string; constant?: string; type: string; length?: number; required?: boolean; decimals?: number; equivalence?: string; rutPart?: string }
interface Spec { kind: string; encoding: string; separator?: string; lineEnding: string; dateFormat: string; fileNamePattern: string; extension: string; header?: Field[]; detail: Field[]; footer?: Field[]; equivalences?: Record<string, Record<string, string>> }
interface Version { id: string; version: number; status: string; technicalSource: string | null; createdBy: string; publishedBy: string | null; spec: Spec }
interface Format { id: string; code: string; name: string; payerBankId: string; versions: Version[] }
const EMPTY: Spec = { kind: 'DELIMITED', encoding: 'latin1', separator: ';', lineEnding: 'CRLF', dateFormat: 'ddMMyyyy', fileNamePattern: 'PAGOS_{lote}_{fecha:yyyyMMdd}', extension: 'txt', header: [], detail: [{ name: 'rut', source: 'row.rut', type: 'TEXT', required: true, rutPart: 'NODASH' }, { name: 'nombre', source: 'row.nombre', type: 'TEXT', required: true }, { name: 'banco', source: 'row.banco', type: 'TEXT', required: true, equivalence: 'bank' }, { name: 'tipoCuenta', source: 'row.tipoCuenta', type: 'TEXT', required: true, equivalence: 'accountType' }, { name: 'cuenta', source: 'row.cuenta', type: 'TEXT', required: true }, { name: 'monto', source: 'row.monto', type: 'NUMBER', required: true }, { name: 'fecha', source: 'row.fecha', type: 'DATE' }, { name: 'referencia', source: 'row.referencia', type: 'TEXT' }], footer: [], equivalences: { bank: {}, accountType: {} } };
const SECTIONS = [['header', 'Cabecera'], ['detail', 'Detalle'], ['footer', 'Registro final']] as const;

export function BankFormatsPage() {
  const [formats, setFormats] = useState<Format[]>([]);
  const [banks, setBanks] = useState<Named[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [spec, setSpec] = useState<Spec>(EMPTY);
  const [source, setSource] = useState('');
  const [eqText, setEqText] = useState({ bank: '', accountType: '' });
  const [nf, setNf] = useState({ code: '', name: '', payerBankId: '' });
  const [preview, setPreview] = useState<{ sample: string; errors: string[]; fileName: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api.get<Format[]>('/bank-payments/formats').then(setFormats).catch((e) => setError(msg(e))); }, []);
  useEffect(() => { load(); api.get<Named[]>('/banks').then(setBanks).catch(() => setBanks([])); }, [load]);
  const fmt = formats.find((f) => f.id === selected);
  const open = (f: Format) => { const v = f.versions[0]; const s = v?.spec ?? EMPTY; setSelected(f.id); setSpec(s); setSource(v?.technicalSource ?? ''); setPreview(null); setEqText({ bank: Object.entries(s.equivalences?.bank ?? {}).map(([k, x]) => `${k}=${x}`).join('\n'), accountType: Object.entries(s.equivalences?.accountType ?? {}).map(([k, x]) => `${k}=${x}`).join('\n') }); };
  const parseEq = (t: string) => Object.fromEntries(t.split('\n').map((l) => l.split('=').map((x) => x.trim())).filter((p) => p.length === 2 && p[0]));
  const setField = (s: 'header' | 'detail' | 'footer', i: number, patch: Partial<Field>) => setSpec({ ...spec, [s]: (spec[s] ?? []).map((f, n) => (n === i ? { ...f, ...patch } : f)) });
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); load(); } catch (e) { setError(msg(e)); } };
  const draft = fmt?.versions.find((v) => v.status === 'BORRADOR');
  return (
    <div>
      <div className="page-header"><h1>Formatos bancarios</h1><Link to="/bank-payments">Lotes bancarios</Link></div>
      <p className="hint">Cada banco se configura según su documentación técnica. GPR no incluye formatos ni códigos supuestos. Una versión publicada no se modifica: los cambios abren una versión nueva.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card form-grid"><label>Código<input value={nf.code} onChange={(e) => setNf({ ...nf, code: e.target.value })} /></label><label>Nombre<input value={nf.name} onChange={(e) => setNf({ ...nf, name: e.target.value })} /></label><label>Banco pagador<select value={nf.payerBankId} onChange={(e) => setNf({ ...nf, payerBankId: e.target.value })}><option value="">Seleccione</option>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label><div className="form-actions"><button disabled={!nf.code || !nf.name || !nf.payerBankId} onClick={() => act(() => api.post('/bank-payments/formats', nf))}>Crear formato</button></div></div>
      <table className="table"><thead><tr><th>Código</th><th>Nombre</th><th>Versiones</th><th></th></tr></thead><tbody>{formats.map((f) => <tr key={f.id}><td>{f.code}</td><td>{f.name}</td><td>{f.versions.map((v) => `v${v.version} ${v.status}`).join(' · ') || 'Sin versiones'}</td><td><button className="secondary" onClick={() => open(f)}>Configurar</button></td></tr>)}{!formats.length && <tr><td colSpan={4} className="empty">Sin formatos configurados.</td></tr>}</tbody></table>
      {fmt && <div className="card"><h3>{fmt.name}</h3>
        <div className="form-grid">
          <label>Tipo de archivo<select value={spec.kind} onChange={(e) => setSpec({ ...spec, kind: e.target.value })}><option value="DELIMITED">Delimitado</option><option value="FIXED">Ancho fijo</option></select></label>
          <label>Codificación<select value={spec.encoding} onChange={(e) => setSpec({ ...spec, encoding: e.target.value })}><option value="latin1">Latin-1</option><option value="utf8">UTF-8</option><option value="ascii">ASCII</option></select></label>
          <label>Separador<input value={spec.separator ?? ''} onChange={(e) => setSpec({ ...spec, separator: e.target.value })} /></label>
          <label>Fin de línea<select value={spec.lineEnding} onChange={(e) => setSpec({ ...spec, lineEnding: e.target.value })}><option value="CRLF">CRLF</option><option value="LF">LF</option></select></label>
          <label>Formato de fecha<input value={spec.dateFormat} onChange={(e) => setSpec({ ...spec, dateFormat: e.target.value })} /></label>
          <label>Nombre de archivo<input value={spec.fileNamePattern} onChange={(e) => setSpec({ ...spec, fileNamePattern: e.target.value })} /></label>
          <label>Extensión<input value={spec.extension} onChange={(e) => setSpec({ ...spec, extension: e.target.value })} /></label>
          <label>Documentación técnica del banco<input value={source} onChange={(e) => setSource(e.target.value)} /></label>
        </div>
        {SECTIONS.map(([s, label]) => <div key={s}><h4>{label}</h4><table className="table compact"><thead><tr><th>Campo</th><th>Origen</th><th>Constante</th><th>Tipo</th><th>Long.</th><th>Dec.</th><th>Oblig.</th><th>Equivalencia</th><th>RUN</th><th></th></tr></thead><tbody>{(spec[s] ?? []).map((f, i) => <tr key={i}>
          <td><input aria-label="Campo" value={f.name} onChange={(e) => setField(s, i, { name: e.target.value })} /></td>
          <td><input aria-label="Origen" value={f.source ?? ''} onChange={(e) => setField(s, i, { source: e.target.value || undefined })} /></td>
          <td><input aria-label="Constante" value={f.constant ?? ''} onChange={(e) => setField(s, i, { constant: e.target.value || undefined })} /></td>
          <td><select aria-label="Tipo" value={f.type} onChange={(e) => setField(s, i, { type: e.target.value })}><option>TEXT</option><option>NUMBER</option><option>DATE</option></select></td>
          <td><input aria-label="Longitud" type="number" value={f.length ?? ''} onChange={(e) => setField(s, i, { length: e.target.value ? Number(e.target.value) : undefined })} /></td>
          <td><input aria-label="Decimales" type="number" value={f.decimals ?? ''} onChange={(e) => setField(s, i, { decimals: e.target.value ? Number(e.target.value) : undefined })} /></td>
          <td><input aria-label="Obligatorio" type="checkbox" checked={!!f.required} onChange={(e) => setField(s, i, { required: e.target.checked })} /></td>
          <td><select aria-label="Equivalencia" value={f.equivalence ?? ''} onChange={(e) => setField(s, i, { equivalence: e.target.value || undefined })}><option value="">—</option><option value="bank">Banco</option><option value="accountType">Tipo de cuenta</option></select></td>
          <td><select aria-label="Parte del RUN" value={f.rutPart ?? ''} onChange={(e) => setField(s, i, { rutPart: e.target.value || undefined })}><option value="">—</option><option value="FULL">Con guion</option><option value="NODASH">Sin guion</option><option value="BODY">Cuerpo</option><option value="DV">DV</option></select></td>
          <td><button className="secondary" onClick={() => setSpec({ ...spec, [s]: (spec[s] ?? []).filter((_x, n) => n !== i) })}>Quitar</button></td></tr>)}</tbody></table><button className="secondary" onClick={() => setSpec({ ...spec, [s]: [...(spec[s] ?? []), { name: '', source: 'row.', type: 'TEXT' }] })}>Agregar campo</button></div>)}
        <p className="hint">Orígenes: row.rut, row.nombre, row.banco, row.tipoCuenta, row.cuenta, row.monto, row.fecha, row.referencia, ctx.lote, ctx.fecha, ctx.empresaRut, ctx.empresa, count, seq, sum:monto.</p>
        <div className="form-grid"><label>Equivalencias de banco (código GPR=código del banco, una por línea)<textarea value={eqText.bank} onChange={(e) => setEqText({ ...eqText, bank: e.target.value })} /></label><label>Equivalencias de tipo de cuenta<textarea value={eqText.accountType} onChange={(e) => setEqText({ ...eqText, accountType: e.target.value })} /></label></div>
        <div className="row-actions"><button onClick={() => act(() => api.put(`/bank-payments/formats/${fmt.id}/draft`, { spec: { ...spec, equivalences: { bank: parseEq(eqText.bank), accountType: parseEq(eqText.accountType) } }, technicalSource: source }))}>Guardar borrador</button>
          {draft && <button className="secondary" onClick={() => act(async () => setPreview(await api.get(`/bank-payments/format-versions/${draft.id}/preview`)))}>Vista previa ficticia</button>}
          {draft && <button className="secondary" onClick={() => act(() => api.post(`/bank-payments/format-versions/${draft.id}/publish`))}>Publicar</button>}</div>
        {preview && <div><p className="hint">{preview.fileName}{preview.errors.length ? ` · ${preview.errors.join('; ')}` : ''}</p><pre>{preview.sample}</pre></div>}
      </div>}
    </div>
  );
}
