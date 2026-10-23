import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { DataClassReader } from '../payroll-data/data-class-reader.service.js';
import { evaluateFormula, extractCalls, FormulaError, NotVerifiableError } from '../payroll-formulas/formula-engine.js';
import { bindDataFunctions, DATA_FUNCTIONS, temporalValues, type DataSnapshot, type FunctionCallTrace, type Period } from './data-functions.js';

/**
 * Instantánea de Clases de Datos de un colaborador para las consultas especializadas.
 * Ventana: desde el inicio del mes anterior hasta el fin del período (PERIODO_ANTERIOR
 * incluido), según lo conocido al instante de corte.
 */
export async function loadDataSnapshot(prisma: PrismaService, reader: DataClassReader, employeeId: string, period: Period, asOf?: Date): Promise<DataSnapshot> {
  const t = temporalValues(period);
  const from = `${t.PERIODO_ANTERIOR}-01`;
  const employerIds = (await reader.window({ employeeId, legalEntityIds: [], from, to: t.FIN_PERIODO, asOf }))
    .filter((r) => r.itemCode === 'CTR.EMPLEADOR').map((r) => String(r.value));
  const [records, regimes, centers, factorTables, contractTypes] = await Promise.all([
    reader.window({ employeeId, legalEntityIds: [...new Set(employerIds)], from, to: t.FIN_PERIODO, asOf }),
    prisma.laborRegime.findMany({ select: { id: true, code: true } }),
    prisma.costCenter.findMany({ select: { id: true, code: true } }),
    // BIE-001: tablas de factores ACTIVAS que tocan la ventana (configuración de Nómina).
    prisma.bienniumFactorTable.findMany({
      where: { status: 'ACTIVE', effectiveFrom: { lte: new Date(`${t.FIN_PERIODO}T00:00:00.000Z`) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date(`${from}T00:00:00.000Z`) } }] },
      include: { laborRegime: { select: { code: true } }, factors: { select: { bienniumNumber: true, factor: true } } },
    }),
    prisma.contractType.findMany({ select: { id: true, code: true } }),
  ]);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  return {
    records,
    laborRegimeCodes: Object.fromEntries(regimes.map((r) => [r.id, r.code])),
    costCenterCodes: Object.fromEntries(centers.map((c) => [c.id, c.code])),
    contractTypeCodes: Object.fromEntries(contractTypes.map((c) => [c.id, c.code])),
    bienniumFactors: factorTables.map((ft) => ({
      id: ft.id, regimeCode: ft.laborRegime.code, version: ft.version, from: day(ft.effectiveFrom), to: ft.effectiveTo ? day(ft.effectiveTo) : null,
      factors: Object.fromEntries(ft.factors.map((x) => [x.bienniumNumber, x.factor.toString()])),
    })),
  };
}

/**
 * Instantánea de Clases de Datos para las consultas especializadas y prueba de
 * expresiones por colaborador. Lee solo por DataClassReader (registros integrados).
 */
@Injectable()
export class DataFunctionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: DataClassReader,
  ) {}

  snapshot(employeeId: string, period: Period, asOf?: Date): Promise<DataSnapshot> {
    return loadDataSnapshot(this.prisma, this.reader, employeeId, period, asOf);
  }

  /** Valida aridad y existencia de las funciones del catálogo usadas por una expresión. */
  static validateCalls(expression: string) {
    const builtins = new Set(['IF', 'ROUND', 'MIN', 'MAX', 'SUM', 'ABS', 'LOOKUP']);
    for (const c of extractCalls(expression)) {
      if (builtins.has(c.name)) continue;
      const def = DATA_FUNCTIONS.find((f) => f.code === c.name);
      if (!def) throw new BadRequestException(`Función desconocida: ${c.name}`);
      if (def.params.length !== c.argc) throw new BadRequestException(`${c.name} requiere ${def.params.length} argumento(s): ${def.params.map((p) => p.name).join(', ')}`);
    }
  }

  /** Prueba una expresión con las consultas especializadas para un colaborador y período. */
  async evaluate(employeeId: string, period: string, expression: string) {
    if (!/^\d{4}-\d{2}$/.test(period)) throw new BadRequestException('Período AAAA-MM');
    DataFunctionsService.validateCalls(expression);
    const snap = await this.snapshot(employeeId, period);
    const calls: FunctionCallTrace[] = [];
    try {
      const value = evaluateFormula(expression, { variables: temporalValues(period), functions: bindDataFunctions(snap, calls) });
      return { outcome: 'VALOR', value, calls };
    } catch (err) {
      if (err instanceof NotVerifiableError) return { outcome: 'NO VERIFICABLE', reason: err.message, calls };
      if (err instanceof FormulaError) throw new BadRequestException(err.message);
      throw err;
    }
  }
}
