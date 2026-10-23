/**
 * LM-3 — Valorización del subsidio de una licencia médica (cálculo puro, sin acceso a datos).
 *
 * Base (DFL 44 de 1978, art. 8): promedio de la remuneración mensual neta, del subsidio o de
 * ambos, devengados en los tres meses calendario más próximos al mes de inicio. Remuneración neta
 * (art. 7): imponible menos cotizaciones personales e impuestos. Se excluyen las remuneraciones
 * ocasionales o de período mayor a un mes (art. 10). Carencia de tres días en licencias de hasta
 * diez días (art. 14); mínimo diario de 1/30 del 50 % del ingreso mínimo no remuneracional
 * (art. 17). Maternal: el menor entre la base y el límite del art. 8 (séptimo mes previo, IPC,
 * +10 %). Ley 16.744 (art. 30): base del art. 8, desde el primer día, sin carencia.
 * Cuando faltan antecedentes, el resultado es una PROYECCIÓN ADMINISTRATIVA (método ESTIMADA).
 */
export const VALUATION_RULESET = 'LM-VALOR-2026.1';

export type MonthNet = {
  ym: number;
  /** Remuneración neta computable del mes (todas las liquidaciones definitivas). */
  remuneration: number;
  /** Subsidios devengados en el mes por licencias anteriores. */
  subsidy: number;
  /** Conceptos imponibles sin periodicidad definida o subsidios no reconocidos (estimados). */
  uncertain: boolean;
};
export type ValuationInput = {
  leaveTypeCode: string;
  startYm: number;
  totalDays: number;
  remunerationResponsible: string | null;
  months: MonthNet[];
  /** Última remuneración neta disponible anterior a la ventana legal (proyección administrativa). */
  lastPayslip: { ym: number; net: number } | null;
  /** Remuneración pactada en el contrato (bruta: sin descuentos disponibles). */
  contractSalary: number | null;
  /** Ingreso mínimo no remuneracional vigente al inicio (art. 17); null si no está cargado. */
  minimumIncome: number | null;
  /** Variación del IPC (%) para el límite maternal, informada con su fuente. */
  ipcVariationPct: number | null;
  /** Licencia anterior contigua (posible continuidad del mismo cuadro: la carencia podría sumarse). */
  contiguousPrevious: boolean;
};
export type Valuation = {
  ruleset: string; method: 'LEGAL' | 'ESTIMADA'; source: 'LIQUIDACIONES' | 'ULTIMA_LIQUIDACION' | 'CONTRATO' | 'NINGUNA'; completeness: string;
  origin: 'COMUN' | 'MATERNAL' | 'LABORAL'; window: string[]; monthsUsed: string[]; monthlyBase: number | null; dailyBase: number | null; dailyApplied: number | null;
  maternalLimit: { months: string[]; dailyLimit: number | null } | null; minimumDaily: number | null;
  totalDays: number; carenciaDays: number; subsidizedDays: number; amount: number; recoverableAmount: number | null; employerContinuityCost: number;
  formula: string[]; rules: { code: string; basis: string }[]; warnings: string[];
};

const ymAdd = (ym: number, n: number) => { const t = Math.floor(ym / 100) * 12 + (ym % 100) - 1 + n; return Math.floor(t / 12) * 100 + (t % 12) + 1; };
export const ymLabel = (ym: number) => `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`;
const r2 = (n: number) => Math.round(n * 100) / 100, r4 = (n: number) => Math.round(n * 10000) / 10000;
const LABORAL = new Set(['TIPO_5', 'TIPO_6']);

export function valuate(i: ValuationInput): Valuation {
  const origin = LABORAL.has(i.leaveTypeCode) ? 'LABORAL' : i.leaveTypeCode === 'TIPO_3' ? 'MATERNAL' : 'COMUN';
  const rules: Valuation['rules'] = [], warnings: string[] = [], formula: string[] = [];
  const byYm = new Map(i.months.map((m) => [m.ym, m]));
  const total = (m: MonthNet) => m.remuneration + m.subsidy;
  const window = [1, 2, 3].map((n) => ymAdd(i.startYm, -n));
  const used = window.map((ym) => byYm.get(ym)).filter((m): m is MonthNet => !!m && total(m) > 0);

  let method: Valuation['method'] = 'LEGAL', source: Valuation['source'] = 'LIQUIDACIONES', monthlyBase: number | null = null, completeness = `${used.length}/3 meses`;
  rules.push({ code: 'DFL44_ART8', basis: 'DFL 44, art. 8: promedio de la remuneración mensual neta y/o subsidios devengados en los tres meses calendario más próximos al mes de inicio.' });
  rules.push({ code: 'DFL44_ART7_10', basis: 'DFL 44, arts. 7 y 10: neta = imponible menos cotizaciones personales e impuestos; se excluyen remuneraciones ocasionales o de período mayor a un mes.' });
  if (origin === 'LABORAL') rules.push({ code: 'L16744_ART30', basis: 'Ley 16.744, art. 30: subsidio con la base del art. 8 del DFL 44, desde el primer día de incapacidad y sin carencia (SUSESO).' });
  if (used.length) {
    monthlyBase = used.reduce((a, m) => a + total(m), 0) / used.length;
    formula.push(`Base mensual = (${used.map((m) => `${ymLabel(m.ym)}: ${r2(total(m))}`).join(' + ')}) / ${used.length}`);
    if (used.length < 3) { method = 'ESTIMADA'; warnings.push(`Antecedentes parciales: ${used.length} de 3 meses con remuneración o subsidio; promedio de los meses disponibles (proyección administrativa).`); }
    if (used.some((m) => m.uncertain)) { method = 'ESTIMADA'; completeness += ' con antecedentes por clasificar'; warnings.push('Hay conceptos imponibles sin periodicidad definida (no se puede excluir lo ocasional, art. 10) o subsidios anteriores aún no reconocidos.'); }
  } else if (i.lastPayslip && origin !== 'LABORAL') {
    method = 'ESTIMADA'; source = 'ULTIMA_LIQUIDACION'; monthlyBase = i.lastPayslip.net; completeness = `0/3 meses; última liquidación ${ymLabel(i.lastPayslip.ym)}`;
    formula.push(`Base mensual = remuneración neta de ${ymLabel(i.lastPayslip.ym)} (última disponible)`);
    rules.push({ code: 'PROYECCION', basis: 'Proyección administrativa con la última remuneración disponible: no sustituye la determinación legal de la entidad pagadora.' });
  } else if (i.contractSalary) {
    method = 'ESTIMADA'; source = 'CONTRATO'; monthlyBase = i.contractSalary; completeness = '0/3 meses; remuneración pactada (bruta)';
    formula.push('Base mensual = remuneración pactada en el contrato (bruta: sin cotizaciones ni impuestos disponibles)');
    if (origin === 'LABORAL') rules.push({ code: 'L16744_CONTRATO', basis: 'Ley 16.744 sin remuneraciones en los tres meses: se considera la remuneración neta pactada en el contrato (SUSESO); aquí se usa la bruta, por eso es estimada.' });
    else rules.push({ code: 'PROYECCION', basis: 'Proyección administrativa con la remuneración pactada: no sustituye la determinación legal de la entidad pagadora.' });
  } else { method = 'ESTIMADA'; source = 'NINGUNA'; completeness = 'sin antecedentes remuneracionales'; warnings.push('Sin remuneraciones, subsidios ni contrato con remuneración: no es posible proyectar el subsidio.'); }

  let dailyBase = monthlyBase === null ? null : monthlyBase / 30, dailyApplied = dailyBase;
  if (dailyBase !== null) formula.push(`Base diaria = base mensual / 30 = ${r4(dailyBase)}`);

  // Subsidio maternal: menor entre la base y el límite (séptimo mes previo, IPC, +10 %).
  let maternalLimit: Valuation['maternalLimit'] = null;
  if (origin === 'MATERNAL' && dailyBase !== null) {
    const seventh = ymAdd(i.startYm, -7);
    const limitWindow = [1, 2, 3, 4, 5, 6].map((n) => ymAdd(seventh, -n));
    const lm = limitWindow.map((ym) => byYm.get(ym)).filter((m): m is MonthNet => !!m && total(m) > 0).slice(0, 3);
    rules.push({ code: 'DFL44_ART8_MATERNAL', basis: 'DFL 44, art. 8: el subsidio maternal no excede el promedio de los tres meses más próximos al séptimo mes previo al inicio (dentro de los seis meses anteriores a ese mes) / 90, aumentado en la variación del IPC de los siete meses anteriores al mes precedente y en un 10 %; si no hay antecedentes, el límite es cero y rige el mínimo.' });
    if (i.ipcVariationPct === null) { method = 'ESTIMADA'; warnings.push('Límite maternal no aplicado: falta informar la variación del IPC con su fuente.'); maternalLimit = { months: lm.map((m) => ymLabel(m.ym)), dailyLimit: null }; }
    else {
      const limit = lm.length ? (lm.reduce((a, m) => a + total(m), 0) / (lm.length * 30)) * (1 + i.ipcVariationPct / 100) * 1.1 : 0;
      if (lm.length && lm.length < 3) { method = 'ESTIMADA'; warnings.push(`Límite maternal con ${lm.length} de 3 meses.`); }
      maternalLimit = { months: lm.map((m) => ymLabel(m.ym)), dailyLimit: r4(limit) };
      formula.push(`Límite diario maternal = promedio(${lm.map((m) => ymLabel(m.ym)).join(', ') || 'sin meses'}) / 30 × (1 + ${i.ipcVariationPct} %) × 1,10 = ${r4(limit)}`);
      dailyApplied = Math.min(dailyBase, limit);
      formula.push(`Base diaria aplicada = mín(${r4(dailyBase)}, ${r4(limit)}) = ${r4(dailyApplied)}`);
    }
  }

  // Mínimo diario (art. 17) para subsidios del DFL 44.
  let minimumDaily: number | null = null;
  if (origin !== 'LABORAL' && dailyApplied !== null) {
    if (i.minimumIncome === null) warnings.push('Mínimo diario (art. 17) no verificado: falta el ingreso mínimo no remuneracional vigente.');
    else {
      minimumDaily = (i.minimumIncome * 0.5) / 30;
      rules.push({ code: 'DFL44_ART17', basis: 'DFL 44, art. 17: el subsidio diario no es inferior a la trigésima parte del 50 % del ingreso mínimo (no remuneracional).' });
      if (dailyApplied < minimumDaily) { formula.push(`Base diaria aplicada = mínimo legal ${r4(minimumDaily)}`); dailyApplied = minimumDaily; }
    }
  }

  // Carencia (art. 14): licencias de origen común de hasta 10 días. No aplica a pre/postnatal ni a Ley 16.744.
  const carenciaDays = origin === 'COMUN' && i.totalDays <= 10 ? Math.min(3, i.totalDays) : 0;
  if (origin === 'COMUN') rules.push({ code: 'DFL44_ART14', basis: 'DFL 44, art. 14: en licencias de hasta 10 días el subsidio se paga desde el cuarto día; en las de 11 o más, desde el primero.' });
  if (carenciaDays && i.contiguousPrevious) warnings.push('Existe una licencia anterior contigua: si es continuación del mismo cuadro clínico los días se suman para la carencia (verificar).');
  const subsidizedDays = i.totalDays - carenciaDays;
  const amount = dailyApplied === null ? 0 : Math.round(dailyApplied * subsidizedDays);
  if (dailyApplied !== null) formula.push(`Subsidio = ${r4(dailyApplied)} × ${subsidizedDays} días (${i.totalDays} − ${carenciaDays} de carencia) = ${amount}`);
  if (origin !== 'LABORAL') warnings.push('Requisitos de afiliación y cotización del DFL 44 (art. 4) no evaluados: los determina la entidad pagadora.');

  // Continuidad remuneracional: el empleador paga la remuneración y recupera el equivalente al subsidio.
  let recoverableAmount: number | null = null, employerContinuityCost = 0;
  if (i.remunerationResponsible === 'EMPLEADOR') {
    recoverableAmount = amount;
    employerContinuityCost = dailyApplied === null ? 0 : Math.round(dailyApplied * carenciaDays);
    rules.push({ code: 'CONTINUIDAD', basis: 'Régimen con continuidad remuneracional: el empleador mantiene la remuneración (Nómina) y recupera de la entidad pagadora el equivalente al subsidio; los días de carencia no son reembolsables.' });
    if (employerContinuityCost) formula.push(`Costo de carencia del empleador ≈ ${r4(dailyApplied!)} × ${carenciaDays} días = ${employerContinuityCost} (equivalente a la base diaria, estimado)`);
  } else if (i.remunerationResponsible === 'SUBSIDIO') {
    recoverableAmount = 0;
    rules.push({ code: 'SUBSIDIO_TRABAJADOR', basis: 'El subsidio lo paga la entidad al trabajador: no constituye recuperación del empleador.' });
  } else warnings.push('Responsable de remuneraciones no determinado: el monto recuperable queda pendiente.');

  return {
    ruleset: VALUATION_RULESET, method, source, completeness, origin, window: window.map(ymLabel), monthsUsed: used.map((m) => ymLabel(m.ym)),
    monthlyBase: monthlyBase === null ? null : r2(monthlyBase), dailyBase: dailyBase === null ? null : r4(dailyBase), dailyApplied: dailyApplied === null ? null : r4(dailyApplied),
    maternalLimit, minimumDaily: minimumDaily === null ? null : r4(minimumDaily), totalDays: i.totalDays, carenciaDays, subsidizedDays, amount, recoverableAmount, employerContinuityCost,
    formula, rules, warnings,
  };
}
