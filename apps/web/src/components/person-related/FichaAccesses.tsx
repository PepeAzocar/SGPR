import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, isRouteMissing } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { MedicalLeavesPage } from '../../pages/MedicalLeavesPage';
import { FamilyGroupPage } from '../../pages/FamilyGroupPage';
import { AGREEMENT_VALIDITY } from '../../lib/effectiveRecords';
import type { Contract } from '../../api/types';
import { accessAllowed, contractState, onlyOwn, returnState, simultaneous, type PersonContextData } from '../../lib/personContext';
import { todayCivil } from '../../lib/datetime';

/**
 * FICHA-ACC: accesos rápidos nuevos de la Ficha del Colaborador. Cada uno REUTILIZA el módulo real:
 * mismos endpoints, permisos y validaciones. Las operaciones (altas, aprobaciones, pagos) se hacen en el
 * módulo de origen; desde aquí solo se consulta o se usa el mismo componente del módulo.
 */
export interface FichaAccessProps { employeeId: string; canManage: boolean; context?: PersonContextData | null; personLabel?: string }

const day = (v?: string | null) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
const clp = (n?: string | number | null) => (n === null || n === undefined ? '—' : `$${Math.round(Number(n)).toLocaleString('es-CL')}`);
const today = () => todayCivil();
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? (e.status === 403 ? `Sin permiso: ${e.message}` : e.message) : fallback);

function useOwn<T extends { employeeId?: string | null }>(path: string | null, employeeId: string) {
  const [rows, setRows] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setRows(null); setError(null);
    if (!path) return;
    api.get<T[]>(path).then((data) => {
      if (!alive) return;
      const { rows: own, foreign } = onlyOwn(data, employeeId);
      setRows(own);
      if (foreign) setError(`Se descartaron ${foreign} registro(s) que no corresponden a la persona de la ficha.`);
    }).catch((e) => { if (alive) { setRows([]); setError(errText(e, 'No se pudo cargar la información')); } });
    return () => { alive = false; };
  }, [path, employeeId]);
  return { rows, error };
}

/** Enlace al módulo completo que conserva el contexto para regresar a la ficha. */
function ModuleLink({ to, access, employeeId, context, personLabel, children }: { to: string; access: string; employeeId: string; context?: PersonContextData | null; personLabel?: string; children: React.ReactNode }) {
  return <Link to={to} state={returnState({ employeeId, access, personLabel: personLabel ?? context?.person.name ?? '', rut: context?.person.rutDisplay ?? null })}>{children}</Link>;
}

// ── A. Licencias médicas ─────────────────────────────────────────────────────────────────
export function MedicalLeavesAccess({ employeeId }: FichaAccessProps) {
  return (
    <div>
      <p className="hint">Licencias vigentes e históricas de la persona (incluya anuladas con el filtro). La valoración, carencia, subsidios y su efecto en remuneraciones los determina el módulo Licencias Médicas sin cambios.</p>
      <MedicalLeavesPage employeeId={employeeId} />
    </div>
  );
}

// ── B. Grupo familiar ────────────────────────────────────────────────────────────────────
export function FamilyGroupAccess({ employeeId, context, personLabel }: FichaAccessProps) {
  return (
    <div>
      <p className="hint">Integrante del grupo familiar ≠ carga reconocida: el reconocimiento legal y la autorización de pago se registran por separado y siguen la validación de la entidad administradora.</p>
      <FamilyGroupPage employeeId={employeeId} personLabel={personLabel ?? context?.person.name} rut={context?.person.rutDisplay ?? null} />
    </div>
  );
}

// ── C. Capacitación ──────────────────────────────────────────────────────────────────────
interface Training {
  id: string; registrationDate: string; attendancePercentage: string | null; finalGrade: string | null; approved: boolean | null; status: string; recognizedPoints: string | null; recognitionResolution: string | null; documentId: string | null;
  trainingActivity: { code: string; name: string; pedagogicalHours: number; startDate: string | null; endDate: string | null; evaluationRequired: boolean; trainingType?: { name: string } | null; institution?: { name: string } | null };
}
interface TrainingYear { id: string; employeeId: string; year: number; earnedPoints: string; recognizedPoints: string; computablePoints: string; annualLimit: string | null; closed: boolean; trainings: Training[] }
const TRAINING_STATUS: Record<string, string> = { REGISTERED: 'Inscrita', IN_PROGRESS: 'En curso', APPROVED: 'Aprobada', FAILED: 'Reprobada', RECOGNIZED: 'Reconocida', REJECTED: 'Rechazada' };

export function TrainingAccess(props: FichaAccessProps) {
  const { employeeId } = props;
  const { rows, error } = useOwn<TrainingYear>(`/aps-employee-training-years?employeeId=${encodeURIComponent(employeeId)}`, employeeId);
  const t = today();
  const all = (rows ?? []).flatMap((y) => y.trainings);
  const hours = all.filter((x) => x.approved || ['APPROVED', 'RECOGNIZED'].includes(x.status)).reduce((s, x) => s + x.trainingActivity.pedagogicalHours, 0);
  return (
    <div>
      <p className="hint">Fuente: Control de Capacitación (carrera funcionaria APS, Ley 19.378). GPR aún no tiene un módulo general de capacitación para los demás regímenes: esa dependencia está documentada y no se simula aquí.</p>
      {error && <p className="error" role="alert">{error}</p>}
      {rows === null ? <p>Cargando…</p> : rows.length === 0 ? <p className="empty">La persona no registra capacitaciones.</p> : (
        <>
          <p className="hint">{all.length} actividad(es) en {rows.length} año(s); {hours} hora(s) pedagógica(s) aprobadas.</p>
          {rows.map((y) => (
            <div key={y.id} className="card">
              <h3 className="person-section-title">Año {y.year} {y.closed ? <span className="badge historic">Cerrado</span> : <span className="badge active">Abierto</span>}</h3>
              <p className="hint">Puntaje obtenido {Number(y.earnedPoints)} · reconocido {Number(y.recognizedPoints)} · computable {Number(y.computablePoints)}{y.annualLimit ? ` · tope anual ${Number(y.annualLimit)}` : ''}</p>
              <table className="table">
                <thead><tr><th>Actividad</th><th>Institución</th><th>Horas</th><th>Fechas</th><th>Asistencia</th><th>Evaluación</th><th>Estado</th><th>Certificación</th></tr></thead>
                <tbody>
                  {y.trainings.map((x) => {
                    const a = x.trainingActivity;
                    const programmed = (a.startDate && a.startDate.slice(0, 10) > t) || ['REGISTERED', 'IN_PROGRESS'].includes(x.status);
                    return (
                      <tr key={x.id}>
                        <td>{a.code} · {a.name}<div className="hint">{a.trainingType?.name ?? ''}</div></td>
                        <td>{a.institution?.name ?? '—'}</td>
                        <td>{a.pedagogicalHours}</td>
                        <td>{day(a.startDate)} – {day(a.endDate)}{programmed ? <div><span className="badge open">Programada / en curso</span></div> : null}</td>
                        <td>{x.attendancePercentage !== null ? `${Number(x.attendancePercentage)} %` : '—'}</td>
                        <td>{x.finalGrade !== null ? Number(x.finalGrade) : a.evaluationRequired ? 'Pendiente' : 'No requiere'}{x.approved === true ? ' · aprobada' : x.approved === false ? ' · no aprobada' : ''}</td>
                        <td>{TRAINING_STATUS[x.status] ?? x.status}</td>
                        <td>{x.recognitionResolution ? `Res. ${x.recognitionResolution}` : x.documentId ? 'Respaldo registrado' : '—'}</td>
                      </tr>
                    );
                  })}
                  {!y.trainings.length && <tr><td colSpan={8} className="empty">Sin actividades este año.</td></tr>}
                </tbody>
              </table>
            </div>
          ))}
        </>
      )}
      <p><ModuleLink to={`/aps-training-years?employeeId=${encodeURIComponent(employeeId)}`} access="training" {...props}>Abrir Control de Capacitación</ModuleLink></p>
    </div>
  );
}

// ── D. Contratos (solo relaciones laborales) ─────────────────────────────────────────────
interface Annex { id: string; description: string | null; effectiveFrom: string; effectiveTo: string | null; status: string; validity?: string; annexType?: { name: string } | null; generatedDocument?: { documentNumber: string; status: string } | null }
interface SignatureRow { id: string; number: string; status: string; requestedAt: string; employeeId: string; isSimulation: boolean; document?: { number: string; title: string } | null }
const SIGN_STATUS: Record<string, string> = { BORRADOR: 'Borrador', PENDIENTE_APROBACION: 'Pendiente de aprobación', APROBADA: 'Aprobada', EN_FIRMA: 'En firma', COMPLETADA: 'Firmada', RECHAZADA: 'Rechazada', VENCIDA: 'Vencida', ANULADA: 'Anulada', ERROR: 'Error' };

export function ContractsAccess(props: FichaAccessProps) {
  const { employeeId, context } = props;
  const { user } = useAuth();
  const { rows, error } = useOwn<Contract>(`/contracts?employeeId=${encodeURIComponent(employeeId)}`, employeeId);
  const canSign = accessAllowed({ anyPermission: ['signature.view'] }, user);
  const sign = useOwn<SignatureRow>(canSign ? `/electronic-signature/requests?employeeId=${encodeURIComponent(employeeId)}` : null, employeeId);
  const [annexes, setAnnexes] = useState<Record<string, Annex[] | string>>({});
  useEffect(() => setAnnexes({}), [employeeId]);
  const t = today();
  const both = simultaneous(rows ?? [], t);
  const toggleAnnexes = (id: string) => {
    if (annexes[id]) { setAnnexes(({ [id]: _, ...rest }) => rest); return; }
    api.get<Annex[]>(`/contracts/${encodeURIComponent(id)}/annexes`).then((a) => setAnnexes((s) => ({ ...s, [id]: a }))).catch((e) => setAnnexes((s) => ({ ...s, [id]: errText(e, 'No se pudieron cargar los anexos') })));
  };
  const hon = context?.honorarios?.total ?? 0;
  return (
    <div>
      <p className="hint">Solo contratos de trabajo y relaciones laborales (según el régimen de cada contrato). Las prestaciones de servicios a honorarios no son contratos laborales: se consultan en el acceso Honorarios.{hon ? ` Esta persona registra además ${hon} contrato(s) de honorarios.` : ''}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {rows === null ? <p>Cargando…</p> : (
        <table className="table">
          <thead><tr><th>Contrato</th><th>Empleador</th><th>Régimen / tipo</th><th>Cargo / posición</th><th>Jornada</th><th>Vigencia</th><th>Estado</th><th>Anexos y documentos</th></tr></thead>
          <tbody>
            {rows.map((c) => {
              const st = contractState(c, t);
              const v = AGREEMENT_VALIDITY[st];
              const a = annexes[c.id];
              return (
                <tr key={c.id}>
                  <td>{c.contractNumber}<div className="hint">correlativo {c.sequenceNumber}</div></td>
                  <td>{c.legalEntity?.name ?? c.legalEntityId}</td>
                  <td>{c.laborRegime?.name ?? '—'}<div className="hint">{c.contractType?.name ?? ''}{c.staffCategory?.name ? ` · ${c.staffCategory.name}` : ''}</div></td>
                  <td>{c.position ? `${c.position.title}` : '—'}<div className="hint">{c.position?.department?.name ?? ''}{c.coverageType === 'REEMPLAZO' ? ' · reemplazo' : ''}</div></td>
                  <td>{c.effectiveTerms?.weeklyHours ?? c.weeklyHours} h</td>
                  {/* 9999-12-31 es la marca técnica de plazo indefinido. */}
                  <td>{day(c.startDate)} – {c.endDate && c.endDate.slice(0, 4) !== '9999' ? day(c.endDate) : 'indefinido'}</td>
                  <td><span className={`badge ${v?.badge ?? ''}`}>{v?.label ?? st}</span>{both.has(c.id) && <div><span className="badge open">Simultáneo</span></div>}</td>
                  <td>
                    <button type="button" className="secondary" onClick={() => toggleAnnexes(c.id)}>{a ? 'Ocultar anexos' : `Anexos (${c._count?.annexes ?? 0})`}</button>
                    {(c.generatedDocuments ?? []).map((g) => <div key={g.id} className="hint">{g.documentNumber} · {g.status === 'GENERATED' ? 'emitido' : 'anulado'}</div>)}
                    {typeof a === 'string' && <div className="error">{a}</div>}
                    {Array.isArray(a) && (a.length ? a.map((x) => <div key={x.id} className="hint">{x.annexType?.name ?? 'Anexo'} · desde {day(x.effectiveFrom)}{x.effectiveTo ? ` hasta ${day(x.effectiveTo)}` : ''} · {x.status === 'ACTIVE' ? 'activo' : 'anulado'}{x.description ? ` · ${x.description}` : ''}{x.generatedDocument ? ` · doc. ${x.generatedDocument.documentNumber}` : ''}</div>) : <div className="hint">Sin anexos.</div>)}
                  </td>
                </tr>
              );
            })}
            {!rows.length && <tr><td colSpan={8} className="empty">La persona no registra contratos de trabajo.{hon ? ' Registra prestaciones a honorarios: vea el acceso Honorarios.' : ''}</td></tr>}
          </tbody>
        </table>
      )}
      {canSign && (
        <div className="card">
          <h3 className="person-section-title">Firma electrónica</h3>
          {sign.error && <p className="error">{sign.error}</p>}
          {sign.rows === null ? <p>Cargando…</p> : sign.rows.length === 0 ? <p className="empty">Sin solicitudes de firma para la persona.</p> : (
            <table className="table"><thead><tr><th>Solicitud</th><th>Documento</th><th>Solicitada</th><th>Estado</th></tr></thead>
              <tbody>{sign.rows.map((r) => <tr key={r.id}><td>{r.number}</td><td>{r.document ? `${r.document.number} · ${r.document.title}` : '—'}</td><td>{day(r.requestedAt)}</td><td>{SIGN_STATUS[r.status] ?? r.status}{r.isSimulation ? ' (simulación)' : ''}</td></tr>)}</tbody></table>
          )}
        </div>
      )}
      <p><ModuleLink to={`/contracts?employeeId=${encodeURIComponent(employeeId)}`} access="contracts" {...props}>{props.canManage ? 'Gestionar en el módulo Contratos' : 'Abrir el módulo Contratos'}</ModuleLink></p>
    </div>
  );
}

// ── E. Honorarios (módulo Honorarios existente; nunca como contrato laboral) ─────────────
interface HonProvider { rut: string | null; name: string; laborContracts: Array<{ id: string; contractNumber: string; cargo: string; from: string }>; contracts: Array<{ id: string; number: number; employeeId: string; legalEntityId: string; status: string; startDate: string; endDate: string; serviceObject: string | null; totalAmount: string | null }>; documents: Array<{ id: string; kind: string; periodKey: string | null; document: { number: string; title: string } | null }> }
interface HonObligation { id: string; number: number; contractId: string; employeeId: string; periodKey: string; status: string; state: string; gross: string | null; retention: string | null; net: string | null; paid: string; inProcess: string; balance: string | null; requirements: Array<{ code: string; ok: boolean; cause: string | null }>; invoice: { number: string; status: string; validatedAt: string | null } | null }
const HON_STATE: Record<string, string> = { HABILITADA: 'Habilitado para pago', PENDIENTE: 'Pendiente', BLOQUEADA: 'Bloqueado', EN_PAGO: 'En pago', PAGADA: 'Pagado' };
const HON_CONTRACT: Record<string, string> = { BORRADOR: 'Borrador', VIGENTE: 'Vigente', FINALIZADO: 'Finalizado', ANULADO: 'Anulado' };
const REQ: Record<string, string> = { CONTRATO: 'Contrato', BOLETA: 'Boleta', INFORME: 'Informe', RECEPCION: 'Recepción' };

export function HonorariosAccess(props: FichaAccessProps) {
  const { employeeId, context } = props;
  const { user } = useAuth();
  const [status, setStatus] = useState<'loading' | 'ok' | string>('loading');
  const [provider, setProvider] = useState<HonProvider | null>(null);
  const [error, setError] = useState<string | null>(null);
  const obligations = useOwn<HonObligation>(status === 'ok' ? `/honorarios/obligations?employeeId=${encodeURIComponent(employeeId)}` : null, employeeId);
  useEffect(() => {
    let alive = true;
    setStatus('loading'); setProvider(null); setError(null);
    api.get<{ available: boolean }>('/honorarios/status').then((s) => {
      if (!alive) return;
      if (!s.available) { setStatus('El módulo Honorarios no está habilitado en esta base de datos.'); return; }
      setStatus('ok');
      return api.get<HonProvider>(`/honorarios/providers/${encodeURIComponent(employeeId)}`).then((p) => {
        if (!alive) return;
        const foreign = p.contracts.filter((c) => c.employeeId !== employeeId).length;
        setProvider({ ...p, contracts: p.contracts.filter((c) => c.employeeId === employeeId) });
        if (foreign) setError(`Se descartaron ${foreign} contrato(s) que no corresponden a la persona de la ficha.`);
      });
    }).catch((e) => { if (alive) { if (isRouteMissing(e)) setStatus('La API en ejecución no incluye el módulo Honorarios.'); else { setStatus('ok'); setError(errText(e, 'No se pudo consultar Honorarios')); } } });
    return () => { alive = false; };
  }, [employeeId]);

  if (status === 'loading') return <p>Comprobando disponibilidad del módulo Honorarios…</p>;
  if (status !== 'ok') return <div className="card" role="alert"><p>{status}</p></div>;
  // Solo se ofrece el alta a quien tiene el permiso del módulo; el backend vuelve a validarlo.
  const canCreate = accessAllowed({ anyPermission: ['honorarios.contract.manage'] }, user);
  const contracts = provider?.contracts ?? [];
  const active = contracts.filter((c) => c.status === 'VIGENTE');
  const history = contracts.filter((c) => c.status !== 'VIGENTE');
  const obs = obligations.rows ?? [];
  const labor = context ? context.labor.total : provider?.laborContracts.length ?? 0;
  const row = (c: HonProvider['contracts'][number]) => (
    <tr key={c.id}>
      <td>{c.number}</td><td>{c.serviceObject ?? '—'}</td><td>{day(c.startDate)} – {day(c.endDate)}</td><td>{clp(c.totalAmount)}</td><td>{HON_CONTRACT[c.status] ?? c.status}</td>
      <td><ModuleLink to={`/honorarios/contratos/${c.id}`} access="honorarios" {...props}>Abrir contrato</ModuleLink></td>
    </tr>
  );
  return (
    <div>
      <p className="hint">Prestación de servicios a honorarios: relación independiente de la laboral. Sus pagos, retenciones y boletas siguen las reglas del módulo Honorarios y no se incorporan a la nómina, a las bases imponibles ni a los descuentos laborales.</p>
      <div className="card">
        <p><strong>Situación:</strong> {labor ? `Persona con contrato de trabajo (${labor}) y ${contracts.length} contrato(s) de honorarios` : contracts.length ? 'Prestador de servicios a honorarios sin contrato de trabajo' : 'Sin antecedentes de honorarios'}</p>
        {provider?.laborContracts.length ? <p className="hint">Contrato laboral vigente: {provider.laborContracts.map((c) => `${c.contractNumber} (${c.cargo})`).join(', ')} — se consulta en el acceso Contratos.</p> : null}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {!provider && !error ? <p>Cargando…</p> : contracts.length === 0 ? (
        <p className="empty">La persona no registra contratos ni prestaciones a honorarios en las empresas de su alcance.</p>
      ) : (
        <>
          <h3 className="person-section-title">Contratos de prestación de servicios vigentes ({active.length})</h3>
          <table className="table"><thead><tr><th>N°</th><th>Servicio comprometido</th><th>Vigencia</th><th>Monto</th><th>Estado</th><th></th></tr></thead>
            <tbody>{active.map(row)}{!active.length && <tr><td colSpan={6} className="empty">Sin contratos vigentes.</td></tr>}</tbody></table>
          <h3 className="person-section-title">Históricos y en trámite ({history.length})</h3>
          <table className="table"><thead><tr><th>N°</th><th>Servicio comprometido</th><th>Vigencia</th><th>Monto</th><th>Estado</th><th></th></tr></thead>
            <tbody>{history.map(row)}{!history.length && <tr><td colSpan={6} className="empty">Sin contratos históricos.</td></tr>}</tbody></table>
          <h3 className="person-section-title">Obligaciones de pago, boletas, informes y recepción</h3>
          {obligations.error && <p className="error">{obligations.error}</p>}
          <table className="table"><thead><tr><th>Período</th><th>Contrato</th><th>Boleta</th><th>Antecedentes</th><th>Bruto</th><th>Retención</th><th>Líquido</th><th>Pagado / en proceso</th><th>Estado de pago</th><th></th></tr></thead>
            <tbody>
              {obs.map((o) => (
                <tr key={o.id}>
                  <td>{o.periodKey}</td><td>{contracts.find((c) => c.id === o.contractId)?.number ?? '—'}</td>
                  <td>{o.invoice ? `N° ${o.invoice.number}${o.invoice.validatedAt ? ' · validada' : ' · sin validar'}` : '—'}</td>
                  <td>{o.requirements.map((r) => <div key={r.code} className="hint">{REQ[r.code] ?? r.code}: {r.ok ? 'completo' : r.cause ?? 'pendiente'}</div>)}</td>
                  <td>{clp(o.gross)}</td><td>{clp(o.retention)}</td><td>{clp(o.net)}</td><td>{clp(o.paid)} / {clp(o.inProcess)}</td><td>{HON_STATE[o.state] ?? o.state}</td>
                  <td><ModuleLink to={`/honorarios/obligaciones/${o.id}`} access="honorarios" {...props}>Abrir</ModuleLink></td>
                </tr>
              ))}
              {obligations.rows !== null && !obs.length && <tr><td colSpan={10} className="empty">Sin obligaciones de pago registradas.</td></tr>}
            </tbody></table>
          <h3 className="person-section-title">Antecedentes documentales</h3>
          <ul>{(provider?.documents ?? []).map((d) => <li key={d.id}>{d.kind} · {d.periodKey ?? 'contrato'} · {d.document?.number} · {d.document?.title}</li>)}{!provider?.documents.length && <li className="hint">Sin documentos vinculados.</li>}</ul>
        </>
      )}
      <p className="row-actions">
        <ModuleLink to="/honorarios/transferencias" access="honorarios" {...props}>Transferencias y conciliación</ModuleLink>
        {canCreate && <ModuleLink to="/honorarios" access="honorarios" {...props}>Nuevo contrato de honorarios (módulo Honorarios)</ModuleLink>}
      </p>
    </div>
  );
}
