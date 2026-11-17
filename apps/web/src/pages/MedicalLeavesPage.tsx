import { useEffect, useState } from 'react';
import { authInit } from '../api/session';
import { api, ApiError } from '../api/client';
import type { Employee, LegalEntity } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { OrgMaintainerPage, type ColumnConfig, type FieldConfig } from '../components/OrgMaintainer';
import { InstitutionalReimbursementsPanel } from '../components/InstitutionalReimbursements';
import { PersonField } from '../components/PersonSearch';

interface LeaveType { code: string; name: string }
interface Row {
  id: string; leaveNumber: string; leaveTypeCode: string; modality: string; issueDate: string; startDate: string; endDate: string; days: number;
  adminStatus: string; financialStatus: string; payerType: string | null; payerName: string | null; payerStatus: string; remunerationResponsible: string | null; annulledAt: string | null; employeeId: string; legalEntityId: string;
  employee: { firstName: string; lastName: string; rut: string }; legalEntity: { name: string }; leaveType: { name: string }; healthInstitution: { name: string } | null;
  laborRegime: { name: string } | null; _count: { documents: number };
}
interface Doc { id: string; documentType: string; originalName: string; mimeType: string; sizeBytes: number; status: string; replacedById: string | null; uploadedBy: string | null; uploadedAt: string }
interface Detail extends Row {
  contractId: string; contract: { contractNumber: string; startDate: string; endDate: string | null } | null; healthInstitutionId: string | null;
  professionalName: string | null; professionalProfession: string | null; professionalIdentification: string | null; professionalRegistry: string | null;
  processingInstitutionType: string | null; processingInstitutionName: string | null; resolutionNumber: string | null; resolutionDate: string | null; resolutionNotes: string | null;
  observations: string | null; overlapResolution: string | null; annulReason: string | null; annulledBy: string | null; createdBy: string | null; documents: Doc[];
  payerRuleset: string | null; payerDetermination: { computedAt: string; inputs: Inputs; result: Determination | null } | null;
  payerResolvedBy: string | null; payerResolvedAt: string | null; payerResolutionReason: string | null;
  payrollSnapshot: Ficha | null; leaveId: string | null; continuationOfId: string | null; leave: { id: string; status: string; startDate: string; endDate: string; days: number } | null;
}
interface Ficha {
  contract: { contractNumber: string; position: string; contractType: string; staffCategory: string; weeklyHours: number } & Span;
  pension: ({ afp: string; fundType: string | null } & Span) | null; health: { name: string; type: string } | null;
  payslips: { period: string; results: number; pensionable: number; healthBase: number; taxable: number }[];
}
type Party = { type: string; name: string } | null;
interface Determination { ruleset: string; status: string; processing: Party; payer: Party; remuneration: Party; rules: { code: string; basis: string }[]; missing: string[]; exceptions: string[] }
type Span = { effectiveFrom: string; effectiveTo: string | null };
interface Inputs {
  contract: { id: string; contractNumber: string } & Span; legalEntity: { id: string; name: string; employerNature?: string | null; employerNatureSource?: string | null }; regime: { code: string; name: string };
  contractType?: { code: string; name: string }; staffCategory?: string;
  health: ({ name: string; type: string } & Span) | null; ccaf: ({ status: string; name: string | null } & Span) | null; accident: ({ status: string; name: string | null } & Span) | null;
}
interface ContractOption { id: string; contractNumber: string; legalEntityId: string; legalEntityName: string; laborRegime: string; startDate: string; endDate: string | null }
interface Preview { contracts: ContractOption[]; requiresContractChoice: boolean; inputs?: Inputs; determination?: Determination | null; record?: Ficha }
interface Audit { id: string; action: string; detail: Record<string, unknown> | null; performedBy: string | null; performedAt: string }

const ADMIN_STATUS: Record<string, string> = { REGISTRADA: 'Registrada', RECIBIDA: 'Recibida', EN_REVISION: 'En revisión', TRAMITADA: 'Tramitada', PENDIENTE_RESOLUCION: 'Pendiente de resolución', AUTORIZADA: 'Autorizada', REDUCIDA: 'Reducida', RECHAZADA: 'Rechazada', EN_APELACION: 'En apelación', ANULADA: 'Anulada' };
const FIN_STATUS: Record<string, string> = { SIN_DERECHO: 'Sin derecho', PENDIENTE_VALORIZACION: 'Pendiente de valorización', PROYECTADA: 'Proyectada', PENDIENTE_COBRO: 'Pendiente de cobro', PARCIALMENTE_RECUPERADA: 'Parcialmente recuperada', TOTALMENTE_RECUPERADA: 'Totalmente recuperada', PAGADA_TRABAJADOR: 'Pagada al trabajador', OBSERVADA: 'Observada', INCOBRABLE: 'Incobrable' };
const PAYERS = ['CCAF', 'ISAPRE', 'COMPIN', 'MUTUAL', 'ISL', 'EMPLEADOR', 'OTRA'];
const PROCESSING = ['COMPIN', 'ISAPRE', 'MUTUAL', 'ISL', 'EMPLEADOR', 'OTRA'];
const PAYER_STATUS: Record<string, string> = { DETERMINADA: 'Determinada automáticamente', REQUIERE_RESOLUCION: 'Requiere resolución', RESUELTA: 'Resuelta por usuario autorizado' };
const REMUNERATION: Record<string, string> = { SUBSIDIO: 'Subsidio de la entidad pagadora', EMPLEADOR: 'Empleador (mantiene la remuneración)', OTRO: 'Otro' };
const AFFILIATION: Record<string, string> = { AFILIADA: 'Afiliada', SIN_AFILIACION: 'Sin afiliación a CCAF (declarada)', MUTUAL: 'Mutualidad', ISL: 'Instituto de Seguridad Laboral', ADMINISTRACION_DELEGADA: 'Administración delegada' };
const NATURE: Record<string, string> = { SERVICIO_PUBLICO: 'Servicio público', MUNICIPALIDAD: 'Municipalidad', CORPORACION_MUNICIPAL: 'Corporación municipal', SLEP: 'Servicio Local de Educación Pública', PARTICULAR_SUBVENCIONADO: 'Particular subvencionado', PRIVADO: 'Privado', OTRO: 'Otro' };
const clp = (n: number) => n.toLocaleString('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 });
const span = (r: Span | null | undefined) => (r ? `desde ${day(r.effectiveFrom)}${r.effectiveTo ? ` hasta ${day(r.effectiveTo)}` : ''}` : '');
const DOC_TYPES: Array<[string, string]> = [['LICENCIA', 'Licencia médica'], ['RESOLUCION', 'Resolución'], ['COMPROBANTE_TRAMITACION', 'Comprobante de tramitación'], ['LIQUIDACION', 'Liquidación'], ['COMPROBANTE_PAGO', 'Comprobante de pago'], ['OTRO', 'Otro']];
const AUDIT_ACTIONS: Record<string, string> = { CREATE: 'Registro', UPDATE: 'Modificación', ANNUL: 'Anulación', PAYER_REDETERMINE: 'Nueva determinación de pagador', PAYER_RESOLVE: 'Resolución de pagador', LEAVE_LINK: 'Incorporada a Ausencias (LIC)', LEAVE_RELEASE: 'Ausencia liberada (LIC)', DOC_UPLOAD: 'Documento incorporado', DOC_REPLACE: 'Documento reemplazado', DOC_VIEW: 'Documento visualizado', DOC_DOWNLOAD: 'Documento descargado' };
const day = (v: string | null | undefined) => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '—');
const iso = (v: string | null | undefined) => (v ? v.slice(0, 10) : '');
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';

const emptyForm = () => ({
  employeeId: '', contractId: '', continuationOfId: '', leaveNumber: '', leaveTypeCode: '', modality: 'ELECTRONICA', issueDate: '', startDate: '', endDate: '',
  professionalName: '', professionalProfession: '', professionalIdentification: '', professionalRegistry: '', resolutionNumber: '', resolutionDate: '', resolutionNotes: '', observations: '', overlapResolution: '',
});
type Form = ReturnType<typeof emptyForm>;
const inclusiveDays = (a: string, b: string) => (a && b && b >= a ? Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1 : null);

/** Antecedentes recuperados de GPR y entidad determinada (solo lectura). */
function DeterminationView({ inputs, result }: { inputs: Inputs; result: Determination | null | undefined }) {
  return (
    <dl className="detail-grid">
      <dt>Empresa / contrato</dt><dd>{inputs.legalEntity.name} · {inputs.contract.contractNumber} ({span(inputs.contract)})</dd>
      <dt>Régimen jurídico / modalidad</dt><dd>{inputs.regime.name}{inputs.contractType ? ` · ${inputs.contractType.name}` : ''}{inputs.staffCategory ? ` · ${inputs.staffCategory}` : ''}</dd>
      <dt>Naturaleza del empleador</dt><dd>{inputs.legalEntity.employerNature ? `${NATURE[inputs.legalEntity.employerNature] ?? inputs.legalEntity.employerNature}${inputs.legalEntity.employerNatureSource === 'PERFIL_APS' ? ' (perfil APS)' : ''}` : <em>No informada</em>}</dd>
      <dt>Institución de salud</dt><dd>{inputs.health ? `${inputs.health.name} (${inputs.health.type}) · ${span(inputs.health)}` : <em>Sin afiliación de salud vigente</em>}</dd>
      <dt>CCAF del empleador</dt><dd>{inputs.ccaf ? `${inputs.ccaf.name ?? AFFILIATION[inputs.ccaf.status]} · ${span(inputs.ccaf)}` : <em>Sin registro</em>}</dd>
      <dt>Ley 16.744 del empleador</dt><dd>{inputs.accident ? `${inputs.accident.name ?? AFFILIATION[inputs.accident.status]} · ${span(inputs.accident)}` : <em>Sin registro</em>}</dd>
      {result && <>
        <dt>Entidad tramitadora</dt><dd>{result.processing ? `${result.processing.name} (${result.processing.type})` : '—'}</dd>
        <dt>Entidad pagadora del subsidio</dt><dd><strong>{result.payer ? `${result.payer.name} (${result.payer.type})` : '—'}</strong></dd>
        <dt>Pago de remuneraciones</dt><dd>{result.remuneration ? REMUNERATION[result.remuneration.type] ?? result.remuneration.name : '—'}</dd>
        <dt>Fundamento</dt><dd>{result.rules.length ? <ul>{result.rules.map((r) => <li key={r.code}><small>{r.basis}</small></li>)}</ul> : '—'}<small>Reglas {result.ruleset}</small></dd>
        {(result.missing.length > 0 || result.exceptions.length > 0) && <><dt>Requiere resolución</dt><dd><ul>{[...result.missing.map((m) => `Falta: ${m}`), ...result.exceptions.map((e) => `Excepción: ${e}`)].map((m) => <li key={m}>{m}</li>)}</ul></dd></>}
      </>}
    </dl>
  );
}

interface Valuation {
  id: string; version: number; status: string; method: string; source: string; completeness: string; monthlyBase: string | null; dailyBase: string | null; totalDays: number; carenciaDays: number;
  subsidizedDays: number; amount: string; recoverableAmount: string | null; employerContinuityCost: string; reason: string | null; createdBy: string | null; createdAt: string;
  detail: { contributions?: { dailyGross: number | null; carencia: Contribution; tope: Contribution & { dailyDifference: number } }; formula: string[]; rules: { code: string; basis: string }[]; warnings: string[]; months: { period: string; remuneration: number; subsidy: number; payslips: { excluidos: { code: string; amount: number; reason: string }[] }[]; subsidies: { leaveNumber: string; days: number; amount: number; origin: string }[] }[] };
}
interface Entry { id: string; type: string; entryDate: string; amount: string; institutionName: string | null; reference: string | null; category: string | null; basis: string | null; payrollReference: string | null; notes: string | null; reversesId: string | null; document: { originalName: string } | null; createdBy: string | null }
interface Contribution { days?: number; potential: number; projected: number; obligation: { kind: string; basis: string } | null }
interface Nature { projected: number; paid: number; potential: number; referential?: number; accrued?: number }
interface Economics { financialStatus: string; remunerationResponsible: string | null; valuations: Valuation[]; entries: Entry[];
  payroll: { resultId: string; period: string; sueldoBase: number; sueldoPactado: number | null; fullMonthPaid: boolean; registered: (string | null)[] }[];
  balances: { projected: number | null; projectedRecoverable: number; recognized: number | null; recovered: number; pending: number; difference: number | null; recoverable: boolean; target: number;
    reimbursementRight: { kind: string | null; basis: string | null } | null; referentialSubsidy: number; rejected: number; recoveries: number; advancedByPayroll: number;
    gap: Gap | null;
    contributions: { carencia: Nature; tope: Nature; other: Nature; totalProjected: number; totalAccrued?: number; totalPaid: number; total: number; pendingPayment?: { carencia: number; tope: number; other: number; total: number } } } }
/** LM-7: brecha remuneracional de la licencia (por días subsidiados). */
interface Gap { determinable: boolean; habitualDaily: number | null; appliedDaily: number | null; subsidizedDays: number; habitualAmount: number | null; subsidy: number; capGap: number; otherGap: number | null; totalGap: number | null;
  coverage: { kind: string; base: string | null; pct: number | null; basis: string | null }; coveredCap: number; coveredOther: number; covered: number; complementDaily: number; maintainedBySalary: number }
const CATEGORIES: Record<string, string> = { CARENCIA: 'Aporte por carencia', DIFERENCIA_TOPE: 'Aporte por diferencia de tope legal', OTRO: 'Otro complemento empresarial' };
const ENTRY_TYPES: Record<string, string> = { RECONOCIMIENTO: 'Reconocimiento de la entidad', RECHAZO: 'Rechazo', AJUSTE: 'Ajuste (±)', RECUPERACION: 'Recuperación (ingreso)', REGULARIZACION: 'Regularización (±)', COSTO_EMPLEADOR: 'Aporte empresarial efectivo (pagado)' };
const money = (v: string | number | null | undefined) => (v === null || v === undefined ? '—' : clp(Number(v)));

/** LM-3: valorización (versiones), saldos y movimientos de recuperación. */
function EconomicsPanel({ detail, onChanged }: { detail: Detail; onChanged: () => void }) {
  const [eco, setEco] = useState<Economics | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [val, setVal] = useState({ reason: '', ipcVariationPct: '', ipcSource: '' });
  const [entry, setEntry] = useState<Record<string, string>>({ type: 'RECONOCIMIENTO', entryDate: '', amount: '' });
  const reload = () => api.get<Economics>(`/medical-leaves/${detail.id}/economics`).then(setEco).catch((e) => setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Sin acceso al control económico' }));
  useEffect(() => { void reload(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [detail.id]);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ ok: true, text: ok }); await reload(); onChanged(); } catch (e) { setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Acción no permitida' }); }
  };
  if (!eco) return msg ? <div className="alert alert-error">{msg.text}</div> : null;
  const cur = eco.valuations.find((v) => v.status === 'VIGENTE') ?? null, b = eco.balances;
  const setE = (k: string) => (e: { target: { value: string } }) => setEntry((x) => ({ ...x, [k]: e.target.value }));
  const reversed = new Set(eco.entries.map((e) => e.reversesId).filter(Boolean));
  return (
    <>
      <h3>Control económico y recuperación · {FIN_STATUS[eco.financialStatus] ?? eco.financialStatus}</h3>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <h4>Recuperación de subsidios</h4>
      <dl className="detail-grid">
        {cur && <><dt>Carencia legal del subsidio (DFL 44, art. 14)</dt><dd>{cur.carenciaDays} día(s) sin subsidio · {cur.subsidizedDays} día(s) subsidiables de {cur.totalDays}</dd></>}
        <dt>Subsidio institucional estimado</dt><dd>{money(b.projected)}{cur && <> · {cur.method === 'LEGAL' ? 'Determinación según la norma' : <strong>Proyección administrativa (estimada)</strong>} · {cur.completeness}</>}</dd>
        <dt>Reconocido por la entidad</dt><dd>{money(b.recognized)}{b.difference !== null && <> · diferencia con la proyección {money(b.difference)}</>}</dd>
        <dt>Derecho a reembolso</dt><dd>{b.reimbursementRight ? `${b.reimbursementRight.kind === 'CONVENIO' ? 'Convenio de anticipo' : 'Legal (continuidad remuneracional)'}: ${b.reimbursementRight.basis ?? ''}` : 'Sin derecho legal ni convenio: el subsidio es referencial'}</dd>
        <dt>Proyectado por recuperar (empleador)</dt><dd>{b.recoverable ? money(b.projectedRecoverable) : <>$0 · el subsidio lo percibe directamente el trabajador (referencial {money(b.referentialSubsidy)}; no es recuperable por la empresa)</>}</dd>
        {b.advancedByPayroll > 0 && <><dt>Anticipado en Nómina (convenio)</dt><dd>{money(b.advancedByPayroll)}</dd></>}
        <dt>Efectivamente recuperado</dt><dd>{money(b.recovered)} · {b.recoveries} pago(s){b.rejected > 0 && <> · rechazado {money(b.rejected)}</>}</dd>
        <dt>Saldo pendiente de recuperación</dt><dd><strong>{money(b.pending)}</strong>{b.pending > 0 && ' (pendiente de cobro, no constituye pérdida)'}</dd>
      </dl>
      {b.gap && (<>
        <h4>Brecha remuneracional (días subsidiados)</h4>
        {b.gap.determinable ? (
          <dl className="detail-grid">
            <dt>Remuneración habitual neta comparable</dt><dd>{money(b.gap.habitualAmount)} ({money(b.gap.habitualDaily)} diarios × {b.gap.subsidizedDays} días)</dd>
            <dt>Subsidio institucional estimado</dt><dd>{money(b.gap.subsidy)}</dd>
            <dt>Diferencia atribuible al tope imponible</dt><dd>{money(b.gap.capGap)}</dd>
            <dt>Otras diferencias de base</dt><dd>{money(b.gap.otherGap)}</dd>
            <dt>Brecha económica total</dt><dd><strong>{money(b.gap.totalGap)}</strong></dd>
            <dt>Cobertura</dt><dd>{b.gap.coverage.kind === 'OBLIGACION' ? `Obligación (${b.gap.coverage.basis}): ${b.gap.coverage.pct} % de la ${b.gap.coverage.base === 'TOTAL' ? 'brecha total' : 'diferencia por tope'} → ${money(b.gap.covered)}` : b.gap.coverage.kind === 'CONTINUIDAD' ? `Mantención de remuneraciones (${b.gap.coverage.basis}): ${money(b.gap.maintainedBySalary)} cubiertos por la remuneración, sin complemento adicional` : 'Sin obligación de complementar: brecha referencial (no es aporte)'}</dd>
            {b.gap.covered > 0 && <><dt>Complemento: devengado / pagado / pendiente de pago</dt><dd>{money((b.contributions.tope.accrued ?? 0) + (b.contributions.other.accrued ?? 0))} / {money(b.contributions.tope.paid + b.contributions.other.paid)} / <strong>{money((b.contributions.pendingPayment?.tope ?? 0) + (b.contributions.pendingPayment?.other ?? 0))}</strong></dd></>}
          </dl>
        ) : <p><small>No determinable: requiere los meses de la base con liquidaciones definitivas (o la valorización de la licencia inicial de la serie).</small></p>}
      </>)}
      <h4>Aporte empresarial</h4>
      <table className="table">
        <thead><tr><th>Naturaleza</th><th>Valor referencial</th><th>Potencial condicionado (con obligación)</th><th>Devengado (Nómina / comprobante)</th><th>Pagado (cierre / comprobante)</th><th>Obligación</th></tr></thead>
        <tbody>
          {([['CARENCIA', b.contributions.carencia, cur?.detail.contributions?.carencia ?? null], ['DIFERENCIA_TOPE', b.contributions.tope, cur?.detail.contributions?.tope ?? null], ['OTRO', b.contributions.other, null]] as Array<[string, Nature, Contribution | null]>).map(([k, n, c]) => (
            <tr key={k}><td>{CATEGORIES[k]}{k === 'CARENCIA' && c?.days ? ` (${c.days} días)` : ''}</td><td>{k === 'OTRO' ? '—' : money(n.referential ?? n.potential)}</td><td>{money(n.projected)}</td><td>{money(n.accrued ?? 0)}</td><td>{money(n.paid)}</td>
              <td><small>{k === 'OTRO' ? 'Según el fundamento de cada pago' : c?.obligation ? `${c.obligation.kind === 'LEGAL' ? 'Legal' : 'Pactada'}: ${c.obligation.basis}` : 'Sin obligación legal ni pactada registrada'}</small></td></tr>
          ))}
          <tr><td><strong>Total aporte empresarial</strong></td><td /><td>{money(b.contributions.totalProjected)}</td><td>{money(b.contributions.totalPaid)}</td><td><strong>{money(b.contributions.total)}</strong> <small>(pagado si está registrado; si no, devengado — sin duplicar)</small></td></tr>
        </tbody>
      </table>
      {cur?.detail.contributions?.dailyGross != null && <p><small>Valor diario bruto pactado {money(cur.detail.contributions.dailyGross)} (remuneración del contrato / 30).</small></p>}
      {eco.payroll.length > 0 && (
        <ul>{eco.payroll.map((p) => (
          <li key={p.resultId}><small>Nómina {p.period}: sueldo base {money(p.sueldoBase)} de {money(p.sueldoPactado)} pactado — {p.fullMonthPaid ? 'el mes se pagó completo (los días de licencia fueron remunerados)' : 'el mes no se pagó completo'}
            {p.registered.length > 0 ? `; ya registrado como ${p.registered.map((c) => CATEGORIES[c ?? ''] ?? c).join(', ')}` : ''}
            {p.fullMonthPaid && !p.registered.includes('CARENCIA') && b.contributions.carencia.potential > 0 && !detail.annulledAt && <> <button className="btn btn-sm" onClick={() => setEntry({ type: 'COSTO_EMPLEADOR', category: 'CARENCIA', payrollResultId: p.resultId, entryDate: '', amount: String(b.contributions.carencia.potential) })}>Registrar como aporte por carencia</button></>}</small></li>
        ))}</ul>
      )}
      {cur && (
        <>
          <p><small>Versión {cur.version} · {cur.source} · base mensual {money(cur.monthlyBase)} · base diaria {money(cur.dailyBase)} · {cur.totalDays} días ({cur.carenciaDays} de carencia, {cur.subsidizedDays} subsidiados) · recuperable {money(cur.recoverableAmount)}</small></p>
          {cur.detail.warnings.length > 0 && <ul>{cur.detail.warnings.map((w) => <li key={w}><small>{w}</small></li>)}</ul>}
          <table className="table">
            <thead><tr><th>Período</th><th>Remuneración neta</th><th>Subsidios</th><th>Excluido (ocasional)</th></tr></thead>
            <tbody>{cur.detail.months.slice(0, 6).map((m) => (
              <tr key={m.period}><td>{m.period}</td><td>{money(m.remuneration)}</td><td>{money(m.subsidy)}{m.subsidies.map((x) => <small key={x.leaveNumber}><br />Lic. {x.leaveNumber}: {x.days} días ({x.origin.toLowerCase()})</small>)}</td>
                <td>{m.payslips.flatMap((p) => p.excluidos).map((x) => <small key={x.code}>{x.code} {money(x.amount)}<br /></small>)}</td></tr>
            ))}</tbody>
          </table>
          <p><small>{cur.detail.formula.join(' · ')}</small></p>
          <ul>{cur.detail.rules.map((r) => <li key={r.code}><small>{r.basis}</small></li>)}</ul>
        </>
      )}
      {!detail.annulledAt && (
        <div className="form-grid">
          {cur && <label>Motivo del recálculo *<input value={val.reason} onChange={(e) => setVal({ ...val, reason: e.target.value })} /></label>}
          {detail.leaveTypeCode === 'TIPO_3' && <>
            <label>Variación IPC (%) para el límite maternal<input value={val.ipcVariationPct} onChange={(e) => setVal({ ...val, ipcVariationPct: e.target.value })} /></label>
            <label>Fuente de la variación del IPC<input value={val.ipcSource} onChange={(e) => setVal({ ...val, ipcSource: e.target.value })} /></label>
          </>}
          <div><button className="btn btn-primary" onClick={() => void act(() => api.post(`/medical-leaves/${detail.id}/valuations`, {
            ...(val.reason ? { reason: val.reason } : {}), ...(val.ipcVariationPct ? { ipcVariationPct: Number(val.ipcVariationPct.replace(',', '.')), ipcSource: val.ipcSource } : {}),
          }).then(() => setVal({ reason: '', ipcVariationPct: '', ipcSource: '' })), cur ? 'Nueva versión registrada (la anterior se conserva)' : 'Licencia valorizada')}>{cur ? 'Recalcular' : 'Valorizar'}</button></div>
        </div>
      )}
      {eco.valuations.length > 1 && (
        <table className="table">
          <thead><tr><th>Versión</th><th>Fecha</th><th>Método</th><th>Monto</th><th>Estado</th><th>Motivo</th></tr></thead>
          <tbody>{eco.valuations.map((v) => <tr key={v.id}><td>{v.version}</td><td>{new Date(v.createdAt).toLocaleString('es-CL')}</td><td>{v.method}</td><td>{money(v.amount)}</td><td>{v.status === 'VIGENTE' ? 'Vigente' : 'Reemplazada'}</td><td>{v.reason ?? '—'}</td></tr>)}</tbody>
        </table>
      )}
      <h4>Movimientos</h4>
      <table className="table">
        <thead><tr><th>Fecha</th><th>Tipo</th><th>Importe</th><th>Institución / referencia</th><th>Comprobante</th><th>Detalle</th><th /></tr></thead>
        <tbody>
          {eco.entries.map((e) => (
            <tr key={e.id} style={{ opacity: e.reversesId || reversed.has(e.id) ? 0.6 : 1 }}>
              <td>{day(e.entryDate)}</td><td>{ENTRY_TYPES[e.type] ?? e.type}{e.reversesId ? ' (reverso)' : ''}</td><td>{money(e.amount)}</td><td>{[e.institutionName, e.reference].filter(Boolean).join(' · ') || '—'}</td>
              <td>{e.document?.originalName ?? '—'}</td><td><small>{[e.category && (CATEGORIES[e.category] ?? e.category), e.basis, e.payrollReference && `Nómina: ${e.payrollReference}`, e.notes].filter(Boolean).join(' · ')}</small></td>
              <td>{!e.reversesId && !reversed.has(e.id) && !detail.annulledAt && <button className="btn btn-sm" onClick={() => { const reason = window.prompt('Motivo del reverso (el movimiento original se conserva):'); if (reason) void act(() => api.post(`/medical-leaves/${detail.id}/economic-entries/${e.id}/reverse`, { reason }), 'Movimiento revertido'); }}>Revertir</button>}</td>
            </tr>
          ))}
          {!eco.entries.length && <tr><td colSpan={7}>Sin movimientos</td></tr>}
        </tbody>
      </table>
      {!detail.annulledAt && cur && (
        <div className="form-grid">
          <label>Tipo<select value={entry.type} onChange={setE('type')}>{Object.entries(ENTRY_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Fecha *<input type="date" value={entry.entryDate} onChange={setE('entryDate')} /></label>
          <label>Importe *<input value={entry.amount} onChange={setE('amount')} /></label>
          <label>Institución<input value={entry.institutionName ?? ''} onChange={setE('institutionName')} /></label>
          <label>Referencia<input value={entry.reference ?? ''} onChange={setE('reference')} /></label>
          <label>Comprobante<select value={entry.documentId ?? ''} onChange={setE('documentId')}><option value="">—</option>{detail.documents.filter((d) => d.status === 'ACTIVE').map((d) => <option key={d.id} value={d.id}>{d.originalName}</option>)}</select></label>
          {entry.type === 'COSTO_EMPLEADOR' && <>
            <label>Naturaleza *<select value={entry.category ?? ''} onChange={setE('category')}><option value="">Seleccione</option>{Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label>Liquidación de Nómina que lo pagó<select value={entry.payrollResultId ?? ''} onChange={setE('payrollResultId')}><option value="">—</option>{eco.payroll.map((p) => <option key={p.resultId} value={p.resultId}>{p.period}</option>)}</select></label>
            <label>Fundamento (obligatorio sin obligación registrada)<input value={entry.basis ?? ''} onChange={setE('basis')} /></label>
          </>}
          <label>Notas{['AJUSTE', 'REGULARIZACION', 'RECHAZO'].includes(entry.type) ? ' (motivo) *' : ''}<input value={entry.notes ?? ''} onChange={setE('notes')} /></label>
          <div><button className="btn btn-primary" onClick={() => void act(() => api.post(`/medical-leaves/${detail.id}/economic-entries`, Object.fromEntries(Object.entries({ ...entry, amount: entry.amount.replace(/\./g, '').replace(',', '.') }).filter(([, v]) => v !== '')))
            .then(() => setEntry({ type: entry.type, entryDate: '', amount: '' })), 'Movimiento registrado')}>Registrar movimiento</button></div>
        </div>
      )}
    </>
  );
}

const BENEFITS: Record<string, string> = { CARENCIA: 'Pago de días de carencia', COMPLEMENTO_TOPE: 'Complemento sobre tope legal', ANTICIPO_SUBSIDIO: 'Anticipo del subsidio por convenio (recuperable)' };
/** LM-3b: obligaciones pactadas del empleador; sin registro no se proyecta aporte (no se presume la obligación). */
const POLICY_COLUMNS: ColumnConfig[] = [
  { key: 'legalEntity', label: 'Empresa', render: (r) => r.legalEntity?.name },
  { key: 'scope', label: 'Alcance', render: (r) => r.employee ? `${r.employee.rut} · ${r.employee.firstName} ${r.employee.lastName}` : r.laborRegime?.name ?? 'Toda la empresa' },
  { key: 'benefit', label: 'Beneficio', format: (v) => BENEFITS[String(v)] ?? String(v) },
  { key: 'payer', label: 'Entidad pagadora', render: (r) => [r.payerType, r.payerName].filter(Boolean).join(' · ') || 'Cualquiera' },
  { key: 'mode', label: 'Modalidad', format: (v) => (v === 'PAGA' ? 'La empresa paga' : 'La empresa no paga') },
  { key: 'reference', label: 'Fundamento', render: (r) => `${r.basisType}: ${r.reference}` },
  { key: 'effectiveFrom', label: 'Desde', format: (v) => day(String(v ?? '')) },
  { key: 'effectiveTo', label: 'Hasta', format: (v) => (v ? day(String(v)) : 'vigente') },
];
const POLICY_FIELDS: FieldConfig[] = [
  { key: 'legalEntityId', label: 'Empresa', type: 'select', required: true, options: { resource: '/legal-entities' } },
  { key: 'laborRegimeId', label: 'Régimen jurídico (opcional)', type: 'select', options: { resource: '/labor-regimes' } },
  { key: 'employeeId', label: 'Colaborador (cláusula individual, opcional)', type: 'select', options: { resource: '/employees', labelKey: 'rut' } },
  { key: 'benefit', label: 'Beneficio', type: 'select', required: true, staticOptions: Object.entries(BENEFITS).map(([value, label]) => ({ value, label })) },
  { key: 'payerType', label: 'Tipo de entidad pagadora (opcional)', type: 'select', staticOptions: ['CCAF', 'ISAPRE', 'FONASA', 'COMPIN', 'MUTUAL', 'ISL', 'OTRA'].map((v) => ({ value: v, label: v })) },
  { key: 'payerName', label: 'Entidad pagadora específica (opcional)', type: 'text', maxLength: 200 },
  { key: 'coverageBase', label: 'Complemento: base cubierta (solo complemento)', type: 'select', staticOptions: [{ value: 'TOPE', label: 'Diferencia por tope imponible' }, { value: 'TOTAL', label: 'Brecha total' }] },
  { key: 'coveragePct', label: 'Complemento: porcentaje cubierto (vacío = 100 %)', type: 'number' },
  { key: 'mode', label: 'Modalidad', type: 'select', required: true, staticOptions: [{ value: 'PAGA', label: 'La empresa paga' }, { value: 'NO_PAGA', label: 'La empresa no paga' }] },
  { key: 'basisType', label: 'Tipo de fundamento', type: 'select', required: true, staticOptions: [{ value: 'CONTRATO', label: 'Contrato individual' }, { value: 'CONVENIO_COLECTIVO', label: 'Convenio o contrato colectivo' }, { value: 'REGLAMENTO_INTERNO', label: 'Reglamento interno' }, { value: 'POLITICA', label: 'Política de la empresa' }] },
  { key: 'reference', label: 'Referencia (cláusula, instrumento, fecha)', type: 'text', required: true, maxLength: 200 },
  { key: 'effectiveFrom', label: 'Vigencia desde', type: 'date', required: true },
  { key: 'effectiveTo', label: 'Vigencia hasta', type: 'date' },
  { key: 'notes', label: 'Notas', type: 'textarea', maxLength: 500 },
];

const GROUPS: Record<string, string> = { legalEntity: 'Empresa', employee: 'Colaborador', period: 'Período (inicio)', regime: 'Régimen jurídico', payer: 'Institución pagadora', leaveType: 'Tipo de licencia', nature: 'Naturaleza económica' };
type ReportRow = { key: string; label: string; leaves?: number; projectedRecoverable?: number; recognized?: number; recovered?: number; pending?: number; carenciaProjected?: number; carenciaPaid?: number; topeProjected?: number; topePaid?: number; otherPaid?: number; totalContribution?: number; projected?: number | null; paid?: number | null };

type Indicators = {
  A_aportesEmpresariales: { potencial: number; valorReferencialCarencia: number; potencialCondicionado: number; devengado: number; pagado: number; pendientePago?: number;
    carencia?: { devengado: number; pagado: number; pendientePago: number }; complementoTope?: { devengado: number; pagado: number; pendientePago: number }; otrosComplementos?: { devengado: number; pagado: number; pendientePago: number };
    brechaReferencial?: { total: number; porTope: number; otrasDiferencias: number; cubiertaPorObligacion: number; cubiertaPorRemuneracion: number } };
  B_recuperableProyectado: { licenciasConDerecho: number; recuperableProyectado: number; subsidioReferencialSinDerecho: number; anticipadoPorNomina: number };
  C_recuperacionesEfectivas: { reconocido: number; recuperado: number; pagos: number; rechazado: number; pendiente: number; estadoCobranza: Record<string, number> };
};
/** LM-3b: acumulados de recuperación y aporte empresarial. */
function EconomicReport({ entities }: { entities: LegalEntity[] }) {
  const [q, setQ] = useState({ groupBy: 'legalEntity', legalEntityId: '', from: '', to: '' });
  const [data, setData] = useState<{ groupBy: string; rows: ReportRow[]; totals: ReportRow; indicators?: Indicators } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = () => {
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
    api.get<{ groupBy: string; rows: ReportRow[]; totals: ReportRow; indicators?: Indicators }>(`/medical-leaves/reports/economics?${params.toString()}`).then((d) => { setData(d); setErr(null); }).catch((e) => setErr(e instanceof ApiError ? e.message : 'No se pudo generar el reporte'));
  };
  useEffect(run, []); // eslint-disable-line react-hooks/exhaustive-deps
  const cols: Array<[keyof ReportRow, string]> = [['leaves', 'Licencias'], ['projectedRecoverable', 'Proyectado por recuperar'], ['recognized', 'Reconocido'], ['recovered', 'Recuperado'], ['pending', 'Saldo pendiente'],
    ['carenciaProjected', 'Carencia devengada'], ['carenciaPaid', 'Carencia pagada'], ['topeProjected', 'Tope devengado'], ['topePaid', 'Tope pagado'], ['otherPaid', 'Otros complementos'], ['totalContribution', 'Total aporte empresarial']];
  return (
    <div className="card">
      <h2>Reportes económicos de licencias médicas</h2>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="form-grid">
        <label>Agrupar por<select value={q.groupBy} onChange={(e) => setQ({ ...q, groupBy: e.target.value })}>{Object.entries(GROUPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Empresa<select value={q.legalEntityId} onChange={(e) => setQ({ ...q, legalEntityId: e.target.value })}><option value="">Todas</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Reposo desde<input type="date" value={q.from} onChange={(e) => setQ({ ...q, from: e.target.value })} /></label>
        <label>Reposo hasta<input type="date" value={q.to} onChange={(e) => setQ({ ...q, to: e.target.value })} /></label>
        <div><button className="btn btn-primary" onClick={run}>Consultar</button></div>
      </div>
      {data?.indicators && (() => { const { A_aportesEmpresariales: A, B_recuperableProyectado: B, C_recuperacionesEfectivas: C } = data.indicators; return (
        <div className="detail-grid">
          <dt>A · Aportes empresariales</dt><dd>devengado {money(A.devengado)} · pagado {money(A.pagado)} · <strong>pendiente de pago {money(A.pendientePago ?? 0)}</strong> · potencial condicionado a obligación {money(A.potencialCondicionado)} <small>(valor referencial de la carencia {money(A.valorReferencialCarencia)}: informativo, no es gasto)</small>
            {A.carencia && A.complementoTope && A.otrosComplementos && <><br /><small>Carencia empresarial {money(A.carencia.devengado)} / {money(A.carencia.pagado)} / {money(A.carencia.pendientePago)} · complementos por tope {money(A.complementoTope.devengado)} / {money(A.complementoTope.pagado)} / {money(A.complementoTope.pendientePago)} · otros complementos {money(A.otrosComplementos.devengado)} / {money(A.otrosComplementos.pagado)} / {money(A.otrosComplementos.pendientePago)} (devengado / pagado / pendiente)</small></>}
            {A.brechaReferencial && <><br /><small>Brecha remuneracional referencial {money(A.brechaReferencial.total)} (tope {money(A.brechaReferencial.porTope)}, otras {money(A.brechaReferencial.otrasDiferencias)}); cubierta por obligación {money(A.brechaReferencial.cubiertaPorObligacion)}; por mantención de remuneraciones {money(A.brechaReferencial.cubiertaPorRemuneracion)}</small></>}</dd>
          <dt>B · Recuperable proyectado</dt><dd>{money(B.recuperableProyectado)} ({B.licenciasConDerecho} licencia(s) con derecho) · referencial sin derecho {money(B.subsidioReferencialSinDerecho)} · anticipado en Nómina {money(B.anticipadoPorNomina)}</dd>
          <dt>C · Recuperaciones efectivas</dt><dd>reconocido {money(C.reconocido)} · recuperado {money(C.recuperado)} en {C.pagos} pago(s) · rechazado {money(C.rechazado)} · pendiente {money(C.pendiente)} · {Object.entries(C.estadoCobranza).map(([k, n]) => `${FIN_STATUS[k] ?? k}: ${n}`).join(' · ')}</dd>
        </div>); })()}
      {data && (data.groupBy === 'nature' ? (
        <table className="table">
          <thead><tr><th>Naturaleza económica</th><th>Proyectado / devengado</th><th>Efectivo</th></tr></thead>
          <tbody>{data.rows.map((r) => <tr key={r.key}><td>{r.label}</td><td>{money(r.projected)}</td><td>{money(r.paid)}</td></tr>)}</tbody>
        </table>
      ) : (
        <table className="table">
          <thead><tr><th>{GROUPS[data.groupBy]}</th>{cols.map(([, l]) => <th key={l}>{l}</th>)}</tr></thead>
          <tbody>
            {data.rows.map((r) => <tr key={r.key}><td>{r.label}</td>{cols.map(([k]) => <td key={k}>{k === 'leaves' ? r[k] : money(r[k] as number)}</td>)}</tr>)}
            <tr><td><strong>Total</strong></td>{cols.map(([k]) => <td key={k}><strong>{k === 'leaves' ? data.totals[k] : money(data.totals[k] as number)}</strong></td>)}</tr>
          </tbody>
        </table>
      ))}
      <p><small>El saldo pendiente no constituye pérdida. El total de aporte empresarial considera, por naturaleza, lo pagado con respaldo o, si no se ha registrado, lo devengado con obligación legal o pactada.</small></p>
    </div>
  );
}

/** Ficha: antecedentes contractuales, previsionales y últimas tres liquidaciones definitivas. */
function FichaView({ f }: { f: Ficha }) {
  return (
    <>
      <dl className="detail-grid">
        <dt>Contrato</dt><dd>{f.contract.contractNumber} · {f.contract.position} · {f.contract.contractType} · {f.contract.weeklyHours} h semanales ({span(f.contract)})</dd>
        <dt>AFP</dt><dd>{f.pension ? `${f.pension.afp}${f.pension.fundType ? ` (fondo ${f.pension.fundType})` : ''} · ${span(f.pension)}` : <em>Sin afiliación vigente</em>}</dd>
        <dt>Salud</dt><dd>{f.health ? `${f.health.name} (${f.health.type})` : <em>Sin afiliación vigente</em>}</dd>
      </dl>
      <table className="table">
        <thead><tr><th>Período</th><th>Remuneración imponible</th><th>Base salud</th><th>Base tributable</th></tr></thead>
        <tbody>
          {f.payslips.map((x) => <tr key={x.period}><td>{x.period}{x.results > 1 ? ` (${x.results} liquidaciones)` : ''}</td><td>{clp(x.pensionable)}</td><td>{clp(x.healthBase)}</td><td>{clp(x.taxable)}</td></tr>)}
          {!f.payslips.length && <tr><td colSpan={4}>Sin liquidaciones definitivas anteriores al inicio del reposo</td></tr>}
        </tbody>
      </table>
    </>
  );
}

/**
 * LM-1 — Licencias médicas: registro, consulta, edición con motivo, anulación lógica y documentos
 * de respaldo en almacenamiento privado (acceso auditado). Los documentos y la auditoría solo se
 * muestran a perfiles con el permiso correspondiente.
 */
export function MedicalLeavesPage({ employeeId: fixedEmployee }: { employeeId?: string } = {}) {
  // FICHA-ACC: con employeeId la pantalla queda fijada a la persona de la ficha (listado filtrado en el
  // backend, alta precargada y sin cambio de colaborador). Las validaciones y permisos son los mismos.
  const { user } = useAuth();
  const can = (p: string) => user?.role === 'ADMIN' || (user?.permissions ?? []).includes(p);
  const [types, setTypes] = useState<LeaveType[]>([]);
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [, setEmployees] = useState<Employee[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previous, setPrevious] = useState<Row[]>([]);
  const [panel, setPanel] = useState<'policies' | 'reports' | 'reimbursements' | null>(null);
  const [resolving, setResolving] = useState<Record<string, string> | null>(null);
  const [filters, setFilters] = useState({ q: '', legalEntityId: '', payerType: '', payerStatus: '', adminStatus: '', financialStatus: '', from: '', to: '', includeAnnulled: false });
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
    Promise.all([api.get<LeaveType[]>('/medical-leaves/catalogs'), safe(api.get<LegalEntity[]>('/legal-entities'), []), safe(api.get<Employee[]>('/employees'), [])])
      .then(([t, e, emp]) => { setTypes(t); setEntities(e); setEmployees(emp); })
      .catch((err) => fail(err, 'No se pudieron cargar los catálogos'));
  }, []);

  async function load(p = page) {
    const params = new URLSearchParams({ page: String(p), pageSize: '20', sort: sort.key, dir: sort.dir });
    Object.entries(filters).forEach(([k, v]) => { if (v) params.set(k, String(v)); });
    if (fixedEmployee) params.set('employeeId', fixedEmployee);
    setResult(await api.get(`/medical-leaves?${params.toString()}`));
  }
  useEffect(() => { void load().catch((err) => fail(err, 'No se pudo cargar el listado')); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [page, sort]);

  // Al elegir colaborador, inicio del reposo, tipo o contrato se recuperan sus antecedentes vigentes.
  const editingEntity = editing ? detail?.legalEntityId ?? '' : '';
  // Licencias del colaborador que terminan el día anterior al inicio: candidatas a continuación.
  useEffect(() => {
    if (!form?.employeeId || !form.startDate) { setPrevious([]); return; }
    const before = new Date(Date.parse(form.startDate) - 86400000).toISOString().slice(0, 10);
    api.get<Row[]>('/medical-leaves/employee/' + form.employeeId).then((rows) => setPrevious(rows.filter((r) => !r.annulledAt && r.id !== editing && iso(r.endDate) === before))).catch(() => setPrevious([]));
  }, [form?.employeeId, form?.startDate, editing]);
  useEffect(() => {
    if (!form?.employeeId || !form.startDate) { setPreview(null); return; }
    const params = new URLSearchParams({ employeeId: form.employeeId, startDate: form.startDate });
    if (form.leaveTypeCode) params.set('leaveTypeCode', form.leaveTypeCode);
    if (form.contractId) params.set('contractId', form.contractId);
    if (editingEntity) params.set('legalEntityId', editingEntity);
    let alive = true;
    api.get<Preview>(`/medical-leaves/determination?${params.toString()}`).then((p) => { if (alive) { setPreview(p); setError(null); } }).catch((err) => { if (alive) { setPreview(null); fail(err, 'No se pudieron recuperar los antecedentes'); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form?.employeeId, form?.startDate, form?.leaveTypeCode, form?.contractId, editingEntity]);

  async function open(id: string) {
    setError(null); setInfo(null); setAudit(null); setForm(null); setResolving(null);
    try {
      const d = await api.get<Detail>(`/medical-leaves/${id}`);
      if (fixedEmployee && d.employeeId !== fixedEmployee) { setDetail(null); setError('La licencia no corresponde a la persona de la ficha'); return; }
      setDetail(d);
    } catch (err) { fail(err, 'No se pudo abrir la licencia'); }
  }

  async function run(action: () => Promise<unknown>, ok: string, reopen?: string) {
    setError(null); setInfo(null);
    try { await action(); setInfo(ok); await load(); if (reopen) await open(reopen); } catch (err) { fail(err, 'Acción no permitida'); }
  }

  const startCreate = () => { setDetail(null); setEditing(null); setForm({ ...emptyForm(), employeeId: fixedEmployee ?? '' }); setError(null); setInfo(null); };
  const startEdit = (d: Detail) => {
    setEditing(d.id);
    setForm({
      employeeId: d.employeeId, contractId: d.contractId ?? '', continuationOfId: d.continuationOfId ?? '', leaveNumber: d.leaveNumber, leaveTypeCode: d.leaveTypeCode, modality: d.modality, issueDate: iso(d.issueDate), startDate: iso(d.startDate), endDate: iso(d.endDate),
      professionalName: d.professionalName ?? '', professionalProfession: d.professionalProfession ?? '', professionalIdentification: d.professionalIdentification ?? '', professionalRegistry: d.professionalRegistry ?? '',
      resolutionNumber: d.resolutionNumber ?? '', resolutionDate: iso(d.resolutionDate), resolutionNotes: d.resolutionNotes ?? '', observations: d.observations ?? '', overlapResolution: d.overlapResolution ?? '',
    });
  };

  const save = () => run(async () => {
    if (!form) return;
    const body: Record<string, string> = {};
    Object.entries(form).forEach(([k, v]) => { if (v !== '' || editing) body[k] = v; });
    ['resolutionDate', 'contractId'].forEach((k) => { if (body[k] === '') delete body[k]; });
    if (editing) {
      const reason = window.prompt('Motivo de la modificación (queda en la auditoría con los valores anteriores):');
      if (!reason) throw new ApiError(400, 'La modificación requiere un motivo');
      delete body.employeeId;
      await api.patch(`/medical-leaves/${editing}`, { ...body, reason });
      setForm(null); await open(editing);
    } else {
      const created = await api.post<Detail>('/medical-leaves', body);
      setForm(null); await open(created.id);
    }
  }, editing ? 'Licencia modificada' : 'Licencia registrada');

  const resolve = (d: Detail) => run(async () => {
    if (!resolving) return;
    const body = Object.fromEntries(Object.entries(resolving).filter(([, v]) => v !== ''));
    await api.post(`/medical-leaves/${d.id}/payer/resolve`, body);
    setResolving(null);
  }, 'Resolución registrada', d.id);

  const annul = (d: Detail) => {
    const reason = window.prompt(`Motivo de la anulación de la licencia ${d.leaveNumber} (el registro y sus documentos se conservan):`);
    if (!reason) return;
    void run(() => api.post(`/medical-leaves/${d.id}/annul`, { reason }), 'Licencia anulada', d.id);
  };

  const sendFile = (d: Detail) => run(async () => {
    if (!upload.file) throw new ApiError(400, 'Seleccione un archivo PDF, JPG o PNG');
    const fd = new FormData(); fd.append('documentType', upload.documentType); fd.append('file', upload.file);
    const path = upload.replaceId ? `/medical-leaves/${d.id}/documents/${upload.replaceId}/replace` : `/medical-leaves/${d.id}/documents`;
    const res = await fetch(`${API_URL}${path}`, { method: 'POST', ...authInit(), body: fd });
    if (!res.ok) { let m = `Error ${res.status}`; try { const b = await res.json(); m = Array.isArray(b.message) ? b.message.join(', ') : b.message ?? m; } catch { /* */ } throw new ApiError(res.status, m); }
    setUpload({ documentType: 'LICENCIA', file: null, replaceId: null });
  }, upload.replaceId ? 'Documento reemplazado (el anterior se conserva)' : 'Documento incorporado', d.id);

  async function openDoc(doc: Doc, mode: 'view' | 'download') {
    setError(null);
    try {
      const res = await fetch(`${API_URL}/medical-leaves/documents/${doc.id}/${mode}`, { ...authInit() });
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
        {!fixedEmployee && <h1>Licencias Médicas</h1>}
        <div>
          {!fixedEmployee && can('medical_leaves.finance') && <button className="btn" onClick={() => setPanel(panel === 'reports' ? null : 'reports')}>Reportes económicos</button>}{' '}
          {!fixedEmployee && can('medical_leaves.finance') && <button className="btn" onClick={() => setPanel(panel === 'reimbursements' ? null : 'reimbursements')}>Reintegros institucionales</button>}{' '}
          {!fixedEmployee && can('medical_leaves.policies') && <button className="btn" onClick={() => setPanel(panel === 'policies' ? null : 'policies')}>Políticas de aportes</button>}{' '}
          {can('medical_leaves.manage') && <button className="btn btn-primary" onClick={startCreate}>Registrar licencia</button>}
        </div>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {info && <div className="alert alert-success">{info}</div>}
      {panel === 'reports' && <EconomicReport entities={entities} />}
      {panel === 'reimbursements' && <InstitutionalReimbursementsPanel entities={entities} />}
      {panel === 'policies' && (
        <OrgMaintainerPage title="Políticas de aportes del empleador (carencia y complemento de tope)" resource="/medical-leaves/policies" columns={POLICY_COLUMNS} fields={POLICY_FIELDS} canWrite={can('medical_leaves.policies')} />
      )}

      <div className="card">
        <div className="form-grid">
          <label>Buscar<input placeholder={fixedEmployee ? 'N° de licencia' : 'RUT, nombre o N° de licencia'} value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} /></label>
          <label>Empresa<select value={filters.legalEntityId} onChange={(e) => setFilters({ ...filters, legalEntityId: e.target.value })}><option value="">Todas</option>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Pagador<select value={filters.payerType} onChange={(e) => setFilters({ ...filters, payerType: e.target.value })}><option value="">Todos</option>{PAYERS.map((p) => <option key={p}>{p}</option>)}</select></label>
          <label>Determinación del pagador<select value={filters.payerStatus} onChange={(e) => setFilters({ ...filters, payerStatus: e.target.value })}><option value="">Todas</option>{Object.entries(PAYER_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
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
              <td>{day(r.startDate)}</td><td>{day(r.endDate)}</td><td>{r.days}</td><td>{r.payerName ?? r.payerType ?? '—'}{r.payerStatus === 'REQUIERE_RESOLUCION' && <><br /><small className="badge">Requiere resolución</small></>}</td>
              <td>{ADMIN_STATUS[r.adminStatus] ?? r.adminStatus}</td><td>{FIN_STATUS[r.financialStatus] ?? r.financialStatus}</td><td>{r._count.documents}</td>
            </tr>
          ))}
          {!result.items.length && <tr><td colSpan={11} className="empty">{fixedEmployee ? 'La persona no registra licencias médicas para los criterios indicados.' : 'Sin licencias para los criterios indicados'}</td></tr>}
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
            <label>Colaborador *<PersonField value={form.employeeId} onChange={(e) => setForm((f) => (f ? { ...f, employeeId: e.target.value, contractId: '' } : f))} disabled={!!editing || !!fixedEmployee} /></label>
            <label>N° de licencia *<input value={form.leaveNumber} onChange={set('leaveNumber')} /></label>
            <label>Tipo *<select value={form.leaveTypeCode} onChange={set('leaveTypeCode')}><option value="">Seleccione</option>{types.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</select></label>
            <label>Modalidad *<select value={form.modality} onChange={set('modality')}><option value="ELECTRONICA">Electrónica</option><option value="PAPEL">Papel</option></select></label>
            <label>Fecha de emisión *<input type="date" value={form.issueDate} onChange={set('issueDate')} /></label>
            <label>Inicio del reposo *<input type="date" value={form.startDate} onChange={set('startDate')} /></label>
            <label>Término del reposo *<input type="date" value={form.endDate} onChange={set('endDate')} /></label>
            <label>Días corridos<input readOnly value={inclusiveDays(form.startDate, form.endDate) ?? ''} /></label>
            {preview && preview.contracts.length > 1 && (
              <label>Contrato vigente al inicio *<select value={form.contractId} onChange={set('contractId')}><option value="">Seleccione</option>{preview.contracts.map((c) => <option key={c.id} value={c.id}>{c.legalEntityName} · {c.contractNumber} · {c.laborRegime}</option>)}</select></label>
            )}
            <label>Profesional<input value={form.professionalName} onChange={set('professionalName')} /></label>
            <label>Profesión<input value={form.professionalProfession} onChange={set('professionalProfession')} /></label>
            <label>RUT / identificación profesional<input value={form.professionalIdentification} onChange={set('professionalIdentification')} /></label>
            <label>Registro profesional<input value={form.professionalRegistry} onChange={set('professionalRegistry')} /></label>
            <label>N° resolución<input value={form.resolutionNumber} onChange={set('resolutionNumber')} /></label>
            <label>Fecha resolución<input type="date" value={form.resolutionDate} onChange={set('resolutionDate')} /></label>
            <label>Notas de resolución<input value={form.resolutionNotes} onChange={set('resolutionNotes')} /></label>
            <label>Observaciones<input value={form.observations} onChange={set('observations')} /></label>
            <label>Resolución de superposición<input placeholder="Solo si se superpone con otra licencia" value={form.overlapResolution} onChange={set('overlapResolution')} /></label>
            {previous.length > 0 && <label>Continuación de (mismo diagnóstico, sin interrupción)<select value={form.continuationOfId} onChange={set('continuationOfId')}><option value="">No es continuación</option>{previous.map((x) => <option key={x.id} value={x.id}>{x.leaveNumber} ({day(x.startDate)} a {day(x.endDate)})</option>)}</select></label>}
          </div>
          <h3>Antecedentes del colaborador y entidad pagadora</h3>
          {!form.employeeId || !form.startDate ? <p><small>Seleccione el colaborador y el inicio del reposo: los antecedentes se recuperan de GPR.</small></p>
            : preview?.inputs ? <>
              <DeterminationView inputs={preview.inputs} result={preview.determination} />
              {preview.record && <><h3>Ficha del colaborador</h3><FichaView f={preview.record} /></>}
              {preview.determination?.status === 'REQUIERE_RESOLUCION' && <div className="alert alert-error">La licencia quedará como «Requiere resolución»: complete los antecedentes faltantes en GPR o un usuario autorizado deberá resolverla con fundamento.</div>}
            </> : preview?.requiresContractChoice ? <p><small>El colaborador tiene más de un contrato vigente al inicio del reposo: seleccione el contrato.</small></p> : null}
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
            <dt>Tipo / modalidad</dt><dd>{detail.leaveType.name} · {detail.modality === 'PAPEL' ? 'Papel' : 'Electrónica'}</dd>
            <dt>Emisión / reposo</dt><dd>{day(detail.issueDate)} · {day(detail.startDate)} a {day(detail.endDate)} ({detail.days} días corridos)</dd>
            <dt>Profesional</dt><dd>{[detail.professionalName, detail.professionalProfession, detail.professionalRegistry].filter(Boolean).join(' · ') || '—'}</dd>
            <dt>Resolución</dt><dd>{detail.resolutionNumber ? `${detail.resolutionNumber} (${day(detail.resolutionDate)}) ${detail.resolutionNotes ?? ''}` : '—'}</dd>
            <dt>Estados</dt><dd>{ADMIN_STATUS[detail.adminStatus]} · {FIN_STATUS[detail.financialStatus]}</dd>
            {detail.overlapResolution && <><dt>Superposición</dt><dd>{detail.overlapResolution}</dd></>}
            {detail.observations && <><dt>Observaciones</dt><dd>{detail.observations}</dd></>}
            {detail.annulledAt && <><dt>Anulación</dt><dd>{day(detail.annulledAt)} por {detail.annulledBy}: {detail.annulReason}</dd></>}
          </dl>

          <h3>Entidad pagadora · {PAYER_STATUS[detail.payerStatus] ?? detail.payerStatus}</h3>
          {detail.payerDetermination ? <DeterminationView inputs={detail.payerDetermination.inputs} result={detail.payerDetermination.result} />
            : <p><small>Sin determinación registrada.</small></p>}
          {detail.payerDetermination && <p><small>Antecedentes recuperados el {new Date(detail.payerDetermination.computedAt).toLocaleString('es-CL')}.</small></p>}
          {detail.payerStatus === 'RESUELTA' && (
            <dl className="detail-grid">
              <dt>Resolución</dt><dd>{detail.payerName} ({detail.payerType}) · tramita {detail.processingInstitutionName} · {REMUNERATION[detail.remunerationResponsible ?? ''] ?? '—'}</dd>
              <dt>Fundamento</dt><dd>{detail.payerResolutionReason} — {detail.payerResolvedBy}, {detail.payerResolvedAt ? new Date(detail.payerResolvedAt).toLocaleString('es-CL') : ''}</dd>
            </dl>
          )}
          {!detail.annulledAt && (
            <div>
              {can('medical_leaves.manage') && <button className="btn" onClick={() => void run(() => api.post(`/medical-leaves/${detail.id}/payer/redetermine`, {}), 'Antecedentes recuperados nuevamente', detail.id)}>Volver a recuperar antecedentes</button>}{' '}
              {detail.payerStatus === 'REQUIERE_RESOLUCION' && can('medical_leaves.payer_resolution') && !resolving && <button className="btn btn-primary" onClick={() => setResolving({ reason: '' })}>Resolver</button>}
            </div>
          )}
          {resolving && (() => {
            const r = detail.payerDetermination?.result;
            const setR = (k: string) => (e: { target: { value: string } }) => setResolving((v) => ({ ...(v ?? {}), [k]: e.target.value }));
            return (
              <div className="form-grid">
                {!r?.processing && <><label>Entidad tramitadora *<select value={resolving.processingInstitutionType ?? ''} onChange={setR('processingInstitutionType')}><option value="">Seleccione</option>{PROCESSING.map((p) => <option key={p}>{p}</option>)}</select></label>
                  <label>Nombre de la tramitadora<input value={resolving.processingInstitutionName ?? ''} onChange={setR('processingInstitutionName')} /></label></>}
                {!r?.payer && <><label>Entidad pagadora *<select value={resolving.payerType ?? ''} onChange={setR('payerType')}><option value="">Seleccione</option>{PAYERS.map((p) => <option key={p}>{p}</option>)}</select></label>
                  <label>Nombre de la pagadora<input value={resolving.payerName ?? ''} onChange={setR('payerName')} /></label></>}
                {!r?.remuneration && <label>Pago de remuneraciones *<select value={resolving.remunerationResponsible ?? ''} onChange={setR('remunerationResponsible')}><option value="">Seleccione</option>{Object.entries(REMUNERATION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>}
                <label>Fundamento *<input placeholder="Antecedente o norma que justifica la resolución" value={resolving.reason ?? ''} onChange={setR('reason')} /></label>
                <div><button className="btn btn-primary" onClick={() => void resolve(detail)}>Registrar resolución</button> <button className="btn" onClick={() => setResolving(null)}>Cancelar</button></div>
              </div>
            );
          })()}

          <h3>Ficha del colaborador (al registrar)</h3>
          {detail.payrollSnapshot ? <FichaView f={detail.payrollSnapshot} /> : <p><small>Sin ficha registrada.</small></p>}

          <h3>Ausencias (clase LIC del motor)</h3>
          {detail.leave ? <p>Vinculada a la ausencia del {day(detail.leave.startDate)} al {day(detail.leave.endDate)} ({detail.leave.days} días) · {detail.leave.status === 'APPROVED' ? 'Aprobada: el motor la lee como LIC' : 'Liberada: el motor no la considera'}</p>
            : <p><small>No incorporada. Solo una licencia autorizada se incorpora a Ausencias, sin duplicar una ausencia existente.</small></p>}
          {!detail.annulledAt && detail.adminStatus === 'AUTORIZADA' && can('medical_leaves.workflow') && (
            <button className="btn" onClick={() => void run(() => api.post(`/medical-leaves/${detail.id}/leave-link`, {}), 'Licencia incorporada a Ausencias', detail.id)}>{detail.leave ? 'Sincronizar con Ausencias' : 'Incorporar a Ausencias'}</button>
          )}

          {can('medical_leaves.finance') && <EconomicsPanel detail={detail} onChanged={() => void load()} />}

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
