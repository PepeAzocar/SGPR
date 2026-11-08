import { describe, expect, it } from 'vitest';
import { PAYSLIP_FORMAT_VERSION, renderPayslipDocument, renderPayslipHtml, type PayslipData } from './payslip-template.js';

const data: PayslipData = {
  kind: 'REGULAR', title: 'Liquidación de remuneraciones', period: { month: 11, year: 2026 },
  employer: { name: 'Imaginadem SpA', rut: '76.123.456-7', address: 'Av. Providencia 1234', logoUrl: '/branding/legal-entities/LE-001.png' },
  employee: { rut: '24375667-7', name: 'Isidora <b>Azocar</b>' },
  identification: [{ key: 'rut', label: 'N° RUT', value: '24375667-7' }],
  sections: { earnings: [{ code: 'SUELDO_BASE', name: 'Sueldo base', amount: '2850000' }], deductions: [{ code: 'AFP', name: 'Cotización AFP', amount: '285000' }] },
  totals: { totalEarnings: '2850000', totalDeductions: '601183', netAmount: '2248817' },
  netAmountInWords: 'Dos millones doscientos cuarenta y ocho mil ochocientos diecisiete pesos',
  correction: null,
};

describe('LIQ-OFICIAL plantilla única del recibo', () => {
  it('contiene los elementos del formato oficial', () => {
    const h = renderPayslipHtml(data);
    for (const t of ['LIQUIDACIÓN DE REMUNERACIONES', 'noviembre 2026', 'Imaginadem SpA', 'RUT 76.123.456-7', 'Identificación del colaborador:', 'Haberes', 'Descuentos', 'Total de haberes', 'Líquido a pagar', '2.248.817', 'En palabras son:', 'Recibí conforme', 'art. 54 del Código del Trabajo']) expect(h).toContain(t);
    expect(h).toContain(`data-format="${PAYSLIP_FORMAT_VERSION}"`);
  });
  it('escapa el contenido (sin inyección de marcado)', () => {
    expect(renderPayslipHtml(data)).toContain('Isidora &lt;b&gt;Azocar&lt;/b&gt;');
  });
  it('corrección: título y nota de diferencia', () => {
    const h = renderPayslipHtml({ ...data, kind: 'CORRECTION', title: 'Liquidación de remuneraciones — Corrección N° 1', correction: { previousNetAmount: '2248817', differenceAmount: '45000' } });
    expect(h).toContain('CORRECCIÓN N° 1');
    expect(h).toContain('Líquido anterior: $2.248.817 · Diferencia: $45.000');
  });
  it('el documento para PDF es la misma plantilla con el logo incrustado', () => {
    const d = renderPayslipDocument(data, { logoSrc: 'data:image/png;base64,AAAA' });
    expect(d).toContain(renderPayslipHtml(data, { logoSrc: 'data:image/png;base64,AAAA' }));
    expect(d).toContain('size: letter portrait');
  });
});
