import { Prisma } from '../generated/prisma/client.js';

type Dec = Prisma.Decimal;
const D = Prisma.Decimal;

/** Muestra solo los 4 últimos dígitos de una cuenta (el recibo no expone antecedentes bancarios completos). */
export const maskAccount = (n: string | null | undefined) => (n ? `•••• ${n.replace(/\s/g, '').slice(-4)}` : null);

/** Valor de un registro de Clase de Datos para el detalle del cálculo (bancarios enmascarados). */
export function displayValue(itemCode: string, r: { numericValue: Dec | null; textValue: string | null; dateValue: Date | null; boolValue: boolean | null; refId: string | null }) {
  if (itemCode.startsWith('BAN.')) return r.textValue ? maskAccount(r.textValue) : 'registrado';
  if (r.numericValue !== null) return r.numericValue.toString();
  if (r.textValue !== null) return r.textValue;
  if (r.dateValue !== null) return r.dateValue.toISOString().slice(0, 10);
  if (r.boolValue !== null) return r.boolValue ? 'Sí' : 'No';
  return r.refId;
}

/** Antecedente de identificación del recibo (etiqueta y valor ya formateado). */
export interface ReceiptField { key: string; label: string; value: string }

export interface ReceiptLine {
  code: string; name: string; quantity: string | null; rate: string | null; base: string | null; amount: string;
}

type DetailRow = {
  conceptCode: string; conceptName: string; conceptType: 'EARNING' | 'DEDUCTION'; amount: Dec; quantity: Dec | null; rate: Dec | null; baseAmount: Dec | null;
  pensionable: boolean; employerCost: boolean; concept: { category: string };
  informative?: boolean; sourceRecordId?: string | null;
};

const line = (d: DetailRow): ReceiptLine => ({
  code: d.conceptCode, name: d.conceptName, quantity: d.quantity?.toString() ?? null, rate: d.rate?.toString() ?? null,
  base: d.baseAmount?.toFixed(0) ?? null, amount: d.amount.toFixed(0),
});
const sum = (xs: DetailRow[]) => xs.reduce((a, d) => a.plus(d.amount), new D(0));

/**
 * Secciones legales del recibo de liquidación a partir del detalle persistido: haberes
 * imponibles / no imponibles, descuentos legales / otros y aportes del empleador
 * (informativos, no afectan el líquido), con la verificación de cuadratura de totales.
 */
export function receiptSections(details: DetailRow[], totals: { totalEarnings: Dec; totalDeductions: Dec; netAmount: Dec }) {
  const worker = details.filter((d) => !d.employerCost && !d.informative);
  const earnings = worker.filter((d) => d.conceptType === 'EARNING');
  const deductions = worker.filter((d) => d.conceptType === 'DEDUCTION');
  const taxableEarnings = earnings.filter((d) => d.pensionable);
  const nonTaxableEarnings = earnings.filter((d) => !d.pensionable);
  const legalDeductions = deductions.filter((d) => d.concept.category === 'LEGAL_DEDUCTION');
  const otherDeductions = deductions.filter((d) => d.concept.category !== 'LEGAL_DEDUCTION');
  const employer = details.filter((d) => d.employerCost);
  const e = sum(earnings), dd = sum(deductions);
  const issues: string[] = [];
  if (!e.equals(totals.totalEarnings)) issues.push(`Haberes del detalle (${e.toFixed(0)}) distintos del total de haberes (${totals.totalEarnings.toFixed(0)})`);
  if (!dd.equals(totals.totalDeductions)) issues.push(`Descuentos del detalle (${dd.toFixed(0)}) distintos del total de descuentos (${totals.totalDeductions.toFixed(0)})`);
  if (!e.minus(dd).equals(totals.netAmount)) issues.push(`Haberes menos descuentos (${e.minus(dd).toFixed(0)}) distinto del líquido (${totals.netAmount.toFixed(0)})`);
  return {
    sections: {
      taxableEarnings: taxableEarnings.map(line), nonTaxableEarnings: nonTaxableEarnings.map(line),
      legalDeductions: legalDeductions.map(line), otherDeductions: otherDeductions.map(line), employerContributions: employer.map(line),
      // Formato carta: haberes y descuentos del trabajador en el orden de la liquidación (secuencia).
      earnings: earnings.map(line), deductions: deductions.map(line),
    },
    subtotals: {
      taxableEarnings: sum(taxableEarnings).toFixed(0), nonTaxableEarnings: sum(nonTaxableEarnings).toFixed(0),
      legalDeductions: sum(legalDeductions).toFixed(0), otherDeductions: sum(otherDeductions).toFixed(0), employerContributions: sum(employer).toFixed(0),
    },
    issues,
  };
}

/**
 * LM-5: sección «Licencias médicas» del recibo, desde el detalle persistido (se reproduce tal cual):
 * por licencia, días del mes, subsidiados y de carencia (línea informativa de días), ajuste de
 * remuneración, aportes del empleador y subsidio referencial (informativo, no pagado por el empleador).
 */
export function medicalLeaveSection(details: DetailRow[], leaves: Map<string, { leaveNumber: string; startDate: Date; endDate: Date }>) {
  const lm = details.filter((d) => d.conceptCode.startsWith('LICENCIA_MEDICA_') && d.sourceRecordId);
  const ids = [...new Set(lm.map((d) => d.sourceRecordId!))];
  const amount = (id: string, code: string) => sum(lm.filter((d) => d.sourceRecordId === id && d.conceptCode === code));
  return ids.map((id) => {
    const days = lm.find((d) => d.sourceRecordId === id && d.conceptCode === 'LICENCIA_MEDICA_DIAS');
    const l = leaves.get(id);
    return {
      leaveId: id, leaveNumber: l?.leaveNumber ?? null, from: l ? l.startDate.toISOString().slice(0, 10) : null, to: l ? l.endDate.toISOString().slice(0, 10) : null,
      daysInPeriod: days?.quantity?.toNumber() ?? null, subsidizedDays: days?.baseAmount?.toNumber() ?? null, carenciaDays: days?.rate?.toNumber() ?? null,
      adjustment: amount(id, 'LICENCIA_MEDICA_AJUSTE').toFixed(0), carenciaContribution: amount(id, 'LICENCIA_MEDICA_CARENCIA').toFixed(0),
      capComplement: amount(id, 'LICENCIA_MEDICA_COMPLEMENTO_TOPE').toFixed(0), referenceSubsidy: amount(id, 'LICENCIA_MEDICA_SUBSIDIO_REFERENCIAL').toFixed(0),
    };
  });
}

type Instr = { id: string; amount: Dec; status: string; confirmedAmount: Dec | null; accountNumber: string; accountTypeName: string; bankCode: string; confirmedAt: Date | null; reissueOfId: string | null };

/** Cuadratura líquido autorizado = recibo = instrucción de pago (= monto confirmado si está pagada). */
export function paymentConsistency(net: Dec, instructions: Instr[]) {
  const active = instructions.filter((i) => i.status !== 'REJECTED');
  const issues: string[] = [];
  if (active.length > 1) issues.push('Más de una instrucción de pago vigente para la liquidación');
  for (const i of active) {
    if (!i.amount.equals(net)) issues.push(`Instrucción de pago por ${i.amount.toFixed(0)} distinta del líquido ${net.toFixed(0)}`);
    if (i.status === 'PAID' && i.confirmedAmount && !i.confirmedAmount.equals(net)) issues.push(`Monto pagado ${i.confirmedAmount.toFixed(0)} distinto del líquido ${net.toFixed(0)}`);
  }
  const current = active[0] ?? null;
  return {
    status: current ? current.status : 'SIN_INSTRUCCION',
    consistent: issues.length === 0,
    issues,
    instructions: instructions.map((i) => ({
      id: i.id, status: i.status, amount: i.amount.toFixed(0), confirmedAmount: i.confirmedAmount?.toFixed(0) ?? null, confirmedAt: i.confirmedAt,
      reissueOfId: i.reissueOfId, bankCode: i.bankCode, accountType: i.accountTypeName, account: maskAccount(i.accountNumber),
    })),
  };
}
