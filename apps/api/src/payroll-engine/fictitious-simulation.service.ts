/**
 * Motor parametrizable — simulador con antecedentes ficticios: ejecuta el MISMO motor (ruta legal,
 * Splitter, fórmulas, grupos objetivo y acumuladores configurados en GPR, parámetros legales
 * vigentes) sobre un colaborador ficticio descrito en la pantalla. No lee ni escribe antecedentes
 * reales y no persiste resultados: el lector de Clases de Datos se reemplaza por uno en memoria.
 */
import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import type { DataReading } from '../payroll-data/data-class-reader.service.js';
import { addDays, type Day } from '../payroll-data/timeline.js';
import { Dec, type CalcContext } from '../payroll-run/calculation-types.js';
import { PayrollEngineService, RegimeResolver } from './payroll-engine.service.js';

export interface FictitiousCase {
  period: string; // AAAA-MM
  legalEntityId: string;
  laborRegimeId: string;
  contract: {
    contractTypeId: string; startDate: string; from?: string | null; to?: string | null; weeklyHours?: number | null; gratificationMode?: string | null;
    salary: Array<{ amount: number; from: string }>;
    costCenter?: Array<{ id: string; from: string }>;
    positionId?: string | null; departmentId?: string | null; staffCategoryId?: string | null;
  };
  employee: { afpId: string; healthInstitutionId: string; planUf?: number | null };
  leaves?: Array<{ from: string; to: string }>;
  inputs?: Array<{ conceptId: string; amount?: number | null; quantity?: number | null; unitAmount?: number | null; date: string }>;
  /** CT-HAB-01: declaración de asistencia ficticia del período (Clase de Datos ASI). Sin ella, las condiciones de asistencia no son verificables. */
  attendance?: { absenceDays?: number | null; lateMinutes?: number | null; overtimeHours?: number | null; workedDays?: number | null } | null;
  /** CT-HAB-01: versiones de fórmula NO activas (borrador, prueba, modelos de la biblioteca) que se incluyen solo en esta simulación. */
  formulaIds?: string[] | null;
}

const SIM_CONTRACT = 'SIMULACION-CONTRATO';
const SIM_EMPLOYEE = 'SIMULACION-COLABORADOR';

@Injectable()
export class FictitiousSimulationService {
  constructor(private readonly prisma: PrismaService, private readonly legal: LegalParameterResolverService, private readonly regimes: RegimeResolver) {}

  async run(c: FictitiousCase) {
    if (!/^\d{4}-\d{2}$/.test(c.period ?? '')) throw new BadRequestException('Período AAAA-MM');
    const [y, m] = c.period.split('-').map(Number);
    const start = `${c.period}-01`, end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const [regime, type, afp, health, entity] = await Promise.all([
      this.prisma.laborRegime.findUnique({ where: { id: c.laborRegimeId }, select: { code: true, engineRegime: true } }),
      this.prisma.contractType.findUnique({ where: { id: c.contract.contractTypeId }, select: { id: true } }),
      this.prisma.afpEntity.findUnique({ where: { id: c.employee.afpId }, select: { id: true } }),
      this.prisma.healthInstitution.findUnique({ where: { id: c.employee.healthInstitutionId }, select: { id: true } }),
      this.prisma.legalEntity.findUnique({ where: { id: c.legalEntityId }, select: { id: true } }),
    ]);
    const errors = [!regime && 'régimen', !type && 'tipo de contrato', !afp && 'AFP', !health && 'institución de salud', !entity && 'empleador'].filter(Boolean);
    if (errors.length) throw new BadRequestException(`Antecedentes inexistentes: ${errors.join(', ')}`);
    const salary = [...(c.contract.salary ?? [])].sort((a, b) => a.from.localeCompare(b.from));
    if (!salary.length || salary.some((s) => !(s.amount > 0))) throw new BadRequestException('Indique al menos un sueldo mayor que 0 con su fecha');
    const from = (c.contract.from && c.contract.from > start ? c.contract.from : start) as Day;
    const to = (c.contract.to && c.contract.to < end ? c.contract.to : end) as Day;
    if (from > to) throw new BadRequestException('La vigencia del contrato no cubre el período');

    let n = 0;
    const rd = (itemCode: string, kind: string, value: unknown, validFrom: string, validTo: string | null = null): DataReading =>
      ({ itemCode, value: { kind, value } as DataReading['value'], validFrom, validTo, recordId: `sim-${++n}`, recordedAt: new Date(), origin: 'MANUAL', sourceTable: 'SIMULACION', sourceId: null, sourceEventId: null });
    // Tramos con fecha (sueldo y centro de costo): cada tramo rige hasta el día previo al siguiente.
    const timeline = (item: string, kind: string, rows: Array<{ v: unknown; from: string }>) => rows.map((r, i) => rd(item, kind, r.v, r.from, rows[i + 1] ? addDays(rows[i + 1].from, -1) : null));
    const timelines: Record<string, DataReading[]> = {
      'CTR.SUELDO_BASE': timeline('CTR.SUELDO_BASE', 'numeric', salary.map((s) => ({ v: String(s.amount), from: s.from }))),
      ...(c.contract.costCenter?.length ? { 'CTR.CENTRO_COSTO': timeline('CTR.CENTRO_COSTO', 'ref', [...c.contract.costCenter].sort((a, b) => a.from.localeCompare(b.from)).map((x) => ({ v: x.id, from: x.from }))) } : {}),
    };
    const base = c.contract.startDate.slice(0, 10);
    const values: Record<string, DataReading> = {
      'CTR.EMPLEADOR': rd('CTR.EMPLEADOR', 'ref', c.legalEntityId, base), 'CTR.REGIMEN': rd('CTR.REGIMEN', 'ref', c.laborRegimeId, base),
      'CTR.CALIDAD': rd('CTR.CALIDAD', 'ref', c.contract.contractTypeId, base), 'CTR.FECHA_INICIO': rd('CTR.FECHA_INICIO', 'date', base, base),
      ...(c.contract.to ? { 'CTR.FECHA_TERMINO': rd('CTR.FECHA_TERMINO', 'date', c.contract.to, base) } : {}),
      ...(c.contract.weeklyHours ? { 'CTR.JORNADA_SEMANAL': rd('CTR.JORNADA_SEMANAL', 'numeric', String(c.contract.weeklyHours), base) } : {}),
      ...(c.contract.gratificationMode ? { 'CTR.GRATIF_MODALIDAD': rd('CTR.GRATIF_MODALIDAD', 'text', c.contract.gratificationMode, base) } : {}),
      ...(c.contract.positionId ? { 'CTR.POSICION': rd('CTR.POSICION', 'ref', c.contract.positionId, base) } : {}),
      ...(c.contract.departmentId ? { 'CTR.AREA': rd('CTR.AREA', 'ref', c.contract.departmentId, base) } : {}),
      ...(c.contract.staffCategoryId ? { 'CTR.ESTAMENTO': rd('CTR.ESTAMENTO', 'ref', c.contract.staffCategoryId, base) } : {}),
    };
    for (const [item, rows] of Object.entries(timelines)) values[item] = rows.find((r) => r.validFrom <= to && (r.validTo === null || r.validTo >= to)) ?? rows.at(-1)!;
    const employee: Record<string, DataReading> = {
      'PRE.AFP': rd('PRE.AFP', 'ref', c.employee.afpId, base), 'SAL.INSTITUCION': rd('SAL.INSTITUCION', 'ref', c.employee.healthInstitutionId, base),
      ...(c.employee.planUf ? { 'SAL.PLAN_UF': rd('SAL.PLAN_UF', 'numeric', String(c.employee.planUf), base) } : {}),
    };
    const leaves = (c.leaves ?? []).map((l, i) => ({ ...rd('LIC.MEDICA', 'numeric', '0', l.from, l.to), sourceId: `sim-lic-${i}`, instanceKey: `sim-lic-${i}` }));
    const concepts = new Map((await this.prisma.payrollConcept.findMany({ where: { id: { in: (c.inputs ?? []).map((x) => x.conceptId) } } })).map((x) => [x.id, x]));
    const inputs = (c.inputs ?? []).map((x, i) => {
      const concept = concepts.get(x.conceptId);
      if (!concept) throw new BadRequestException(`Concepto de la novedad ${i + 1} inexistente`);
      return { id: `sim-novedad-${i + 1}`, amount: x.amount == null ? null : new Dec(x.amount), quantity: x.quantity == null ? null : new Dec(x.quantity), unitAmount: x.unitAmount == null ? null : new Dec(x.unitAmount), effectiveFrom: new Date(`${x.date}T00:00:00.000Z`), concept };
    });
    // CT-HAB-01: declaración mensual de asistencia ficticia (una por elemento, vigente en el período).
    const att = c.attendance ?? null;
    const attendance = att ? [
      ...(att.absenceDays != null ? [rd('ASI.DIAS_AUSENCIA', 'numeric', String(att.absenceDays), start, end)] : []),
      ...(att.lateMinutes != null ? [rd('ASI.MINUTOS_ATRASO', 'numeric', String(att.lateMinutes), start, end)] : []),
      ...(att.overtimeHours != null ? [rd('ASI.HORAS_EXTRA', 'numeric', String(att.overtimeHours), start, end)] : []),
      ...(att.workedDays != null ? [rd('ASI.DIAS_TRABAJADOS', 'numeric', String(att.workedDays), start, end)] : []),
    ] : [];
    if (att && [att.absenceDays, att.lateMinutes, att.overtimeHours, att.workedDays].some((v) => v != null && !(Number(v) >= 0))) throw new BadRequestException('La asistencia ficticia no admite valores negativos');
    const formulaIds = [...new Set((c.formulaIds ?? []).filter(Boolean))];
    if (formulaIds.length) {
      const found = await this.prisma.payrollFormula.findMany({ where: { id: { in: formulaIds } }, select: { id: true, status: true } });
      if (found.length !== formulaIds.length) throw new BadRequestException('Alguna versión de fórmula a simular no existe');
      if (found.some((x) => x.status === 'REJECTED')) throw new BadRequestException('Una versión rechazada no se simula');
    }
    const all = [...Object.values(values), ...Object.values(timelines).flat(), ...Object.values(employee), ...attendance];
    const inRange = (r: { validFrom: string; validTo: string | null }, a: string, b: string) => r.validFrom <= b && (r.validTo === null || r.validTo >= a);
    // Lector en memoria con la misma interfaz que el lector de Clases de Datos.
    const reader = {
      segments: async (item: string, _s: unknown, a: string, b: string) => (timelines[item] ?? []).filter((r) => inRange(r, a, b)),
      instances: async (item: string, _s: unknown, a: string, b: string) => (item === 'LIC.MEDICA' ? leaves.filter((r) => inRange(r, a, b)) : []),
      payrollInputs: async ({ kind }: { kind: 'HAB' | 'DES' }) => inputs.filter((x) => (kind === 'HAB' ? x.concept.type === 'EARNING' : x.concept.type === 'DEDUCTION')),
      pensionSavings: async () => [],
      window: async () => all.map((r) => ({ recordId: r.recordId, itemCode: r.itemCode, contractId: r.itemCode.startsWith('CTR.') || r.itemCode.startsWith('ASI.') ? SIM_CONTRACT : null, legalEntityId: null, instanceKey: null, validFrom: r.validFrom, validTo: r.validTo, value: r.value.value as string | number | boolean })),
    };
    const engine = new PayrollEngineService(this.prisma, reader as never, this.legal, this.regimes);
    const period = await this.prisma.payrollPeriod.findFirst({ where: { year: y, month: m }, select: { id: true } });
    const ctx: CalcContext = {
      process: { id: 'SIMULACION', legalEntityId: c.legalEntityId, laborRegimeId: c.laborRegimeId, type: 'REGULAR' },
      laborRegime: { code: regime!.code, engineRegime: regime!.engineRegime },
      period: { payrollPeriodId: period?.id ?? 'SIMULACION', year: y, month: m, start, end },
      employeeId: SIM_EMPLOYEE, contracts: [{ contractId: SIM_CONTRACT, from, to, values }], employee, asOf: new Date(),
      ...(formulaIds.length ? { simulation: { formulaIds } } : {}),
    };
    const out = await engine.calculate(ctx);
    if (out.kind !== 'CALCULATED') return { kind: out.kind, message: 'message' in out ? out.message : null };
    const names = new Map((await this.prisma.payrollConcept.findMany({ where: { code: { in: [...new Set(out.lines.map((l) => l.conceptCode))] } }, select: { code: true, name: true } })).map((x) => [x.code, x.name]));
    const s = (d: { toString(): string } | null | undefined) => (d == null ? null : d.toString());
    return {
      kind: out.kind, fictitious: true, period: c.period,
      lines: out.lines.map((l) => ({ conceptCode: l.conceptCode, conceptName: names.get(l.conceptCode) ?? l.conceptCode, amount: s(l.amount), contractId: l.contractId, algorithm: l.algorithmCode, employerCost: !!l.employerCost, informative: !!l.informative, pensionable: !!l.pensionable, incomeTaxable: !!l.incomeTaxable, base: s(l.base), rate: s(l.rate), quantity: s(l.quantity), formula: l.formula })),
      totals: Object.fromEntries(Object.entries(out.totals).map(([k, v]) => [k, s(v)])),
      employerCost: s(out.employerCost), blocks: out.blocks ?? [],
      accumulators: (out.accumulators ?? []).map((a) => ({ code: a.code, kind: a.kind, value: s(a.value), detail: a.detail })),
      trace: out.trace,
    };
  }
}
