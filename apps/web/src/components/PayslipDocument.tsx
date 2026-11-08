import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PAYSLIP_CSS, renderPayslipHtml, type PayslipData } from '../../../api/src/payroll-results/payslip-template';

export type { PayslipData, PayslipField, PayslipLine } from '../../../api/src/payroll-results/payslip-template';
/** Área útil de una hoja carta (279,4 mm) con márgenes de 10 mm, en píxeles CSS. */
const PRINTABLE_HEIGHT_PX = ((279.4 - 20) * 96) / 25.4;

/**
 * Recibo de liquidación de remuneraciones (formato oficial GPR, carta vertical). LIQ-OFICIAL: el
 * marcado y los estilos provienen de la plantilla ÚNICA compartida con el PDF oficial que se emite al
 * expediente y que descargan los portales; aquí solo se muestra. Si el contenido no cabe en una
 * página no se oculta ni se reduce: se informa.
 */
export function PayslipDocument({ data }: { data: PayslipData }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const html = useMemo(() => renderPayslipHtml(data), [data]);

  useLayoutEffect(() => {
    const el = ref.current?.querySelector('.payslip-content') as HTMLElement | null;
    if (!el) return;
    const check = () => setOverflow(el.scrollHeight > PRINTABLE_HEIGHT_PX + 1);
    check();
    const obs = new ResizeObserver(check);
    obs.observe(el);
    return () => obs.disconnect();
  }, [html]);

  useLayoutEffect(() => {
    ref.current?.querySelector('.payslip')?.setAttribute('data-overflow', overflow ? 'true' : 'false');
  }, [overflow, html]);

  return (
    <>
      <style>{PAYSLIP_CSS}</style>
      {overflow && (
        <p className="error no-print">
          El contenido de esta liquidación excede una página carta. No se ocultó ni se redujo información: al imprimir continuará en una
          segunda página. Revise la cantidad de conceptos o antecedentes.
        </p>
      )}
      <div ref={ref} dangerouslySetInnerHTML={{ __html: html }} />
    </>
  );
}
