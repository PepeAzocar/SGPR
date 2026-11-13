import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DataClassReader, type DataReading } from '../payroll-data/data-class-reader.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { readStoredFile, saveFile, validateFile } from '../medical-leaves/private-storage.js';
import {
  FIELDS, PREVIRED_FORMAT, TABLES, alpha, buildFixedLine, buildVariableLine, codeByName, encodeAnsi, parseFixed, splitRut, totalsOf, validateLine,
  type PIssue, type PRecord, type Totals,
} from './previred-format.js';

type U = AuthenticatedUser;
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const num = (d: Prisma.Decimal | number | string | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const pad2 = (n: number) => String(n).padStart(2, '0');
const dmy = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const refOf = (v: Record<string, DataReading>, code: string) => (v[code]?.value.kind === 'ref' ? (v[code].value.value as string) : null);
const valOf = (v: Record<string, DataReading>, code: string) => v[code]?.value.value ?? null;

/** Origen de cada antecedente: dónde se corrige en GPR (la incidencia nunca se «arregla» en el archivo). */
export const ORIGIN = {
  EMPLEADOR: 'Empresas → Afiliaciones (CCAF y Ley 16.744)',
  EMPRESA: 'Empresas → Datos del empleador',
  COLABORADOR: 'Colaboradores → Ficha personal',
  PREVISION: 'Colaboradores → Previsión y salud (Clases de Datos)',
  CONTRATO: 'Contratos',
  LICENCIA: 'Licencias médicas → Valorización y entidad pagadora',
  NOMINA: 'Nómina → Procesos de nómina (cálculo definitivo)',
  PARAMETRO: 'Parámetros legales',
  INSTITUCION: 'Maestros → Instituciones (AFP, salud, CCAF, mutual)',
  PREVIRED: 'Archivo Previred → Antecedentes del trabajador',
} as const;
export interface Incident { level: 'ERROR' | 'ADVERTENCIA'; field: number | null; message: string; origin: string; employee?: string; rut?: string | null; concept?: string; amount?: number }

/** Conceptos del motor que se declaran en Previred (los montos vienen de la nómina definitiva; nunca se recalculan). */
export const CONCEPTS = {
  AFP: ['AFP', 'AFP_COMISION', 'APORTE_21735_CCI'],
  SIS: ['SIS_EMPLEADOR'], CEV: ['APORTE_21735_CEV'], CRP: ['APORTE_21735_CRP'],
  SALUD: ['SALUD'], SALUD_ADIC: ['SALUD_ADICIONAL'],
  AFC_T: ['AFC'], AFC_E: ['AFC_EMPLEADOR'],
  MUTUAL: ['MUTUAL_BASICA', 'MUTUAL_ADICIONAL', 'MUTUAL_EXTRAORDINARIA', 'MUTUAL_SANNA'],
  AF: ['ASIGNACION_FAMILIAR'], AF_RETRO: ['ASIGNACION_FAMILIAR_RETROACTIVA'],
  APV_A: ['APV_A'], APV_B: ['APV_B'], CUENTA2: ['AHORRO_VOLUNTARIO'],
} as const;
const ALL_CONCEPTS: string[] = Object.values(CONCEPTS).flat();

type Line = { amount: number; base: number | null; rate: number | null };
export interface WorkerRow {
  employeeId: string; contractId: string; name: string; rut: string | null; costCenter: string | null; regime: string | null; lineType: '00' | '01' | '02';
  record: PRecord; gpr: Record<string, number>; issues: Incident[];
}

@Injectable()
export class PreviredService {
  constructor(private readonly prisma: PrismaService, private readonly reader: DataClassReader, private readonly scope: EmployerScopeService, private readonly identity: IdentityService) {}

  /** Parámetro legal aprobado vigente al día indicado (nunca se supone un valor ausente). */
  private async param(code: string, on: string): Promise<number | null> {
    const p = await this.prisma.legalParameter.findFirst({ where: { parameterCode: code, status: 'APPROVED', isActive: true, effectiveFrom: { lte: new Date(`${on}T23:59:59.999Z`) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date(`${on}T00:00:00.000Z`) } }] }, orderBy: { effectiveFrom: 'desc' }, select: { numericValue: true } });
    return p?.numericValue === null || p?.numericValue === undefined ? null : Number(p.numericValue);
  }

  /** Antecedentes del empleador para Previred (afiliaciones registradas en GPR). */
  private async employer(legalEntityId: string, end: string) {
    const le = await this.prisma.legalEntity.findUnique({ where: { id: legalEntityId }, select: { id: true, name: true, legalName: true, rut: true } });
    if (!le) throw new NotFoundException('Empleador no encontrado');
    const at = new Date(`${end}T12:00:00.000Z`);
    const affs = await this.prisma.legalEntitySocialAffiliation.findMany({ where: { legalEntityId, effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: at } }] }, orderBy: { effectiveFrom: 'desc' }, select: { kind: true, status: true, ccafId: true, mutualityId: true } });
    const c = affs.find((a) => a.kind === 'CCAF'), m = affs.find((a) => a.kind === 'LEY_16744');
    const ccaf = c?.ccafId ? await this.prisma.ccaf.findUnique({ where: { id: c.ccafId }, select: { legalName: true, tradeName: true, previredCode: true } }) : null;
    const mut = m?.mutualityId ? await this.prisma.mutuality.findUnique({ where: { id: m.mutualityId }, select: { legalName: true, tradeName: true, previredCode: true } }) : null;
    const issues: Incident[] = [];
    let ccafCode: string | null = null, mutualCode: string | null = null;
    if (!c) issues.push({ level: 'ERROR', field: 83, message: 'GPR no registra la situación del empleador respecto de una CCAF en el período', origin: ORIGIN.EMPLEADOR });
    else if (c.status === 'SIN_AFILIACION') ccafCode = '00';
    else { ccafCode = ccaf?.previredCode && ccaf.previredCode in TABLES.CCAF ? ccaf.previredCode : codeByName(TABLES.CCAF, ccaf?.tradeName ?? ccaf?.legalName); if (!ccafCode) issues.push({ level: 'ERROR', field: 83, message: `CCAF «${ccaf?.tradeName ?? ccaf?.legalName ?? '—'}» sin equivalente en la Tabla N°18`, origin: ORIGIN.INSTITUCION }); }
    if (!m) issues.push({ level: 'ERROR', field: 96, message: 'GPR no registra el organismo administrador de la Ley 16.744 del empleador (mutualidad o ISL)', origin: ORIGIN.EMPLEADOR });
    else if (m.status === 'ISL') mutualCode = '00';
    else if (m.status === 'MUTUAL') { mutualCode = mut?.previredCode && mut.previredCode in TABLES.MUTUAL ? mut.previredCode : codeByName(TABLES.MUTUAL, mut?.tradeName ?? mut?.legalName); if (!mutualCode) issues.push({ level: 'ERROR', field: 96, message: `Mutualidad «${mut?.tradeName ?? mut?.legalName ?? '—'}» sin equivalente en la Tabla N°19`, origin: ORIGIN.INSTITUCION }); }
    else issues.push({ level: 'ERROR', field: 96, message: 'Administración delegada de la Ley 16.744: la Tabla N°19 no tiene código; requiere definición con respaldo', origin: ORIGIN.EMPLEADOR });
    if (!splitRut(le.rut)) issues.push({ level: 'ERROR', field: null, message: `RUT del empleador «${le.rut ?? '—'}» inválido (dígito verificador)`, origin: ORIGIN.EMPRESA });
    return { le, ccafCode, mutualCode, issues };
  }

  /**
   * Nómina previsional consolidada del empleador y mes: nóminas definitivas (regular + correcciones cerradas, que el
   * motor guarda como diferencias por concepto y contrato), sin duplicar personas ni bases. Nada se recalcula: las
   * rentas imponibles son las bases topadas que usó el motor y los montos son los de la liquidación.
   */
  async build(legalEntityId: string, year: number, month: number) {
    if (!legalEntityId) throw new BadRequestException('Seleccione la empresa');
    await this.scope.assert([legalEntityId]);
    const start = `${year}-${pad2(month)}-01`, end = iso(new Date(Date.UTC(year, month, 0)));
    const emp = await this.employer(legalEntityId, end);
    const global: Incident[] = [...emp.issues];
    const period = await this.prisma.payrollPeriod.findFirst({ where: { year, month }, select: { id: true } });
    if (!period) throw new NotFoundException('El período no existe');

    const results = await this.prisma.payrollResult.findMany({
      where: { payrollPeriodId: period.id, isCurrent: true, status: 'FINAL', process: { legalEntityId } },
      select: { id: true, employeeId: true, contractId: true, resultType: true, isBlocked: true, totalPensionable: true, process: { select: { laborRegime: { select: { name: true, engineRegime: true } } } },
        employee: { select: { rut: true, firstName: true, lastName: true, secondLastName: true, gender: true, nationality: true } },
        employment: { select: { costCenterId: true, costCenterName: true } },
        contract: { select: { startDate: true, endDate: true, weeklyHours: true, contractType: { select: { code: true } } } }, contracts: { select: { contractId: true } } },
    });
    const pending = await this.prisma.payrollProcess.findMany({ where: { legalEntityId, payrollPeriodId: period.id, type: 'CORRECTION', status: { notIn: ['CLOSED', 'CANCELLED'] } }, select: { correctionNumber: true, status: true } });
    for (const p of pending) global.push({ level: 'ADVERTENCIA', field: null, message: `Corrección N°${p.correctionNumber} en estado ${p.status}: no integra la nómina previsional hasta su cierre`, origin: ORIGIN.NOMINA });
    if (results.some((r) => r.isBlocked)) global.push({ level: 'ERROR', field: null, message: 'Hay liquidaciones bloqueadas por el motor: no son definitivas', origin: ORIGIN.NOMINA });
    const ids = results.map((r) => r.id);
    const details = ids.length ? await this.prisma.payrollResultDetail.findMany({ where: { payrollResultId: { in: ids } }, select: { payrollResultId: true, conceptCode: true, amount: true, baseAmount: true, rate: true, quantity: true, contractId: true } }) : [];
    const ccIds = [...new Set(results.map((r) => r.employment?.costCenterId).filter((x): x is string => !!x))];
    const ccCode = new Map((ccIds.length ? await this.prisma.costCenter.findMany({ where: { id: { in: ccIds } }, select: { id: true, code: true } }) : []).map((c) => [c.id, c.code]));
    const [afps, healths] = await Promise.all([this.prisma.afpEntity.findMany({ select: { id: true, name: true } }), this.prisma.healthInstitution.findMany({ select: { id: true, name: true, type: true } })]);
    const afpName = new Map(afps.map((a) => [a.id, a.name])), health = new Map(healths.map((h) => [h.id, h]));
    const [uf, capAfpUf, capAfcUf, ccafFonasaPct] = await Promise.all([this.param('UF', end), this.param('TOPE_IMPONIBLE_AFP_SALUD_UF', end), this.param('TOPE_IMPONIBLE_AFC_UF', end), this.param('CCAF_COTIZACION_NO_AFILIADOS_ISAPRE_PCT', end)]);
    const capAfp = uf && capAfpUf ? Math.round(uf * capAfpUf) : null, capAfc = uf && capAfcUf ? Math.round(uf * capAfcUf) : null;
    if (!capAfp || !capAfc) global.push({ level: 'ADVERTENCIA', field: 27, message: `Sin UF del ${end} (último día del mes de devengo) o sin topes imponibles aprobados: no se verifica el tope`, origin: ORIGIN.PARAMETRO });

    // Agrupación por colaborador y contrato: la regular y sus diferencias se suman; la base vigente es la última informada.
    type Agg = { r: (typeof results)[number]; lines: Map<string, Line>; days: number | null; contractIds: Set<string>; regulars: number };
    const byContract = new Map<string, Agg>();
    const detOf = new Map<string, typeof details>();
    for (const d of details) detOf.set(d.payrollResultId, [...(detOf.get(d.payrollResultId) ?? []), d]);
    for (const r of [...results].sort((a, b) => (a.resultType === 'CORRECTION' ? 1 : 0) - (b.resultType === 'CORRECTION' ? 1 : 0))) {
      // Una línea por trabajador: el motor ya consolida sus contratos simultáneos (topes conjuntos) en una liquidación por proceso.
      const k = r.employeeId;
      const a = byContract.get(k) ?? { r, lines: new Map<string, Line>(), days: null, contractIds: new Set<string>(), regulars: 0 };
      a.contractIds.add(r.contractId); for (const c of r.contracts) a.contractIds.add(c.contractId);
      if (r.resultType !== 'CORRECTION') { a.regulars++; if (a.regulars > 1) global.push({ level: 'ADVERTENCIA', field: null, message: `${r.employee.rut}: más de una nómina regular del empleador en el período (regímenes distintos); se consolidan en una sola línea sumando bases y montos`, origin: ORIGIN.NOMINA }); }
      for (const d of detOf.get(r.id) ?? []) {
        if (d.conceptCode === 'SUELDO_BASE' && d.quantity !== null && r.resultType !== 'CORRECTION' && (d.contractId === r.contractId || a.days === null)) a.days = Number(d.quantity);
        if (!ALL_CONCEPTS.includes(d.conceptCode)) continue;
        const cur = a.lines.get(d.conceptCode);
        // Base: las regulares de procesos distintos se suman; una corrección informa la base corregida (la reemplaza).
        const base = d.baseAmount === null ? cur?.base ?? null : r.resultType === 'CORRECTION' || !cur || cur.base === null ? num(d.baseAmount) : a.regulars > 1 ? cur.base + num(d.baseAmount) : num(d.baseAmount);
        a.lines.set(d.conceptCode, { amount: (cur?.amount ?? 0) + num(d.amount), base, rate: d.rate !== null ? num(d.rate) : cur?.rate ?? null });
      }
      byContract.set(k, a);
    }
    // Licencias médicas y permisos sin goce del mes (movimientos 3 y 4).
    const empIds = [...new Set(results.map((r) => r.employeeId))];
    const leaves = empIds.length ? await this.prisma.medicalLeave.findMany({ where: { legalEntityId, employeeId: { in: empIds }, annulledAt: null, startDate: { lte: new Date(`${end}T23:59:59Z`) }, endDate: { gte: new Date(`${start}T00:00:00Z`) } }, select: { id: true, employeeId: true, startDate: true, endDate: true, payerName: true, payerType: true, leaveTypeCode: true } }) : [];
    const valuations = leaves.length ? await this.prisma.medicalLeaveValuation.findMany({ where: { leaveId: { in: leaves.map((l) => l.id) } }, orderBy: { version: 'desc' }, select: { leaveId: true, monthlyBase: true } }) : [];
    const valOfLeave = new Map<string, number>(); for (const v of valuations) if (!valOfLeave.has(v.leaveId) && v.monthlyBase !== null) valOfLeave.set(v.leaveId, num(v.monthlyBase));
    const unpaid = empIds.length ? await this.prisma.leave.findMany({ where: { employeeId: { in: empIds }, type: 'UNPAID', status: 'APPROVED', startDate: { lte: new Date(`${end}T23:59:59Z`) }, endDate: { gte: new Date(`${start}T00:00:00Z`) } }, select: { employeeId: true, startDate: true, endDate: true } }) : [];
    const savings = empIds.length ? await this.prisma.employeePensionSaving.findMany({ where: { employeeId: { in: empIds }, status: 'ACTIVE', effectiveFrom: { lte: new Date(`${end}T23:59:59Z`) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date(`${start}T00:00:00Z`) } }] }, select: { employeeId: true, productType: true, institutionId: true, contractNumber: true } }) : [];
    const healthAff = empIds.length ? await this.prisma.healthAffiliation.findMany({ where: { employeeId: { in: empIds }, effectiveFrom: { lte: new Date(`${end}T23:59:59Z`) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date(`${start}T00:00:00Z`) } }] }, orderBy: { effectiveFrom: 'desc' }, select: { employeeId: true, planUfValue: true } }) : [];

    const allContracts = [...new Set([...byContract.values()].flatMap((a) => [...a.contractIds]))];
    const contractInfo = new Map((allContracts.length ? await this.prisma.contract.findMany({ where: { id: { in: allContracts } }, select: { id: true, startDate: true, endDate: true, contractType: { select: { code: true } } } }) : []).map((c) => [c.id, c]));
    const workerData = empIds.length ? await this.prisma.previredWorker.findMany({ where: { employeeId: { in: empIds }, validFrom: { lte: new Date(`${end}T23:59:59Z`) } }, orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }] }) : [];
    const pw = (eid: string) => ({ fun: workerData.find((w) => w.employeeId === eid && w.funNumber)?.funNumber ?? null, type: workerData.find((w) => w.employeeId === eid && w.workerType)?.workerType ?? null });
    const rows: WorkerRow[] = [];
    const ordered = [...byContract.values()].sort((a, b) => (a.r.employee.rut ?? '').localeCompare(b.r.employee.rut ?? '') || (a.r.contract.startDate?.getTime() ?? 0) - (b.r.contract.startDate?.getTime() ?? 0));
    let derivedType = 0;
    for (const a of ordered) {
      const r = a.r, e = r.employee;
      const issues: Incident[] = [];
      const name = [e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' ');
      const inc = (level: Incident['level'], field: number | null, message: string, origin: string, extra: Partial<Incident> = {}) => issues.push({ level, field, message, origin, employee: name, rut: e.rut, ...extra });
      const L = (codes: readonly string[]) => codes.reduce((s, c) => s + Math.round(a.lines.get(c)?.amount ?? 0), 0);
      const B = (codes: readonly string[]) => { for (const c of codes) { const b = a.lines.get(c)?.base; if (b !== null && b !== undefined) return Math.round(b); } return 0; };
      const rateSum = (codes: readonly string[]) => codes.reduce((s, c) => s + (a.lines.get(c)?.rate ?? 0), 0);
      const ev = await this.reader.employeeValues(r.employeeId, end, undefined);
      const rut = splitRut(e.rut);
      if (!rut) inc('ERROR', 1, `RUT «${e.rut ?? '—'}» inválido (módulo 11)`, ORIGIN.COLABORADOR);
      const sexo = e.gender === 'MALE' ? 'M' : e.gender === 'FEMALE' ? 'F' : null;
      if (!sexo) inc('ERROR', 6, 'Sexo no registrado (M o F): Previred lo exige', ORIGIN.COLABORADOR);
      const nac = e.nationality ? (/^chilen/i.test(e.nationality) ? 0 : 1) : null;
      if (nac === null) inc('ERROR', 7, 'Nacionalidad no registrada', ORIGIN.COLABORADOR);
      const afpId = refOf(ev, 'PRE.AFP'), afpCode = afpId ? codeByName(TABLES.AFP, afpName.get(afpId)) : null;
      const hasAfpLines = L(CONCEPTS.AFP) !== 0;
      const regime = afpCode && afpCode !== '00' ? 'AFP' : hasAfpLines ? null : 'SIP';
      if (afpId && !afpCode) inc('ERROR', 26, `AFP «${afpName.get(afpId) ?? afpId}» sin equivalente en la Tabla N°10`, ORIGIN.INSTITUCION);
      if (!afpId && hasAfpLines) inc('ERROR', 26, 'La liquidación tiene cotización AFP, pero el colaborador no tiene AFP registrada', ORIGIN.PREVISION);
      const hId = refOf(ev, 'SAL.INSTITUCION'), h = hId ? health.get(hId) : undefined;
      const saludCode = h ? codeByName(TABLES.SALUD, h.name) : null;
      if (!h) inc('ERROR', 75, 'Sin institución de salud registrada', ORIGIN.PREVISION);
      else if (!saludCode) inc('ERROR', 75, `Institución de salud «${h.name}» sin equivalente en la Tabla N°16`, ORIGIN.INSTITUCION);
      const isFonasa = saludCode === '07';
      const lineType: WorkerRow['lineType'] = '00';
      const days = a.days ?? null;
      if (days === null) inc('ADVERTENCIA', 13, 'Días trabajados sin registro en la liquidación (sueldo base sin cantidad): se informan 30', ORIGIN.NOMINA);

      // Movimientos de personal del mes (el primero en la línea principal; los demás en líneas 01).
      const moves: Array<{ code: string; from?: string; to?: string; rima?: number; payer?: string }> = [];
      for (const cid of [r.contractId, ...[...a.contractIds].filter((x) => x !== r.contractId)]) {
        const c = contractInfo.get(cid); if (!c) continue;
        const cStart = c.startDate ? iso(c.startDate) : null, cEnd = c.endDate ? iso(c.endDate) : null;
        if (cStart && cStart >= start && cStart <= end) moves.push({ code: c.contractType?.code === 'INDEFINIDO' ? '1' : '7', from: cStart });
        if (cEnd && cEnd >= start && cEnd <= end) moves.push({ code: '2', to: cEnd });
      }
      for (const lv of leaves.filter((x) => x.employeeId === r.employeeId)) {
        const from = iso(lv.startDate) < start ? start : iso(lv.startDate), to = iso(lv.endDate);
        const daysIn = Math.round((Date.parse(to < end ? to : end) - Date.parse(from)) / 86_400_000) + 1;
        const base = valOfLeave.get(lv.id);
        const payer = codeByName(Object.fromEntries(Object.entries(TABLES.PAGADORA_SUBSIDIO).map(([k, v]) => [k, v])), lv.payerName);
        if (base === undefined) inc('ERROR', 92, `Licencia ${from} a ${to}: sin valorización (base mensual) para la RIMA`, ORIGIN.LICENCIA);
        if (!payer) inc('ERROR', 103, `Licencia ${from} a ${to}: entidad pagadora «${lv.payerName ?? '—'}» sin equivalente en la Tabla N°20`, ORIGIN.LICENCIA);
        moves.push({ code: lv.leaveTypeCode && /ACCIDENT|LABORAL|16744/i.test(lv.leaveTypeCode) ? '6' : '3', from, to, rima: base !== undefined ? Math.round((base * daysIn) / 30) : 0, payer: payer ?? undefined });
      }
      for (const lv of unpaid.filter((x) => x.employeeId === r.employeeId)) moves.push({ code: '4', from: iso(lv.startDate) < start ? start : iso(lv.startDate), to: iso(lv.endDate) });
      const mv = moves[0] ?? { code: '0' };

      const afT = valOf(ev, 'AFA.TRAMO'), cargas = Number(valOf(ev, 'AFA.CARGAS') ?? 0);
      const tramo = typeof afT === 'string' && /^[A-D]$/.test(afT) ? afT : cargas > 0 ? null : 'D';
      if (tramo === null) inc('ERROR', 18, 'Cargas familiares sin tramo de asignación familiar', ORIGIN.PREVISION);
      const ri = B(CONCEPTS.AFP) || B(CONCEPTS.SALUD), riAfc = B(CONCEPTS.AFC_T) || B(CONCEPTS.AFC_E), riMut = B(CONCEPTS.MUTUAL) || ri;
      // Topes AFP/salud y AFC: UF del último día del mes de devengo (Indicadores Previsionales de Previred; p. ej. ago-2025:
      // 87,8 UF × UF del 31-08-2025 = $3.457.834). Solo el tope IPS (60 UF) usa la UF del último día del mes anterior.
      if (capAfp && ri > capAfp) inc('ERROR', 27, `Renta imponible ${ri} supera el tope AFP/salud ${capAfp} (${capAfpUf} UF × UF del ${end}, último día del mes de devengo)`, ORIGIN.NOMINA, { concept: 'TOPE_AFP', amount: ri - capAfp });
      if (capAfc && riAfc > capAfc) inc('ERROR', 100, `Renta imponible AFC ${riAfc} supera el tope ${capAfc} (${capAfcUf} UF × UF del ${end})`, ORIGIN.NOMINA, { concept: 'TOPE_AFC', amount: riAfc - capAfc });
      const salud = L(CONCEPTS.SALUD), adic = L(CONCEPTS.SALUD_ADIC);
      const ccafPart = emp.ccafCode && emp.ccafCode !== '00' && isFonasa && ccafFonasaPct !== null ? Math.round((ri * ccafFonasaPct) / 100) : 0;
      if (emp.ccafCode && emp.ccafCode !== '00' && isFonasa && ccafFonasaPct === null) inc('ERROR', 90, 'Empresa con CCAF y trabajador Fonasa: falta el parámetro legal CCAF_COTIZACION_NO_AFILIADOS_ISAPRE_PCT para distribuir el 7% entre Fonasa y CCAF', ORIGIN.PARAMETRO);
      const mutualAmt = L(CONCEPTS.MUTUAL);
      const apvAmt = L(CONCEPTS.APV_A) + L(CONCEPTS.APV_B);
      const apv = savings.find((s) => s.employeeId === r.employeeId && /APV/i.test(String(s.productType)));
      const apvCode = apv ? codeByName(Object.fromEntries(Object.entries(TABLES.APV).filter(([k]) => Number(k) < 100)), afpName.get(apv.institutionId)) : null;
      if (apvAmt > 0 && !apvCode) inc('ERROR', 40, 'APV descontado sin institución autorizada con equivalente en la Tabla N°11', ORIGIN.PREVISION);
      const plan = healthAff.find((x) => x.employeeId === r.employeeId)?.planUfValue;
      const extra = pw(r.employeeId);
      if (!isFonasa && saludCode && saludCode !== '00' && !extra.fun) inc('ADVERTENCIA', 76, 'Sin N° de FUN del contrato de salud: el campo 76 se informa en blanco (regístrelo en Archivo Previred → Antecedentes del trabajador)', ORIGIN.PREVIRED);

      // Cuadratura de cada cotización con su base y tasa del motor (tolerancia 0, como Previred).
      const check = (field: number, label: string, codes: readonly string[], base: number) => {
        const amt = L(codes), rate = rateSum(codes);
        if (!amt || !rate || !base) return;
        const expected = Math.round((base * rate) / 100);
        if (expected !== amt) inc('ERROR', field, `${label}: ${amt} ≠ renta imponible ${base} × ${rate}% = ${expected} (diferencia ${amt - expected}); Previred no admite tolerancia`, ORIGIN.NOMINA, { concept: codes.join('+'), amount: amt - expected });
      };
      check(28, 'Cotización AFP (10% + comisión + 0,1% Ley 21.735)', CONCEPTS.AFP, ri);
      check(29, 'SIS', CONCEPTS.SIS, ri); check(94, 'Expectativa de vida', CONCEPTS.CEV, ri); check(95, 'Rentabilidad protegida', CONCEPTS.CRP, ri);
      check(isFonasa ? 70 : 80, 'Salud 7%', CONCEPTS.SALUD, ri); check(101, 'AFC trabajador', CONCEPTS.AFC_T, riAfc); check(102, 'AFC empleador', CONCEPTS.AFC_E, riAfc);

      const tipo = extra.type !== null ? Number(extra.type) : 0; if (extra.type === null) derivedType++;
      const isl = emp.mutualCode === '00' ? mutualAmt : 0;
      const rec: PRecord = {
        1: rut?.body ?? 0, 2: rut?.dv ?? '', 3: alpha(e.lastName).slice(0, 30), 4: alpha(e.secondLastName).slice(0, 30), 5: alpha(e.firstName).slice(0, 30), 6: sexo ?? '', 7: nac ?? 0,
        8: '01', 9: `${pad2(month)}${year}`, 10: 0, 11: regime ?? '', 12: tipo, 13: days ?? 30, 14: lineType, 15: mv.code,
        16: mv.from ? dmy(mv.from) : '', 17: mv.to ? dmy(mv.to) : '', 18: tramo ?? '', 19: tramo && tramo !== 'D' ? cargas : 0, 20: 0, 21: 0,
        22: tramo && tramo !== 'D' ? L(CONCEPTS.AF) : 0, 23: emp.ccafCode && emp.ccafCode !== '00' ? L(CONCEPTS.AF_RETRO) : 0, 24: 0, 25: '',
        26: regime === 'AFP' ? afpCode : '00', 27: regime === 'AFP' ? ri : 0, 28: regime === 'AFP' ? L(CONCEPTS.AFP) : 0, 29: regime === 'AFP' ? L(CONCEPTS.SIS) : 0, 30: L(CONCEPTS.CUENTA2),
        40: apvAmt > 0 ? apvCode ?? '000' : '000', 41: apvAmt > 0 ? (apv?.contractNumber ?? '').slice(0, 20) : '', 42: apvAmt > 0 ? 1 : 0, 43: apvAmt, 45: '000',
        64: isFonasa || emp.mutualCode === '00' ? ri : 0, 70: isFonasa ? salud - ccafPart : 0, 71: isl,
        75: saludCode ?? '00', 76: !isFonasa && extra.fun ? alpha(extra.fun).slice(0, 16) : '', 77: !isFonasa && saludCode && saludCode !== '00' ? ri : 0, 78: !isFonasa && plan ? 2 : !isFonasa && saludCode && saludCode !== '00' ? 1 : 0,
        79: !isFonasa && plan ? Number(plan).toFixed(2).replace('.', ',').padStart(8, '0') : !isFonasa && saludCode && saludCode !== '00' ? String(salud + adic).padStart(8, '0') : '00000000',
        80: !isFonasa ? salud : 0, 81: !isFonasa ? adic : 0,
        83: emp.ccafCode ?? '00', 84: emp.ccafCode && emp.ccafCode !== '00' ? ri : 0, 90: ccafPart, 91: emp.ccafCode && emp.ccafCode !== '00' ? L(CONCEPTS.AF) + L(CONCEPTS.AF_RETRO) : 0,
        92: mv.rima ?? 0, 93: r.contract.weeklyHours !== null && Number(r.contract.weeklyHours) > 0 && Number(r.contract.weeklyHours) <= 30 ? 2 : 1,
        94: regime === 'AFP' ? L(CONCEPTS.CEV) : 0, 95: regime === 'AFP' ? L(CONCEPTS.CRP) : 0,
        96: emp.mutualCode ?? '00', 97: emp.mutualCode && emp.mutualCode !== '00' ? riMut : 0, 98: emp.mutualCode && emp.mutualCode !== '00' ? mutualAmt : 0, 99: 0,
        100: riAfc, 101: L(CONCEPTS.AFC_T), 102: L(CONCEPTS.AFC_E),
        103: mv.payer ? Number(mv.payer.split('-')[0]) : 0, 104: mv.payer ? mv.payer.split('-')[1] : '',
        105: alpha(r.employment?.costCenterId ? ccCode.get(r.employment.costCenterId) ?? '' : '').slice(0, 20),
      };
      for (const f of FIELDS) if (rec[f.n] === undefined) rec[f.n] = f.kind === 'A' ? '' : 0;
      if (regime === null) inc('ERROR', 11, 'Régimen previsional indeterminado: hay cotización AFP sin AFP con equivalente', ORIGIN.PREVISION);
      const gpr = { afp: L(CONCEPTS.AFP), sis: L(CONCEPTS.SIS), cev: L(CONCEPTS.CEV), crp: L(CONCEPTS.CRP), cci: L(['APORTE_21735_CCI']), salud, adicional: adic, afcT: L(CONCEPTS.AFC_T), afcE: L(CONCEPTS.AFC_E), mutual: mutualAmt, af: L(CONCEPTS.AF) + L(CONCEPTS.AF_RETRO), apv: apvAmt, cuenta2: L(CONCEPTS.CUENTA2), ri, riAfc };
      const row: WorkerRow = { employeeId: r.employeeId, contractId: r.contractId, name, rut: e.rut, costCenter: r.employment?.costCenterName ?? null, regime: r.process?.laborRegime.name ?? null, lineType, record: rec, gpr, issues };
      for (const x of validateLine(rec, { periodStart: start, periodEnd: end, employerHasCcaf: !!emp.ccafCode && emp.ccafCode !== '00', employerHasMutual: !!emp.mutualCode && emp.mutualCode !== '00' })) {
        if (!issues.some((i) => i.field === x.field && i.level === 'ERROR')) inc(x.level, x.field, x.message, x.field && [26, 75, 83, 96].includes(x.field) ? ORIGIN.INSTITUCION : ORIGIN.NOMINA);
      }
      rows.push(row);
      // Movimientos adicionales: líneas 01 inmediatamente después de la principal.
      for (const m2 of moves.slice(1)) {
        const extra: PRecord = {};
        for (const f of FIELDS) extra[f.n] = f.kind === 'A' ? '' : 0;
        for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 26, 93]) extra[n] = rec[n];
        Object.assign(extra, { 13: 0, 14: '01', 15: m2.code, 16: m2.from ? dmy(m2.from) : '', 17: m2.to ? dmy(m2.to) : '', 40: '000', 45: '000', 75: rec[75], 83: rec[83], 96: rec[96], 92: m2.rima ?? 0, 103: m2.payer ? Number(m2.payer.split('-')[0]) : 0, 104: m2.payer ? m2.payer.split('-')[1] : '' });
        rows.push({ ...row, lineType: '01', record: extra, gpr: {}, issues: [] });
      }
    }
    if (derivedType) global.push({ level: 'ADVERTENCIA', field: 12, message: `${derivedType} trabajador(es) sin tipo de trabajador registrado: se informan como activos (tipo 0), coherente con el cálculo (cotizan SIS). Si alguno es pensionado o exento, regístrelo`, origin: ORIGIN.PREVIRED });
    const issues = [...global, ...rows.flatMap((r) => r.issues)];
    return {
      meta: { legalEntity: { id: emp.le.id, name: emp.le.legalName ?? emp.le.name, rut: emp.le.rut }, period: `${year}-${pad2(month)}`, format: { id: PREVIRED_FORMAT.id, label: PREVIRED_FORMAT.label, unverified: PREVIRED_FORMAT.unverified, sources: PREVIRED_FORMAT.sources }, ccafCode: emp.ccafCode, mutualCode: emp.mutualCode, caps: { afp: capAfp, afc: capAfc, uf, ufDate: end } },
      rows, issues, totals: totalsOf(rows.map((r) => r.record)),
      gprTotals: rows.reduce<Record<string, number>>((s, r) => { for (const [k, v] of Object.entries(r.gpr)) if (!['ri', 'riAfc'].includes(k)) s[k] = (s[k] ?? 0) + v; return s; }, {}),
      status: issues.some((i) => i.level === 'ERROR') ? 'CON_ERRORES' : 'VALIDADO',
    };
  }

  /** Antecedentes Previred por trabajador (N° de FUN y tipo de trabajador, Tabla N°5): versionados, con respaldo. */
  async workers(legalEntityId: string) {
    await this.scope.assert([legalEntityId]);
    const emps = await this.prisma.employee.findMany({ where: { contracts: { some: { legalEntityId } } }, select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true }, orderBy: { lastName: 'asc' } });
    const data = await this.prisma.previredWorker.findMany({ where: { employeeId: { in: emps.map((e) => e.id) } }, orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }] });
    return emps.map((e) => ({ employeeId: e.id, rut: e.rut, name: [e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' '), history: data.filter((d) => d.employeeId === e.id) }));
  }

  async saveWorker(d: { legalEntityId: string; employeeId: string; funNumber?: string; workerType?: string; validFrom: string; basis: string }, u: U) {
    if (!hasEffectivePermission(u, 'payroll.previred.export')) throw new ForbiddenException('Requiere el permiso payroll.previred.export');
    await this.scope.assert([d.legalEntityId]);
    if (!(await this.prisma.contract.count({ where: { employeeId: d.employeeId, legalEntityId: d.legalEntityId } }))) throw new BadRequestException('El colaborador no tiene contratos con este empleador');
    const fun = d.funNumber?.trim() || null, type = d.workerType?.trim() || null;
    if (!fun && !type) throw new BadRequestException('Indique el N° de FUN o el tipo de trabajador');
    if (type && !(type in TABLES.TIPO_TRABAJADOR)) throw new BadRequestException('Tipo de trabajador fuera de la Tabla N°5 de Previred');
    if (fun && !/^[A-Za-z0-9-]{1,16}$/.test(fun)) throw new BadRequestException('N° de FUN: hasta 16 caracteres alfanuméricos');
    if (d.basis.trim().length < 10) throw new BadRequestException('Indique el respaldo (contrato de salud, resolución de pensión, etc.)');
    return this.prisma.previredWorker.create({ data: { employeeId: d.employeeId, funNumber: fun, workerType: type, validFrom: new Date(`${d.validFrom}T00:00:00.000Z`), basis: d.basis.trim(), createdBy: u.email, createdByUserId: u.userId } });
  }

  async options() {
    const where = await this.scope.where('id');
    const [entities, periods] = await Promise.all([
      this.prisma.legalEntity.findMany({ where: where as Prisma.LegalEntityWhereInput, select: { id: true, name: true, rut: true }, orderBy: { name: 'asc' } }),
      this.prisma.payrollPeriod.findMany({ where: { processes: { some: {} } }, select: { year: true, month: true, code: true }, orderBy: [{ year: 'desc' }, { month: 'desc' }] }),
    ]);
    return { entities, periods };
  }

  /** Vista consolidada: el detalle por colaborador exige permiso de exportación (datos personales). */
  async view(legalEntityId: string, year: number, month: number, u: U) {
    const b = await this.build(legalEntityId, year, month);
    const detail = hasEffectivePermission(u, 'payroll.previred.export') || hasEffectivePermission(u, 'payroll.previred.authorize');
    return { ...b, rows: detail ? b.rows.map(({ record, ...r }) => ({ ...r, fields: record })) : [], fieldNames: FIELDS.map((f) => ({ n: f.n, name: f.name })) };
  }

  /**
   * Cuadratura previsional: GPR (nómina definitiva) → archivo Previred → planillas registradas (aceptadas y pagadas),
   * por institución, con diferencias individuales y la comparación con el mes anterior.
   */
  async reconciliation(legalEntityId: string, year: number, month: number) {
    const b = await this.build(legalEntityId, year, month);
    const t = b.totals, g = b.gprTotals;
    const sumAfp = (k: 'cot' | 'sis' | 'cev' | 'crp' | 'ri' | 'cuenta2') => Object.values(t.afp).reduce((s, x) => s + x[k], 0);
    const sumSalud = Object.values(t.salud).reduce((s, x) => s + x.obligatoria, 0) + Object.values(t.ccaf).reduce((s, x) => s + x.cotizacion, 0);
    const checks = [
      ['Cotización AFP + comisión + 0,1% Ley 21.735 (cuenta individual)', g.afp ?? 0, sumAfp('cot')], ['SIS (empleador)', g.sis ?? 0, sumAfp('sis')],
      ['Ley 21.735 · compensación por expectativa de vida', g.cev ?? 0, sumAfp('cev')], ['Ley 21.735 · rentabilidad protegida', g.crp ?? 0, sumAfp('crp')],
      ['Salud 7% (Fonasa + CCAF + Isapre obligatoria)', g.salud ?? 0, sumSalud], ['Salud adicional Isapre', g.adicional ?? 0, Object.values(t.salud).reduce((s, x) => s + x.adicional, 0)],
      ['AFC trabajador', g.afcT ?? 0, t.afc.trabajador], ['AFC empleador', g.afcE ?? 0, t.afc.empleador],
      ['Ley 16.744 (mutual o ISL)', g.mutual ?? 0, Object.values(t.mutual).reduce((s, x) => s + x.cot, 0) + t.isl], ['APV', g.apv ?? 0, t.apv], ['Cuenta 2 (ahorro voluntario AFP)', g.cuenta2 ?? 0, sumAfp('cuenta2')],
    ].map(([name, gpr, file]) => ({ name: name as string, gpr: gpr as number, file: file as number, difference: (file as number) - (gpr as number), ok: file === gpr }));
    // Planillas registradas (declaradas o pagadas) de la última emisión autorizada del período.
    const last = await this.prisma.previredEmission.findFirst({ where: { legalEntityId, year, month, status: 'GENERADO' }, orderBy: { number: 'desc' }, include: { events: { orderBy: { createdAt: 'asc' } } } });
    const declared = last?.events.filter((e) => ['DECLARADO', 'PAGADO'].includes(e.status) && e.amounts) ?? [];
    const planillas = declared.map((e) => ({ status: e.status, occurredOn: e.occurredOn, folio: e.folio, amounts: e.amounts as Record<string, number>, total: Object.values((e.amounts ?? {}) as Record<string, number>).reduce((s, v) => s + Number(v), 0) }));
    const fileTotal = checks.reduce((s, c) => s + c.file, 0);
    // Comparación intermensual (mismas reglas sobre el mes anterior, si tiene nómina definitiva).
    const py = month === 1 ? year - 1 : year, pm = month === 1 ? 12 : month - 1;
    const prev = await this.build(legalEntityId, py, pm).catch(() => null);
    const prevT = prev?.totals;
    const vs = (cur: number, before: number | undefined) => ({ current: cur, previous: before ?? null, change: before === undefined ? null : cur - before });
    return {
      meta: b.meta, status: b.status, workers: t.workers, lines: t.lines, checks,
      byInstitution: { afp: t.afp, salud: t.salud, afc: t.afc, mutual: t.mutual, isl: t.isl, ccaf: t.ccaf },
      law21735: { cuentaIndividual: g.cci ?? 0, expectativaVida: g.cev ?? 0, rentabilidadProtegida: g.crp ?? 0, nota: 'El 0,1% a la cuenta individual se declara dentro del campo 28 (cotización AFP); expectativa de vida (94) y rentabilidad protegida (95) en campos propios; el SIS (29) por separado.' },
      individual: b.rows.flatMap((r) => r.issues.filter((i) => i.concept).map((i) => ({ worker: r.name, rut: r.rut, concept: i.concept, amount: i.amount, cause: i.message, origin: i.origin }))),
      issues: b.issues,
      planillas: { emission: last ? { number: last.number, authorizedAt: last.authorizedAt } : null, records: planillas, fileTotal, differences: planillas.map((p) => ({ status: p.status, folio: p.folio, total: p.total, difference: p.total - fileTotal })) },
      monthOverMonth: prevT ? { period: prev!.meta.period, workers: vs(t.workers, prevT.workers), afp: vs(sumAfp('cot'), Object.values(prevT.afp).reduce((s, x) => s + x.cot, 0)), salud: vs(sumSalud, Object.values(prevT.salud).reduce((s, x) => s + x.obligatoria, 0) + Object.values(prevT.ccaf).reduce((s, x) => s + x.cotizacion, 0)), afc: vs(t.afc.trabajador + t.afc.empleador, prevT.afc.trabajador + prevT.afc.empleador), ri: vs(sumAfp('ri'), Object.values(prevT.afp).reduce((s, x) => s + x.ri, 0)) } : null,
    };
  }

  // ── Emisión, autorización y descarga ─────────────────────────────────────
  async generate(d: { legalEntityId: string; year: number; month: number; format: 'FIJO' | 'VARIABLE'; rectificationReason?: string }, u: U) {
    if (!hasEffectivePermission(u, 'payroll.previred.export')) throw new ForbiddenException('Requiere el permiso payroll.previred.export');
    const b = await this.build(d.legalEntityId, d.year, d.month);
    const previous = await this.prisma.previredEmission.findFirst({ where: { legalEntityId: d.legalEntityId, year: d.year, month: d.month, status: 'GENERADO' }, orderBy: { number: 'desc' }, include: { events: { select: { status: true } } } });
    const reason = d.rectificationReason?.trim() ?? '';
    const declaredBefore = !!previous?.events.some((e) => ['DECLARADO', 'PAGADO', 'ACEPTADO'].includes(e.status));
    if (declaredBefore && reason.length < 20) throw new ConflictException(`La emisión N°${previous!.number} ya fue declarada o pagada: una nueva es una RECTIFICACIÓN e indica su motivo (mínimo 20 caracteres). No se duplica la obligación: Previred trata la nueva carga como rectificatoria`);
    const errors = b.issues.filter((i) => i.level === 'ERROR');
    const base = { legalEntityId: d.legalEntityId, year: d.year, month: d.month, formatId: PREVIRED_FORMAT.id, layout: d.format, workerCount: b.totals.workers, lineCount: b.rows.length, totals: b.totals as unknown as Prisma.InputJsonValue, gprTotals: b.gprTotals as unknown as Prisma.InputJsonValue, issues: b.issues as unknown as Prisma.InputJsonValue, rectifies: previous?.id ?? null, rectificationReason: reason || null, createdBy: u.email, createdByUserId: u.userId };
    if (errors.length) {
      const e = await this.prisma.previredEmission.create({ data: { ...base, status: 'BLOQUEADO', sha256: sha(JSON.stringify(b.issues)) } });
      return { emissionId: e.id, number: e.number, status: 'BLOQUEADO', errors: errors.length, warnings: b.issues.length - errors.length, issues: b.issues };
    }
    const text = b.rows.map((r) => (d.format === 'FIJO' ? buildFixedLine(r.record) : buildVariableLine(r.record))).join('\r\n') + '\r\n';
    const file = encodeAnsi(text);
    if (d.format === 'FIJO') { const back = parseFixed(file); if (back.issues.length || back.rows.length !== b.rows.length) throw new ConflictException(`El archivo generado no supera su propia verificación: ${back.issues.slice(0, 3).join('; ')}`); }
    const rut = splitRut(b.meta.legalEntity.rut)!;
    const fileName = `previred_${rut.body}${rut.dv}_${d.year}${pad2(d.month)}_${d.format === 'FIJO' ? 'fijo' : 'variable'}.txt`;
    const e = await this.prisma.previredEmission.create({ data: { ...base, status: 'GENERADO', fileName, fileKey: saveFile('previred', file), sha256: sha(file) } });
    return { emissionId: e.id, number: e.number, status: 'GENERADO', fileName, sha256: e.sha256, lines: b.rows.length, workers: b.totals.workers, rectifies: previous?.id ?? null, warnings: b.issues.length, issues: b.issues, authorization: 'PENDIENTE: otra persona debe autorizar la descarga' };
  }

  /** Autorización de la descarga por una PERSONA distinta (cuenta, correo y RUN) de quien generó el archivo. */
  async authorize(id: string, notes: string, u: U) {
    if (!hasEffectivePermission(u, 'payroll.previred.authorize')) throw new ForbiddenException('Requiere el permiso payroll.previred.authorize');
    const e = await this.prisma.previredEmission.findUnique({ where: { id } });
    if (!e || e.status !== 'GENERADO') throw new ConflictException('Solo se autoriza un archivo generado');
    await this.scope.assert([e.legalEntityId]);
    if (e.authorizedAt) throw new ConflictException('El archivo ya fue autorizado');
    if (await this.identity.same({ userId: u.userId }, { userId: e.createdByUserId, email: e.createdBy })) throw new ForbiddenException('Segregación de funciones: quien generó el archivo no autoriza su descarga');
    return this.prisma.previredEmission.update({ where: { id }, data: { authorizedBy: u.email, authorizedByUserId: u.userId, authorizedAt: new Date(), authorizationNotes: notes } });
  }

  async file(id: string, u: U) {
    if (!hasEffectivePermission(u, 'payroll.previred.export') && !hasEffectivePermission(u, 'payroll.previred.authorize')) throw new ForbiddenException('Requiere permiso de Previred');
    const e = await this.prisma.previredEmission.findUnique({ where: { id } });
    if (!e || !e.fileKey) throw new NotFoundException('La emisión no tiene archivo');
    await this.scope.assert([e.legalEntityId]);
    if (!e.authorizedAt) throw new ForbiddenException('El archivo aún no está autorizado: no se descarga');
    const buffer = readStoredFile(e.fileKey);
    if (sha(buffer) !== e.sha256) throw new ConflictException('El archivo no coincide con su huella registrada: no se entrega');
    return { buffer, name: e.fileName! };
  }

  async emissions(legalEntityId: string, year?: number, month?: number) {
    await this.scope.assert([legalEntityId]);
    return this.prisma.previredEmission.findMany({ where: { legalEntityId, ...(year ? { year } : {}), ...(month ? { month } : {}) }, orderBy: { number: 'desc' }, take: 200, include: { events: { orderBy: { createdAt: 'asc' }, select: { id: true, status: true, occurredOn: true, folio: true, amounts: true, notes: true, evidenceName: true, registeredBy: true, createdAt: true } } } });
  }

  /**
   * Resultado posterior en Previred, con evidencia: CARGADO → ACEPTADO / OBSERVADO / RECHAZADO → DECLARADO → PAGADO.
   * GPR no se conecta con Previred: cada estado lo registra una persona con su comprobante.
   */
  async registerEvent(id: string, d: { status: string; occurredOn: string; folio?: string; notes: string; amounts?: Record<string, number> }, file: { originalname: string; size: number; buffer: Buffer } | undefined, u: U) {
    if (!hasEffectivePermission(u, 'payroll.previred.register')) throw new ForbiddenException('Requiere el permiso payroll.previred.register');
    const e = await this.prisma.previredEmission.findUnique({ where: { id }, include: { events: { select: { status: true } } } });
    if (!e || e.status !== 'GENERADO') throw new ConflictException('Solo se registran resultados de un archivo generado');
    await this.scope.assert([e.legalEntityId]);
    if (!e.authorizedAt) throw new ConflictException('El archivo no fue autorizado ni descargado: no puede haberse cargado en Previred');
    const done = new Set(e.events.map((x) => x.status));
    const need: Record<string, string[]> = { CARGADO: [], ACEPTADO: ['CARGADO'], OBSERVADO: ['CARGADO'], RECHAZADO: ['CARGADO'], DECLARADO: ['ACEPTADO'], PAGADO: ['DECLARADO'], RECTIFICADO: ['DECLARADO'] };
    if (!(d.status in need)) throw new BadRequestException('Estado no válido');
    for (const n of need[d.status]) if (!done.has(n)) throw new ConflictException(`Para registrar ${d.status} primero debe constar ${n}`);
    if (done.has('RECHAZADO') && d.status !== 'CARGADO') throw new ConflictException('El archivo fue rechazado: corrija y genere uno nuevo');
    if (['DECLARADO', 'PAGADO'].includes(d.status) && (!d.amounts || !Object.keys(d.amounts).length)) throw new BadRequestException('Indique los montos de la planilla por institución (copiados del comprobante)');
    if (!file) throw new BadRequestException('Adjunte la evidencia (comprobante, planilla o informe de Previred)');
    const { sha256 } = validateFile(file);
    return this.prisma.previredEvent.create({ data: { emissionId: id, status: d.status, occurredOn: new Date(`${d.occurredOn}T00:00:00.000Z`), folio: d.folio ?? null, notes: d.notes, amounts: (d.amounts ?? null) as unknown as Prisma.InputJsonValue, evidenceKey: saveFile('previred-evidencias', file.buffer), evidenceName: file.originalname.slice(0, 255), evidenceSha256: sha256, registeredBy: u.email, registeredByUserId: u.userId } });
  }

  /** Verificación local de un archivo de largo fijo (generado por GPR o por otro sistema). Nada se envía a Previred. */
  verify(file: { originalname: string; buffer: Buffer } | undefined) {
    if (!file) throw new BadRequestException('Adjunte el archivo');
    const p = parseFixed(file.buffer);
    const content: PIssue[] = [];
    // Códigos con ceros significativos (tablas de 2 o 3 dígitos) se conservan; el resto de los numéricos se lee como número.
    const padded = new Set([8, 9, 10, 26, 40, 45, 75, 83, 96]);
    p.rows.forEach((r, i) => { const rec: PRecord = {}; for (const f of FIELDS) { const v = r[f.n] ?? ''; rec[f.n] = f.kind === 'N' && !padded.has(f.n) ? (/^\d+$/.test(v) ? String(Number(v)) : v) : v.trim(); } for (const x of validateLine(rec, { periodStart: '0000-00-00', periodEnd: '9999-12-31', employerHasCcaf: rec[83] !== '00', employerHasMutual: rec[96] !== '00' })) content.push({ ...x, message: `Línea ${i + 1}: ${x.message}` }); });
    return { fileName: file.originalname, sha256: sha(file.buffer), lines: p.rows.length, structure: p.issues, content: content.slice(0, 500), contentCount: content.length, ok: !p.issues.length && !content.some((x) => x.level === 'ERROR'), format: PREVIRED_FORMAT.id };
  }
}
export type { Totals };
