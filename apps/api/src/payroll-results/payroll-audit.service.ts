import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PayrollEngineService } from '../payroll-engine/payroll-engine.service.js';
import { displayValue } from './payroll-receipt.js';
import { fmt, LEGAL_DEDUCTION_CODES, lineOperation, reconcile, ROUNDING_RULE, type CheckItem } from './payroll-audit.js';
import { PayrollResultsService } from './payroll-results.service.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
const peso = (d: Dec) => d.toDecimalPlaces(0, D.ROUND_HALF_UP);
const money = (d: Dec | null | undefined) => (d === null || d === undefined ? '—' : `$${fmt(d.toFixed(0))}`);
const day = (d: Date | null | undefined) => (d ? `${d.toISOString().slice(8, 10)}-${d.toISOString().slice(5, 7)}-${d.toISOString().slice(0, 4)}` : null);

type ParamRef = { code: string; id: string; version: number; scope?: string | null };
type TraceAlg = { code: string; version: number; parameters?: ParamRef[] };
type EngineTrace = { engineVersion?: string; mode?: string; priorResultIds?: string[]; regularResultId?: string; shouldTrace?: EngineTrace; algorithms?: TraceAlg[]; notes?: string[]; blocks?: string[] };

const SOURCE_LABEL: Record<string, string> = {
  Contract: 'Contrato', ContractAnnex: 'Anexo de contrato', EmployeeEvent: 'Evento del colaborador', EmployeeAfp: 'Afiliación AFP', HealthAffiliation: 'Afiliación de salud',
  EmployeePensionSaving: 'Ahorro previsional voluntario', EmployeeBankAccount: 'Registro bancario', Employee: 'Ficha del colaborador', LegalEntity: 'Empleador', PayrollInput: 'Imputación aprobada',
};
const ORIGIN_LABEL: Record<string, string> = {
  CONTRACT: 'Contrato', PERSON_MASTER: 'Antecedentes del colaborador', VARIABLE_MOVEMENT: 'Imputación aprobada', SYSTEM_CALCULATION: 'Cálculo del sistema', CORRECTION: 'Diferencia de corrección', RETROACTIVE: 'Retroactivo', MANUAL: 'Manual',
};
const KIND_LABEL: Record<string, string> = { LEGAL: 'Algoritmo legal obligatorio', CORE: 'Lectura de antecedentes', CONFIGURABLE: 'Fórmula configurable del operador' };

/**
 * CALC-002 — Auditoría de una liquidación con lo registrado al calcularla (valores y
 * versiones aplicados, nunca los parámetros actuales). Ver payroll-audit.ts.
 */
@Injectable()
export class PayrollAuditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: PayrollEngineService,
    private readonly results: PayrollResultsService,
  ) {}

  /** Nombres legibles de los registros referidos por las Clases de Datos (datos bancarios enmascarados). */
  private async referenceNames(refs: Array<{ entity: string; id: string }>) {
    const ids = (e: string) => [...new Set(refs.filter((r) => r.entity === e).map((r) => r.id))];
    const out = new Map<string, string>();
    const put = (e: string, rows: Array<{ id: string; label: string }>) => rows.forEach((r) => out.set(`${e}|${r.id}`, r.label));
    const named = async (e: string, q: (i: string[]) => Promise<Array<{ id: string; name: string }>>) => { const i = ids(e); if (i.length) put(e, (await q(i)).map((r) => ({ id: r.id, label: r.name }))); };
    const w = (i: string[]) => ({ where: { id: { in: i } }, select: { id: true, name: true } });
    await Promise.all([
      named('AfpEntity', (i) => this.prisma.afpEntity.findMany(w(i))),
      named('HealthInstitution', (i) => this.prisma.healthInstitution.findMany(w(i))),
      named('ContractType', (i) => this.prisma.contractType.findMany(w(i))),
      named('StaffCategory', (i) => this.prisma.staffCategory.findMany(w(i))),
      named('LegalEntity', (i) => this.prisma.legalEntity.findMany(w(i))),
      named('LaborRegime', (i) => this.prisma.laborRegime.findMany(w(i))),
      named('CostCenter', (i) => this.prisma.costCenter.findMany(w(i))),
      named('Department', (i) => this.prisma.department.findMany(w(i))),
      (async () => { const i = ids('Position'); if (i.length) put('Position', (await this.prisma.position.findMany({ where: { id: { in: i } }, select: { id: true, title: true } })).map((p) => ({ id: p.id, label: p.title }))); })(),
      (async () => { const i = ids('EmployeeBankAccount'); if (i.length) put('EmployeeBankAccount', (await this.prisma.employeeBankAccount.findMany({ where: { id: { in: i } }, select: { id: true, accountNumber: true } })).map((b) => ({ id: b.id, label: `Cuenta ••••${b.accountNumber.slice(-4)}` }))); })(),
      (async () => { const i = ids('EmployeePensionSaving'); if (i.length) put('EmployeePensionSaving', (await this.prisma.employeePensionSaving.findMany({ where: { id: { in: i } }, select: { id: true, productType: true, taxRegime: true } })).map((p) => ({ id: p.id, label: `${p.productType}${p.taxRegime ? ` régimen ${p.taxRegime}` : ''}` }))); })(),
    ]);
    return out;
  }

  async audit(id: string) {
    const r = await this.prisma.payrollResult.findUnique({
      where: { id },
      include: {
        employee: { select: { firstName: true, lastName: true, rut: true } },
        payrollPeriod: { select: { code: true, month: true, year: true } },
        process: { select: { type: true, correctionNumber: true, status: true } },
        details: { include: { concept: { select: { name: true, category: true } } }, orderBy: { sequence: 'asc' } },
        paymentInstructions: { select: { id: true, amount: true, status: true, confirmedAmount: true } },
      },
    });
    if (!r) throw new NotFoundException('Resultado de nómina no encontrado');
    const trace = (r.engineTrace ?? null) as EngineTrace | null;
    const difference = trace?.mode === 'DIFFERENCE';
    const algTrace = (difference ? trace?.shouldTrace?.algorithms : trace?.algorithms) ?? [];

    // Versiones de parámetros legales registradas (por id): valores efectivamente aplicados.
    const refs = new Map<string, ParamRef>();
    for (const d of r.details) for (const p of ((d.calculationParameters ?? []) as ParamRef[])) refs.set(p.id, p);
    for (const a of algTrace) for (const p of a.parameters ?? []) refs.set(p.id, p);
    const legalIds = [...refs.values()].filter((p) => !p.scope?.startsWith('PAYROLL_')).map((p) => p.id);
    const [legal, brackets, formulas, paramValues, contracts, afps] = await Promise.all([
      this.prisma.legalParameter.findMany({ where: { id: { in: legalIds } }, select: { id: true, parameterCode: true, parameterName: true, numericValue: true, unit: true, version: true, effectiveFrom: true, effectiveTo: true, scopeKey: true, sourceName: true, sourceDocument: true } }),
      this.prisma.taxBracket.findMany({ where: { legalParameterId: { in: legalIds } }, orderBy: { fromUtm: 'asc' } }),
      this.prisma.payrollFormula.findMany({ where: { id: { in: [...refs.values()].filter((p) => p.scope === 'PAYROLL_FORMULA').map((p) => p.id) } }, select: { id: true, version: true, formulaExpression: true, effectiveFrom: true, effectiveTo: true, approvedBy: true } }),
      this.prisma.payrollParameterValue.findMany({ where: { id: { in: [...refs.values()].filter((p) => p.scope === 'PAYROLL_PARAMETER').map((p) => p.id) } }, include: { parameter: { select: { code: true, name: true } } } }),
      this.prisma.contract.findMany({ where: { id: { in: [...new Set(r.details.map((d) => d.contractId).filter((x): x is string => !!x))] } }, select: { id: true, contractNumber: true } }),
      this.prisma.afpEntity.findMany({ select: { id: true, name: true } }),
    ]);
    const legalById = new Map(legal.map((p) => [p.id, p]));
    const scopeLabel = (scope: string | null | undefined, key?: string) => {
      const s = scope ?? key ?? 'GLOBAL';
      if (s === 'GLOBAL') return 'General';
      const afp = afps.find((a) => s === a.id || s === `AFP:${a.id}`);
      return afp ? `AFP ${afp.name}` : s.startsWith('LEGAL_ENTITY:') || s.length > 20 ? 'Empleador' : s;
    };
    const paramView = (p: ParamRef) => {
      const lp = legalById.get(p.id);
      if (lp) {
        const isTable = brackets.some((b) => b.legalParameterId === lp.id);
        return {
          kind: 'Parámetro legal', code: lp.parameterCode, name: lp.parameterName, version: lp.version, scope: scopeLabel(p.scope, lp.scopeKey),
          value: isTable ? `${brackets.filter((b) => b.legalParameterId === lp.id).length} tramos` : lp.numericValue !== null ? `${fmt(lp.numericValue)}${lp.unit ? ` ${lp.unit}` : ''}` : '—',
          vigencia: `${day(lp.effectiveFrom)} a ${lp.effectiveTo ? day(lp.effectiveTo) : 'vigente'}`, source: [lp.sourceName, lp.sourceDocument].filter(Boolean).join(' — ') || null,
          brackets: isTable ? brackets.filter((b) => b.legalParameterId === lp.id).map((b) => ({ from: fmt(b.fromUtm), to: b.toUtm ? fmt(b.toUtm) : 'y más', factor: fmt(b.factor), rebateUtm: fmt(b.deductionUtm) })) : undefined,
        };
      }
      const f = formulas.find((x) => x.id === p.id);
      if (f) return { kind: 'Fórmula configurable', code: p.code.replace('FORMULA:', ''), name: f.formulaExpression, version: f.version, scope: 'Def. Proc. Cálculo', value: '—', vigencia: `${day(f.effectiveFrom)} a ${f.effectiveTo ? day(f.effectiveTo) : 'vigente'}`, source: f.approvedBy ? `Aprobada por ${f.approvedBy}` : null };
      const pv = paramValues.find((x) => x.id === p.id);
      if (pv) return { kind: 'Parámetro configurable', code: pv.parameter.code, name: pv.parameter.name, version: 1, scope: 'Def. Proc. Cálculo', value: fmt(pv.value), vigencia: `${day(pv.effectiveFrom)} a ${pv.effectiveTo ? day(pv.effectiveTo) : 'vigente'}`, source: null };
      return { kind: p.scope === 'PAYROLL_TABLE' ? 'Tabla configurable' : 'Parámetro', code: p.code, name: p.code, version: p.version, scope: scopeLabel(p.scope), value: '—', vigencia: '—', source: null, missing: !p.scope?.startsWith('PAYROLL_TABLE') };
    };
    const value = (code: string, alg?: string) => {
      const ids = [...refs.values()].filter((p) => p.code === code && (!alg || algTrace.find((a) => a.code === alg)?.parameters?.some((x) => x.id === p.id))).map((p) => p.id);
      const lp = ids.map((i) => legalById.get(i)).find((x) => x?.numericValue !== null && x?.numericValue !== undefined);
      return lp ? new D(lp.numericValue!.toString()) : null;
    };

    // Antecedentes de Clases de Datos referidos.
    const recordIds = [...new Set(r.details.flatMap((d) => d.dataRecordIds))];
    const records = recordIds.length ? await this.prisma.payrollDataRecord.findMany({ where: { id: { in: recordIds } }, include: { dataItem: { select: { code: true, name: true, classId: true, referenceEntity: true } } } }) : [];
    const refNames = await this.referenceNames(records.filter((x) => x.refId && x.dataItem.referenceEntity).map((x) => ({ entity: x.dataItem.referenceEntity!, id: x.refId! })));
    const classes = await this.prisma.payrollDataClass.findMany({ select: { id: true, code: true, name: true } });
    const items = await this.prisma.payrollDataItem.findMany({ where: { code: { in: [...new Set(r.details.map((d) => d.dataItemCode).filter((x): x is string => !!x))] } }, select: { code: true, name: true, classId: true } });
    const recById = new Map(records.map((x) => [x.id, x]));

    // Corrección: lo ya liquidado por concepto y contrato (resultados anteriores registrados en la traza).
    const prior = new Map<string, Dec>();
    if (difference && trace?.priorResultIds?.length) {
      for (const p of await this.prisma.payrollResultDetail.findMany({ where: { payrollResultId: { in: trace.priorResultIds } }, select: { conceptCode: true, contractId: true, amount: true } })) {
        const k = `${p.conceptCode}|${p.contractId ?? ''}`;
        prior.set(k, (prior.get(k) ?? new D(0)).plus(p.amount));
      }
    }

    const catalog = new Map(this.engine.registry.list().map((a) => [a.code, a]));
    const utm = value('UTM', 'CT-08') ?? value('UTM');
    const legalHealth = r.details.find((d) => d.conceptCode === 'SALUD')?.amount ?? null;
    const limitations: string[] = [];
    if (!trace) limitations.push('La liquidación no tiene traza del motor registrada: se muestran solo los importes guardados');

    const concepts = r.details.map((d) => {
      const a = d.algorithmCode ? catalog.get(d.algorithmCode) : undefined;
      const item = items.find((i) => i.code === d.dataItemCode);
      const cls = item ? classes.find((c) => c.id === item.classId) : undefined;
      const section = d.employerCost ? 'Aporte del empleador' : d.conceptType === 'EARNING' ? (d.pensionable ? 'Haber imponible' : 'Haber no imponible') : LEGAL_DEDUCTION_CODES.has(d.conceptCode) ? 'Descuento legal y previsional' : 'Otro descuento';
      const line = { conceptCode: d.conceptCode, amount: d.amount, baseAmount: d.baseAmount, rate: d.rate, quantity: d.quantity, formula: d.formula, origin: d.origin, algorithmCode: d.algorithmCode, employerCost: d.employerCost };
      let operation = lineOperation(line, { utm, legalHealth });
      let correction: { should: string; prior: string; difference: string } | null = null;
      const limits: string[] = [];
      if (difference) {
        // El recalculado no se guarda aparte: es lo ya liquidado + la diferencia. Se verifica
        // solo si la operación con los valores registrados reproduce ese recalculado.
        const before = prior.get(`${d.conceptCode}|${d.contractId ?? ''}`) ?? new D(0);
        const should = before.plus(d.amount);
        const op = lineOperation({ ...line, amount: should }, { utm, legalHealth: null });
        const unreproducible = op.matches === false;
        operation = {
          ...op, text: `Recalculado: ${op.text}`, matches: unreproducible ? null : op.matches,
          note: [op.note, `Diferencia = recalculado ${money(should)} − ya liquidado ${money(before)} = ${money(d.amount)}`].filter(Boolean).join('. '),
        };
        correction = { should: money(should), prior: money(before), difference: money(d.amount) };
        if (unreproducible) limits.push(`El recalculado (${money(should)}) no se reproduce con la base registrada: la línea de corrección conserva los valores del primer tramo del recálculo (p. ej. cambio de sueldo en el mes) y el recálculo completo no se registró por tramo`);
      }
      if (!d.algorithmCode) limits.push('Calculado antes de la trazabilidad por concepto: no se registró algoritmo, base ni parámetros');
      if (a && d.algorithmVersion && a.version !== d.algorithmVersion) limits.push(`Se aplicó ${d.algorithmCode} v${d.algorithmVersion}; la descripción corresponde a la versión vigente v${a.version}`);
      return {
        sequence: d.sequence, conceptCode: d.conceptCode, conceptName: d.conceptName, section, amount: money(d.amount),
        contract: contracts.find((c) => c.id === d.contractId)?.contractNumber ?? null,
        origin: d.origin ? ORIGIN_LABEL[d.origin] ?? d.origin : null,
        algorithm: d.algorithmCode ? { code: d.algorithmCode, version: d.algorithmVersion, kind: KIND_LABEL[a?.kind ?? 'LEGAL'], description: a?.description ?? null } : null,
        dataClass: d.dataItemCode ? { item: d.dataItemCode, itemName: item?.name ?? d.dataItemCode, classCode: cls?.code ?? d.dataItemCode.split('.')[0], className: cls?.name ?? null } : null,
        sources: d.dataRecordIds.map((rid) => {
          const x = recById.get(rid);
          if (!x) return { label: d.origin === 'VARIABLE_MOVEMENT' ? 'Imputación aprobada' : 'Antecedente', value: null, vigencia: null, from: d.origin === 'VARIABLE_MOVEMENT' ? 'Imputación aprobada' : null };
          // Referencias: nombre legible (AFP, institución de salud, tipo de contrato…), nunca el identificador.
          const shown = x.refId && x.dataItem.referenceEntity ? refNames.get(`${x.dataItem.referenceEntity}|${x.refId}`) ?? 'registro de referencia' : displayValue(x.dataItem.code, x);
          return { label: x.dataItem.name, value: shown, vigencia: `${day(x.validFrom)} a ${x.validTo ? day(x.validTo) : 'vigente'}`, from: x.sourceTable ? SOURCE_LABEL[x.sourceTable] ?? x.sourceTable : null };
        }),
        values: { base: d.baseAmount ? money(d.baseAmount) : null, rate: d.rate ? fmt(d.rate) : null, quantity: d.quantity ? fmt(d.quantity) : null },
        parameters: ((d.calculationParameters ?? []) as ParamRef[]).map(paramView),
        registeredFormula: d.formula,
        operation, correction, limitations: limits,
      };
    });
    if (concepts.some((c) => c.limitations.some((l) => l.startsWith('El recalculado')))) limitations.push('Corrección: hay conceptos cuyo recalculado combina tramos; se informa la diferencia registrada, sin presentarla como recalculada');
    if (concepts.some((c) => c.limitations.some((l) => l.startsWith('Calculado antes')))) limitations.push('Hay conceptos calculados antes de la trazabilidad por concepto (INT-002): su operación no es verificable con lo registrado');

    // Topes aplicados (versiones registradas en CT-03 y CT-08).
    const uf = value('UF', 'CT-03') ?? value('UF');
    const capOf = (code: string) => {
      const capUf = value(code, 'CT-03');
      if (!capUf || !uf) return undefined;
      const cap = peso(capUf.times(uf));
      return { cap, text: `${fmt(capUf)} UF × UF ${money(uf)} = ${money(cap)}` };
    };
    const apvCapUf = value('APV_B_TOPE_MENSUAL_UF', 'CT-08');
    const checks: CheckItem[] = reconcile(
      r.details.map((d) => ({ ...d, conceptName: d.conceptName, conceptType: d.conceptType, formula: d.formula, contractId: d.contractId })),
      r, { difference, caps: { afp: capOf('TOPE_IMPONIBLE_AFP_SALUD_UF'), afc: capOf('TOPE_IMPONIBLE_AFC_UF') }, apvBCap: apvCapUf && uf ? { cap: peso(apvCapUf.times(uf)), text: `${fmt(apvCapUf)} UF × UF ${money(uf)}` } : null },
    );
    // Concordancia con el recibo y el pago autorizado.
    const receipt = await this.results.receipt(id);
    checks.push({ label: 'Detalle = recibo de liquidación', operation: 'Secciones del recibo frente a los totales registrados', expected: money(new D(receipt.totals.netAmount)), registered: money(r.netAmount), ok: receipt.consistency.issues.filter((i) => !/pago|Pago|instrucci/.test(i)).length === 0, note: receipt.consistency.issues.join(' · ') || undefined });
    const active = r.paymentInstructions.filter((p) => p.status !== 'REJECTED');
    checks.push(active.length
      ? { label: 'Líquido = pago autorizado', operation: active.map((p) => `instrucción ${money(p.amount)} (${p.status}${p.confirmedAmount ? `, pagado ${money(p.confirmedAmount)}` : ''})`).join('; '), expected: money(r.netAmount), registered: money(active[0].confirmedAmount ?? active[0].amount), ok: receipt.payment.consistent }
      : { label: 'Líquido = pago autorizado', operation: 'Sin pago autorizado', expected: money(r.netAmount), registered: '—', ok: null });

    const blocks = ((r.calculationBlocks ?? trace?.blocks ?? []) as string[]);
    return {
      id: r.id, employee: `${r.employee.firstName} ${r.employee.lastName}`, rut: r.employee.rut, period: r.payrollPeriod.code,
      kind: r.process?.type === 'CORRECTION' || r.resultType === 'CORRECTION' ? `Corrección N° ${r.process?.correctionNumber ?? ''}`.trim() : 'Regular',
      mode: difference ? 'Por diferencias' : 'Completa', status: r.status, isCurrent: r.isCurrent, closed: r.process?.status === 'CLOSED',
      engineVersion: r.engineVersion, calculatedAt: r.calculationDate, dataAsOf: r.dataAsOf, rounding: ROUNDING_RULE,
      blocked: r.isBlocked, blocks, notes: (difference ? trace?.shouldTrace?.notes : trace?.notes) ?? [],
      steps: algTrace.map((a, i) => ({ sequence: i + 1, code: a.code, version: a.version, kind: KIND_LABEL[catalog.get(a.code)?.kind ?? 'LEGAL'], description: catalog.get(a.code)?.description ?? null, parameters: (a.parameters ?? []).map(paramView) })),
      concepts, reconciliation: checks,
      verified: {
        concepts: concepts.filter((c) => c.operation.matches === true).length,
        notVerifiable: concepts.filter((c) => c.operation.matches === null).length,
        mismatches: concepts.filter((c) => c.operation.matches === false).map((c) => c.conceptCode),
        reconciliationFailures: checks.filter((c) => c.ok === false).map((c) => c.label),
      },
      limitations,
    };
  }
}
