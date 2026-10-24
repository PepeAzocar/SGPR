/**
 * LM-3 — Valorización del subsidio de una licencia médica (cálculo puro, sin acceso a datos).
 *
 * Base (DFL 44, art. 8): promedio de la remuneración mensual neta, del subsidio o de ambos,
 * devengados en los tres meses calendario más próximos al mes de inicio; si en alguno no hubo
 * remuneración ni subsidio la búsqueda sigue hacia meses anteriores (un mes con remuneración
 * parcial no se descarta) y, con menos de tres meses, la suma se divide igualmente por 90
 * (SUSESO, Dict. 176660-2021). Neta (art. 7): imponible menos cotizaciones personales (salud
 * pactada si supera el 7 %) e impuesto teórico. Se excluyen remuneraciones ocasionales o de
 * período mayor a un mes (art. 10). Carencia (art. 14) y mínimo (art. 17). Maternal: menor entre
 * la base y el límite del art. 8 (séptimo mes previo, IPC oficial, factor ≥ 1, +10 %). Ley 16.744
 * (art. 30): DFL 44 arts. 7, 8, 10 y 17, desde el primer día. Licencia continuada (mismo
 * diagnóstico, sin interrupción): conserva la base de la inicial y la carencia se aplica a la serie.
 * Todo lo que no tenga respaldo verificable se marca como PROYECCIÓN ADMINISTRATIVA (ESTIMADA).
 * 2026.3 (LM-5A): sin remuneraciones previas, la base es la NETA estimada de la remuneración pactada
 * (tope imponible, cotizaciones, salud e impuesto teórico vigentes), no la bruta; la diferencia por
 * tope se determina con esa misma estimación.
 */
export const VALUATION_RULESET = 'LM-VALOR-2026.3';

/** DATA: hay remuneración o subsidio. ZERO: liquidación definitiva sin remuneración y sin subsidio.
 *  MISSING: contrato vigente sin liquidación definitiva en GPR. OUT: anterior al contrato. */
export type MonthStatus = 'DATA' | 'ZERO' | 'MISSING' | 'OUT';
/** remuneration: neta computable con tope legal; netUncapped: la misma neta sin tope (comparación homogénea). */
export type MonthNet = { ym: number; status: MonthStatus; remuneration: number; netUncapped: number; subsidy: number; uncertain: string[] };
/** coverage (LM-7, complemento): base TOPE (diferencia por tope) o TOTAL (brecha total) y porcentaje cubierto. */
export type Obligation = { kind: 'LEGAL' | 'POLITICA'; basis: string; coverage?: { base: 'TOPE' | 'TOTAL'; pct: number } } | null;
export type Contributions = {
  dailyGross: number | null;
  /**
   * LM-6: days = carencia legal del subsidio (DFL 44, art. 14); referential = valor económico de esos días
   * (toda licencia común de hasta 10 días; informativo, no es gasto); conditional = aporte potencial
   * condicionado a una obligación (legal, contractual, colectiva o política; 0 sin ella); projected = alias
   * de conditional (columna carenciaContribution); potential = alias LM-3 de referential.
   */
  carencia: { days: number; referential: number; conditional: number; potential: number; projected: number; obligation: Obligation };
  tope: { dailyDifference: number; potential: number; projected: number; obligation: Obligation; months: string[] };
  /** LM-7: otras diferencias de base (no atribuibles al tope) y su parte cubierta por la obligación (base TOTAL). */
  other: { potential: number; projected: number };
};
/**
 * LM-7 — Brecha remuneracional de la licencia (por días subsidiados; la carencia se controla aparte):
 * neta habitual comparable sin tope − subsidio estimado = diferencia por tope + otras diferencias de base.
 * covered = parte que la obligación obliga a complementar (Nómina); maintainedBySalary = brecha cubierta
 * por la mantención de remuneraciones del régimen (sin complemento adicional).
 */
export type Gap = {
  determinable: boolean; habitualDaily: number | null; appliedDaily: number | null; subsidizedDays: number; habitualAmount: number | null; subsidy: number;
  capGap: number; otherGap: number | null; totalGap: number | null;
  coverage: { kind: 'SIN_OBLIGACION' | 'OBLIGACION' | 'CONTINUIDAD'; base: 'TOPE' | 'TOTAL' | null; pct: number | null; basis: string | null };
  coveredCap: number; coveredOther: number; covered: number; complementDaily: number; maintainedBySalary: number;
};
export type ValuationInput = {
  leaveTypeCode: string;
  startYm: number;
  totalDays: number;
  remunerationResponsible: string | null;
  /** Meses anteriores al inicio (M-1 … M-24) con su estado. */
  months: MonthNet[];
  contractSalary: number | null;
  minimumIncome: number | null;
  /** Variación del IPC para el límite maternal: oficial (parámetro INE aprobado) o informada manualmente. */
  ipc: { variationPct: number; official: boolean; source: string } | null;
  /** Licencia continuada declarada: base de la inicial y días de la serie. */
  series: { rootLeaveNumber: string; rootDaily: number; rootMethod: string; daysBefore: number; seriesDays: number; rootGap?: { habitualDaily: number; capDaily: number } | null } | null;
  /** Hay una licencia contigua no declarada como continuación (no se sabe si es el mismo diagnóstico). */
  contiguousUndeclared: boolean;
  /** Días de toda la serie continuada (= días de la licencia si no forma parte de una serie). */
  seriesTotalDays: number;
  /** Valor diario bruto de la remuneración pactada (contrato / 30). */
  dailyGross: number | null;
  /** Obligación del empleador de pagar la carencia o complementar el tope (régimen o política pactada). */
  carenciaObligation: Obligation;
  topeObligation: Obligation;
  /** LM-5A: neta estimada de la remuneración pactada (con y sin tope) e incertidumbres de la estimación. */
  contractNet?: { net: number; netUncapped: number; uncertain: string[] } | null;
  /** LM-5A: derecho pactado a recuperar el subsidio (convenio de anticipo con la entidad pagadora). */
  advanceAgreement?: Obligation;
};
export type Valuation = {
  ruleset: string; method: 'LEGAL' | 'ESTIMADA'; source: 'LIQUIDACIONES' | 'ULTIMA_LIQUIDACION' | 'CONTRATO' | 'NINGUNA'; completeness: string;
  origin: 'COMUN' | 'MATERNAL' | 'LABORAL'; monthsUsed: string[]; monthsSkipped: string[]; monthsMissing: string[]; monthlyBase: number | null; dailyBase: number | null; dailyApplied: number | null;
  maternalLimit: { months: string[]; dailyLimit: number | null; factor: number | null } | null; minimumDaily: number | null;
  totalDays: number; carenciaDays: number; subsidizedDays: number; amount: number; recoverableAmount: number | null; employerContinuityCost: number;
  /** LM-5A: derecho del empleador a recuperar el subsidio (legal por régimen o por convenio); nulo = referencial. */
  reimbursementRight: { kind: 'LEGAL' | 'CONVENIO'; basis: string } | null;
  gap: Gap;
  contributions: Contributions;
  formula: string[]; rules: { code: string; basis: string }[]; warnings: string[];
};

const ymAdd = (ym: number, n: number) => { const t = Math.floor(ym / 100) * 12 + (ym % 100) - 1 + n; return Math.floor(t / 12) * 100 + (t % 12) + 1; };
export const ymLabel = (ym: number) => `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`;
const r2 = (n: number) => Math.round(n * 100) / 100, r4 = (n: number) => Math.round(n * 10000) / 10000;
const LABORAL = new Set(['TIPO_5', 'TIPO_6']);
export const LOOKBACK_MONTHS = 24;

export function valuate(i: ValuationInput): Valuation {
  const origin = LABORAL.has(i.leaveTypeCode) ? 'LABORAL' : i.leaveTypeCode === 'TIPO_3' ? 'MATERNAL' : 'COMUN';
  const rules: Valuation['rules'] = [], warnings: string[] = [], formula: string[] = [];
  let estimated = false;
  const estimate = (w: string) => { estimated = true; warnings.push(w); };
  const byYm = new Map(i.months.map((m) => [m.ym, m]));
  const total = (m: MonthNet) => m.remuneration + m.subsidy;
  const used: MonthNet[] = [], skipped: number[] = [], missing: number[] = [];
  let reachedContractStart = false;
  let source: Valuation['source'] = 'LIQUIDACIONES', monthlyBase: number | null = null, dailyBase: number | null = null, completeness: string;

  if (origin === 'LABORAL') rules.push({ code: 'L16744_ART30', basis: 'Ley 16.744, art. 30 (Compendio SUSESO, libro VI): subsidio según los arts. 7, 8, 10 y 17 del DFL 44, desde el primer día de incapacidad y sin carencia.' });
  if (i.leaveTypeCode === 'TIPO_2') estimate('Prórroga de medicina preventiva: no hay regla verificada sobre su monto y carencia; se valoriza como licencia común (estimada).');

  if (i.series) {
    // Licencia continuada: se conserva la base de la licencia inicial de la serie.
    dailyBase = i.series.rootDaily; monthlyBase = r2(dailyBase * 30); completeness = `continuación de la licencia ${i.series.rootLeaveNumber}`;
    if (i.series.rootMethod !== 'LEGAL') estimate(`La licencia inicial ${i.series.rootLeaveNumber} tiene una valorización estimada.`);
    rules.push({ code: 'CONTINUADA', basis: 'Licencias continuadas (sin interrupción y por el mismo diagnóstico): se mantiene la base de cálculo de la primera licencia y los días se suman para la carencia (SUSESO).' });
    formula.push(`Base diaria = la de la licencia inicial ${i.series.rootLeaveNumber}: ${r4(dailyBase)}`);
  } else {
    rules.push({ code: 'DFL44_ART8', basis: 'DFL 44, art. 8: promedio de la neta y/o subsidios de los tres meses calendario más próximos al mes de inicio; si en un mes no hubo remuneración ni subsidio se consideran meses anteriores; un mes con remuneración parcial no se descarta (SUSESO).' });
    rules.push({ code: 'DFL44_ART7_10', basis: 'DFL 44, arts. 7 y 10: neta = imponible menos cotizaciones personales (salud pactada si excede el 7 %) e impuesto teórico; se excluyen remuneraciones ocasionales o de período mayor a un mes (SUSESO).' });
    for (let n = 1; n <= LOOKBACK_MONTHS && used.length < 3; n++) {
      const ym = ymAdd(i.startYm, -n), m = byYm.get(ym);
      if (!m || m.status === 'OUT') { reachedContractStart = true; break; }
      if (m.status === 'DATA') used.push(m);
      else if (m.status === 'MISSING') missing.push(ym);
      else skipped.push(ym);
    }
    for (const m of used) for (const u of m.uncertain) estimate(`${ymLabel(m.ym)}: ${u}`);
    if (used.length) {
      const sum = used.reduce((a, m) => a + total(m), 0);
      if (missing.length) {
        // Vacío de antecedentes en GPR: proyección administrativa con el promedio de lo disponible.
        source = used.length === 1 ? 'ULTIMA_LIQUIDACION' : 'LIQUIDACIONES';
        monthlyBase = sum / used.length; dailyBase = monthlyBase / 30;
        estimate(`Meses con contrato vigente sin liquidación definitiva en GPR (${missing.map(ymLabel).join(', ')}): proyección con el promedio de los meses disponibles; no sustituye la determinación de la entidad pagadora.`);
        formula.push(`Base mensual (proyección) = (${used.map((m) => `${ymLabel(m.ym)}: ${r2(total(m))}`).join(' + ')}) / ${used.length}`);
      } else {
        monthlyBase = sum / 3; dailyBase = sum / 90;
        formula.push(`Base diaria = (${used.map((m) => `${ymLabel(m.ym)}: ${r2(total(m))}`).join(' + ')}) / 90`);
        if (used.length < 3) estimate(`Solo ${used.length} mes(es) con remuneración o subsidio desde el inicio del contrato: la suma se divide por 90 (SUSESO, Dict. 176660-2021); pueden existir remuneraciones anteriores con otro empleador no registradas en GPR.`);
      }
      if (skipped.length) rules.push({ code: 'BUSQUEDA_RETROACTIVA', basis: `Meses sin remuneración ni subsidio (${skipped.map(ymLabel).join(', ')}): se consideraron meses anteriores (SUSESO).` });
      completeness = `${used.length}/3 meses (${used.map((m) => ymLabel(m.ym)).join(', ')})`;
    } else if (i.contractSalary) {
      source = 'CONTRATO';
      if (i.contractNet) {
        monthlyBase = Math.max(0, i.contractNet.net); completeness = '0/3 meses; neta pactada estimada';
        estimate(origin === 'LABORAL' ? 'Ley 16.744 sin remuneraciones previas: neta de la remuneración pactada en el contrato (SUSESO), estimada con el tope imponible, las cotizaciones y el impuesto teórico vigentes.' : 'Sin remuneraciones ni subsidios: proyección con la neta estimada de la remuneración pactada (tope imponible, cotizaciones, salud e impuesto teórico vigentes); no sustituye la determinación de la entidad pagadora.');
        for (const u of i.contractNet.uncertain) estimate(`Neta pactada: ${u}`);
        formula.push(`Base mensual = neta estimada de la remuneración pactada ${r2(i.contractNet.net)} (bruta ${r2(i.contractSalary)}; sin tope ${r2(i.contractNet.netUncapped)})`);
      } else {
        monthlyBase = i.contractSalary; completeness = '0/3 meses; remuneración pactada (bruta)';
        estimate('Sin remuneraciones ni subsidios y sin antecedentes para estimar la neta: proyección con la remuneración pactada (bruta); no sustituye la determinación de la entidad pagadora.');
        formula.push('Base mensual = remuneración pactada en el contrato (bruta)');
      }
      dailyBase = monthlyBase / 30;
    } else { source = 'NINGUNA'; completeness = 'sin antecedentes remuneracionales'; estimate('Sin remuneraciones, subsidios ni remuneración pactada: no es posible proyectar el subsidio.'); }
    if (dailyBase !== null) formula.push(`Base diaria = ${r4(dailyBase)}`);
    void reachedContractStart;
  }
  let dailyApplied = dailyBase;

  // Maternal: menor entre la base y el límite (séptimo mes previo, IPC oficial, factor ≥ 1, +10 %).
  let maternalLimit: Valuation['maternalLimit'] = null;
  if (origin === 'MATERNAL' && dailyBase !== null && !i.series) {
    const seventh = ymAdd(i.startYm, -7);
    const window = [1, 2, 3, 4, 5, 6].map((n) => ymAdd(seventh, -n));
    const lm = window.map((ym) => byYm.get(ym)).filter((m): m is MonthNet => !!m && m.status === 'DATA').slice(0, 3);
    const lmMissing = window.filter((ym) => byYm.get(ym)?.status === 'MISSING');
    rules.push({ code: 'DFL44_ART8_MATERNAL', basis: 'DFL 44, art. 8: el subsidio maternal no excede el promedio de los tres meses más próximos al séptimo mes calendario previo al inicio (dentro de los seis meses anteriores a ese mes), dividido por 90 (60 o 30 si hay dos o un mes), aumentado en el 100 % de la variación del IPC de los siete meses anteriores al mes precedente al inicio (factor no inferior a 1) y en un 10 %; sin antecedentes, el límite es cero (SUSESO).' });
    if (lmMissing.length) estimate(`Límite maternal: meses del período de referencia sin liquidación definitiva en GPR (${lmMissing.map(ymLabel).join(', ')}).`);
    if (!i.ipc) { estimate('Límite maternal no aplicado: falta el IPC oficial (índice INE aprobado) de los meses de referencia.'); maternalLimit = { months: lm.map((m) => ymLabel(m.ym)), dailyLimit: null, factor: null }; }
    else {
      if (!i.ipc.official) estimate(`Variación del IPC informada manualmente (${i.ipc.source}), no tomada del índice oficial registrado.`);
      const factor = Math.max(1, 1 + i.ipc.variationPct / 100);
      const limit = lm.length ? (lm.reduce((a, m) => a + total(m), 0) / (lm.length * 30)) * factor * 1.1 : 0;
      maternalLimit = { months: lm.map((m) => ymLabel(m.ym)), dailyLimit: r4(limit), factor: r4(factor) };
      formula.push(`Límite diario maternal = suma(${lm.map((m) => ymLabel(m.ym)).join(', ') || 'sin meses'}) / ${lm.length * 30 || 90} × ${r4(factor)} (IPC ${i.ipc.variationPct} %) × 1,10 = ${r4(limit)}`);
      dailyApplied = Math.min(dailyBase, limit);
      formula.push(`Base diaria aplicada = mín(${r4(dailyBase)}, ${r4(limit)}) = ${r4(dailyApplied)}`);
    }
  }

  // Mínimo diario (art. 17), también para Ley 16.744 (Compendio SUSESO, libro VI).
  let minimumDaily: number | null = null;
  if (dailyApplied !== null && !i.series) {
    if (i.minimumIncome === null) estimate('Mínimo diario (art. 17) no verificado: falta el ingreso mínimo no remuneracional vigente.');
    else {
      minimumDaily = (i.minimumIncome * 0.5) / 30;
      rules.push({ code: 'DFL44_ART17', basis: 'DFL 44, art. 17: el subsidio diario no es inferior a la trigésima parte del 50 % del ingreso mínimo (no remuneracional).' });
      if (dailyApplied < minimumDaily) { formula.push(`Base diaria aplicada = mínimo legal ${r4(minimumDaily)}`); dailyApplied = minimumDaily; }
    }
  }

  // Carencia (art. 14): licencias de origen común; en una serie continuada se aplica a sus primeros tres días.
  const daysBefore = i.series?.daysBefore ?? 0, seriesDays = i.seriesTotalDays;
  const carenciaDays = origin === 'COMUN' && seriesDays <= 10 ? Math.max(0, Math.min(3 - daysBefore, i.totalDays)) : 0;
  if (origin === 'COMUN') rules.push({ code: 'DFL44_ART14', basis: `DFL 44, art. 14: licencias de hasta 10 días se pagan desde el cuarto día; de 11 o más, desde el primero${i.series ? ` (serie de ${seriesDays} días)` : ''}.` });
  if (i.contiguousUndeclared) estimate('Existe una licencia contigua no declarada como continuación: si corresponde al mismo diagnóstico, conserva la base de la inicial y suma días para la carencia.');
  const subsidizedDays = i.totalDays - carenciaDays;
  const amount = dailyApplied === null ? 0 : Math.round(dailyApplied * subsidizedDays);
  if (dailyApplied !== null) formula.push(`Subsidio = ${r4(dailyApplied)} × ${subsidizedDays} días (${i.totalDays} − ${carenciaDays} de carencia) = ${amount}`);
  if (origin !== 'LABORAL') warnings.push('Requisitos de afiliación y cotización del DFL 44 (art. 4) no evaluados: los determina la entidad pagadora.');

  let recoverableAmount: number | null = null, employerContinuityCost = 0;
  let reimbursementRight: Valuation['reimbursementRight'] = null;
  if (i.remunerationResponsible === 'EMPLEADOR') {
    recoverableAmount = amount; reimbursementRight = { kind: 'LEGAL', basis: 'Continuidad remuneracional del régimen: el empleador recupera de la entidad pagadora el equivalente al subsidio' };
    rules.push({ code: 'CONTINUIDAD', basis: 'Régimen con continuidad remuneracional: el empleador mantiene la remuneración (Nómina) y recupera de la entidad pagadora el equivalente al subsidio; los días de carencia no son reembolsables.' });
  } else if (i.remunerationResponsible === 'SUBSIDIO' && i.advanceAgreement) {
    recoverableAmount = amount; reimbursementRight = { kind: 'CONVENIO', basis: i.advanceAgreement.basis };
    rules.push({ code: 'CONVENIO_ANTICIPO', basis: `Convenio de anticipo con la entidad pagadora (${i.advanceAgreement.basis}): el empleador paga el subsidio en la liquidación y lo recupera de la entidad; no es aporte empresarial.` });
  } else if (i.remunerationResponsible === 'SUBSIDIO') {
    recoverableAmount = 0;
    rules.push({ code: 'SUBSIDIO_TRABAJADOR', basis: 'El subsidio lo paga la entidad al trabajador: no constituye recuperación del empleador.' });
  } else warnings.push('Responsable de remuneraciones no determinado: el monto recuperable queda pendiente.');

  // Aportes empresariales: carencia (valor diario bruto pactado × días no subsidiados) y diferencia
  // por tope legal (neta habitual sin tope vs. neta con tope, mismos meses / 90, por día subsidiado).
  // Solo se proyectan con obligación legal (régimen) o pactada (política); si no, quedan como potenciales.
  const carPotential = i.dailyGross === null ? 0 : Math.round(i.dailyGross * carenciaDays);
  // LM-7: bases netas comparables (mismos meses de la base o la remuneración pactada; en una serie, las de
  // la licencia inicial). Nunca bruto menos subsidio.
  const byContract = !i.series && source === 'CONTRATO' && !!i.contractNet;
  const comparable = byContract || (!i.series && !missing.length && used.length > 0);
  const rootGap = i.series?.rootGap ?? null;
  let habitualDaily: number | null = null, topeDaily = 0;
  if (byContract) { habitualDaily = Math.max(0, i.contractNet!.netUncapped) / 30; topeDaily = Math.max(0, (i.contractNet!.netUncapped - i.contractNet!.net) / 30); }
  else if (comparable) { habitualDaily = used.reduce((a, m) => a + m.netUncapped + m.subsidy, 0) / 90; topeDaily = Math.max(0, used.reduce((a, m) => a + (m.netUncapped - m.remuneration), 0) / 90); }
  else if (rootGap) { habitualDaily = rootGap.habitualDaily; topeDaily = rootGap.capDaily; }
  const topePotential = Math.round(topeDaily * subsidizedDays);
  const habitualAmount = habitualDaily === null || dailyApplied === null ? null : Math.round(habitualDaily * subsidizedDays);
  const totalGap = habitualAmount === null ? null : habitualAmount - amount;
  const otherGap = totalGap === null ? null : totalGap - topePotential;
  const tob = i.topeObligation, continuity = tob?.kind === 'LEGAL';
  const cov = tob && !continuity ? { base: tob.coverage?.base ?? 'TOPE', pct: tob.coverage?.pct ?? 100 } : null;
  const coveredCap = cov ? Math.round(topePotential * cov.pct / 100) : 0;
  const coveredOther = cov && cov.base === 'TOTAL' && otherGap !== null && otherGap > 0 ? Math.round(otherGap * cov.pct / 100) : 0;
  const gap: Gap = {
    determinable: habitualAmount !== null, habitualDaily: habitualDaily === null ? null : r4(habitualDaily), appliedDaily: dailyApplied === null ? null : r4(dailyApplied), subsidizedDays,
    habitualAmount, subsidy: amount, capGap: topePotential, otherGap, totalGap,
    coverage: continuity ? { kind: 'CONTINUIDAD', base: null, pct: null, basis: tob!.basis } : cov ? { kind: 'OBLIGACION', base: cov.base, pct: cov.pct, basis: tob!.basis } : { kind: 'SIN_OBLIGACION', base: null, pct: null, basis: null },
    coveredCap, coveredOther, covered: coveredCap + coveredOther, complementDaily: subsidizedDays > 0 ? r4((coveredCap + coveredOther) / subsidizedDays) : 0,
    maintainedBySalary: continuity && totalGap !== null ? Math.max(0, totalGap) : 0,
  };
  const contributions: Contributions = {
    dailyGross: i.dailyGross === null ? null : r2(i.dailyGross),
    carencia: { days: carenciaDays, referential: carPotential, conditional: i.carenciaObligation ? carPotential : 0, potential: carPotential, projected: i.carenciaObligation ? carPotential : 0, obligation: i.carenciaObligation },
    tope: { dailyDifference: r4(topeDaily), potential: topePotential, projected: coveredCap, obligation: continuity ? null : tob, months: byContract ? ['CONTRATO'] : comparable ? used.map((m) => ymLabel(m.ym)) : rootGap ? [`serie ${i.series!.rootLeaveNumber}`] : [] },
    other: { potential: otherGap !== null && otherGap > 0 ? otherGap : 0, projected: coveredOther },
  };
  if (carenciaDays && i.dailyGross !== null) {
    formula.push(`Valor referencial de la carencia = ${r2(i.dailyGross)} × ${carenciaDays} días de carencia legal = ${carPotential} (informativo: no es obligación ni gasto del empleador)`);
    formula.push(i.carenciaObligation
      ? `Aporte potencial condicionado = ${carPotential} (obligación ${i.carenciaObligation.kind === 'LEGAL' ? 'legal' : 'pactada'}: ${i.carenciaObligation.basis}); se devenga en Nómina y se paga al cierre`
      : 'Aporte potencial condicionado = 0 (sin obligación legal, contractual, colectiva ni política aplicable)');
  }
  if (gap.determinable) {
    rules.push({ code: 'BRECHA_REMUNERACIONAL', basis: 'Brecha = neta habitual comparable (sin tope, mismos meses de la base o remuneración pactada) × días subsidiados − subsidio estimado; se separa la diferencia atribuible al tope de las demás diferencias de base. Solo constituye aporte con obligación legal, contractual, colectiva o política, en la parte que el instrumento cubre.' });
    formula.push(`Brecha remuneracional = ${r4(habitualDaily!)} × ${subsidizedDays} días − subsidio ${amount} = ${totalGap} (tope ${topePotential}; otras diferencias ${otherGap})`);
  }
  if (topePotential) formula.push(`Diferencia por tope = ${r4(topeDaily)} × ${subsidizedDays} días = ${topePotential}`);
  if (continuity) formula.push(`Brecha cubierta por la mantención de remuneraciones del régimen (${tob!.basis}): ${gap.maintainedBySalary}; sin complemento adicional`);
  else if (cov) formula.push(`Complemento por obligación (${tob!.basis}; base ${cov.base === 'TOTAL' ? 'brecha total' : 'diferencia por tope'}, ${cov.pct} %) = ${coveredCap}${coveredOther ? ` + ${coveredOther} (otras diferencias)` : ''} = ${gap.covered}; diario ${gap.complementDaily}`);
  else if (gap.totalGap) formula.push('Sin obligación de complementar: la brecha es referencial (no es aporte)');
  if (!gap.determinable) warnings.push('Brecha y diferencia por tope no determinables: requieren los meses de la base con liquidaciones definitivas (o la valorización de la licencia inicial de la serie).');
  if (i.remunerationResponsible === 'EMPLEADOR') employerContinuityCost = contributions.carencia.projected;

  return {
    contributions,
    ruleset: VALUATION_RULESET, method: estimated ? 'ESTIMADA' : 'LEGAL', source, completeness: completeness!, origin,
    monthsUsed: used.map((m) => ymLabel(m.ym)), monthsSkipped: skipped.map(ymLabel), monthsMissing: missing.map(ymLabel),
    monthlyBase: monthlyBase === null ? null : r2(monthlyBase), dailyBase: dailyBase === null ? null : r4(dailyBase), dailyApplied: dailyApplied === null ? null : r4(dailyApplied),
    maternalLimit, minimumDaily: minimumDaily === null ? null : r4(minimumDaily), totalDays: i.totalDays, carenciaDays, subsidizedDays, amount, recoverableAmount, employerContinuityCost, reimbursementRight, gap,
    formula, rules, warnings,
  };
}
