import { useLayoutEffect, useRef, useState } from 'react';

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
/** Área útil de una hoja carta (279,4 mm) con márgenes de 10 mm, en píxeles CSS. */
const PRINTABLE_HEIGHT_PX = ((279.4 - 20) * 96) / 25.4;

export interface PayslipLine { code: string; name: string; amount: string }
export interface PayslipField { key: string; label: string; value: string }
export interface PayslipData {
  kind: 'REGULAR' | 'CORRECTION';
  title: string;
  period: { month: number; year: number };
  employer: { name: string; rut: string | null; address: string | null; logoUrl?: string } | null;
  employee: { rut: string | null; name: string };
  identification?: PayslipField[];
  sections: { earnings?: PayslipLine[]; deductions?: PayslipLine[] };
  totals: { totalEarnings: string; totalDeductions: string; netAmount: string };
  netAmountInWords?: string;
  correction: { previousNetAmount: string | null; differenceAmount: string | null } | null;
  /** LM-5: licencias médicas del período (solo si la liquidación las incorpora). */
  medicalLeaves?: Array<{ leaveNumber: string | null; from: string | null; to: string | null; daysInPeriod: number | null; subsidizedDays: number | null; carenciaDays: number | null;
    adjustment: string; carenciaContribution: string; capComplement: string; referenceSubsidy: string }>;
}

const money = (v: string | null | undefined) => Number(v ?? 0).toLocaleString('es-CL');

/**
 * Recibo de liquidación de remuneraciones en formato carta vertical (una página). Todo el
 * contenido proviene del resultado persistido del cálculo: antecedentes de identificación
 * (lista abierta, distribución dinámica), haberes y descuentos en el orden de la
 * liquidación, totales, líquido en palabras, comunicaciones (reservado) y recepción conforme
 * del trabajador. Si el contenido no cabe en una página no se oculta ni se reduce: se informa.
 */
export function PayslipDocument({ data }: { data: PayslipData }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [logo, setLogo] = useState(true);
  const earnings = data.sections.earnings ?? [];
  const deductions = data.sections.deductions ?? [];
  const rows = Math.max(earnings.length, deductions.length, 3);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setOverflow(el.scrollHeight > PRINTABLE_HEIGHT_PX + 1);
    check();
    const obs = new ResizeObserver(check);
    obs.observe(el);
    return () => obs.disconnect();
  }, [data]);

  return (
    <>
      {overflow && (
        <p className="error no-print">
          El contenido de esta liquidación excede una página carta. No se ocultó ni se redujo información: al imprimir continuará en una
          segunda página. Revise la cantidad de conceptos o antecedentes.
        </p>
      )}
      <div className="payslip" data-overflow={overflow ? 'true' : 'false'}>
        <div className="payslip-content" ref={ref}>
          <header className="payslip-header">
            <div className="payslip-logo">
              {logo && data.employer?.logoUrl && <img src={data.employer.logoUrl} alt={data.employer.name} onError={() => setLogo(false)} />}
            </div>
            <div className="payslip-title">
              <h1>{data.kind === 'CORRECTION' ? data.title.toUpperCase() : 'LIQUIDACIÓN DE REMUNERACIONES'}</h1>
              <p>Correspondiente a: {MONTHS[data.period.month - 1]} {data.period.year}</p>
            </div>
            <div className="payslip-employer">
              {data.employer && (
                <>
                  <strong>{data.employer.name}</strong>
                  {data.employer.rut && <span>RUT {data.employer.rut}</span>}
                  {data.employer.address && <span>{data.employer.address}</span>}
                </>
              )}
            </div>
          </header>

          <h2 className="payslip-section">Identificación del colaborador:</h2>
          <div className="payslip-fields">
            {(data.identification ?? [{ key: 'collaborator', label: 'Colaborador', value: data.employee.name }, ...(data.employee.rut ? [{ key: 'rut', label: 'N° RUT', value: data.employee.rut }] : [])]).map((f) => (
              <div key={f.key} className="payslip-field">
                <span className="payslip-label">{f.label}</span>
                <span className="payslip-value">{f.value}</span>
              </div>
            ))}
          </div>

          <h2 className="payslip-section">Distribución de remuneraciones:</h2>
          <table className="payslip-lines">
            <colgroup><col /><col className="amount" /><col /><col className="amount" /></colgroup>
            <thead>
              <tr><th colSpan={2}>Haberes</th><th colSpan={2}>Descuentos</th></tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }, (_, i) => {
                const e = earnings[i], d = deductions[i];
                return (
                  <tr key={i}>
                    {/* Solo la descripción del concepto; el código queda en los datos (cálculo, traza y auditoría). */}
                    <td data-concept={e?.code}>{e?.name ?? ''}</td>
                    <td className="num">{e ? money(e.amount) : ''}</td>
                    <td data-concept={d?.code}>{d?.name ?? ''}</td>
                    <td className="num">{d ? money(d.amount) : ''}</td>
                  </tr>
                );
              })}
              <tr className="payslip-total">
                <th>Total de haberes</th><td className="num">{money(data.totals.totalEarnings)}</td>
                <th>Total de descuentos</th><td className="num">{money(data.totals.totalDeductions)}</td>
              </tr>
              <tr className="payslip-net">
                <td colSpan={2}></td>
                <th>Líquido a pagar</th><td className="num">{money(data.totals.netAmount)}</td>
              </tr>
            </tbody>
          </table>
          {data.correction && (
            <p className="payslip-note">
              Liquidación de corrección. Líquido anterior: ${money(data.correction.previousNetAmount)} · Diferencia: ${money(data.correction.differenceAmount)}
            </p>
          )}
          {data.netAmountInWords && <p className="payslip-words">En palabras son: {data.netAmountInWords}.</p>}

          {!!data.medicalLeaves?.length && (
            <>
              <h2 className="payslip-section">Licencias médicas:</h2>
              <table className="payslip-lines">
                <thead><tr><th>Licencia / período</th><th className="num">Días mes</th><th className="num">Subsidiados</th><th className="num">Carencia</th><th className="num">Ajuste remuneración</th><th className="num">Aporte carencia</th><th className="num">Complemento tope</th><th className="num">Subsidio referencial*</th></tr></thead>
                <tbody>{data.medicalLeaves.map((l, i) => (
                  <tr key={i}><td>{l.leaveNumber ?? '—'} ({l.from} a {l.to})</td><td className="num">{l.daysInPeriod ?? '—'}</td><td className="num">{l.subsidizedDays ?? '—'}</td><td className="num">{l.carenciaDays ?? '—'}</td>
                    <td className="num">{money(l.adjustment)}</td><td className="num">{money(l.carenciaContribution)}</td><td className="num">{money(l.capComplement)}</td><td className="num">{money(l.referenceSubsidy)}</td></tr>
                ))}</tbody>
              </table>
              <p className="payslip-note">* Subsidio referencial informativo: lo paga la entidad pagadora (COMPIN, CCAF, Isapre o mutualidad), no el empleador; no integra haberes ni líquido. El ajuste y los aportes del empleador ya están incluidos en los haberes.</p>
            </>
          )}

          <h2 className="payslip-section">Comunicaciones:</h2>
          {/* Reservado: la administración y envío de mensajes al colaborador es una mejora futura. */}
          <div className="payslip-messages" />

          <footer className="payslip-signature">
            <div className="payslip-signature-space" />
            <div className="payslip-signature-line" />
            <strong>Recibí conforme la presente liquidación de remuneraciones</strong>
            <strong>{data.employee.name}</strong>
            {data.employee.rut && <span>RUT {data.employee.rut}</span>}
            <strong>Firma del colaborador</strong>
          </footer>
          <p className="payslip-legal">
            Comprobante de remuneraciones (art. 54 del Código del Trabajo). La emisión de este documento no constituye aceptación ni firma del
            trabajador: la recepción conforme se acredita únicamente con su firma.
          </p>
        </div>
      </div>
    </>
  );
}
