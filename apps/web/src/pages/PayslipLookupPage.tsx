import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import type { Employee, PayrollPeriod, PayrollResult } from '../api/types';
import { CalculationAudit, type CalculationAuditData } from '../components/CalculationAudit';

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
  employer: { name: string; rut: string | null; address: string | null } | null;
  employee: { rut: string | null; name: string };
  contract: { number: string; position: string | null; startDate: string; endDate: string | null };
  contracts: Array<{ contractId: string; number: string; baseSalary: string }>;
  sections: Record<'taxableEarnings' | 'nonTaxableEarnings' | 'legalDeductions' | 'otherDeductions' | 'employerContributions', ReceiptLine[]>;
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

function Section({ title, lines, subtotal }: { title: string; lines: ReceiptLine[]; subtotal: string }) {
  if (lines.length === 0) return null;
  return (
    <>
      <h3>{title}</h3>
      <table className="table nested">
        <thead>
          <tr>
            <th>Concepto</th>
            <th>Cantidad</th>
            <th>Tasa / valor</th>
            <th>Monto</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={`${l.code}-${i}`}>
              <td>{l.name}</td>
              <td>{fmtNum(l.quantity)}</td>
              <td>{fmtNum(l.rate)}</td>
              <td>{fmtMoney(l.amount)}</td>
            </tr>
          ))}
          <tr>
            <th colSpan={3}>Subtotal</th>
            <td><strong>{fmtMoney(subtotal)}</strong></td>
          </tr>
        </tbody>
      </table>
    </>
  );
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
              <button onClick={() => window.print()}>Imprimir / Guardar PDF</button>
            </div>
          </div>

          {!r.consistency.consistent && (
            <div className="card no-print">
              <p className="error">Inconsistencias: {r.consistency.issues.join(' · ')}</p>
            </div>
          )}

          <div className="document-preview">
            <h2 style={{ marginTop: 0, textAlign: 'center' }}>{r.title.toUpperCase()}</h2>
            <table className="table nested">
              <tbody>
                <tr>
                  <th>Empleador</th>
                  <td>{r.employer?.name ?? '-'}</td>
                  <th>RUT empleador</th>
                  <td>{r.employer?.rut ?? '-'}</td>
                </tr>
                <tr>
                  <th>Colaborador</th>
                  <td>{r.employee.name}</td>
                  <th>RUT</th>
                  <td>{r.employee.rut ?? '-'}</td>
                </tr>
                <tr>
                  <th>Contrato</th>
                  <td>{r.contracts.length > 1 ? r.contracts.map((c) => c.number).join(', ') : r.contract.number}</td>
                  <th>Cargo</th>
                  <td>{r.contract.position ?? '-'}</td>
                </tr>
                <tr>
                  <th>Período</th>
                  <td>{MONTHS[r.period.month - 1]} {r.period.year}</td>
                  <th>Fecha de cálculo</th>
                  <td>{fmtDateTime(r.calculationDate)}</td>
                </tr>
                <tr>
                  <th>Tipo</th>
                  <td>{r.kind === 'CORRECTION' ? 'Liquidación de corrección' : 'Liquidación regular'}</td>
                  <th>Versión</th>
                  <td>#{r.resultSequence}</td>
                </tr>
              </tbody>
            </table>

            <Section title="Haberes imponibles" lines={r.sections.taxableEarnings} subtotal={r.subtotals.taxableEarnings} />
            <Section title="Haberes no imponibles" lines={r.sections.nonTaxableEarnings} subtotal={r.subtotals.nonTaxableEarnings} />
            <Section title="Descuentos legales y previsionales" lines={r.sections.legalDeductions} subtotal={r.subtotals.legalDeductions} />
            <Section title="Otros descuentos" lines={r.sections.otherDeductions} subtotal={r.subtotals.otherDeductions} />

            <h3>Totales</h3>
            <table className="table nested">
              <tbody>
                <tr><th>Total imponible</th><td>{fmtMoney(r.totals.totalPensionable)}</td></tr>
                <tr><th>Total tributable</th><td>{fmtMoney(r.totals.totalTaxable)}</td></tr>
                <tr><th>Total haberes</th><td>{fmtMoney(r.totals.totalEarnings)}</td></tr>
                <tr><th>Total descuentos</th><td>{fmtMoney(r.totals.totalDeductions)}</td></tr>
                <tr><th>Líquido a pagar</th><td><strong>{fmtMoney(r.totals.netAmount)}</strong></td></tr>
                {r.correction && (
                  <>
                    <tr><th>Líquido anterior</th><td>{fmtMoney(r.correction.previousNetAmount)}</td></tr>
                    <tr><th>Diferencia</th><td>{fmtMoney(r.correction.differenceAmount)}</td></tr>
                  </>
                )}
              </tbody>
            </table>

            <h3>Pago</h3>
            <table className="table nested">
              <tbody>
                <tr>
                  <th>Estado</th>
                  <td>{PAYMENT_STATUS_LABEL[r.payment.status] ?? r.payment.status}</td>
                </tr>
                {r.payment.instructions.filter((i) => i.status !== 'REJECTED').map((i) => (
                  <tr key={i.id}>
                    <th>Depósito</th>
                    <td>{fmtMoney(i.confirmedAmount ?? i.amount)} — {i.accountType} {i.account}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {r.sections.employerContributions.length > 0 && (
              <>
                <h3>Aportes del empleador (informativo, no afectan el líquido)</h3>
                <table className="table nested">
                  <tbody>
                    {r.sections.employerContributions.map((l, i) => (
                      <tr key={`${l.code}-${i}`}><td>{l.name}</td><td>{fmtMoney(l.amount)}</td></tr>
                    ))}
                    <tr><th>Total aportes del empleador</th><td>{fmtMoney(r.subtotals.employerContributions)}</td></tr>
                  </tbody>
                </table>
              </>
            )}
          </div>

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
