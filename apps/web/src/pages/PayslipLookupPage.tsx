import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError, apiFile } from '../api/client';
import type { Employee, PayrollPeriod, PayrollResult } from '../api/types';
import { CalculationAudit, type CalculationAuditData } from '../components/CalculationAudit';
import { PayslipDocument, type PayslipField } from '../components/PayslipDocument';
import { CalculationReconstruction, type ReconstructionData } from '../components/CalculationReconstruction';

const MONTHS = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

const RESULT_STATUS_LABEL: Record<PayrollResult['status'], string> = {
  CALCULATED: 'Calculada',
  SUPERSEDED: 'Reemplazada por corrección',
  FINAL: 'Final',
  CANCELLED: 'Anulada',
};

const PAYMENT_STATUS_LABEL: Record<string, string> = {
  SIN_INSTRUCCION: 'Sin instrucción de pago',
  AUTHORIZED: 'Pago autorizado',
  SENT: 'Pago enviado al banco',
  PAID: 'Pagado',
  REJECTED: 'Pago rechazado',
  DISCREPANCY: 'Pago con discrepancia',
};

interface ReceiptLine { code: string; name: string; quantity: string | null; rate: string | null; base: string | null; amount: string }
interface Receipt {
  id: string;
  kind: 'REGULAR' | 'CORRECTION';
  title: string;
  status: PayrollResult['status'];
  isCurrent: boolean;
  isBlocked: boolean;
  closed: boolean;
  period: { code: string | null; month: number; year: number; paymentDate: string | null };
  calculationDate: string;
  resultSequence: number;
  employer: { name: string; rut: string | null; address: string | null; logoUrl?: string } | null;
  employee: { rut: string | null; name: string };
  identification?: PayslipField[];
  netAmountInWords?: string;
  contract: { number: string; position: string | null; startDate: string; endDate: string | null };
  contracts: Array<{ contractId: string; number: string; baseSalary: string }>;
  sections: Record<'taxableEarnings' | 'nonTaxableEarnings' | 'legalDeductions' | 'otherDeductions' | 'employerContributions', ReceiptLine[]> & { earnings?: ReceiptLine[]; deductions?: ReceiptLine[] };
  subtotals: Record<'taxableEarnings' | 'nonTaxableEarnings' | 'legalDeductions' | 'otherDeductions' | 'employerContributions', string>;
  totals: Record<'totalEarnings' | 'totalPensionable' | 'totalTaxable' | 'totalLegalDeductions' | 'totalOtherDeductions' | 'totalDeductions' | 'netAmount' | 'totalEmployerCost', string>;
  correction: { parentResultId: string | null; previousNetAmount: string | null; differenceAmount: string | null } | null;
  payment: {
    status: string; consistent: boolean; issues: string[];
    instructions: Array<{ id: string; status: string; amount: string; confirmedAmount: string | null; bankCode: string; accountType: string; account: string | null }>;
  };
  consistency: { consistent: boolean; issues: string[] };
}
interface DetailRecord { id: string; itemCode?: string | null; itemName?: string; validFrom?: string; validTo?: string | null; value?: string | null; origin?: string; sourceTable?: string | null }
interface CalculationDetail {
  engineVersion: string | null;
  dataAsOf: string | null;
  isBlocked: boolean;
  calculationBlocks: Array<{ code?: string; message?: string }> | null;
  lines: Array<{
    sequence: number | null; conceptCode: string; conceptName: string; conceptType: string; employerCost: boolean; contractId: string | null;
    algorithmCode: string | null; algorithmVersion: number | null; dataItemCode: string | null; dataRecords: DetailRecord[];
    base: string | null; rate: string | null; quantity: string | null; formula: string | null; parameters: unknown; amount: string;
  }>;
}

function fmtMoney(v: string | number | null | undefined): string {
  return `$${Number(v ?? 0).toLocaleString('es-CL')}`;
}

function fmtDateTime(v?: string | null): string {
  return v ? new Date(v).toLocaleString('es-CL') : '-';
}

function fmtNum(v: string | null): string {
  return v == null ? '' : Number(v).toLocaleString('es-CL', { maximumFractionDigits: 4 });
}

function paramsText(p: unknown): string {
  if (!p || typeof p !== 'object') return '';
  return Object.entries(p as Record<string, unknown>)
    .map(([k, v]) => `${k}: ${typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)}`)
    .join(' · ');
}

/** Imprime solo el recibo (formato carta), sin reducirlo. */
/** LIQ-OFICIAL: abre el PDF oficial emitido al expediente (el mismo que descargan los portales). */
async function officialPdf(id: string) {
  try {
    const { blob } = await apiFile(`/payroll-results/${id}/official-pdf?inline=1`);
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    window.alert(err instanceof ApiError ? err.message : 'No se pudo obtener el documento oficial');
  }
}

function printPayslip() {
  document.body.classList.add('printing-payslip');
  const done = () => { document.body.classList.remove('printing-payslip'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
}

export function PayslipLookupPage() {
  const [searchParams] = useSearchParams();
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [periods, setPeriods] = useState<PayrollPeriod[]>([]);
  const [employeeId, setEmployeeId] = useState(searchParams.get('employeeId') ?? '');
  const [payrollPeriodId, setPayrollPeriodId] = useState(searchParams.get('payrollPeriodId') ?? '');

  const [versions, setVersions] = useState<PayrollResult[]>([]);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [detail, setDetail] = useState<CalculationDetail | null>(null);
  const [audit, setAudit] = useState<CalculationAuditData | null>(null);
  /** Vista técnica avanzada: la trazabilidad original (identificadores y parámetros) sin interpretar. */
  const [technical, setTechnical] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  const [reconstruction, setReconstruction] = useState<ReconstructionData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    Promise.all([api.get<Employee[]>('/employees'), api.get<PayrollPeriod[]>('/payroll-periods')])
      .then(([emp, per]) => {
        setEmployees(emp);
        setPeriods(per);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar catálogos'));
  }, []);

  async function openReceipt(id: string) {
    setError(null);
    setDetail(null);
    setAudit(null);
    setTechnical(false);
    setShowDetail(false);
    setReconstruction(null);
    try {
      setReceipt(await api.get<Receipt>(`/payroll-results/${id}/receipt`));
    } catch (err) {
      setReceipt(null);
      setError(err instanceof ApiError ? err.message : 'No se pudo abrir la liquidación');
    }
  }

  async function load() {
    if (!employeeId || !payrollPeriodId) return;
    setError(null);
    setReceipt(null);
    setLoading(true);
    try {
      // Todas las liquidaciones del período (regular y correcciones, vigentes e históricas).
      const all = await api.get<PayrollResult[]>(
        `/payroll-results?employeeId=${employeeId}&payrollPeriodId=${payrollPeriodId}&current=false`,
      );
      setVersions(all);
      if (all.length === 0) {
        setError('No hay una liquidación calculada para este colaborador en este período.');
        return;
      }
      const current = all.filter((r) => r.isCurrent);
      await openReceipt((current[current.length - 1] ?? all[all.length - 1]).id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cargar la liquidación');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId, payrollPeriodId]);

  async function toggleDetail() {
    if (!receipt) return;
    if (!showDetail && !audit) {
      try {
        const [a, d] = await Promise.all([
          api.get<CalculationAuditData>(`/payroll-results/${receipt.id}/audit`),
          api.get<CalculationDetail>(`/payroll-results/${receipt.id}/calculation-detail`),
        ]);
        setAudit(a);
        setDetail(d);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'No se pudo cargar el detalle del cálculo');
        return;
      }
    }
    setShowDetail(!showDetail);
  }

  const r = receipt;

  return (
    <div>
      <h1>Consulta de Liquidación</h1>
      <p className="hint">
        Recibo de liquidación del período. Las correcciones generan una liquidación propia; las
        liquidaciones cerradas se reproducen tal como se emitieron.
      </p>

      <div className="card form-grid no-print">
        <label>
          Colaborador
          <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="">Seleccionar...</option>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.firstName} {e.lastName}
              </option>
            ))}
          </select>
        </label>
        <label>
          Período
          <select value={payrollPeriodId} onChange={(e) => setPayrollPeriodId(e.target.value)}>
            <option value="">Seleccionar...</option>
            {periods.map((p) => (
              <option key={p.id} value={p.id}>
                {MONTHS[p.month - 1]} {p.year}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && <p className="error">{error}</p>}
      {loading && <p>Cargando...</p>}

      {versions.length > 0 && (
        <div className="card no-print">
          <h2 style={{ marginTop: 0 }}>Liquidaciones del período</h2>
          <table className="table">
            <thead>
              <tr>
                <th>Versión</th>
                <th>Tipo</th>
                <th>Fecha de cálculo</th>
                <th>Líquido</th>
                <th>Diferencia</th>
                <th>Estado</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {versions.map((h) => {
                const correction = h.process?.type === 'CORRECTION' || h.resultType === 'CORRECTION';
                return (
                  <tr key={h.id} style={{ background: h.id === r?.id ? '#eef2ff' : undefined }}>
                    <td>#{h.resultSequence}</td>
                    <td>{correction ? `Corrección${h.process?.correctionNumber ? ` N° ${h.process.correctionNumber}` : ''}` : 'Regular'}</td>
                    <td>{fmtDateTime(h.calculationDate)}</td>
                    <td>{fmtMoney(h.netAmount)}</td>
                    <td>{h.differenceAmount != null ? fmtMoney(h.differenceAmount) : '-'}</td>
                    <td>
                      <span className={`badge ${h.status.toLowerCase()}`}>{RESULT_STATUS_LABEL[h.status]}</span>
                      {!h.isCurrent && <span className="badge inactive">No vigente</span>}
                    </td>
                    <td>
                      <button onClick={() => openReceipt(h.id)}>Ver</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {r && (
        <>
          <div className="page-header no-print">
            <div className="row-actions">
              <span className={`badge ${r.status.toLowerCase()}`}>{RESULT_STATUS_LABEL[r.status]}</span>
              {r.closed && <span className="badge final">Proceso cerrado</span>}
              {r.isBlocked && <span className="badge cancelled">Bloqueada: faltan antecedentes o parámetros</span>}
              {!r.consistency.consistent && <span className="badge cancelled">Descuadre detectado</span>}
            </div>
            <div className="row-actions">
              <button onClick={toggleDetail}>{showDetail ? 'Ocultar detalle del cálculo' : 'Detalle del cálculo'}</button>
              <button onClick={async () => { if (reconstruction) { setReconstruction(null); return; } try { setReconstruction(await api.get<ReconstructionData>(`/calculation-procedures/reconstruction/${r.id}`)); } catch (err) { setError(err instanceof ApiError ? err.message : 'No se pudo reconstruir'); } }}>{reconstruction ? 'Ocultar definiciones aplicadas' : 'Definiciones aplicadas'}</button>
              <button onClick={printPayslip}>Imprimir / Guardar PDF</button>
              {r.status === 'FINAL' && <button onClick={() => void officialPdf(r.id)}>Documento oficial emitido (PDF)</button>}
            </div>
          </div>

          {!r.consistency.consistent && (
            <div className="card no-print">
              <p className="error">Inconsistencias: {r.consistency.issues.join(' · ')}</p>
            </div>
          )}

          <PayslipDocument data={r} />

          <div className="card no-print">
            <h3 style={{ marginTop: 0 }}>Pago y aportes del empleador</h3>
            <table className="table nested">
              <tbody>
                <tr><th>Estado del pago</th><td>{PAYMENT_STATUS_LABEL[r.payment.status] ?? r.payment.status}</td></tr>
                {r.payment.instructions.filter((i) => i.status !== 'REJECTED').map((i) => (
                  <tr key={i.id}><th>Depósito</th><td>{fmtMoney(i.confirmedAmount ?? i.amount)} — {i.accountType} {i.account}</td></tr>
                ))}
                <tr><th>Versión</th><td>#{r.resultSequence} · calculada el {fmtDateTime(r.calculationDate)}</td></tr>
                {r.sections.employerContributions.length > 0 && (
                  <tr><th>Aportes del empleador (no afectan el líquido)</th><td>{fmtMoney(r.subtotals.employerContributions)}</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {reconstruction && <div className="no-print"><CalculationReconstruction data={reconstruction} /></div>}

          {showDetail && audit && (
            <div className="card">
              <div className="page-header">
                <h2 style={{ marginTop: 0 }}>Detalle del cálculo</h2>
                <button type="button" onClick={() => setTechnical(!technical)}>{technical ? 'Volver a la auditoría' : 'Vista técnica avanzada'}</button>
              </div>
              {!technical && <CalculationAudit audit={audit} />}
            </div>
          )}
          {showDetail && technical && detail && (
            <div className="card">
              <h3 style={{ marginTop: 0 }}>Vista técnica avanzada (trazabilidad original)</h3>
              <p className="hint">
                Motor {detail.engineVersion ?? '-'} · antecedentes leídos al {fmtDateTime(detail.dataAsOf)}
              </p>
              {detail.isBlocked && detail.calculationBlocks && (
                <p className="error">Bloqueos: {detail.calculationBlocks.map((b) => b.message ?? b.code).join(' · ')}</p>
              )}
              <table className="table">
                <thead>
                  <tr>
                    <th>Concepto</th>
                    <th>Algoritmo</th>
                    <th>Clase de Datos / antecedente</th>
                    <th>Base</th>
                    <th>Tasa</th>
                    <th>Cantidad</th>
                    <th>Fórmula y parámetros</th>
                    <th>Monto</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.lines.map((l, i) => (
                    <tr key={i}>
                      <td>{l.conceptName}{l.employerCost ? ' (empleador)' : ''}</td>
                      <td>{l.algorithmCode ? `${l.algorithmCode}@${l.algorithmVersion}` : '-'}</td>
                      <td>
                        {l.dataItemCode ?? '-'}
                        {l.dataRecords.map((d) => (
                          <div key={d.id} className="hint">
                            {d.itemCode ?? ''} {d.value != null ? `= ${d.value}` : ''} {d.validFrom ? `[${d.validFrom} a ${d.validTo ?? 'vigente'}]` : ''} {d.sourceTable ? `(${d.sourceTable})` : ''}
                          </div>
                        ))}
                      </td>
                      <td>{l.base != null ? fmtMoney(l.base) : ''}</td>
                      <td>{fmtNum(l.rate)}</td>
                      <td>{fmtNum(l.quantity)}</td>
                      <td>
                        {l.formula ?? ''}
                        {l.parameters != null && <div className="hint">{paramsText(l.parameters)}</div>}
                      </td>
                      <td>{fmtMoney(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
