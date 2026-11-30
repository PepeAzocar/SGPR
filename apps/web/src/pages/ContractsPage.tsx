import { vigentes } from '../lib/vigentes';
import { PersonField } from '../components/PersonSearch';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError, isRouteMissing } from '../api/client';
import { downloadListPdf } from '../lib/listPdf';
import { activeCompanyName } from '../lib/reportCompany';
import { AGREEMENT_VALIDITY, fmtDay, periodLabel } from '../lib/effectiveRecords';
import { usePeoplePermissions } from '../auth/usePeoplePermissions';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { ContractDocumentPanel } from '../components/contracts/ContractDocumentPanel';
import { ContractAnnexesMaintainer } from '../components/contracts/ContractAnnexesMaintainer';
import { ReasonSelect } from '../components/contracts/ReasonSelect';
import { HiringClassification, type DraftSeed, type HiringData, type RegimeProfile } from '../components/contracts/HiringClassification';

/** GPR-C01: jornada ordinaria máxima del Código del Trabajo (Ley 21.561) a la fecha de inicio. */
const ctMaxWeeklyHours = (day: string) => (day >= '2028-04-26' ? 40 : day >= '2026-04-26' ? 42 : day >= '2024-04-26' ? 44 : 45);
import type {
  ApsEmployeeCategory,
  ApsHealthFacility,
  Contract,
  ContractMatrix,
  ContractType,
  CostCenter,
  Employee,
  EventReason,
  LaborRegime,
  LegalEntity,
  Position,
  StaffCategory,
} from '../api/types';

// Perfil remuneracional APS del contrato — sólo aplica cuando el régimen
// jurídico del contrato es Ley N°19.378. Nunca se edita: cada guardado crea
// una nueva versión (ver ApsContractProfilesService.create en el backend).
/** GPR-C01: perfil del contrato docente (versionado): docencia de aula, establecimiento y tramo. */
function TeacherContractProfilePanel({ contractId, weeklyHours }: { contractId: string; weeklyHours: number }) {
  type Profile = { id: string; version: number; status: string; effectiveFrom: string; effectiveTo: string | null; teachingHours: string; establishmentCode: string | null; establishmentName: string | null; careerStep: string | null };
  const [history, setHistory] = useState<Profile[]>([]);
  const [form, setForm] = useState({ effectiveFrom: '', teachingHours: '', establishmentCode: '', establishmentName: '', careerStep: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => api.get<Profile[]>(`/contracts/${contractId}/teacher-profile/history`).then(setHistory).catch(() => setHistory([]));
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [contractId]);
  const save = async () => {
    setMsg(null);
    try {
      await api.post(`/contracts/${contractId}/teacher-profile`, { ...Object.fromEntries(Object.entries(form).filter(([, v]) => v !== '')), teachingHours: Number(form.teachingHours.replace(',', '.')) });
      setForm({ effectiveFrom: '', teachingHours: '', establishmentCode: '', establishmentName: '', careerStep: '' }); await load(); setMsg('Versión registrada (la anterior se conserva)');
    } catch (e) { setMsg(e instanceof ApiError ? e.message : 'No se pudo registrar'); }
  };
  return (
    <section className="card">
      <h3>Perfil docente (Ley 19.070)</h3>
      <p className="hint">Docencia de aula máxima para {weeklyHours} h: {Math.round(weeklyHours * 28.5 / 44 * 100) / 100} h (art. 69). La función es el estamento del contrato.</p>
      {msg && <p className="hint">{msg}</p>}
      <table className="table"><thead><tr><th>Versión</th><th>Vigencia</th><th>Aula (h)</th><th>Establecimiento</th><th>Tramo</th><th>Estado</th></tr></thead>
        <tbody>{history.map((h) => <tr key={h.id}><td>{h.version}</td><td>{h.effectiveFrom.slice(0, 10)}{h.effectiveTo ? ` → ${h.effectiveTo.slice(0, 10)}` : ''}</td><td>{h.teachingHours}</td><td>{[h.establishmentCode, h.establishmentName].filter(Boolean).join(' · ') || '—'}</td><td>{h.careerStep ?? '—'}</td><td>{h.status === 'ACTIVE' ? 'Vigente' : 'Reemplazada'}</td></tr>)}
          {!history.length && <tr><td colSpan={6}>Sin perfil docente</td></tr>}</tbody></table>
      <div className="form-grid">
        <label>Vigente desde<input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} /></label>
        <label>Horas de docencia de aula<input value={form.teachingHours} onChange={(e) => setForm({ ...form, teachingHours: e.target.value })} /></label>
        <label>RBD<input value={form.establishmentCode} onChange={(e) => setForm({ ...form, establishmentCode: e.target.value })} /></label>
        <label>Establecimiento<input value={form.establishmentName} onChange={(e) => setForm({ ...form, establishmentName: e.target.value })} /></label>
        <label>Tramo (Ley 20.903)<select value={form.careerStep} onChange={(e) => setForm({ ...form, careerStep: e.target.value })}><option value="">—</option>{['ACCESO', 'INICIAL', 'TEMPRANO', 'AVANZADO', 'EXPERTO_I', 'EXPERTO_II'].map((t) => <option key={t} value={t}>{t.replace('_', ' ').toLowerCase()}</option>)}</select></label>
        <div><button type="button" onClick={() => void save()}>Registrar versión</button></div>
      </div>
    </section>
  );
}

/**
 * APS-01 — Ficha contractual APS (Ley 19.378). Categoría, nivel, sueldo base y Asignación de Atención Primaria NO se
 * digitan: se muestran desde las decisiones aprobadas y la determinación controlada. Cada acción la valida el backend
 * (permiso específico, identidad por RUN y segregación de funciones).
 */
type ApsDecision = { id: string; status: string; effectiveFrom: string; effectiveTo: string | null; proposedBy: string; approvedBy: string | null; resolutionNumber: string | null; categoryId?: string; proposedLevel?: number; calculatedLevel?: number | null; kind?: string; basis: string };
type ApsDetermination = { id: string; status: string; mode: string; asOfDate: string; categoryCode: string | null; approvedLevel: number | null; calculatedLevel: number | null; totalPoints: string | null; fullTimeAmount: string | null; applicableAmount: string | null; primaryCareAmount: string | null; primaryCarePct: string | null; weeklyHours: number; integration: string; steps: Array<{ step: string; action: string; result: string; ok: boolean }>; blockReasons: string[] | null; calculatedBy: string; approvedBy: string | null; controlledBy: string | null };
type ApsFicha = {
  contract: { weeklyHours: number; baseSalary: string };
  evaluation: { category: string | null; bienniums: number; experiencePoints: string; trainingPoints: string; totalPoints: string; calculatedLevel: number | null; approvedLevel: number | null; matrix: { version: number } | null };
  suggestion: { categoryCode: string | null; basis: string[] };
  categoryDecisions: ApsDecision[]; levelDecisions: ApsDecision[]; determinations: ApsDetermination[]; currentDetermination: ApsDetermination | null;
  profile: { facilityId: string; version: number } | null;
  payment: { enabled: boolean; reason: string };
};
const clp = (v: string | null | undefined) => (v === null || v === undefined ? '—' : `$${Number(v).toLocaleString('es-CL')}`);
const ESTADO: Record<string, string> = { PROPUESTA: 'Propuesta', VALIDADA: 'Validada', APROBADA: 'Aprobada', RECHAZADA: 'Rechazada', REEMPLAZADA: 'Reemplazada', CALCULADO: 'Calculado', BLOQUEADO: 'Bloqueado', SIMULACION: 'Simulación', APROBADO: 'Aprobado', CONTROLADO: 'Controlado', REEMPLAZADO: 'Reemplazado' };

function ApsContractProfilePanel({ contractId }: { contractId: string }) {
  const [ficha, setFicha] = useState<ApsFicha | null>(null);
  const [categories, setCategories] = useState<ApsEmployeeCategory[]>([]);
  const [facilities, setFacilities] = useState<ApsHealthFacility[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [cat, setCat] = useState({ categoryId: '', effectiveFrom: '', basis: '' });
  const [lvl, setLvl] = useState({ kind: 'INGRESO', effectiveFrom: '', basis: '', originLevel: '' });
  const [act, setAct] = useState({ resolutionNumber: '', resolutionDate: '', resolutionSha256: '' });
  const [facilityId, setFacilityId] = useState('');
  const [asOf, setAsOf] = useState(new Date().toISOString().slice(0, 10));

  const load = () => api.get<ApsFicha>(`/aps-career/contracts/${contractId}`).then(setFicha).catch((e) => setMsg(e instanceof ApiError ? e.message : 'No se pudo cargar la ficha APS'));
  useEffect(() => {
    void load();
    Promise.all([api.get<ApsEmployeeCategory[]>('/aps-employee-categories').then(setCategories), api.get<ApsHealthFacility[]>('/aps-health-facilities').then(setFacilities)]).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contractId]);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg(ok); await load(); } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Operación no realizada'); }
  };
  const catName = (id?: string) => categories.find((c) => c.id === id)?.code ?? '—';
  if (!ficha) return <div className="card"><h3>Ficha APS (Ley N°19.378)</h3>{msg ? <p className="error">{msg}</p> : <p className="hint">Cargando…</p>}</div>;
  const d = ficha.currentDetermination;
  const openCat = ficha.categoryDecisions.find((x) => x.status === 'PROPUESTA' || x.status === 'VALIDADA');
  const openLvl = ficha.levelDecisions.find((x) => x.status === 'PROPUESTA');
  const pendingDet = ficha.determinations.find((x) => x.status === 'CALCULADO' || x.status === 'APROBADO');
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Ficha APS (Ley N°19.378)</h3>
      <p className="hint">Categoría, nivel, sueldo base y asignación de atención primaria son resultados aprobados: no se digitan. {ficha.payment.reason}.</p>
      {msg && <p className="hint">{msg}</p>}
      <h4>Determinación del Sueldo Base APS</h4>
      <table className="table"><tbody>
        <tr><td>Categoría aprobada</td><td>{ficha.evaluation.category ?? 'Sin categoría aprobada'}</td><td>Sugerencia</td><td>{ficha.suggestion.categoryCode ?? '—'} <span className="hint">({ficha.suggestion.basis.join('; ')})</span></td></tr>
        <tr><td>Bienios reconocidos</td><td>{ficha.evaluation.bienniums} ({ficha.evaluation.experiencePoints} pts)</td><td>Capacitación reconocida</td><td>{ficha.evaluation.trainingPoints} pts</td></tr>
        <tr><td>Puntaje total</td><td>{ficha.evaluation.totalPoints}</td><td>Nivel calculado / aprobado</td><td>{ficha.evaluation.calculatedLevel ?? '—'} / <strong>{ficha.evaluation.approvedLevel ?? 'sin nivel aprobado'}</strong>{ficha.evaluation.matrix ? ` (matriz v${ficha.evaluation.matrix.version})` : ' (sin matriz activa)'}</td></tr>
        <tr><td>Sueldo base jornada completa</td><td>{clp(d?.fullTimeAmount)}</td><td>Jornada contractual</td><td>{ficha.contract.weeklyHours} h</td></tr>
        <tr><td><strong>Sueldo Base APS aplicable</strong></td><td><strong>{clp(d?.applicableAmount)}</strong></td><td><strong>Asignación de Atención Primaria ({d?.primaryCarePct ?? '100'}%)</strong></td><td><strong>{clp(d?.primaryCareAmount)}</strong></td></tr>
        <tr><td>Estado</td><td>{d ? `${ESTADO[d.status] ?? d.status} (${d.integration})` : 'Sin determinación controlada'}</td><td>Sueldo base del contrato</td><td>{clp(ficha.contract.baseSalary)}</td></tr>
      </tbody></table>

      <h4>Categoría funcionaria</h4>
      <table className="table"><thead><tr><th>Categoría</th><th>Desde</th><th>Estado</th><th>Propuso</th><th>Aprobó</th><th>Acto</th></tr></thead>
        <tbody>{ficha.categoryDecisions.map((x) => <tr key={x.id}><td>{catName(x.categoryId)}</td><td>{fmtDay(x.effectiveFrom)}</td><td>{ESTADO[x.status] ?? x.status}</td><td>{x.proposedBy}</td><td>{x.approvedBy ?? '—'}</td><td>{x.resolutionNumber ?? '—'}</td></tr>)}
          {!ficha.categoryDecisions.length && <tr><td colSpan={6}>Sin decisiones de categoría</td></tr>}</tbody></table>
      {!openCat && (
        <div className="form-grid">
          <label>Categoría propuesta<select value={cat.categoryId} onChange={(e) => setCat({ ...cat, categoryId: e.target.value })}><option value="">Seleccionar…</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}</select></label>
          <label>Rige desde<input type="date" value={cat.effectiveFrom} onChange={(e) => setCat({ ...cat, effectiveFrom: e.target.value })} /></label>
          <label>Fundamento (título, habilitación, funciones)<input value={cat.basis} onChange={(e) => setCat({ ...cat, basis: e.target.value })} /></label>
          <div><button type="button" onClick={() => void run(() => api.post(`/aps-career/contracts/${contractId}/category`, cat), 'Propuesta registrada: requiere validación técnica y aprobación de otras personas')}>Proponer categoría</button></div>
        </div>
      )}
      {openCat && (
        <div className="form-actions">
          {openCat.status === 'PROPUESTA' && <button type="button" onClick={() => void run(() => api.post(`/aps-career/category-decisions/${openCat.id}/validate`, { decision: 'APROBAR' }), 'Categoría validada técnicamente')}>Validar técnicamente</button>}
          {openCat.status === 'VALIDADA' && <button type="button" onClick={() => void run(() => api.post(`/aps-career/category-decisions/${openCat.id}/approve`, act), 'Categoría aprobada')}>Aprobar con acto</button>}
        </div>
      )}

      <h4>Nivel de carrera (15 → 1)</h4>
      <table className="table"><thead><tr><th>Tipo</th><th>Calculado</th><th>Propuesto</th><th>Desde</th><th>Estado</th><th>Propuso</th><th>Aprobó</th></tr></thead>
        <tbody>{ficha.levelDecisions.map((x) => <tr key={x.id}><td>{x.kind}</td><td>{x.calculatedLevel ?? '—'}</td><td>{x.proposedLevel}</td><td>{fmtDay(x.effectiveFrom)}</td><td>{ESTADO[x.status] ?? x.status}</td><td>{x.proposedBy}</td><td>{x.approvedBy ?? '—'}</td></tr>)}
          {!ficha.levelDecisions.length && <tr><td colSpan={7}>Sin decisiones de nivel</td></tr>}</tbody></table>
      {!openLvl ? (
        <div className="form-grid">
          <label>Tipo<select value={lvl.kind} onChange={(e) => setLvl({ ...lvl, kind: e.target.value })}>{['INGRESO', 'PROMOCION', 'RECONOCIMIENTO_ORIGEN', 'REVISION'].map((k) => <option key={k}>{k}</option>)}</select></label>
          <label>Rige desde<input type="date" value={lvl.effectiveFrom} onChange={(e) => setLvl({ ...lvl, effectiveFrom: e.target.value })} /></label>
          {lvl.kind === 'RECONOCIMIENTO_ORIGEN' && <label>Nivel de origen reconocido<input type="number" min={1} max={15} value={lvl.originLevel} onChange={(e) => setLvl({ ...lvl, originLevel: e.target.value })} /></label>}
          <label>Fundamento<input value={lvl.basis} onChange={(e) => setLvl({ ...lvl, basis: e.target.value })} /></label>
          <div><button type="button" onClick={() => void run(() => api.post(`/aps-career/contracts/${contractId}/level`, { kind: lvl.kind, effectiveFrom: lvl.effectiveFrom, basis: lvl.basis, ...(lvl.originLevel ? { originLevel: Number(lvl.originLevel) } : {}) }), 'Propuesta de nivel registrada (el nivel lo determina la matriz; no se fija libremente)')}>Proponer nivel</button></div>
        </div>
      ) : (
        <div className="form-actions"><button type="button" onClick={() => void run(() => api.post(`/aps-career/level-decisions/${openLvl.id}/approve`, act), 'Nivel aprobado')}>Aprobar nivel {openLvl.proposedLevel} con acto</button></div>
      )}

      <h4>Acto administrativo (para aprobar)</h4>
      <div className="form-grid">
        <label>N° de resolución<input value={act.resolutionNumber} onChange={(e) => setAct({ ...act, resolutionNumber: e.target.value })} /></label>
        <label>Fecha<input type="date" value={act.resolutionDate} onChange={(e) => setAct({ ...act, resolutionDate: e.target.value })} /></label>
        <label>SHA-256 del documento<input value={act.resolutionSha256} onChange={(e) => setAct({ ...act, resolutionSha256: e.target.value.trim().toLowerCase() })} /></label>
      </div>

      <h4>Determinaciones</h4>
      <div className="form-grid">
        <label>A la fecha<input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></label>
        <div className="form-actions">
          <button type="button" onClick={() => void run(() => api.post(`/aps-career/contracts/${contractId}/determinations`, { asOf, mode: 'SIMULACION' }), 'Simulación registrada (no autoriza pagos)')}>Simular</button>
          <button type="button" onClick={() => void run(() => api.post(`/aps-career/contracts/${contractId}/determinations`, { asOf }), 'Determinación calculada')}>Calcular</button>
          {pendingDet?.status === 'CALCULADO' && <button type="button" onClick={() => void run(() => api.post(`/aps-career/determinations/${pendingDet.id}/approve`), 'Determinación aprobada')}>Aprobar</button>}
          {pendingDet?.status === 'APROBADO' && <button type="button" onClick={() => void run(() => api.post(`/aps-career/determinations/${pendingDet.id}/control`), 'Determinación controlada')}>Control de remuneraciones</button>}
        </div>
      </div>
      <table className="table"><thead><tr><th>Fecha</th><th>Estado</th><th>Nivel</th><th>Sueldo base</th><th>Asig. APS</th><th>Bloqueos</th></tr></thead>
        <tbody>{ficha.determinations.map((x) => <tr key={x.id}><td>{fmtDay(x.asOfDate)}</td><td>{ESTADO[x.status] ?? x.status}</td><td>{x.approvedLevel ?? '—'}</td><td>{clp(x.applicableAmount)}</td><td>{clp(x.primaryCareAmount)}</td><td className="hint">{(x.blockReasons ?? []).join(' · ') || '—'}</td></tr>)}
          {!ficha.determinations.length && <tr><td colSpan={6}>Sin determinaciones</td></tr>}</tbody></table>

      <h4>Establecimiento de salud (perfil APS versionado)</h4>
      <div className="form-grid">
        <label>Establecimiento<select value={facilityId} onChange={(e) => setFacilityId(e.target.value)}><option value="">Seleccionar…</option>{facilities.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
        <div><button type="button" disabled={!facilityId} onClick={() => void run(() => api.post(`/contracts/${contractId}/aps-profile`, { facilityId }), 'Perfil APS versionado desde las decisiones aprobadas')}>Registrar establecimiento</button></div>
      </div>
      {ficha.profile && <p className="hint">Perfil vigente: versión {ficha.profile.version}.</p>}
    </div>
  );
}

type HiringDraftRow = {
  id: string; legalEntityId: string; laborRegimeId: string; employeeId: string; contractTypeId: string | null; data: HiringData; updatedAt: string;
  review: { recordStatus?: string } | null; employee: { firstName: string; lastName: string; documentNumber: string }; legalEntity: { name: string }; laborRegime: { name: string }; contractType: { name: string } | null;
};

// MREG-01: 'classify' es el paso previo de clasificación (empleador y régimen) de una nueva contratación.
type Mode = 'closed' | 'classify' | 'create' | 'edit' | 'view';

/** POS-03: datos que la posición aporta al contrato (heredados), su capacidad y advertencias. */
type HiringContext = {
  positionVersion: number | null;
  inherited: { code: string | null; title: string; cargo: { name: string } | null; unitPath: Array<{ code: string | null; name: string; level: number; levelName: string | null }>; establishment: { name: string } | null; workplace: { name: string } | null;
    costCenter: { code: string; name: string } | null; costCenterAllocations: Array<{ code: string; name: string; percentage: number }>; salaryBand: { code: string; name: string; currency: string; min: number; reference: number; max: number; periodicity: string } | null;
    grade: string | null; workdayModality: string | null; requirements: Record<string, unknown> | null; sectorProfile: { name: string; version: number } | null; sectorAttributes: Record<string, unknown> | null; allowedLaborRegimes: Array<{ name: string }> };
  capacity: { staffingDefined: boolean; authorizedSlots: number; authorizedHours: number | null; occupiedSlots: number; occupiedHours: number; absentHours: number; coverageHours: number; effectiveCoverageHours: number; availableSlots: number; availableHours: number | null; status: string;
    contracts: Array<{ id: string; employeeId: string; employeeName?: string; weeklyHours: number; coverageType: string; absence: string | null }> };
  suggested: { costCenterId: string | null; weeklyHours: number | null; regimeAllowed: boolean };
  warnings: string[];
};

function PositionHiringPanel({ ctx, salary }: { ctx: HiringContext; salary: number | null }) {
  const i = ctx.inherited, c = ctx.capacity, b = i.salaryBand;
  const outOfBand = b && salary && b.periodicity === 'MENSUAL' && (salary < b.min || salary > b.max);
  return (
    <div className="card" style={{ gridColumn: '1 / -1', background: '#f6f9fc' }}>
      <strong>Datos estructurales heredados de la posición {i.code} (versión {ctx.positionVersion ?? '—'})</strong>
      <dl className="detail-grid">
        <dt>Cargo</dt><dd>{i.cargo?.name ?? '—'}</dd>
        <dt>Unidad</dt><dd>{i.unitPath.map((u) => `${u.levelName ?? `N${u.level}`}: ${u.name}`).join(' › ') || '—'}</dd>
        <dt>Establecimiento / lugar</dt><dd>{i.establishment?.name ?? '—'} / {i.workplace?.name ?? '—'}</dd>
        <dt>Centro de costo</dt><dd>{i.costCenter ? `${i.costCenter.code} ${i.costCenter.name}` : '—'}{i.costCenterAllocations.length > 1 ? ` (distribución: ${i.costCenterAllocations.map((a) => `${a.code} ${a.percentage} %`).join(', ')})` : ''}</dd>
        <dt>Banda salarial</dt><dd>{b ? `${b.code} · ${b.min.toLocaleString('es-CL')} – ${b.max.toLocaleString('es-CL')} ${b.currency} (${b.periodicity}); referencia ${b.reference.toLocaleString('es-CL')}` : '—'}{outOfBand ? ' ⚠ el sueldo pactado está fuera de la banda (referencia, no impide el contrato)' : ''}</dd>
        <dt>Grado · jornada</dt><dd>{i.grade ?? '—'} · {i.workdayModality ?? '—'}</dd>
        {i.sectorProfile && <><dt>Perfil sectorial</dt><dd>{i.sectorProfile.name} v{i.sectorProfile.version}: {Object.entries(i.sectorAttributes ?? {}).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join('/') : String(v)}`).join(' · ')}</dd></>}
        {i.allowedLaborRegimes.length > 0 && <><dt>Regímenes permitidos</dt><dd>{i.allowedLaborRegimes.map((r) => r.name).join(', ')}</dd></>}
        <dt>Capacidad</dt><dd>{c.staffingDefined ? `cupos ${c.occupiedSlots}/${c.authorizedSlots} · horas ${c.occupiedHours}/${c.authorizedHours ?? '—'} · disponibles ${c.availableSlots} cupo(s)${c.availableHours !== null ? ` / ${c.availableHours} h` : ''} · ausentes ${c.absentHours} h · cubiertas por reemplazos ${c.coverageHours} h` : 'dotación no definida'}</dd>
      </dl>
      {ctx.warnings.length > 0 && <ul>{ctx.warnings.map((w) => <li key={w}><small>⚠ {w}</small></li>)}</ul>}
      <small>Los datos heredados provienen de la posición; las condiciones individuales (sueldo, jornada, plazo) se pactan en el contrato. Cambios posteriores de la posición no alteran este contrato.</small>
    </div>
  );
}

const emptyForm = {
  employeeId: '',
  positionId: '',
  legalEntityId: '',
  laborRegimeId: '',
  contractTypeId: '',
  staffCategoryId: '',
  contractNumber: '',
  sequenceNumber: '1',
  startDate: '',
  endDate: '',
  baseSalary: '',
  weeklyHours: '',
  isActive: 'true',
  costCenterId: '',
  matrixId: '',
  eventReasonId: '',
  gratificationMode: '',
  workdayExemption: '',
  coverageType: 'TITULAR',
  replacesContractId: '',
  coveredWeeklyHours: '',
  coverageReason: '',
};

function contractToForm(c: Contract): typeof emptyForm {
  return {
    employeeId: c.employeeId,
    positionId: c.positionId,
    legalEntityId: c.legalEntityId,
    laborRegimeId: c.laborRegimeId,
    contractTypeId: c.contractTypeId,
    staffCategoryId: c.staffCategoryId,
    contractNumber: c.contractNumber,
    sequenceNumber: String(c.sequenceNumber),
    startDate: c.startDate.slice(0, 10),
    endDate: c.endDate ? c.endDate.slice(0, 10) : '',
    baseSalary: c.baseSalary,
    weeklyHours: String(c.weeklyHours),
    isActive: String(c.isActive),
    costCenterId: c.costCenterId ?? '',
    matrixId: c.matrixId ?? '',
    eventReasonId: c.eventReasonId ?? '',
    gratificationMode: c.gratificationMode ?? '',
    workdayExemption: c.workdayExemption ?? '',
    coverageType: c.coverageType ?? 'TITULAR',
    replacesContractId: c.replacesContractId ?? '',
    coveredWeeklyHours: c.coveredWeeklyHours ? String(Number(c.coveredWeeklyHours)) : '',
    coverageReason: c.coverageReason ?? '',
  };
}

function employeeName(c: Contract): string {
  return `${c.employee?.firstName ?? ''} ${c.employee?.lastName ?? ''}`.trim();
}

function positionLabel(p: Position): string {
  return `${p.title}${p.department?.name ? ` — ${p.department.name}` : ''}`;
}

export function ContractsPage() {
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [legalEntities, setLegalEntities] = useState<LegalEntity[]>([]);
  const [laborRegimes, setLaborRegimes] = useState<LaborRegime[]>([]);
  const [contractTypes, setContractTypes] = useState<ContractType[]>([]);
  const [staffCategories, setStaffCategories] = useState<StaffCategory[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [matrices, setMatrices] = useState<ContractMatrix[]>([]);
  const [reasons, setReasons] = useState<EventReason[]>([]);
  // FICHA-ACC: desde el acceso Contratos de la ficha se llega con ?employeeId= (solo preselecciona el filtro;
  // la API aplica los mismos permisos).
  const [searchParams] = useSearchParams();
  const [employeeFilter, setEmployeeFilter] = useState(() => {
    const v = searchParams.get('employeeId') ?? '';
    return /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : '';
  });
  const [documentContract, setDocumentContract] = useState<Contract | null>(null);
  const [annexContract, setAnnexContract] = useState<Contract | null>(null);
  const { canManage } = usePeoplePermissions();
  const [form, setForm] = useState(emptyForm);
  const [hiring, setHiring] = useState<HiringContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Regreso desde Honorarios (?asistente=1): reabre el asistente con el empleador y el prestador seleccionados.
  const returnTo = (() => {
    const ok = (v: string | null) => (v && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : '');
    return searchParams.get('asistente') === '1'
      ? { legalEntityId: ok(searchParams.get('legalEntityId')), employeeId: ok(searchParams.get('employeeId')), kind: searchParams.get('vinculacion') === 'HONORARIOS' ? ('HONORARIOS' as const) : undefined }
      : null;
  })();
  const [mode, setMode] = useState<Mode>(returnTo ? 'classify' : 'closed');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // MREG-01: perfiles de contratación por régimen; en un alta, empleador y régimen vienen de la clasificación.
  // null: la API en ejecución no tiene la configuración multirrégimen (versión anterior): comportamiento vigente.
  const [regimeProfiles, setRegimeProfiles] = useState<RegimeProfile[] | null>(null);
  const [classified, setClassified] = useState(false);
  // MREG: registros incompletos de contratación (borradores) y el que se retoma en el asistente.
  const [drafts, setDrafts] = useState<HiringDraftRow[] | null>(null);
  const [resumeDraft, setResumeDraft] = useState<DraftSeed | null>(null);
  const loadDrafts = () => api.get<HiringDraftRow[]>('/contract-regimes/drafts').then(setDrafts).catch(() => setDrafts(null));

  // Historial contractual: todos los contratos (del colaborador filtrado o de todos).
  async function loadContracts(employeeId = employeeFilter) {
    const list = await api.get<Contract[]>(`/contracts${employeeId ? `?employeeId=${employeeId}` : ''}`);
    setContracts(list);
    return list;
  }

  async function load() {
    const [, e, p, le, lr, ct, sc] = await Promise.all([
      loadContracts(),
      api.get<Employee[]>('/employees'),
      api.get<Position[]>('/positions'),
      api.get<LegalEntity[]>('/legal-entities'),
      api.get<LaborRegime[]>('/labor-regimes'),
      api.get<ContractType[]>('/contract-types'),
      api.get<StaffCategory[]>('/staff-categories'),
    ]);
    setEmployees(e);
    setPositions(p);
    setLegalEntities(le);
    setLaborRegimes(lr);
    setContractTypes(ct);
    setStaffCategories(sc);
    // Catálogos del acuerdo contractual (no bloquean el historial si fallan).
    Promise.all([
      api.get<CostCenter[]>('/cost-centers').then(setCostCenters),
      api.get<ContractMatrix[]>('/contract-matrices?documentType=CONTRATO&status=ACTIVE').then(setMatrices),
      api.get<EventReason[]>('/event-reasons').then((r) => setReasons(r.filter((x) => x.isActive))),
      api.get<RegimeProfile[]>('/contract-regimes').then(setRegimeProfiles).catch((err) => { if (!isRouteMissing(err)) throw err; }),
      loadDrafts(),
    ]).catch(() => setError('No se pudieron cargar centros de costo, matrices o motivos'));
  }

  useEffect(() => {
    load().catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function changeEmployeeFilter(employeeId: string) {
    setEmployeeFilter(employeeId);
    loadContracts(employeeId).catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar el historial'));
  }

  // Refresca el contrato abierto en un modal tras emitir documentos.
  async function refreshDocumentContract() {
    const list = await loadContracts();
    setDocumentContract((current) => (current ? (list.find((c) => c.id === current.id) ?? current) : null));
  }

  const contractTypeOptions = contractTypes.filter((ct) => ct.laborRegimeId === form.laborRegimeId);
  // Estamentos del régimen elegido: los activos, más el ya asignado al contrato que se edita.
  const staffCategoryOptions = staffCategories.filter(
    (sc) => sc.laborRegimeId === form.laborRegimeId && (sc.isActive || sc.id === form.staffCategoryId),
  );
  const readOnly = mode === 'view';
  const selectedLaborRegime = laborRegimes.find((lr) => lr.id === form.laborRegimeId);
  const isApsRegime = selectedLaborRegime?.code === 'LEY_19378';
  const isTeacherRegime = selectedLaborRegime?.code === 'LEY_19070';
  const isCtRegime = selectedLaborRegime?.code === 'CODIGO_TRABAJO';
  const isFeeRegime = selectedLaborRegime?.engineRegime === 'HONORARIOS';
  // GPR-C01: jornada máxima por régimen (Ley 21.561 para el Código del Trabajo; 44 h en los estatutos).
  const hoursHint = isCtRegime ? `Máximo ${ctMaxWeeklyHours(form.startDate || new Date().toISOString().slice(0, 10))} h (Ley 21.561), salvo exclusión del art. 22` : isTeacherRegime ? 'Hasta 44 h cronológicas por empleador (Estatuto Docente)' : isApsRegime ? 'Jornada ordinaria 44 h; parcial C–F ≥ 22 h (Ley 19.378, art. 15)' : isFeeRegime ? 'Honorarios: horas del servicio convenido (no es jornada laboral)' : '';
  const editingContract = contracts.find((c) => c.id === editingId);
  // MREG-01: un contrato solo se asigna a regímenes con formalización habilitada (más el que ya tiene, para consultarlo).
  const formalizableRegimes = regimeProfiles === null ? laborRegimes : laborRegimes.filter((lr) => lr.id === form.laborRegimeId || regimeProfiles.some((p) => p.laborRegime.id === lr.id && p.formalizationEnabled));
  // La matriz de origen se elige al crear (o se asigna por primera vez a un contrato anterior a la regla).
  const matrixLocked = mode !== 'create' && !!editingContract?.matrixId;
  const matrixOptions = matrices.filter(
    (m) =>
      (!m.contractTypeId || m.contractTypeId === form.contractTypeId) &&
      (!m.legalRegimeId || m.legalRegimeId === form.laborRegimeId),
  );
  const activeCostCenters = costCenters.filter((cc) => cc.status === 'ACTIVE' || cc.id === form.costCenterId);

  // Al cambiar el régimen se limpian tipo y estamento; si el régimen tiene un solo
  // estamento activo se propone ese (el operador puede cambiarlo).
  function changeLaborRegime(laborRegimeId: string) {
    const active = staffCategories.filter((sc) => sc.laborRegimeId === laborRegimeId && sc.isActive);
    setForm((f) => ({ ...f, laborRegimeId, contractTypeId: '', staffCategoryId: active.length === 1 ? active[0].id : '' }));
  }

  function startCreate() {
    setEditingId(null);
    setClassified(false);
    setResumeDraft(null);
    setForm({ ...emptyForm, employeeId: employeeFilter });
    setMode('classify');
  }

  // MREG-01: tras la clasificación (solo regímenes con formalización habilitada) continúa el formulario vigente.
  function continueClassified(c: { legalEntityId: string; laborRegimeId: string; employeeId: string; contractTypeId?: string | null }) {
    const active = staffCategories.filter((sc) => sc.laborRegimeId === c.laborRegimeId && sc.isActive);
    setForm({ ...emptyForm, legalEntityId: c.legalEntityId, laborRegimeId: c.laborRegimeId, employeeId: c.employeeId, contractTypeId: c.contractTypeId ?? '', staffCategoryId: active.length === 1 ? active[0].id : '' });
    setClassified(true);
    setMode('create');
  }

  // Sugiere el centro de costo de la posición; el operador lo confirma o cambia.
  // POS-03: al seleccionar la posición se recuperan sus datos estructurales, su capacidad y la jornada disponible.
  async function changePosition(positionId: string) {
    const position = positions.find((p) => p.id === positionId);
    setForm((f) => ({ ...f, positionId, costCenterId: f.costCenterId || position?.costCenterId || '' }));
    setHiring(null);
    if (!positionId) return;
    try {
      const ctx = await api.get<HiringContext>(`/positions/${positionId}/hiring-context?on=${form.startDate || new Date().toISOString().slice(0, 10)}${form.laborRegimeId ? `&laborRegimeId=${form.laborRegimeId}` : ''}`);
      setHiring(ctx);
      setForm((f) => ({ ...f, costCenterId: f.costCenterId || ctx.suggested.costCenterId || '', weeklyHours: f.weeklyHours || (ctx.suggested.weeklyHours ? String(ctx.suggested.weeklyHours) : '') }));
    } catch { setHiring(null); }
  }

  function startEdit(c: Contract) {
    setEditingId(c.id);
    setForm(contractToForm(c));
    setMode('edit');
  }

  function startView(c: Contract) {
    setEditingId(c.id);
    setForm(contractToForm(c));
    setMode('view');
  }

  function closeForm() {
    setClassified(false);
    setMode('closed');
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const payload = {
      employeeId: form.employeeId,
      positionId: form.positionId,
      legalEntityId: form.legalEntityId,
      laborRegimeId: form.laborRegimeId,
      contractTypeId: form.contractTypeId,
      staffCategoryId: form.staffCategoryId,
      contractNumber: form.contractNumber,
      sequenceNumber: Number(form.sequenceNumber) || 1,
      startDate: form.startDate,
      endDate: form.endDate || undefined,
      // APS-01: en la Ley 19.378 el sueldo base no se digita (se registra 0 y lo actualiza la determinación controlada).
      ...(isApsRegime ? (mode === 'edit' ? {} : { baseSalary: 0 }) : { baseSalary: Number(form.baseSalary) }),
      weeklyHours: Number(form.weeklyHours) || undefined,
      isActive: form.isActive === 'true',
      costCenterId: form.costCenterId,
      matrixId: matrixLocked ? undefined : form.matrixId || undefined,
      eventReasonId: form.eventReasonId || undefined,
      gratificationMode: form.gratificationMode || null,
      workdayExemption: form.workdayExemption || null,
      coverageType: form.coverageType as 'TITULAR' | 'REEMPLAZO',
      replacesContractId: form.coverageType === 'REEMPLAZO' ? form.replacesContractId || null : null,
      coveredWeeklyHours: form.coverageType === 'REEMPLAZO' && form.coveredWeeklyHours ? Number(form.coveredWeeklyHours) : null,
      coverageReason: form.coverageReason || null,
    };
    try {
      let created: Contract | null = null;
      if (mode === 'edit' && editingId) {
        await api.patch(`/contracts/${editingId}`, payload);
      } else {
        created = await api.post<Contract>('/contracts', payload);
        const w = (created as Contract & { positionWarnings?: string[] }).positionWarnings;
        if (w?.length) window.alert(`Contrato registrado con advertencias de la posición:\n- ${w.join('\n- ')}`);
      }
      closeForm();
      await load();
      // Contrato nuevo: continúa con la generación personalizada del documento desde su matriz.
      if (created) setDocumentContract(created);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el contrato');
    }
  }

  async function handleDelete(c: Contract) {
    const label = `${c.employee?.firstName ?? ''} ${c.employee?.lastName ?? ''} (${c.contractNumber})`;
    if (!window.confirm(`¿Eliminar el contrato de ${label}? Esta acción no se puede deshacer.`)) return;
    setError(null);
    setDeletingId(c.id);
    try {
      await api.delete(`/contracts/${c.id}`);
      await load();
    } catch (err) {
      // Un 409 significa que el contrato tiene registros asociados y el
      // backend impide borrar para no romper la integridad referencial.
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar el contrato');
    } finally {
      setDeletingId(null);
    }
  }

  async function handlePdf() {
    downloadListPdf(
      'Contratos',
      [
        { header: 'Empleado', accessor: (r) => { const c = r as Contract; return `${c.employee?.firstName ?? ''} ${c.employee?.lastName ?? ''}`; } },
        { header: 'Posición', accessor: (r) => (r as Contract).position?.title ?? '-' },
        { header: 'N° contrato', accessor: (r) => (r as Contract).contractNumber },
        { header: 'Régimen jurídico', accessor: (r) => (r as Contract).laborRegime?.name ?? '-' },
        { header: 'Tipo', accessor: (r) => (r as Contract).contractType?.name ?? '-' },
        { header: 'Estamento', accessor: (r) => (r as Contract).staffCategory?.name ?? '-' },
        { header: 'Centro de costo', accessor: (r) => (r as Contract).costCenter?.code ?? '-' },
        { header: 'Entidad empleadora', accessor: (r) => (r as Contract).legalEntity?.name ?? '-' },
        { header: 'Inicio', accessor: (r) => new Date((r as Contract).startDate).toLocaleDateString('es-CL') },
        { header: 'Término', accessor: (r) => { const d = (r as Contract).endDate; return d ? new Date(d).toLocaleDateString('es-CL') : '-'; } },
        { header: 'Sueldo base', accessor: (r) => `$${Number((r as Contract).baseSalary).toLocaleString('es-CL')}` },
        { header: 'Estado', accessor: (r) => { const c = r as Contract; return AGREEMENT_VALIDITY[c.validity ?? '']?.label ?? (c.isActive ? 'Activo' : 'Inactivo'); } },
      ],
      contracts,
      { company: await activeCompanyName() },
    );
  }

  return (
    <div>
      <div className="page-header">
        <h1>Contratos</h1>
        <div className="row-actions">
          <button onClick={() => void handlePdf()}>Generar PDF</button>
          <Link className="button secondary" to={`/vinculaciones${employeeFilter ? `?employeeId=${employeeFilter}` : ''}`}>Vinculaciones</Link>
          {canManage && <button onClick={mode === 'closed' ? startCreate : closeForm}>{mode === 'closed' ? 'Nueva contratación' : 'Cancelar'}</button>}
        </div>
      </div>
      {error && <p className="error">{error}</p>}

      <div className="contract-filter">
        <label>
          Historial contractual de
          <PersonField value={employeeFilter} onChange={(e) => changeEmployeeFilter(e.target.value)} emptyLabel="Todos los colaboradores" />
        </label>
      </div>

      {mode === 'classify' && <HiringClassification key={resumeDraft?.id ?? 'nuevo'} initialEmployeeId={returnTo?.employeeId || employeeFilter} initialLegalEntityId={returnTo?.legalEntityId} initialKind={returnTo?.kind} draft={resumeDraft} onCancel={closeForm} onContinue={continueClassified} onUnavailable={() => setMode('create')} onSaved={loadDrafts} />}

      {mode === 'closed' && drafts && drafts.length > 0 && (
        <div className="card" data-testid="hiring-drafts">
          <h3 className="section-title">Registros incompletos de contratación</h3>
          <p className="hint">Contrataciones en preparación o con datos pendientes. No son contratos: no se integran a Nómina ni generan documentos.</p>
          <table className="table">
            <thead><tr><th>Colaborador</th><th>Empleador</th><th>Régimen</th><th>Modalidad</th><th>Estado</th><th>Actualizado</th><th /></tr></thead>
            <tbody>{drafts.map((d) => (
              <tr key={d.id}>
                <td>{d.employee.firstName} {d.employee.lastName} <small>({d.employee.documentNumber})</small></td>
                <td>{d.legalEntity.name}</td><td>{d.laborRegime.name}</td><td>{d.contractType?.name ?? '—'}</td>
                <td>{d.review?.recordStatus === 'REGISTRO_COMPLETO' ? 'Registro completo (régimen en preparación)' : 'Registro incompleto'}</td>
                <td>{new Date(d.updatedAt).toLocaleString('es-CL')}</td>
                <td className="row-actions">
                  {canManage && <button type="button" onClick={() => { setResumeDraft({ id: d.id, legalEntityId: d.legalEntityId, laborRegimeId: d.laborRegimeId, employeeId: d.employeeId, contractTypeId: d.contractTypeId, data: d.data }); setMode('classify'); }}>Continuar</button>}
                  {canManage && <button type="button" onClick={async () => {
                    const reason = window.prompt('Motivo del descarte del registro');
                    if (!reason?.trim()) return;
                    try { await api.delete(`/contract-regimes/drafts/${d.id}`, { reason }); await loadDrafts(); } catch (err) { setError(err instanceof ApiError ? err.message : 'No se pudo descartar'); }
                  }}>Descartar</button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}

      {mode !== 'closed' && mode !== 'classify' && (
        <form className="card form-grid" onSubmit={handleSubmit}>
          <h3 className="person-section-title">
            {mode === 'create' ? 'Nuevo contrato' : mode === 'edit' ? 'Modificar contrato' : 'Datos del contrato'}
          </h3>
          {mode === 'create' && classified && (
            <p className="hint" style={{ gridColumn: '1 / -1' }} data-testid="classification-summary">
              Clasificación: {legalEntities.find((le) => le.id === form.legalEntityId)?.name ?? '—'} · {selectedLaborRegime?.name ?? '—'}.{' '}
              <button type="button" onClick={() => setMode('classify')}>Cambiar clasificación</button>
            </p>
          )}
          <label>
            Empleado
            <select
              value={form.employeeId}
              disabled={readOnly || (mode === 'create' && classified)}
              onChange={(e) => setForm({ ...form, employeeId: e.target.value })}
              required
            >
              <option value="">Seleccionar...</option>
              {employees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.firstName} {emp.lastName} ({emp.documentNumber})
                </option>
              ))}
            </select>
          </label>
          <label>
            Posición
            <select
              value={form.positionId}
              disabled={readOnly}
              onChange={(e) => changePosition(e.target.value)}
              required
            >
              <option value="">Seleccionar...</option>
              {vigentes(positions, form.positionId).map((p) => (
                <option key={p.id} value={p.id}>
                  {positionLabel(p)}
                </option>
              ))}
            </select>
          </label>
          {hiring && <PositionHiringPanel ctx={hiring} salary={Number(form.baseSalary) || null} />}
          <label>
            Cobertura
            <select value={form.coverageType} disabled={readOnly} onChange={(e) => setForm({ ...form, coverageType: e.target.value })}>
              <option value="TITULAR">Titular (ocupa la dotación)</option>
              <option value="REEMPLAZO">Reemplazo (cubre horas de otro contrato)</option>
            </select>
          </label>
          {form.coverageType === 'REEMPLAZO' && <>
            <label>
              Contrato cubierto (titular o reemplazante)
              <select value={form.replacesContractId} disabled={readOnly} onChange={(e) => setForm({ ...form, replacesContractId: e.target.value })} required>
                <option value="">Seleccionar...</option>
                {(hiring?.capacity.contracts ?? []).filter((c) => c.id !== editingId).map((c) => (
                  <option key={c.id} value={c.id}>{c.coverageType === 'REEMPLAZO' ? 'Reemplazo' : 'Titular'} · {c.employeeName ?? c.employeeId.slice(-6)} · {c.weeklyHours} h{c.absence ? ` · ${c.absence}` : ''}</option>
                ))}
              </select>
            </label>
            <label>Horas cubiertas<input type="number" min={0.5} step={0.5} value={form.coveredWeeklyHours} disabled={readOnly} onChange={(e) => setForm({ ...form, coveredWeeklyHours: e.target.value })} required /></label>
            <label>Motivo de la cobertura<input value={form.coverageReason} maxLength={300} disabled={readOnly} onChange={(e) => setForm({ ...form, coverageReason: e.target.value })} /></label>
          </>}
          <label>
            Centro de costo
            <select
              value={form.costCenterId}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, costCenterId: e.target.value })}
              required
            >
              <option value="">Seleccionar...</option>
              {activeCostCenters.map((cc) => (
                <option key={cc.id} value={cc.id}>
                  {cc.code} — {cc.name}
                </option>
              ))}
            </select>
            {mode === 'edit' && !editingContract?.costCenterId && (
              <span className="legacy-debt">Contrato anterior a la regla: asigne su Centro de Costo para poder guardarlo.</span>
            )}
          </label>
          <label>
            Entidad empleadora
            <select
              value={form.legalEntityId}
              disabled={readOnly || (mode === 'create' && classified)}
              onChange={(e) => setForm({ ...form, legalEntityId: e.target.value })}
              required
            >
              <option value="">Seleccionar...</option>
              {legalEntities.map((le) => (
                <option key={le.id} value={le.id}>
                  {le.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Número de contrato
            <input
              value={form.contractNumber}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, contractNumber: e.target.value })}
              maxLength={30}
              required
            />
          </label>
          <label>
            Régimen jurídico
            <select
              value={form.laborRegimeId}
              disabled={readOnly || (mode === 'create' && classified)}
              onChange={(e) => changeLaborRegime(e.target.value)}
              required
            >
              <option value="">Seleccionar...</option>
              {formalizableRegimes.map((lr) => (
                <option key={lr.id} value={lr.id}>
                  {lr.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Tipo de contrato
            <select
              value={form.contractTypeId}
              disabled={readOnly || !form.laborRegimeId}
              onChange={(e) => setForm({ ...form, contractTypeId: e.target.value })}
              required
            >
              <option value="">Seleccionar...</option>
              {contractTypeOptions.map((ct) => (
                <option key={ct.id} value={ct.id}>
                  {ct.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Estamento
            <select
              value={form.staffCategoryId}
              disabled={readOnly || !form.laborRegimeId}
              onChange={(e) => setForm({ ...form, staffCategoryId: e.target.value })}
              required
            >
              <option value="">{staffCategoryOptions.length ? 'Seleccionar...' : '-- El régimen no tiene estamentos activos --'}</option>
              {staffCategoryOptions.map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Matriz contractual
            {matrixLocked || readOnly ? (
              <input value={editingContract?.matrix ? `${editingContract.matrix.code} — ${editingContract.matrix.name}` : 'Sin matriz (contrato anterior a la regla)'} disabled />
            ) : (
              <select
                value={form.matrixId}
                disabled={!form.contractTypeId}
                onChange={(e) => setForm({ ...form, matrixId: e.target.value })}
                required={mode === 'create'}
              >
                <option value="">{matrixOptions.length ? 'Seleccionar...' : '-- No hay matrices CONTRATO activas para este tipo --'}</option>
                {matrixOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.code} — {m.name}
                  </option>
                ))}
              </select>
            )}
          </label>
          <label>
            Motivo del evento
            <ReasonSelect
              reasons={reasons}
              value={form.eventReasonId}
              disabled={readOnly}
              onChange={(v) => setForm({ ...form, eventReasonId: v })}
            />
          </label>
          <label>
            Fecha de inicio
            <input
              type="date"
              value={form.startDate}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, startDate: e.target.value })}
              required
            />
          </label>
          <label>
            Fecha de término
            <input
              type="date"
              value={form.endDate}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, endDate: e.target.value })}
            />
          </label>
          {isApsRegime ? (
            <label>
              Sueldo Base APS
              <input value="Determinado por la carrera funcionaria (no se digita)" disabled readOnly />
              <span className="hint">Ley 19.378: categoría y nivel aprobados → escala aprobada → jornada. Ver la Ficha APS del contrato.</span>
            </label>
          ) : (
            <label>
              Sueldo base (CLP)
              <input
                type="number"
                min={0}
                value={form.baseSalary}
                disabled={readOnly}
                onChange={(e) => setForm({ ...form, baseSalary: e.target.value })}
                required
              />
            </label>
          )}
          <label>
            Horas semanales
            <input
              type="number"
              min={0}
              value={form.weeklyHours}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, weeklyHours: e.target.value })}
            />
            {hoursHint && <span className="hint">{hoursHint}</span>}
          </label>
          {isCtRegime && (
            <label>
              Limitación de jornada
              <select value={form.workdayExemption} disabled={readOnly} onChange={(e) => setForm({ ...form, workdayExemption: e.target.value })}>
                <option value="">Sujeto a jornada ordinaria</option>
                <option value="ART_22_INC_2">Excluido (art. 22 inc. 2°)</option>
              </select>
            </label>
          )}
          <label>
            Modalidad de gratificación
            <select value={form.gratificationMode} disabled={readOnly} onChange={(e) => setForm({ ...form, gratificationMode: e.target.value })}>
              <option value="">No configurada (no se calcula)</option>
              <option value="ART_50">Art. 50 — 25 % mensual con tope 4,75 IMM</option>
              <option value="ART_47">Art. 47 — 30 % de la utilidad (anual)</option>
            </select>
          </label>
          <label>
            Secuencia
            <input
              type="number"
              min={1}
              value={form.sequenceNumber}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, sequenceNumber: e.target.value })}
            />
          </label>
          <label>
            Estado
            <select value={form.isActive} disabled={readOnly} onChange={(e) => setForm({ ...form, isActive: e.target.value })}>
              <option value="true">Activo</option>
              <option value="false">Inactivo</option>
            </select>
          </label>
          <div className="form-actions row-actions">
            {!readOnly && <button type="submit">{mode === 'edit' ? 'Guardar cambios' : 'Guardar'}</button>}
            <button type="button" onClick={closeForm}>
              {readOnly ? 'Cerrar' : 'Cancelar'}
            </button>
          </div>
        </form>
      )}

      {mode !== 'closed' && mode !== 'create' && editingId && isApsRegime && <ApsContractProfilePanel contractId={editingId} />}
      {mode !== 'closed' && mode !== 'create' && editingId && isTeacherRegime && <TeacherContractProfilePanel contractId={editingId} weeklyHours={Number(form.weeklyHours) || 0} />}

      <h3 className="section-title">Historial contractual</h3>
      <table className="table">
        <thead>
          <tr>
            <th>Contrato</th>
            {!employeeFilter && <th>Colaborador</th>}
            <th>Posición</th>
            <th>Centro de costo</th>
            <th>Período de vigencia</th>
            <th>Estado</th>
            <th>Motivo</th>
            <th>Documento</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {contracts.map((c) => {
            const v = AGREEMENT_VALIDITY[c.validity ?? ''] ?? { label: c.isActive ? 'Activo' : 'Inactivo', badge: c.isActive ? 'active' : 'inactive' };
            const doc = c.generatedDocuments?.find((d) => d.status === 'GENERATED');
            return (
              <tr key={c.id}>
                <td>
                  <strong>N° {c.contractNumber}</strong>
                  <div className="hint">
                    {c.contractType?.name ?? '-'} · {c.laborRegime?.name ?? '-'} · {c.staffCategory?.name ?? '-'}
                  </div>
                </td>
                {!employeeFilter && <td>{employeeName(c)}</td>}
                <td>{c.position?.title}</td>
                <td>
                  {c.costCenter ? (
                    `${c.costCenter.code} — ${c.costCenter.name}`
                  ) : (
                    <span className="legacy-debt">Sin centro de costo (histórico)</span>
                  )}
                </td>
                <td className="period-cell">
                  {periodLabel(c.startDate, c.endDate)}
                  <div className="hint">
                    Desde {fmtDay(c.startDate)} · Hasta {c.endDate ? fmtDay(c.endDate) : 'sin término'}
                  </div>
                </td>
                <td>
                  <span className={`badge ${v.badge}`}>{v.label}</span>
                </td>
                <td>{c.eventReason ? `${c.eventReason.eventType?.name ?? ''} · ${c.eventReason.name}` : <span className="hint">Sin motivo registrado</span>}</td>
                <td>{doc ? doc.documentNumber : <span className="hint">Sin emitir</span>}</td>
                <td className="row-actions contract-actions">
                  <button onClick={() => startView(c)}>Ver</button>
                  {canManage && <button onClick={() => startEdit(c)}>Editar</button>}
                  <button className="btn-with-icon" title="Documento: vista previa, emisión, ver / imprimir / PDF" onClick={() => setDocumentContract(c)}>
                    <Icon name="file" size={16} /> Documento
                  </button>
                  <button className="btn-with-icon" title="Anexos de contrato" onClick={() => setAnnexContract(c)}>
                    <Icon name="paperclip" size={16} /> Anexos{c._count?.annexes ? ` (${c._count.annexes})` : ''}
                  </button>
                  {canManage && (
                    <button className="danger-btn" disabled={deletingId === c.id} onClick={() => handleDelete(c)}>
                      {deletingId === c.id ? 'Eliminando...' : 'Eliminar'}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
          {contracts.length === 0 && (
            <tr>
              <td colSpan={employeeFilter ? 8 : 9} className="empty">
                Sin contratos registrados.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {documentContract && (
        <Modal
          title={`Documento del contrato N° ${documentContract.contractNumber}`}
          subtitle={employeeName(documentContract)}
          icon="file"
          onClose={() => setDocumentContract(null)}
        >
          <ContractDocumentPanel contract={documentContract} canManage={canManage} onChange={refreshDocumentContract} />
        </Modal>
      )}

      {annexContract && (
        <Modal
          title={`Anexos de contrato N° ${annexContract.contractNumber}`}
          subtitle={employeeName(annexContract)}
          icon="paperclip"
          onClose={() => {
            setAnnexContract(null);
            loadContracts().catch(() => {});
          }}
        >
          <ContractAnnexesMaintainer contract={annexContract} canManage={canManage} />
        </Modal>
      )}
    </div>
  );
}
