/**
 * Ruta del Código del Trabajo (C2): algoritmos legales CT-01..CT-10 sobre antecedentes
 * de Clases de Datos y parámetros de LegalParameter (nunca valores supuestos: un
 * parámetro obligatorio faltante bloquea el definitivo con su motivo). Decimal exacto
 * y redondeo a pesos por concepto.
 *
 *  CORE-ANTECEDENTES  contratos consolidados, imputaciones HAB/DES, previsión y salud
 *  CORE-SPLITTER  segmentos del período por cambios de antecedentes y licencias (splitter.ts)
 *  CT-01  Sueldo devengado: prorrateo por tramos de vigencia (mes comercial de 30 días)
 *  CORE-FORMULAS  fórmulas configurables de conceptos no legales (configurable-formulas.ts)
 *  CT-02  Horas extraordinarias (art. 32), semana corrida (art. 45) y gratificación (art. 50 mensual con tope; art. 47 anual)
 *  CT-03  Remuneración imponible y tributable, topes AFP/salud y AFC
 *  CT-04  AFP: cotización obligatoria y comisión de la AFP, sobre el imponible topado
 *  CT-05  Salud: 7 % legal (Fonasa) o plan Isapre pactado (adicional sobre el 7 %)
 *  CT-06  Seguro de cesantía según tipo de contrato y antigüedad (trabajador y empleador)
 *  CT-07  APV régimen A y B, depósitos y ahorro voluntario con descuento por planilla
 *  CT-08  Impuesto Único de Segunda Categoría
 *  CT-09  Totales y remuneración líquida
 *  CT-10  Cotizaciones de cargo del empleador: SIS, Ley 21.735, Ley 16.744 y SANNA
 */
import type { PrismaService } from '../prisma/prisma.service.js';
import type { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { Dec, num, ref, text, type Decimal, type OutLine } from '../payroll-run/calculation-types.js';
import type { PayrollAlgorithm } from './algorithm.js';
import { allocateCap, commercialDays, completedYears, COMMERCIAL_MONTH_DAYS, incomeTaxFromTable, monthlyTaxTable, overtimeHourValue, peso, prorate, sundaysAndHolidays, weeklyRestPay } from './ct-rules.js';
import { loadDataSnapshot } from './data-functions.service.js';
import { ctMaxWeeklyHours } from '../contracts/regime-rules.js';
import { rangeParts, runsOf, splitterAlgorithm } from './splitter.js';
import { LEGAL_DEDUCTIONS } from './accumulators.js';
import { applyJudicialRetentions } from '../judicial-retentions/rj-engine.js';

/** Último día de la cotización extraordinaria de la Ley 16.744 (Ley 19.578, art. 6° transitorio). */
export const EXTRAORDINARY_CONTRIBUTION_UNTIL = '2019-12-31';

/** Error de datos de un colaborador (no técnico): queda como INCONSISTENTE en la ejecución. */
export class CalculationDataError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const EARNING_FLAGS = { taxable: true, pensionable: true, healthTaxable: true, unemploymentTaxable: true, incomeTaxable: true };
const pct = (base: Decimal, rate: Decimal) => peso(base.times(rate).dividedBy(100));
const ZERO = () => new Dec(0);
const isEarning = (l: OutLine, codes: Set<string>) => !l.employerCost && codes.has(l.conceptCode);

export function ctRoute(deps: { prisma: PrismaService; reader: DataClassReader }): PayrollAlgorithm[] {
  const CT = ['CODIGO_TRABAJO'];
  type Trace = Pick<OutLine, 'dataItemCode' | 'dataRecordIds' | 'base' | 'rate' | 'quantity' | 'formula'>;
  const employer = (conceptCode: string, amount: Decimal, contractId: string | null = null, t: Trace = {}): OutLine => ({ conceptCode, amount, contractId, origin: 'SYSTEM_CALCULATION', employerCost: true, ...t });
  const legal = (conceptCode: string, amount: Decimal, contractId: string | null = null, t: Trace = {}): OutLine => ({ conceptCode, amount, contractId, origin: 'SYSTEM_CALCULATION', ...t });
  const rec = (v: Record<string, { recordId: string } | undefined>, ...codes: string[]) => codes.map((c) => v[c]?.recordId).filter((x): x is string => !!x);

  const antecedentes: PayrollAlgorithm = {
    code: 'CORE-ANTECEDENTES', version: 4, regimes: CT, dependsOn: [],
    description: 'Antecedentes desde Clases de Datos: contratos consolidados, imputaciones aprobadas, previsión y salud; asignación familiar oficial aprobada desde la Clase AFA, mes y retroactivo por separado (ASF-02)',
    async run({ ctx, state }) {
      const earningCodes = new Set<string>(['SUELDO_BASE', 'GRATIFICACION']);
      const occurrences: Array<Record<string, string | null>> = [];
      let occ: Set<string> | null = null;
      const end = new Date(`${ctx.period.end}T00:00:00.000Z`);
      // CT-HAB-01: en una SIMULACIÓN, las versiones simuladas (borrador, prueba o modelo de la biblioteca) también cuentan
      // como «por ocurrencia»; sin simulación la consulta es idéntica a la de siempre (solo versiones ACTIVE/INACTIVE).
      const simulatedIds = [...new Set([...(ctx.simulation?.formulaId ? [ctx.simulation.formulaId] : []), ...(ctx.simulation?.formulaIds ?? [])])];
      const occurrenceConcepts = async () => (occ ??= new Set((await deps.prisma.payrollFormula.findMany({
        where: { segmentation: 'OCURRENCIA', stage: 'PRE', ...(simulatedIds.length ? { OR: [{ status: { in: ['ACTIVE', 'INACTIVE'] } }, { id: { in: simulatedIds } }] } : { status: { in: ['ACTIVE', 'INACTIVE'] } }), effectiveFrom: { lte: end }, AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gte: end } }] }], concept: { isActive: true } },
        select: { conceptId: true, segmentation: true },
      })).filter((f) => f.segmentation === 'OCURRENCIA').map((f) => f.conceptId)));
      const contracts = [...ctx.contracts].sort((a, b) => (a.from === b.from ? (a.contractId < b.contractId ? -1 : 1) : a.from < b.from ? -1 : 1));
      const primary = contracts[0];
      for (const c of contracts) {
        const salary = num(c.values, 'CTR.SUELDO_BASE');
        if (!salary) throw new CalculationDataError('CONTRACT_DATA', `El contrato ${c.contractId} no tiene sueldo base vigente en las Clases de Datos`);
        const typeId = ref(c.values, 'CTR.CALIDAD');
        const type = typeId ? await deps.prisma.contractType.findUnique({ where: { id: typeId }, select: { code: true } }) : null;
        state.info.set(`TIPO:${c.contractId}`, type?.code ?? '');
        state.contracts.push({
          contractId: c.contractId, isPrimary: c === primary, staffCategoryId: ref(c.values, 'CTR.ESTAMENTO'), costCenterId: ref(c.values, 'CTR.CENTRO_COSTO'),
          departmentId: ref(c.values, 'CTR.AREA'), positionId: ref(c.values, 'CTR.POSICION'), contractTypeId: typeId,
          baseSalary: salary, weeklyHours: num(c.values, 'CTR.JORNADA_SEMANAL'), from: c.from, to: c.to,
        });
        for (const kind of ['HAB', 'DES'] as const) {
          type Input = Awaited<ReturnType<typeof deps.reader.payrollInputs>>[number];
          const proposed = ctx.whatIf?.extraInputs?.[c.contractId] ?? [];
          const concepts = proposed.length ? await deps.prisma.payrollConcept.findMany({ where: { id: { in: proposed.map((p) => p.conceptId) }, type: kind === 'HAB' ? 'EARNING' : 'DEDUCTION' } }) : [];
          const simulated = proposed.flatMap((p) => { const concept = concepts.find((x) => x.id === p.conceptId); return concept ? [{ id: 'simulacion', concept, amount: new Dec(p.amount), quantity: null, unitAmount: null, effectiveFrom: new Date(`${ctx.period.start}T00:00:00.000Z`) } as unknown as Input] : []; });
          for (const input of [...await deps.reader.payrollInputs({ contractId: c.contractId, payrollPeriodId: ctx.period.payrollPeriodId, kind }), ...simulated]) {
            // Motor parametrizable: la novedad de un concepto «por ocurrencia» la valoriza su fórmula (CORE-FORMULAS).
            if ((await occurrenceConcepts()).has(input.concept.id)) {
              occurrences.push({ id: input.id, conceptCode: input.concept.code, contractId: c.contractId, quantity: input.quantity?.toString() ?? null, unitAmount: input.unitAmount?.toString() ?? null, amount: input.amount?.toString() ?? null, date: input.effectiveFrom ? new Date(input.effectiveFrom).toISOString().slice(0, 10) : null });
              if (kind === 'HAB') earningCodes.add(input.concept.code);
              continue;
            }
            if (input.amount === null) throw new CalculationDataError('INPUT_NOT_VALUED', `La imputación ${input.id} (${input.concept.code}) está aprobada sin monto valorizado`);
            const amount = new Dec(input.amount.toString());
            if (kind === 'HAB') earningCodes.add(input.concept.code);
            // Splitter: la fecha de la novedad asigna la línea a su segmento (distribución contable).
            if (input.effectiveFrom) state.info.set(`INPUT_DATE:${input.id}`, new Date(input.effectiveFrom).toISOString().slice(0, 10));
            state.lines.push({
              conceptCode: input.concept.code, conceptId: input.concept.id, amount, contractId: c.contractId, origin: 'VARIABLE_MOVEMENT', sourceRecordId: input.id,
              dataItemCode: kind === 'HAB' ? 'HAB.NOVEDAD' : 'DES.NOVEDAD', dataRecordIds: [input.id],
              quantity: input.quantity ? new Dec(input.quantity.toString()) : null, rate: input.unitAmount ? new Dec(input.unitAmount.toString()) : null,
              formula: input.quantity && input.unitAmount ? 'cantidad × valor unitario (imputación aprobada)' : 'monto de la imputación aprobada',
              ...(kind === 'HAB' ? {
                ...((input.concept as { weeklyRestBase?: boolean }).weeklyRestBase ? { weeklyRestBase: true } : {}),
                ...((input.concept as { lreProposedCode?: number | null }).lreProposedCode === 2102 ? { overtimeLike: true } : {}),
                taxable: input.concept.incomeTaxable, pensionable: input.concept.pensionTaxable, healthTaxable: input.concept.healthTaxable,
                unemploymentTaxable: input.concept.afcTaxable, incomeTaxable: input.concept.incomeTaxable,
              } : {}),
            });
          }
        }
      }
      const payPeriodCode = `${ctx.period.year}-${String(ctx.period.month).padStart(2, "0")}`;
      // ASF-02: asignación familiar OFICIAL aprobada desde la Clase de Datos AFA (integrada por outbox desde
      // af_pago_autorizado; instancia = pago, vigencia = mes de pago). El cálculo GPR pasivo nunca llega aquí.
      // El mes y el retroactivo son haberes separados (mismo tratamiento: no imponibles ni tributables).
      const afRead = async (code: string) => { try { return await deps.reader.instances(code, { employeeId: ctx.employeeId }, ctx.period.start, ctx.period.end, ctx.asOf); } catch { return []; } };
      const [afMes, afRetro, afCargas, afTipos, afClas, afOrigen] = ctx.simulation ? [[], [], [], [], [], []] : await Promise.all(['AFA.PAGO_MES', 'AFA.PAGO_RETRO', 'AFA.PAGO_CARGAS', 'AFA.PAGO_TIPOS', 'AFA.PAGO_CLASIFICACION', 'AFA.PAGO_ORIGEN'].map(afRead));
      const byKey = <T extends { instanceKey: string | null }>(xs: T[]) => new Map(xs.map((x) => [x.instanceKey ?? '', x]));
      const [mCargas, mTipos, mClas, mOrigen, mRetro] = [byKey(afCargas), byKey(afTipos), byKey(afClas), byKey(afOrigen), byKey(afRetro)];
      const familyPayments: Array<{ id: string; month: number; retro: number; count: number | null; simple: number; double: number; maternal: number; unknown: number; classification: Record<string, number> | null; origin: string[]; records: string[] }> = [];
      for (const r of afMes) {
        const id = r.instanceKey ?? r.recordId;
        const tipos = String(mTipos.get(id)?.value.value ?? '0|0|0|0').split('|').map(Number);
        const cls = mClas.get(id)?.value.value;
        familyPayments.push({
          id, month: Number(r.value.value), retro: Number(mRetro.get(id)?.value.value ?? 0), count: mCargas.has(id) ? Number(mCargas.get(id)!.value.value) : null,
          simple: tipos[0] ?? 0, double: tipos[1] ?? 0, maternal: tipos[2] ?? 0, unknown: tipos[3] ?? 0, classification: cls ? JSON.parse(String(cls)) as Record<string, number> : null,
          origin: String(mOrigen.get(id)?.value.value ?? '').split('|'), records: [r, mRetro.get(id), mCargas.get(id), mTipos.get(id), mClas.get(id), mOrigen.get(id)].filter(Boolean).map((x) => x!.recordId),
        });
      }
      for (const p of familyPayments) {
        const [originPeriod, movement, source, entity, folio, batchId] = p.origin;
        const flags = { taxable: false, pensionable: false, healthTaxable: false, unemploymentTaxable: false, incomeTaxable: false };
        const desc = `${source === 'IPS_DIRECTO' ? 'determinada por el empleador' : 'informada por la entidad'}${entity && entity !== '-' ? ` (${entity})` : ''}${folio && folio !== '-' ? `, folio ${folio}` : ''} — pago ${p.id}${batchId && batchId !== '-' ? `, lote ${batchId}` : ''}`;
        if (p.month > 0) {
          earningCodes.add('ASIGNACION_FAMILIAR');
          state.lines.push({ conceptCode: 'ASIGNACION_FAMILIAR', amount: new Dec(p.month), contractId: primary.contractId, origin: 'VARIABLE_MOVEMENT', sourceRecordId: p.id, ...flags,
            dataItemCode: 'AFA.PAGO_MES', dataRecordIds: p.records, quantity: p.count === null ? null : new Dec(p.count),
            formula: `Asignación familiar del mes ${desc}: ${p.count ?? 's/i'} carga(s) con pago` });
        }
        if (p.retro > 0) {
          earningCodes.add('ASIGNACION_FAMILIAR_RETROACTIVA');
          state.lines.push({ conceptCode: 'ASIGNACION_FAMILIAR_RETROACTIVA', amount: new Dec(p.retro), contractId: primary.contractId, origin: 'RETROACTIVE', sourceRecordId: p.id, ...flags,
            dataItemCode: 'AFA.PAGO_RETRO', dataRecordIds: p.records,
            formula: `Asignación familiar retroactiva ${desc}; período de origen ${originPeriod && originPeriod !== payPeriodCode ? originPeriod : 'sin desglose (monto oficial consolidado)'} — movimiento ${movement}` });
        }
      }
      if (familyPayments.length) {
        // Cabecera: solo las cargas del MES generan "N.º de cargas" (los retroactivos no se cuentan dos veces).
        const monthly = familyPayments.filter((p) => p.month > 0);
        state.rules?.set('CORE-ANTECEDENTES', [{ familyAllowance: {
          payPeriod: payPeriodCode, paymentIds: familyPayments.map((p) => p.id),
          amount: monthly.reduce((s, p) => s + p.month, 0), retroAmount: familyPayments.reduce((s, p) => s + p.retro, 0),
          chargesCount: monthly.some((p) => p.count === null) ? null : monthly.reduce((s, p) => s + (p.count ?? 0), 0),
          simple: monthly.reduce((s, p) => s + p.simple, 0), double: monthly.reduce((s, p) => s + p.double, 0), maternal: monthly.reduce((s, p) => s + p.maternal, 0), unknown: monthly.reduce((s, p) => s + p.unknown, 0),
          classification: monthly.length && monthly.every((p) => p.classification) ? monthly.reduce<Record<string, number>>((a, p) => { for (const [k, v] of Object.entries(p.classification!)) a[k] = (a[k] ?? 0) + v; return a; }, {}) : null,
          payments: familyPayments.map((p) => ({ id: p.id, month: p.month, retro: p.retro, chargesCount: p.count, origin: p.origin.join('|'), dataRecordIds: p.records })),
        } }]);
      }
      if (!ref(ctx.employee, 'PRE.AFP')) throw new CalculationDataError('AFP_MISSING', 'Sin afiliación AFP vigente en las Clases de Datos al cierre del período');
      if (!ref(ctx.employee, 'SAL.INSTITUCION')) throw new CalculationDataError('HEALTH_MISSING', 'Sin afiliación de salud vigente en las Clases de Datos al cierre del período');
      state.info.set('EARNING_CODES', [...earningCodes].join(','));
      if (occurrences.length) state.info.set('OCCURRENCES', JSON.stringify(occurrences));
    },
  };

  const ct01: PayrollAlgorithm = {
    code: 'CT-01', version: 2, regimes: CT, dependsOn: ['CORE-SPLITTER'],
    description: 'Sueldo base devengado por tramos de sueldo de los segmentos del período (mes comercial de 30 días); una línea por sueldo vigente',
    async run({ ctx, state }) {
      let maxDays = 0;
      for (const c of ctx.contracts) {
        // Splitter: los segmentos consecutivos con el mismo sueldo se liquidan juntos (un solo redondeo).
        let days = 0;
        for (const run of runsOf((state.segments ?? []).filter((s) => s.contractId === c.contractId), 'CTR.SUELDO_BASE')) {
          const s = run.reading, d = run.days, from = run.from, to = run.to;
          if (!s || d <= 0) continue;
          days += d;
          const monthly = new Dec(s.value.value as string);
          state.lines.push({
            conceptCode: 'SUELDO_BASE', amount: peso(prorate(monthly, d)), contractId: c.contractId, origin: 'CONTRACT', sourceRecordId: s.recordId, ...EARNING_FLAGS,
            dataItemCode: 'CTR.SUELDO_BASE', dataRecordIds: [s.recordId], base: monthly, quantity: new Dec(d),
            formula: d >= COMMERCIAL_MONTH_DAYS ? 'sueldo base mensual (mes completo)' : `sueldo base mensual × ${d} / 30 días (${from} a ${to})`,
            segmentShares: run.segments.map((x) => ({ segmentId: x.id, weight: new Dec(x.computableDays) })),
          });
          if (d < COMMERCIAL_MONTH_DAYS) state.notes.push(`Contrato ${c.contractId}: sueldo ${monthly.toFixed(0)} por ${d} días (${from} a ${to})`);
        }
        state.values.set(`DIAS:${c.contractId}`, new Dec(days));
        maxDays = Math.max(maxDays, days);
      }
      state.values.set('DIAS_TRABAJADOS', new Dec(Math.min(maxDays, COMMERCIAL_MONTH_DAYS)));
    },
  };

  /**
   * CT-01L (LM-5): licencias médicas del período, desde la Clase LIC alimentada por el módulo de
   * Licencias Médicas. En el Código del Trabajo el subsidio reemplaza la remuneración de los días
   * de licencia: se descuentan con el mismo criterio de días comerciales de CT-01. El empleador
   * paga los días de carencia solo con obligación legal o pactada, y el complemento por tope solo
   * pactado. Días y subsidio referencial son informativos: el subsidio lo paga la entidad
   * pagadora, nunca se registra como remuneración pagada por el empleador.
   */
  const ct01l: PayrollAlgorithm = {
    code: 'CT-01L', version: 2, regimes: CT, dependsOn: ['CT-01'],
    description: 'Licencias médicas: ajuste de días subsidiados, carencia y complemento pagados por el empleador con obligación; días y subsidio informativos',
    async run({ ctx, state, params }) {
      const codes = new Set(state.info.get('EARNING_CODES')!.split(','));
      const conceptFlags = async (code: string) => {
        const f = await deps.prisma.payrollConcept.findUnique({ where: { code }, select: { pensionTaxable: true, healthTaxable: true, afcTaxable: true, incomeTaxable: true } });
        return { taxable: f?.incomeTaxable ?? false, incomeTaxable: f?.incomeTaxable ?? false, pensionable: f?.pensionTaxable ?? false, healthTaxable: f?.healthTaxable ?? false, unemploymentTaxable: f?.afcTaxable ?? false };
      };
      const complementConcept = await deps.prisma.payrollConcept.findUnique({ where: { code: 'LICENCIA_MEDICA_COMPLEMENTO_TOPE' }, select: { pensionTaxable: true, healthTaxable: true, afcTaxable: true, incomeTaxable: true, treatmentValidatedAt: true, treatmentValidationRef: true } });
      const advanceFlags = await conceptFlags('LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO');
      const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
      const calendarDays = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
      for (const c of state.contracts) {
        const leaves = await deps.reader.instances('LIC.MEDICA', { contractId: c.contractId }, c.from, c.to, ctx.asOf);
        if (!leaves.length) continue;
        const bySource = async (code: string) => new Map((await deps.reader.instances(code, { contractId: c.contractId }, c.from, c.to, ctx.asOf)).map((r) => [r.sourceId, r]));
        const [carencia, carenciaPaid, complement, subsidy, responsible, valuation, advance] = await Promise.all(
          ['LIC.MEDICA_CARENCIA_DIAS', 'LIC.MEDICA_CARENCIA_EMPLEADOR', 'LIC.MEDICA_COMPLEMENTO_DIARIO', 'LIC.MEDICA_SUBSIDIO_DIARIO', 'LIC.MEDICA_RESPONSABLE', 'LIC.MEDICA_VALORIZACION', 'LIC.MEDICA_ANTICIPO'].map(bySource));
        const monthly = new Dec(String(c.baseSalary));
        const segs = (state.segments ?? []).filter((s) => s.contractId === c.contractId);
        // Splitter: los días de [a, b] se valorizan con el sueldo vigente en cada segmento (no el del cierre).
        const valued = (a: string, b: string, cap: number) => {
          let left = cap;
          const parts = (segs.length ? rangeParts(segs, a, b) : [{ segment: null, from: a, to: b, days: commercialDays(a, b) }]).map((p) => {
            const days = Math.min(p.days, Math.max(left, 0));
            left -= days;
            const v = p.segment?.values['CTR.SUELDO_BASE'];
            return { ...p, days, monthly: v ? new Dec(v.value.value as string) : monthly };
          }).filter((p) => p.days > 0);
          const days = parts.reduce((s, p) => s + p.days, 0);
          const single = parts.every((p) => p.monthly.equals(parts[0]?.monthly ?? monthly));
          const amount = single && parts.length ? peso(prorate(parts[0].monthly, days)) : peso(parts.reduce((s, p) => s.plus(p.monthly.times(p.days).dividedBy(COMMERCIAL_MONTH_DAYS)), ZERO()));
          return {
            days, amount, base: single ? parts[0]?.monthly ?? monthly : null,
            text: single ? `sueldo base mensual × ${days} / 30 días` : parts.map((p) => `${p.monthly.toFixed(0)} × ${p.days}/30 (${p.from} a ${p.to})`).join(' + '),
            shares: parts.filter((p) => p.segment).map((p) => ({ segmentId: p.segment!.id, weight: p.monthly.times(p.days) })),
          };
        };
        let remaining = Number(state.values.get(`DIAS:${c.contractId}`) ?? 0);
        for (const lic of leaves) {
          const id = lic.sourceId!, from = lic.validFrom > c.from ? lic.validFrom : c.from, to = lic.validTo && lic.validTo < c.to ? lic.validTo : c.to;
          if (from > to) continue;
          const calDays = calendarDays(from, to);
          const leaveValue = valued(from, to, remaining);
          const commDays = leaveValue.days;
          remaining -= commDays;
          const carN = Number(carencia.get(id)?.value.value ?? 0);
          const carFrom = lic.validFrom, carTo = carN > 0 ? addDays(lic.validFrom, carN - 1) : null;
          const cf = carTo && carFrom <= to && carTo >= from ? (carFrom > from ? carFrom : from) : null, ct = cf ? (carTo! < to ? carTo! : to) : null;
          const carValue = cf ? valued(cf, ct!, Number.MAX_SAFE_INTEGER) : null;
          const carCal = cf ? calendarDays(cf, ct!) : 0, carComm = carValue?.days ?? 0;
          const subsidized = calDays - carCal;
          const records = [lic.recordId, ...[carencia, carenciaPaid, complement, subsidy, responsible, valuation, advance].map((m) => m.get(id)?.recordId).filter((x): x is string => !!x)];
          const trace = { sourceRecordId: id, dataItemCode: 'LIC.MEDICA', dataRecordIds: records, origin: 'SYSTEM_CALCULATION' as const, contractId: c.contractId };
          const valState = String(valuation.get(id)?.value.value ?? 'SIN_VALORIZAR');
          // Línea de días (informativa): cantidad = días del período; base = días subsidiados; tasa = días de carencia.
          state.lines.push({ ...trace, conceptCode: 'LICENCIA_MEDICA_DIAS', amount: ZERO(), informative: true, quantity: new Dec(calDays), base: new Dec(subsidized), rate: new Dec(carCal), formula: `Licencia del ${lic.validFrom} al ${lic.validTo}: ${calDays} días en el período (${from} a ${to}); ${carCal} de carencia y ${subsidized} subsidiados` });
          if (String(responsible.get(id)?.value.value ?? '') === 'EMPLEADOR') { state.notes.push(`Licencia ${id}: continuidad remuneracional, sin ajuste de remuneración`); continue; }
          if (commDays > 0) {
            state.lines.push({ ...trace, conceptCode: 'LICENCIA_MEDICA_AJUSTE', amount: leaveValue.amount.negated(), ...EARNING_FLAGS, base: leaveValue.base, quantity: new Dec(commDays), segmentShares: leaveValue.shares,
              formula: `− ${leaveValue.text} de licencia (${from} a ${to}; el subsidio reemplaza la remuneración)` });
          }
          let paid = ZERO();
          if (carValue && carComm > 0 && carenciaPaid.get(id)?.value.value === true) {
            const amount = carValue.amount;
            paid = paid.plus(amount);
            state.lines.push({ ...trace, conceptCode: 'LICENCIA_MEDICA_CARENCIA', amount, ...EARNING_FLAGS, base: carValue.base, quantity: new Dec(carComm), segmentShares: carValue.shares, formula: `${carValue.text} de carencia pagados por obligación legal o pactada (${cf} a ${ct})` });
          }
          const compDaily = new Dec(String(complement.get(id)?.value.value ?? 0));
          if (compDaily.greaterThan(0) && subsidized > 0 && !complementConcept?.treatmentValidatedAt) {
            // LM-7: sin tratamiento previsional y tributario validado no se aplica automáticamente (bloquea el cierre).
            params.block(`Licencia ${id}: complemento de la brecha (${peso(compDaily.times(subsidized)).toFixed(0)}) pendiente de parametrización validada del tratamiento previsional y tributario de LICENCIA_MEDICA_COMPLEMENTO_TOPE`);
          } else if (compDaily.greaterThan(0) && subsidized > 0) {
            const amount = peso(compDaily.times(subsidized));
            paid = paid.plus(amount);
            state.lines.push({ ...trace, conceptCode: 'LICENCIA_MEDICA_COMPLEMENTO_TOPE', amount, rate: compDaily, quantity: new Dec(subsidized), formula: `complemento diario por obligación ${compDaily.toFixed(4)} × ${subsidized} días subsidiados (obligación y cobertura en la valorización ${valState}; tratamiento validado: ${complementConcept?.treatmentValidationRef ?? 's/r'})`,
              taxable: complementConcept?.incomeTaxable ?? true, incomeTaxable: complementConcept?.incomeTaxable ?? true, pensionable: complementConcept?.pensionTaxable ?? false,
              healthTaxable: complementConcept?.healthTaxable ?? false, unemploymentTaxable: complementConcept?.afcTaxable ?? false });
          }
          if (paid.greaterThan(0)) state.lines.push({ ...trace, conceptCode: 'LICENCIA_MEDICA_APORTE_EMPLEADOR', amount: paid, informative: true, formula: 'Informativo: carencia y complemento pagados por el empleador en este período (ya incluidos en sus conceptos)' });
          const daily = new Dec(String(subsidy.get(id)?.value.value ?? 0));
          if (daily.greaterThan(0) && subsidized > 0 && advance.get(id)?.value.value === true) {
            // LM-5A: convenio de anticipo: el empleador paga el subsidio (recuperable de la entidad, no es aporte).
            state.lines.push({ ...trace, conceptCode: 'LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO', amount: peso(daily.times(subsidized)), ...advanceFlags, rate: daily, quantity: new Dec(subsidized),
              formula: `subsidio diario ${daily.toFixed(2)} × ${subsidized} días anticipado por convenio con la entidad pagadora (recuperable; ${valState})` });
          } else if (daily.greaterThan(0) && subsidized > 0) {
            state.lines.push({ ...trace, conceptCode: 'LICENCIA_MEDICA_SUBSIDIO_REFERENCIAL', amount: peso(daily.times(subsidized)), informative: true, rate: daily, quantity: new Dec(subsidized),
              formula: `Informativo, no pagado por el empleador: subsidio diario ${daily.toFixed(2)} × ${subsidized} días (${valState})` });
          }
          if (valState === 'SIN_VALORIZAR') state.notes.push(`Licencia ${id}: sin valorización; se descuenta el reposo y no se calculan carencia ni complemento`);
        }
      }
      for (const code of ['LICENCIA_MEDICA_AJUSTE', 'LICENCIA_MEDICA_CARENCIA', 'LICENCIA_MEDICA_COMPLEMENTO_TOPE', 'LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO']) codes.add(code);
      state.info.set('EARNING_CODES', [...codes].join(','));
    },
  };

  /**
   * CT-02 v2 · Horas extraordinarias (art. 32) y semana corrida (art. 45): reglas legales propias, no fórmulas genéricas.
   * - Horas: declaración de asistencia ASI.HORAS_EXTRA de cada contrato; valor = sueldo convenido (o IMM si es menor,
   *   proporcional a la jornada) × 7 / (30 × jornada semanal) × 1,5.
   * - Semana corrida: suma de las líneas del contrato cuyos conceptos están marcados «integra la base de la semana
   *   corrida» / días efectivamente trabajados (ASI.DIAS_TRABAJADOS) × domingos y festivos con contrato en el período.
   *   Sin días trabajados declarados, el cálculo se bloquea (nunca se supone un divisor).
   * Ambas son remuneración (art. 42): imponibles y tributables, y entran a la base de la gratificación.
   */
  const specialEarnings: PayrollAlgorithm['run'] = async ({ ctx, state, params }) => {
    const codes = new Set(state.info.get('EARNING_CODES')!.split(','));
    let snapshot: Awaited<ReturnType<typeof loadDataSnapshot>> | null = null;
    // Sin lector de Clases de Datos con ventana (pruebas unitarias de otros pasos) no hay declaraciones de asistencia.
    const canRead = typeof (deps.reader as { window?: unknown } | undefined)?.window === 'function';
    const declared = async (item: string, contractId: string) => {
      if (!canRead) return null;
      snapshot ??= await loadDataSnapshot(deps.prisma, deps.reader, ctx.employeeId, `${ctx.period.year}-${String(ctx.period.month).padStart(2, '0')}`, ctx.asOf);
      return snapshot.records.find((r) => r.itemCode === item && r.contractId === contractId && r.validFrom === ctx.period.start) ?? null;
    };
    const rules: Array<Record<string, unknown>> = [];
    let holidays: string[] | null = null;
    for (const c of state.contracts) {
      // Horas extraordinarias.
      const he = await declared('ASI.HORAS_EXTRA', c.contractId);
      const hours = he ? Number(he.value) : 0;
      if (hours > 0) {
        const weekly = c.weeklyHours ? Number(c.weeklyHours) : 0;
        const twice = state.lines.filter((l) => l.contractId === c.contractId && l.overtimeLike).map((l) => l.conceptCode);
        if (twice.length) { params.block(`Horas extraordinarias del contrato ${c.contractId} informadas dos veces: declaración de asistencia (${hours} h) y novedad o fórmula de ${[...new Set(twice)].join(', ')}. Deje solo una fuente`); continue; }
        if (!(weekly > 0)) { params.block(`Horas extraordinarias del contrato ${c.contractId}: sin jornada semanal pactada (CTR.JORNADA_SEMANAL) no se determina el valor de la hora`); continue; }
        const imm = await params.required('IMM_GENERAL', ctx.period.end, 'Horas extraordinarias (base mínima, art. 32 inc. 3)');
        if (!imm) continue;
        const v = overtimeHourValue({ monthlySalary: new Dec(c.baseSalary.toString()), weeklyHours: weekly, imm, maxWeeklyHours: ctMaxWeeklyHours(ctx.period.end) });
        const amount = peso(v.overtime.times(hours));
        codes.add('HORAS_EXTRAORDINARIAS');
        state.lines.push({ conceptCode: 'HORAS_EXTRAORDINARIAS', amount, contractId: c.contractId, origin: 'SYSTEM_CALCULATION', sourceRecordId: he!.recordId, ...EARNING_FLAGS,
          dataItemCode: 'ASI.HORAS_EXTRA', dataRecordIds: [he!.recordId], base: v.base, quantity: new Dec(hours), rate: v.overtime,
          formula: `${hours} h × ${v.base.toFixed(0)}${v.floorApplied ? ' (ingreso mínimo: el sueldo convenido es inferior)' : ' (sueldo convenido)'} × 7 / (30 × ${weekly} h) × 1,5 — art. 32 CT` });
        rules.push({ contractId: c.contractId, concept: 'HORAS_EXTRAORDINARIAS', hours, weeklyHours: weekly, base: v.base.toFixed(0), hourly: v.hourly.toFixed(4), overtimeHour: v.overtime.toFixed(4), floorApplied: v.floorApplied, amount: amount.toFixed(0) });
        if (hours > 12 * 5) state.notes.push(`Contrato ${c.contractId}: ${hours} horas extraordinarias declaradas; el art. 31 las limita a 2 por día (verifique la declaración)`);
      }
      // Semana corrida.
      const variableLines = state.lines.filter((l) => l.contractId === c.contractId && !l.employerCost && l.weeklyRestBase && codes.has(l.conceptCode));
      const variable = variableLines.reduce((s, l) => s.plus(l.amount), ZERO());
      if (variable.lessThanOrEqualTo(0)) continue;
      const wd = await declared('ASI.DIAS_TRABAJADOS', c.contractId);
      if (!wd) { params.block(`Semana corrida del contrato ${c.contractId}: hay remuneración variable que integra su base (${variable.toFixed(0)}) pero falta la declaración de días efectivamente trabajados del período (ASI.DIAS_TRABAJADOS)`); continue; }
      const worked = Number(wd.value);
      holidays ??= (await deps.prisma.calendarHoliday.findMany({ where: { active: true, scope: 'NACIONAL', date: { gte: new Date(`${ctx.period.start}T00:00:00.000Z`), lte: new Date(`${ctx.period.end}T00:00:00.000Z`) } }, select: { date: true } })).map((h) => h.date.toISOString().slice(0, 10));
      const from = c.from > ctx.period.start ? c.from : ctx.period.start, to = c.to && c.to < ctx.period.end ? c.to : ctx.period.end;
      const rest = sundaysAndHolidays(from, to, holidays);
      const amount = weeklyRestPay(variable, worked, rest.total);
      rules.push({ contractId: c.contractId, concept: 'SEMANA_CORRIDA', variable: variable.toFixed(0), concepts: [...new Set(variableLines.map((l) => l.conceptCode))], workedDays: worked, sundays: rest.sundays, holidays: rest.holidays, amount: amount.toFixed(0), from, to });
      if (amount.lessThanOrEqualTo(0)) { if (!(worked > 0)) state.notes.push(`Semana corrida del contrato ${c.contractId}: 0 días trabajados declarados, sin promedio diario`); continue; }
      codes.add('SEMANA_CORRIDA');
      state.lines.push({ conceptCode: 'SEMANA_CORRIDA', amount, contractId: c.contractId, origin: 'SYSTEM_CALCULATION', sourceRecordId: wd.recordId, ...EARNING_FLAGS,
        dataItemCode: 'ASI.DIAS_TRABAJADOS', dataRecordIds: [wd.recordId], base: variable, quantity: new Dec(rest.total), rate: new Dec(worked),
        formula: `${variable.toFixed(0)} variable / ${worked} días trabajados × ${rest.total} domingos y festivos (${rest.sundays} + ${rest.holidays}, ${from} a ${to}) — art. 45 CT` });
    }
    if (rules.length) state.rules?.set('CT-02', rules);
    state.info.set('EARNING_CODES', [...codes].join(','));
  };

  const ct02: PayrollAlgorithm = {
    code: 'CT-02', version: 2, regimes: CT, dependsOn: ['CT-01', 'CT-01L', 'CORE-FORMULAS'],
    description: 'Remuneraciones con regla legal propia antes de la gratificación: horas extraordinarias (art. 32, 50 % de recargo sobre el sueldo convenido o el ingreso mínimo) y semana corrida (art. 45, promedio diario de lo variable × domingos y festivos); luego gratificación según la modalidad pactada (D8): art. 50 mensual (25 % con tope de 4,75 IMM anual); art. 47 se liquida anualmente',
    async run(args) {
      await specialEarnings(args);
      const { ctx, state, params } = args;
      const primary = state.contracts.find((c) => c.isPrimary)!;
      const mode = text(ctx.contracts.find((c) => c.contractId === primary.contractId)!.values, 'CTR.GRATIF_MODALIDAD');
      if (mode !== 'ART_50') {
        state.notes.push(mode === 'ART_47' ? 'Gratificación art. 47: se determina con la utilidad líquida del ejercicio (anual); sin anticipo mensual pactado' : 'Gratificación no calculada: modalidad no configurada en el contrato (D8)');
        return;
      }
      const codes = new Set(state.info.get('EARNING_CODES')!.split(','));
      const base = state.lines.filter((l) => isEarning(l, codes) && l.pensionable).reduce((s, l) => s.plus(l.amount), ZERO());
      const [rate, topImm, imm] = await Promise.all([
        params.required('GRATIF_ART50_PCT', ctx.period.end, 'Gratificación art. 50'),
        params.required('GRATIF_ART50_TOPE_IMM', ctx.period.end, 'Gratificación art. 50'),
        params.required('IMM_GENERAL', ctx.period.end, 'Gratificación art. 50 (tope)'),
      ]);
      if (!rate || !topImm || !imm) return;
      const days = state.values.get(`DIAS:${primary.contractId}`)!.toNumber();
      const cap = prorate(topImm.times(imm).dividedBy(12), days);
      const amount = peso(Dec.min(base.times(rate).dividedBy(100), cap));
      const modeValues = ctx.contracts.find((c) => c.contractId === primary.contractId)!.values;
      state.lines.push({
        conceptCode: 'GRATIFICACION', amount, contractId: primary.contractId, origin: 'SYSTEM_CALCULATION', ...EARNING_FLAGS,
        dataItemCode: 'CTR.GRATIF_MODALIDAD', dataRecordIds: rec(modeValues, 'CTR.GRATIF_MODALIDAD'), base, rate,
        formula: `mín(${rate.toString()} % × remuneraciones devengadas; 4,75 IMM / 12 = ${peso(cap).toFixed(0)}) — art. 50`,
      });
      state.notes.push(`Gratificación art. 50: ${rate.toString()} % de ${base.toFixed(0)}, tope mensual ${peso(cap).toFixed(0)} (4,75 IMM / 12${days < 30 ? `, ${days} días` : ''})`);
    },
  };

  const ct03: PayrollAlgorithm = {
    code: 'CT-03', version: 2, regimes: CT, dependsOn: ['CT-02'],
    description: 'Remuneración imponible y tributable; bases diferenciadas con tope en UF del último día del período: AFP/salud/SIS/Ley 21.735/Ley 16.744 (tope AFP y salud) y AFC por contrato (tope AFC); sin UF o tope vigente la base no se determina (nunca se usa la remuneración sin tope)',
    async run({ ctx, state, params }) {
      const codes = new Set(state.info.get('EARNING_CODES')!.split(','));
      const earn = state.lines.filter((l) => isEarning(l, codes));
      const sum = (pick: (l: OutLine) => boolean | undefined) => earn.filter(pick).reduce((s, l) => s.plus(l.amount), ZERO());
      const pension = sum((l) => l.pensionable), health = sum((l) => l.healthTaxable), afc = sum((l) => l.unemploymentTaxable), income = sum((l) => l.incomeTaxable);
      // UF del último día del mes de la remuneración (DL 3.500 art. 16; Ley 19.728 art. 6; la Ley 16.744 y la
      // Ley 21.735 cotizan sobre la misma remuneración imponible con tope): versión aprobada vigente a esa fecha.
      const ufDate = ctx.period.end;
      const [uf, capAfpUf, capAfcUf] = await Promise.all([
        params.required('UF', ufDate, 'Topes imponibles'),
        params.required('TOPE_IMPONIBLE_AFP_SALUD_UF', ufDate, 'Tope imponible AFP y salud'),
        params.required('TOPE_IMPONIBLE_AFC_UF', ufDate, 'Tope imponible seguro de cesantía'),
      ]);
      const capAfp = uf && capAfpUf ? peso(capAfpUf.times(uf)) : null;
      const capAfc = uf && capAfcUf ? peso(capAfcUf.times(uf)) : null;
      state.values.set('IMPONIBLE', pension);
      state.values.set('TRIBUTABLE_BRUTO', income);
      if (uf) state.values.set('UF', uf);
      const missing = (cap: string | null) => [!uf && `UF al ${ufDate}`, cap].filter(Boolean).join(' y ');
      if (capAfp) {
        state.values.set('IMPONIBLE_TOPADO', Dec.min(pension, capAfp));
        state.values.set('SALUD_BASE', Dec.min(health, capAfp));
        if (pension.greaterThan(capAfp)) state.notes.push(`Imponible ${pension.toFixed(0)} topado en ${capAfp.toFixed(0)} (${capAfpUf!.toString()} UF × UF ${uf!.toString()} al ${ufDate})`);
      } else {
        // Sin tope verificable NO se usa la remuneración completa: las cotizaciones topadas quedan sin calcular (bloqueado).
        state.info.set('BASE_AFP_PENDIENTE', missing(capAfpUf ? null : 'TOPE_IMPONIBLE_AFP_SALUD_UF'));
        state.notes.push(`Base imponible topada AFP/salud no determinada (falta ${state.info.get('BASE_AFP_PENDIENTE')}): no se calculan AFP, comisión, salud, SIS, Ley 21.735, Ley 16.744, APV porcentual ni Impuesto Único; no se usa la remuneración sin tope`);
      }
      // Base AFC por contrato (para su tipo de contrato), con el tope repartido proporcionalmente.
      const parts = state.contracts.map((c) => earn.filter((l) => l.unemploymentTaxable && l.contractId === c.contractId).reduce((s, l) => s.plus(l.amount), ZERO()));
      const unassigned = afc.minus(parts.reduce((s, p) => s.plus(p), ZERO()));
      if (unassigned.greaterThan(0)) parts[0] = parts[0].plus(unassigned); // gratificación y otros del total: contrato principal
      if (capAfc) {
        const capped = allocateCap(parts, capAfc);
        state.contracts.forEach((c, i) => state.values.set(`AFC_BASE:${c.contractId}`, capped[i]));
        if (afc.greaterThan(capAfc)) state.notes.push(`Imponible AFC ${afc.toFixed(0)} topado en ${capAfc.toFixed(0)} (${capAfcUf!.toString()} UF × UF ${uf!.toString()} al ${ufDate})`);
      } else {
        state.info.set('BASE_AFC_PENDIENTE', missing(capAfcUf ? null : 'TOPE_IMPONIBLE_AFC_UF'));
        state.notes.push(`Base AFC topada no determinada (falta ${state.info.get('BASE_AFC_PENDIENTE')}): no se calcula el seguro de cesantía; no se usa la remuneración sin tope`);
      }
      // Bases diferenciadas, para auditoría y reliquidación (traza inmutable de la liquidación).
      const fmt = (d: Decimal | undefined | null) => (d === undefined || d === null ? null : d.toFixed(0));
      state.rules?.set('CT-03', [{
        ufDate, uf: uf?.toString() ?? null,
        caps: { afpSaludUf: capAfpUf?.toString() ?? null, afpSalud: fmt(capAfp), afcUf: capAfcUf?.toString() ?? null, afc: fmt(capAfc) },
        bases: {
          imponibleSinTope: fmt(pension), afp: fmt(state.values.get('IMPONIBLE_TOPADO')), salud: fmt(state.values.get('SALUD_BASE')),
          sisLey21735Ley16744: fmt(state.values.get('IMPONIBLE_TOPADO')), afcSinTope: fmt(afc),
          afcPorContrato: Object.fromEntries(state.contracts.map((c) => [c.contractId, fmt(state.values.get(`AFC_BASE:${c.contractId}`))])),
          tributableBruto: fmt(income),
        },
        rule: 'AFP, comisión, SIS, Ley 21.735 (CCI, CEV, CRP) y Ley 16.744 sobre mín(imponible; tope AFP/salud); salud sobre mín(afecto a salud; tope AFP/salud); AFC por contrato con el tope AFC repartido; sin UF o tope vigente: base no determinada y cálculo bloqueado',
      }]);
    },
  };

  const ct04: PayrollAlgorithm = {
    code: 'CT-04', version: 1, regimes: CT, dependsOn: ['CT-03'],
    description: 'AFP: cotización obligatoria y comisión de la AFP sobre el imponible topado',
    async run({ ctx, state, params }) {
      const afpId = ref(ctx.employee, 'PRE.AFP')!;
      if (ctx.employee['PRE.TRABAJO_PESADO']?.value.value === true) {
        params.block('Trabajo pesado: la sobrecotización (Ley 19.404) no tiene parámetro en el catálogo legal; no se calcula sin su tasa oficial');
      }
      const base = state.values.get('IMPONIBLE_TOPADO');
      if (!base) { state.notes.push('AFP y comisión no calculadas: base imponible topada no determinada (CT-03)'); return; }
      const [rate, commission] = await Promise.all([
        params.required('AFP_COTIZACION_OBLIGATORIA_PCT', ctx.period.end, 'Cotización AFP'),
        params.required('AFP_COMISION_PCT', ctx.period.end, 'Comisión AFP', afpId),
      ]);
      const afp = rate ? pct(base, rate) : ZERO();
      const com = commission ? pct(base, commission) : ZERO();
      const afpRec = rec(ctx.employee, 'PRE.AFP');
      state.lines.push(
        legal('AFP', afp, null, { dataItemCode: 'PRE.AFP', dataRecordIds: afpRec, base, rate: rate ?? null, formula: 'imponible topado × cotización obligatoria' }),
        legal('AFP_COMISION', com, null, { dataItemCode: 'PRE.AFP', dataRecordIds: afpRec, base, rate: commission ?? null, formula: 'imponible topado × comisión de la AFP' }),
      );
      state.values.set('AFP_TRABAJADOR', afp.plus(com));
    },
  };

  const ct05: PayrollAlgorithm = {
    code: 'CT-05', version: 1, regimes: CT, dependsOn: ['CT-03'],
    description: 'Salud: 7 % legal sobre el imponible topado (Fonasa); Isapre: el mayor entre el 7 % y el plan pactado en UF (adicional voluntario)',
    async run({ ctx, state, params }) {
      const base = state.values.get('SALUD_BASE');
      if (!base) { state.notes.push('Salud no calculada: base de salud topada no determinada (CT-03)'); return; }
      const rate = await params.required('SALUD_COTIZACION_PCT', ctx.period.end, 'Cotización de salud');
      const legalAmount = rate ? pct(base, rate) : ZERO();
      const inst = await deps.prisma.healthInstitution.findUnique({ where: { id: ref(ctx.employee, 'SAL.INSTITUCION')! }, select: { type: true } });
      state.lines.push(legal('SALUD', legalAmount, null, { dataItemCode: 'SAL.INSTITUCION', dataRecordIds: rec(ctx.employee, 'SAL.INSTITUCION'), base, rate: rate ?? null, formula: 'imponible topado × cotización legal de salud' }));
      state.values.set('SALUD_LEGAL', legalAmount);
      if (inst?.type === 'ISAPRE') {
        const planUf = num(ctx.employee, 'SAL.PLAN_UF');
        const uf = state.values.get('UF');
        if (!planUf) { state.notes.push('Isapre sin plan pactado en UF: se aplica el 7 % legal'); return; }
        if (!uf) return;
        const extra = peso(planUf.times(uf)).minus(legalAmount);
        if (extra.greaterThan(0)) state.lines.push(legal('SALUD_ADICIONAL', extra, null, { dataItemCode: 'SAL.PLAN_UF', dataRecordIds: rec(ctx.employee, 'SAL.PLAN_UF'), base: planUf, rate: uf, formula: 'plan pactado en UF × valor UF − cotización legal' }));
      }
    },
  };

  const ct06: PayrollAlgorithm = {
    code: 'CT-06', version: 1, regimes: CT, dependsOn: ['CT-03'],
    description: 'Seguro de cesantía (Ley 19.728) por contrato: tasa según tipo de contrato y años de la relación laboral (límite de 11 años por relación), trabajador y empleador',
    async run({ ctx, state, params }) {
      let worker = ZERO();
      // PROC-002: regla aplicada por contrato. El saldo y los giros de la Cuenta Individual no
      // condicionan la obligación de cotizar: no son antecedentes del procedimiento.
      const rules: Array<Record<string, unknown>> = [];
      state.rules?.set('CT-06', rules);
      const optional = async (code: string) => { try { return await params.number(code, ctx.period.end); } catch { return null; } };
      for (const c of state.contracts) {
        // PROC-001: un contrato excluido por la versión vigente del procedimiento no cotiza.
        const gate = state.applicability?.get('CT-06')?.contracts.find((x) => x.contractId === c.contractId);
        if (gate && !gate.applicable) { state.notes.push(`Seguro de cesantía no aplica al contrato ${c.contractId}: ${gate.reason ?? 'excluido'}`); rules.push({ contractId: c.contractId, branch: 'EXCLUIDO', reason: gate.reason, applicability: { versionId: state.applicability?.get('CT-06')?.versionId, applicable: false } }); continue; }
        const base = state.values.get(`AFC_BASE:${c.contractId}`);
        if (!base) { rules.push({ contractId: c.contractId, branch: 'BASE NO DETERMINADA', reason: `tope AFC sin ${state.info.get('BASE_AFC_PENDIENTE') ?? 'base'}` }); continue; }
        const type = state.info.get(`TIPO:${c.contractId}`);
        const values = ctx.contracts.find((x) => x.contractId === c.contractId)!.values;
        const start = (values['CTR.FECHA_INICIO']?.value.value as string | undefined) ?? c.from;
        // Límite de 11 años por RELACIÓN laboral (no por contrato ni por antigüedad reconocida).
        const relStart = values['CTR.INICIO_RELACION']?.value.value as string | undefined;
        const continuity = (values['CTR.CONTINUIDAD']?.value.value as string | undefined) ?? null;
        const from = relStart ?? start;
        const years = completedYears(from, ctx.period.end);
        const rule: Record<string, unknown> = {
          contractId: c.contractId, contractType: type || null, contractStart: start, relationshipStart: from,
          relationshipSource: relStart ? 'CTR.INICIO_RELACION' : 'CTR.FECHA_INICIO (inicio de relación no integrado)', continuity, yearsInRelationship: years,
          note: 'El saldo y los giros de la Cuenta Individual de Cesantía no condicionan la cotización',
        };
        rules.push(rule);
        if (gate) rule.applicability = { versionId: state.applicability?.get('CT-06')?.versionId, applicable: true };
        let w: string, e: string, fcs: string | null = null;
        if (type === 'INDEFINIDO') {
          // Continuidad no acreditada: si cambia la rama del límite, no se supone.
          if (continuity === 'NO_ACREDITADA' && (completedYears(start, ctx.period.end) >= 11) !== (years >= 11)) {
            rule.branch = 'NO VERIFICABLE';
            params.block(`Seguro de cesantía: continuidad de la relación laboral no acreditada para el contrato ${c.contractId} (el límite de 11 años depende de ella); registre el motivo del contrato`);
            continue;
          }
          const eleven = years >= 11;
          w = eleven ? 'AFC_TRABAJADOR_INDEFINIDO_11_ANIOS_PCT' : 'AFC_TRABAJADOR_INDEFINIDO_PCT';
          e = eleven ? 'AFC_EMPLEADOR_INDEFINIDO_11_ANIOS_PCT' : 'AFC_EMPLEADOR_INDEFINIDO_PCT';
          fcs = eleven ? null : 'AFC_EMPLEADOR_INDEFINIDO_FCS_PCT';
          rule.branch = eleven ? 'INDEFINIDO — 11 o más años en la relación laboral' : 'INDEFINIDO — menos de 11 años en la relación laboral';
        } else if (type === 'PLAZO_FIJO' || type === 'POR_OBRA_O_FAENA') {
          w = 'AFC_TRABAJADOR_PLAZO_FIJO_PCT';
          e = 'AFC_EMPLEADOR_PLAZO_FIJO_PCT';
          fcs = 'AFC_EMPLEADOR_PLAZO_FIJO_FCS_PCT';
          rule.branch = `${type} — plazo, obra o faena`;
        } else {
          rule.branch = 'SIN REGLA';
          params.block(`Seguro de cesantía: el tipo de contrato ${type || '(sin tipo)'} no tiene regla de cotización`);
          continue;
        }
        const [wr, er] = await Promise.all([
          params.required(w, ctx.period.end, 'Seguro de cesantía (trabajador)'),
          params.required(e, ctx.period.end, 'Seguro de cesantía (empleador)'),
        ]);
        const wa = wr ? pct(base, wr) : ZERO();
        Object.assign(rule, { base: base.toFixed(0), workerParameter: w, employerParameter: e, workerRate: wr?.toString() ?? null, employerRate: er?.toString() ?? null, worker: wa.toFixed(0), employer: er ? pct(base, er).toFixed(0) : null });
        // Destino del aporte del empleador: Cuenta Individual y Fondo de Cesantía Solidario (informativo).
        if (er) {
          const fr = rule.branch === 'INDEFINIDO — 11 o más años en la relación laboral' ? er : fcs ? await optional(fcs) : null;
          rule.employerDestination = fr && fr.lessThanOrEqualTo(er)
            ? { fondoSolidarioRate: fr.toString(), cuentaIndividualRate: er.minus(fr).toString(), fondoSolidario: pct(base, fr).toFixed(0), cuentaIndividual: pct(base, er).minus(pct(base, fr)).toFixed(0), parameter: rule.branch === 'INDEFINIDO — 11 o más años en la relación laboral' ? e : fcs }
            : { detail: `Sin desglose: falta el parámetro aprobado ${fcs} (el total del empleador no cambia)` };
        }
        const cv = ctx.contracts.find((x) => x.contractId === c.contractId)!.values;
        const tr = { dataItemCode: 'CTR.CALIDAD', dataRecordIds: rec(cv, 'CTR.CALIDAD', 'CTR.FECHA_INICIO'), base };
        if (wa.greaterThan(0)) state.lines.push(legal('AFC', wa, c.contractId, { ...tr, rate: wr, formula: `base AFC × tasa trabajador (${type})` }));
        if (er) state.lines.push(employer('AFC_EMPLEADOR', pct(base, er), c.contractId, { ...tr, rate: er, formula: `base AFC × tasa empleador (${type})` }));
        worker = worker.plus(wa);
      }
      state.values.set('AFC_TRABAJADOR', worker);
    },
  };

  const ct07: PayrollAlgorithm = {
    code: 'CT-07', version: 1, regimes: CT, dependsOn: ['CT-03'],
    description: 'Ahorro previsional voluntario con descuento por planilla: APV/cotización voluntaria régimen A o B, cuenta 2; depósitos convenidos no se descuentan',
    async run({ ctx, state, params }) {
      const products = await deps.reader.pensionSavings({ employeeId: ctx.employeeId, on: ctx.period.end, asOf: ctx.asOf });
      let regimeB = ZERO();
      for (const p of products) {
        // Escenario hipotético (no persiste): sobre una copia en memoria de los elementos del producto.
        const propuesto = ctx.whatIf?.apv?.[p.productId];
        const v = propuesto ? Object.fromEntries([...Object.entries(p.items).filter(([k]) => propuesto[k] === undefined), ...Object.entries(propuesto).filter(([, x]) => x !== null).map(([k, x]) => [k, { ...Object.values(p.items)[0], value: { kind: 'text', value: x } }])]) as typeof p.items : p.items;
        const t = (code: string) => (v[code]?.value.value as string | undefined) ?? null;
        const type = t('APV.PRODUCTO');
        if (type === 'DEPOSITO_CONVENIDO') { state.notes.push(`Depósito convenido ${p.productId}: aporte del empleador, no se descuenta al trabajador`); continue; }
        let amount: Decimal | null = null;
        if (t('APV.MODALIDAD') === 'PORCENTAJE') {
          const rate = v['APV.PORCENTAJE'] ? new Dec(t('APV.PORCENTAJE')!) : null;
          const topado = state.values.get('IMPONIBLE_TOPADO');
          if (rate && !topado) { state.notes.push(`APV ${p.productId}: porcentaje sin base imponible topada determinada (CT-03); no se descuenta`); continue; }
          amount = rate && topado ? pct(topado, rate) : null;
        } else {
          const raw = v['APV.MONTO'] ? new Dec(t('APV.MONTO')!) : null;
          const currency = (t('APV.MONEDA') ?? 'CLP').toUpperCase();
          if (raw && currency === 'UF') {
            const uf = state.values.get('UF');
            amount = uf ? peso(raw.times(uf)) : null;
          } else if (raw && ['CLP', '$', 'PESOS'].includes(currency)) amount = peso(raw);
          else if (raw) params.block(`APV ${p.productId}: moneda ${currency} sin conversión definida`);
        }
        if (!amount || amount.lessThanOrEqualTo(0)) { if (!amount) state.notes.push(`APV ${p.productId}: sin monto o porcentaje vigente`); continue; }
        const apvTrace = { dataItemCode: t('APV.MODALIDAD') === 'PORCENTAJE' ? 'APV.PORCENTAJE' : 'APV.MONTO', dataRecordIds: Object.values(v).map((x) => x.recordId), formula: t('APV.MODALIDAD') === 'PORCENTAJE' ? 'imponible topado × porcentaje pactado' : `monto pactado (${t('APV.MONEDA') ?? 'CLP'})` };
        if (type === 'CAV') { state.lines.push({ conceptCode: 'AHORRO_VOLUNTARIO', amount, contractId: null, origin: 'PERSON_MASTER', sourceRecordId: p.productId, ...apvTrace }); continue; }
        const regime = ctx.whatIf?.apvRegime?.[p.productId] ?? t('APV.REGIMEN_TRIBUTARIO');
        if (regime !== 'A' && regime !== 'B') { params.block(`APV ${p.productId}: sin régimen tributario (A o B) registrado`); continue; }
        state.lines.push({ conceptCode: regime === 'A' ? 'APV_A' : 'APV_B', amount, contractId: null, origin: 'PERSON_MASTER', sourceRecordId: p.productId, ...apvTrace });
        if (regime === 'B') regimeB = regimeB.plus(amount);
      }
      state.values.set('APV_B', regimeB);
    },
  };

  const ct07s: PayrollAlgorithm = {
    code: 'CT-07S', version: 1, regimes: CT, dependsOn: ['CT-03'],
    description: 'Cuotas sindicales y gremiales: por afiliación vigente en el período, la cuota aprobada vigente en cada tramo (pesos, porcentaje sobre la base definida o UF) y la regla de mes parcial de la cuota',
    async run({ ctx, state, params }) {
      const codes = new Set(state.info.get('EARNING_CODES')!.split(','));
      const primary = state.contracts.find((c) => c.isPrimary);
      const conceptIds = new Map<string, string | null>();
      const conceptOf = async (code: string) => {
        if (!conceptIds.has(code)) conceptIds.set(code, (await deps.prisma.payrollConcept.findUnique({ where: { code }, select: { id: true, type: true } }))?.id ?? null);
        return conceptIds.get(code)!;
      };
      for (const c of state.contracts) {
        const rows = await deps.reader.instances('SIN.AFILIACION', { contractId: c.contractId }, c.from, c.to, ctx.asOf);
        if (!rows.length) continue;
        const byKey = async (code: string) => new Map((await deps.reader.instances(code, { contractId: c.contractId }, c.from, c.to, ctx.asOf)).map((r) => [`${r.instanceKey}|${r.validFrom}`, r]));
        const [tipo, valor, base, concepto, clase] = await Promise.all(['SIN.CUOTA_TIPO', 'SIN.CUOTA_VALOR', 'SIN.CUOTA_BASE', 'SIN.CONCEPTO', 'SIN.CUOTA_CLASE'].map(byKey));
        // Bases por contrato (los haberes sin contrato, como la gratificación del total, van al principal).
        const mine = state.lines.filter((l) => isEarning(l, codes) && (l.contractId === c.contractId || (l.contractId === null && c.isPrimary)));
        const imponible = mine.filter((l) => l.pensionable).reduce((s, l) => s.plus(l.amount), ZERO());
        const totalImponible = state.values.get('IMPONIBLE') ?? ZERO(), topado = state.values.get('IMPONIBLE_TOPADO');
        const bases: Record<string, Decimal | undefined> = {
          IMPONIBLE: imponible, TOTAL_HABERES: mine.reduce((s, l) => s.plus(l.amount), ZERO()),
          SUELDO_BASE: mine.filter((l) => l.conceptCode === 'SUELDO_BASE' || l.conceptCode === 'LICENCIA_MEDICA_AJUSTE').reduce((s, l) => s.plus(l.amount), ZERO()),
          // Sin tope determinado (CT-03) la base topada no existe: la cuota porcentual sobre ella se bloquea.
          IMPONIBLE_TOPADO: !topado ? undefined : totalImponible.greaterThan(0) ? peso(topado.times(imponible).dividedBy(totalImponible)) : ZERO(),
        };
        const instances = new Map<string, typeof rows>();
        for (const r of rows) instances.set(r.instanceKey ?? r.sourceId ?? '', [...(instances.get(r.instanceKey ?? r.sourceId ?? '') ?? []), r]);
        for (const [key, segs] of instances) {
          segs.sort((a, b) => a.validFrom.localeCompare(b.validFrom));
          const affiliationId = segs[0].sourceId!, org = String(segs[0].value.value);
          let amount = ZERO();
          const parts: string[] = [];
          const records: string[] = [];
          let coveredDays = 0;
          for (const [i, s] of segs.entries()) {
            const k = `${key}|${s.validFrom}`;
            const from = s.validFrom > c.from ? s.validFrom : c.from, to = s.validTo && s.validTo < c.to ? s.validTo : c.to;
            if (from > to) continue;
            const days = commercialDays(from, to);
            coveredDays += days;
            const type = String(tipo.get(k)?.value.value ?? ''), value = new Dec(String(valor.get(k)?.value.value ?? 0));
            const [pctBase, partial, ufDate] = String(base.get(k)?.value.value ?? '-|PROPORCIONAL|FIN_PERIODO').split('|');
            let monthly: Decimal | null = null;
            if (type === 'PESOS') monthly = value;
            else if (type === 'PORCENTAJE') { const b = bases[pctBase]; if (!b) { params.block(`Cuota ${org}: base porcentual ${pctBase} no definida`); continue; } monthly = pct(b, value); }
            else if (type === 'UF') { const uf = await params.required('UF', ufDate === 'INICIO_PERIODO' ? ctx.period.start : ctx.period.end, `Cuota ${org} en UF`); monthly = uf ? value.times(uf) : null; }
            else { params.block(`Cuota ${org}: tipo ${type || '(sin cuota vigente)'} no reconocido`); continue; }
            if (!monthly) continue;
            const isLast = i === segs.length - 1 || (segs[i + 1] && segs[i + 1].validFrom > c.to);
            const share = partial === 'PROPORCIONAL' ? monthly.times(days).dividedBy(30) : partial === 'COMPLETA' ? (isLast ? monthly : ZERO()) : null;
            if (share === null) { if (isLast) amount = amount.plus(monthly); } else amount = amount.plus(share);
            parts.push(`${type === 'PORCENTAJE' ? `${value.toString()} % de ${pctBase} ${bases[pctBase]!.toFixed(0)}` : type === 'UF' ? `${value.toString()} UF` : `$${value.toFixed(0)}`}${partial === 'PROPORCIONAL' ? ` × ${days}/30` : ''} (${from} a ${to})`);
            for (const m of [tipo, valor, base, concepto, clase]) { const r = m.get(k); if (r) records.push(r.recordId); }
            records.push(s.recordId);
          }
          // Sin cobro en mes parcial: solo si la afiliación cubre el período completo del contrato.
          const lastBase = String(base.get(`${key}|${segs[segs.length - 1].validFrom}`)?.value.value ?? '').split('|')[1];
          if (lastBase === 'SIN_COBRO' && coveredDays < commercialDays(c.from, c.to)) { state.notes.push(`Cuota ${org}: mes parcial sin cobro según la cuota aprobada`); continue; }
          amount = peso(amount);
          if (amount.lessThanOrEqualTo(0)) continue;
          const conceptCode = String(concepto.get(`${key}|${segs[0].validFrom}`)?.value.value ?? '');
          const conceptId = conceptCode ? await conceptOf(conceptCode) : null;
          if (!conceptId) { params.block(`Cuota ${org}: concepto de descuento ${conceptCode || '(sin concepto)'} inexistente`); continue; }
          state.lines.push({ conceptCode, conceptId, amount, contractId: c.contractId, origin: 'PERSON_MASTER', sourceRecordId: affiliationId, dataItemCode: 'SIN.AFILIACION', dataRecordIds: [...new Set(records)],
            formula: `Cuota ${String(clase.get(`${key}|${segs[0].validFrom}`)?.value.value ?? 'ORDINARIA').toLowerCase()} ${org}: ${parts.join(' + ')}` });
        }
      }
      void primary;
    },
  };

  const ct08: PayrollAlgorithm = {
    code: 'CT-08', version: 2, regimes: CT, dependsOn: ['CT-04', 'CT-05', 'CT-06', 'CT-07', 'CT-07S'],
    description: 'Impuesto Único: tributable menos cotizaciones obligatorias (AFP y comisión, salud legal, AFC) y APV régimen B con tope mensual; tabla mensual en pesos generada desde la tabla normativa en UTM y la UTM del período',
    async run({ ctx, state, params }) {
      const v = (k: string) => state.values.get(k) ?? ZERO();
      // Las cotizaciones obligatorias rebajan la base: si alguna base topada no se determinó, el impuesto tampoco.
      const pending = [state.info.get('BASE_AFP_PENDIENTE') !== undefined && 'AFP/salud', state.info.get('BASE_AFC_PENDIENTE') !== undefined && 'AFC'].filter(Boolean);
      if (pending.length) { state.notes.push(`Impuesto Único no calculado: base topada ${pending.join(' y ')} no determinada (CT-03); las cotizaciones obligatorias rebajan la base tributable`); return; }
      let apvB = v('APV_B');
      if (apvB.greaterThan(0)) {
        const top = await params.required('APV_B_TOPE_MENSUAL_UF', ctx.period.end, 'APV régimen B (tope tributario)');
        const uf = state.values.get('UF');
        if (top && uf) apvB = Dec.min(apvB, peso(top.times(uf)));
      }
      const base = Dec.max(ZERO(), v('TRIBUTABLE_BRUTO').minus(v('AFP_TRABAJADOR')).minus(v('SALUD_LEGAL')).minus(v('AFC_TRABAJADOR')).minus(apvB));
      state.values.set('BASE_TRIBUTABLE', base);
      // Tabla normativa (tramos en UTM, versionada solo por cambios tributarios) + UTM aprobada del mes.
      const [utm, normative] = await Promise.all([params.requiredDetail('UTM', ctx.period.start, 'Impuesto Único'), params.taxTable(ctx.period.start)]);
      // Sin UTM o sin tabla: el cálculo queda bloqueado y NO se registra un impuesto $0 por defecto.
      if (!utm || !normative) {
        state.notes.push(`Impuesto Único no calculado: falta ${[!utm && 'la UTM aprobada del período', !normative && 'la tabla normativa vigente'].filter(Boolean).join(' y ')} (cálculo bloqueado)`);
        return;
      }
      const table = monthlyTaxTable(utm.value, normative.brackets);
      const { tax, row } = incomeTaxFromTable(base, table);
      const clp = (d: Decimal | null) => (d === null ? null : d.toFixed(2));
      // Antecedentes del período para auditoría y reliquidación: quedan en la traza inmutable de la liquidación.
      state.rules?.set('CT-08', [{
        period: `${ctx.period.year}-${String(ctx.period.month).padStart(2, '0')}`,
        utm: { value: utm.value.toString(), parameterId: utm.parameterId, version: utm.version },
        normative: {
          parameterId: normative.parameterId, code: normative.code, version: normative.version,
          effectiveFrom: normative.effectiveFrom.toISOString().slice(0, 10), effectiveTo: normative.effectiveTo?.toISOString().slice(0, 10) ?? null,
          sourceName: normative.sourceName, sourceUrl: normative.sourceUrl,
        },
        table: table.map((r) => ({ order: r.order, fromUtm: r.fromUtm.toString(), toUtm: r.toUtm?.toString() ?? null, factor: r.factor.toString(), deductionUtm: r.deductionUtm.toString(), fromClp: clp(r.fromClp), toClp: clp(r.toClp), deductionClp: clp(r.deductionClp) })),
        rounding: 'Límites y rebajas en pesos con 2 decimales (UTM × valor en UTM, mitad hacia arriba); impuesto en pesos enteros (mitad hacia arriba); mínimo $0',
        base: base.toString(), bracket: row?.order ?? null, factor: row?.factor.toString() ?? null, deductionClp: row ? clp(row.deductionClp) : null, tax: tax.toString(),
      }]);
      state.lines.push(legal('IMPUESTO_UNICO', tax, null, {
        base, rate: row?.factor ?? null,
        formula: row
          ? `base tributable × ${row.factor.toString()} − ${row.deductionUtm.toString()} UTM (tramo ${row.fromUtm.toString()}–${row.toUtm?.toString() ?? 'más'} UTM; UTM $${utm.value.toFixed(0)}, rebaja $${row.deductionClp.toFixed(2)}; tabla v${normative.version})`
          : 'tabla del Impuesto Único sin tramos',
      }));
    },
  };

  const ct10: PayrollAlgorithm = {
    code: 'CT-10', version: 2, regimes: CT, dependsOn: ['CT-03'],
    description: 'Cotizaciones de cargo del empleador: SIS, Ley 21.735 (CCI, CEV, rentabilidad protegida), Ley 16.744 (básica, extraordinaria hasta 2019, adicional) y SANNA',
    async run({ ctx, state, params }) {
      const base = state.values.get('IMPONIBLE_TOPADO');
      if (!base) { state.notes.push('Cotizaciones del empleador (SIS, Ley 21.735, Ley 16.744, SANNA) no calculadas: base imponible topada no determinada (CT-03)'); return; }
      const end = ctx.period.end;
      const [sis, cci, cev, crp] = await Promise.all([
        params.required('SIS_TASA_PCT', end, 'SIS (empleador)'),
        params.required('APORTE_EMPLEADOR_21735_CCI_PCT', end, 'Ley 21.735 cuenta individual'),
        params.required('APORTE_EMPLEADOR_21735_CEV_PCT', end, 'Ley 21.735 compensación expectativa de vida'),
        params.required('APORTE_EMPLEADOR_21735_CRP_PCT', end, 'Ley 21.735 rentabilidad protegida'),
      ]);
      // El total de control no se usa en cálculos (B2): solo verifica que los componentes lo igualen.
      const at = new Date(`${end}T00:00:00.000Z`);
      const total = await deps.prisma.legalParameter.findFirst({
        where: { parameterCode: 'APORTE_EMPLEADOR_21735_TOTAL_PCT', status: 'APPROVED', isExample: false, effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: at } }] },
        orderBy: { effectiveFrom: 'desc' }, select: { numericValue: true },
      });
      const sum = sis && cci && cev && crp ? sis.plus(cci).plus(cev).plus(crp) : null;
      if (sum && total?.numericValue && !sum.equals(total.numericValue)) {
        params.block(`Ley 21.735: los componentes (${sum.toString()} %) no suman el total de control (${total.numericValue.toString()} %)`);
      }
      for (const [code, rate] of [['SIS_EMPLEADOR', sis], ['APORTE_21735_CCI', cci], ['APORTE_21735_CEV', cev], ['APORTE_21735_CRP', crp]] as const) {
        if (rate) state.lines.push(employer(code, pct(base, rate), null, { base, rate, formula: 'imponible topado × tasa (cargo del empleador)' }));
      }
      // Cotización extraordinaria: Ley 19.578 art. 6° transitorio, vigente hasta el 31-12-2019 (SUSESO,
      // Compendio Seguridad Laboral). Desde 2020 el 0,03 % se destina íntegro al Fondo SANNA (Ley 21.010 y
      // Ley 21.063): no se exige ni se calcula después de esa fecha, para no duplicar la tasa con SANNA.
      const extraordinaryApplies = end <= EXTRAORDINARY_CONTRIBUTION_UNTIL;
      if (!extraordinaryApplies) state.notes.push(`Ley 16.744 cotización extraordinaria: no exigible en el período (Ley 19.578 art. 6° transitorio, vigente hasta ${EXTRAORDINARY_CONTRIBUTION_UNTIL}; desde 2020 el 0,03 % corresponde al seguro SANNA)`);
      const [basic, extra, sanna, additional] = await Promise.all([
        params.required('MUTUAL_COTIZACION_BASICA_PCT', end, 'Ley 16.744 cotización básica'),
        extraordinaryApplies ? params.required('MUTUAL_COTIZACION_EXTRAORDINARIA_PCT', end, 'Ley 16.744 cotización extraordinaria') : Promise.resolve(null),
        params.required('MUTUAL_SANNA_PCT', end, 'Seguro SANNA (Ley 21.063)'),
        params.required('MUTUAL_COTIZACION_ADICIONAL_PCT', end, 'Ley 16.744 cotización adicional diferenciada del empleador', ctx.process.legalEntityId),
      ]);
      for (const [code, rate] of [['MUTUAL_BASICA', basic], ['MUTUAL_EXTRAORDINARIA', extra], ['MUTUAL_SANNA', sanna], ['MUTUAL_ADICIONAL', additional]] as const) {
        if (rate) state.lines.push(employer(code, pct(base, rate), null, { base, rate, formula: 'imponible topado × tasa Ley 16.744 (cargo del empleador)' }));
      }
    },
  };

  const ct09: PayrollAlgorithm = {
    code: 'CT-09', version: 2, regimes: CT, dependsOn: ['CT-08', 'CT-10', 'CORE-FORMULAS-POST'],
    description: 'Retenciones judiciales sobre la base posterior a cotizaciones e impuesto; totales y remuneración líquida (Decimal); el costo empleador no afecta el líquido',
    async run({ ctx, state, params }) {
      const codes = new Set(state.info.get('EARNING_CODES')!.split(','));
      const LEGAL = LEGAL_DEDUCTIONS;
      await applyJudicialRetentions(deps, { ctx, state, params }, codes);
      const worker = state.lines.filter((l) => !l.employerCost && !l.informative);
      const sum = (ls: OutLine[]) => ls.reduce((s, l) => s.plus(l.amount), ZERO());
      const earnings = worker.filter((l) => codes.has(l.conceptCode));
      const deductions = worker.filter((l) => !codes.has(l.conceptCode));
      const legalDed = sum(deductions.filter((l) => LEGAL.has(l.conceptCode)));
      const otherDed = sum(deductions.filter((l) => !LEGAL.has(l.conceptCode)));
      const total = sum(earnings);
      const v = (k: string) => state.values.get(k) ?? ZERO();
      state.totals = {
        totalEarnings: total, taxableEarnings: sum(earnings.filter((l) => l.incomeTaxable)), nonTaxableEarnings: sum(earnings.filter((l) => !l.pensionable)),
        totalDeductions: legalDed.plus(otherDed), totalLegalDeductions: legalDed, totalOtherDeductions: otherDed,
        totalTaxable: v('BASE_TRIBUTABLE'), totalPensionable: v('IMPONIBLE_TOPADO'), totalHealthBase: v('SALUD_BASE'),
        netAmount: total.minus(legalDed).minus(otherDed),
      };
      state.values.set('COSTO_EMPLEADOR', sum(state.lines.filter((l) => l.employerCost)));
      if (state.totals.netAmount.lessThan(0)) params.block(`Líquido negativo (${state.totals.netAmount.toFixed(0)}): los descuentos exceden los haberes`);
    },
  };

  const route = [antecedentes, splitterAlgorithm({ reader: deps.reader, prisma: deps.prisma }), ct01, ct01l, ct02, ct03, ct04, ct05, ct06, ct07, ct07s, ct08, ct10, ct09];
  for (const a of route) Object.assign(a, CT_CATALOG[a.code] ?? {});
  return route;
}

/** SEQ-001: algoritmo legal que produce cada concepto (disponibilidad de resultados por posición del plan). */
export const CT_CONCEPT_PRODUCER: Record<string, string> = {};

/** Catálogo administrativo de la ruta CT: tipo, conceptos producidos y parámetros legales. */
const CT_CATALOG: Record<string, Pick<PayrollAlgorithm, 'kind' | 'concepts' | 'parameterCodes' | 'applicability'>> = {
  'CORE-ANTECEDENTES': { kind: 'CORE', concepts: ['Imputaciones HAB/DES aprobadas', 'ASIGNACION_FAMILIAR', 'ASIGNACION_FAMILIAR_RETROACTIVA'], parameterCodes: [] },
  'CT-01': { kind: 'LEGAL', concepts: ['SUELDO_BASE'], parameterCodes: [] },
  'CT-01L': { kind: 'LEGAL', concepts: ['LICENCIA_MEDICA_DIAS', 'LICENCIA_MEDICA_AJUSTE', 'LICENCIA_MEDICA_CARENCIA', 'LICENCIA_MEDICA_COMPLEMENTO_TOPE', 'LICENCIA_MEDICA_APORTE_EMPLEADOR', 'LICENCIA_MEDICA_SUBSIDIO_REFERENCIAL', 'LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO'], parameterCodes: [] },
  'CT-02': { kind: 'LEGAL', concepts: ['HORAS_EXTRAORDINARIAS', 'SEMANA_CORRIDA', 'GRATIFICACION'], parameterCodes: ['GRATIF_ART50_PCT', 'GRATIF_ART50_TOPE_IMM', 'IMM_GENERAL'] },
  'CT-03': { kind: 'LEGAL', concepts: [], parameterCodes: ['UF', 'TOPE_IMPONIBLE_AFP_SALUD_UF', 'TOPE_IMPONIBLE_AFC_UF'] },
  'CT-04': { kind: 'LEGAL', concepts: ['AFP', 'AFP_COMISION'], parameterCodes: ['AFP_COTIZACION_OBLIGATORIA_PCT', 'AFP_COMISION_PCT'] },
  'CT-05': { kind: 'LEGAL', concepts: ['SALUD', 'SALUD_ADICIONAL'], parameterCodes: ['SALUD_COTIZACION_PCT', 'UF'] },
  'CT-06': { kind: 'LEGAL', applicability: 'PER_CONTRACT', concepts: ['AFC', 'AFC_EMPLEADOR'], parameterCodes: ['AFC_TRABAJADOR_INDEFINIDO_PCT', 'AFC_TRABAJADOR_PLAZO_FIJO_PCT', 'AFC_EMPLEADOR_INDEFINIDO_PCT', 'AFC_EMPLEADOR_PLAZO_FIJO_PCT', 'AFC_TRABAJADOR_INDEFINIDO_11_ANIOS_PCT', 'AFC_EMPLEADOR_INDEFINIDO_11_ANIOS_PCT'] },
  'CT-07': { kind: 'LEGAL', concepts: ['APV_A', 'APV_B', 'AHORRO_VOLUNTARIO'], parameterCodes: ['APV_B_TOPE_MENSUAL_UF', 'UF'] },
  'CT-07S': { kind: 'LEGAL', concepts: [], parameterCodes: ['UF'] },
  'CT-08': { kind: 'LEGAL', concepts: ['IMPUESTO_UNICO'], parameterCodes: ['UTM', 'IUSC_TABLA_MENSUAL'] },
  'CT-10': { kind: 'LEGAL', concepts: ['SIS_EMPLEADOR', 'APORTE_21735_CCI', 'APORTE_21735_CEV', 'APORTE_21735_CRP', 'MUTUAL_BASICA', 'MUTUAL_EXTRAORDINARIA', 'MUTUAL_SANNA', 'MUTUAL_ADICIONAL'], parameterCodes: ['SIS_TASA_PCT', 'APORTE_EMPLEADOR_21735_CCI_PCT', 'APORTE_EMPLEADOR_21735_CEV_PCT', 'APORTE_EMPLEADOR_21735_CRP_PCT', 'MUTUAL_COTIZACION_BASICA_PCT', 'MUTUAL_COTIZACION_EXTRAORDINARIA_PCT', 'MUTUAL_SANNA_PCT', 'MUTUAL_COTIZACION_ADICIONAL_PCT'] },
  'CT-09': { kind: 'LEGAL', concepts: ['Totales y líquido'], parameterCodes: [] },
};
for (const [code, c] of Object.entries(CT_CATALOG)) for (const concept of c.concepts ?? []) if (/^[A-Z0-9_]+$/.test(concept)) CT_CONCEPT_PRODUCER[concept] = code;
