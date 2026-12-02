import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { FictitiousSimulationService, type FictitiousCase } from './fictitious-simulation.service.js';
import { LEGAL_PARAMETER_CATALOG } from '../legal-parameters/catalog.js';
import { ACCUMULATOR_PREFIX, CONCEPT_PREFIX, LEGAL_PARAM_PREFIX, OCCURRENCE_VARIABLES, POST_FORMULA_ALGORITHM, SEGMENTATIONS } from './configurable-formulas.js';
import { POST_SOURCES } from './accumulators.js';
import { EXTRAORDINARY_CONTRIBUTION_UNTIL } from './ct-route.js';
import { IsString, Matches } from 'class-validator';
import { DataFunctionsService } from './data-functions.service.js';
import { DATA_FUNCTIONS, TEMPORAL_VARIABLES } from './data-functions.js';

class EvaluateFunctionDto {
  @IsString() employeeId: string;
  @Matches(/^\d{4}-\d{2}$/, { message: 'Período AAAA-MM' }) period: string;
  @IsString() expression: string;
}
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LegalParameterResolutionError, LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { IMPLEMENTED_ENGINE_REGIMES, NOT_CALCULATED_REGIME } from '../payroll/regime-resolver.js';
import { ENGINE_VERSION, PayrollEngineService } from './payroll-engine.service.js';
import { ENGINE_FORMULA_VARIABLES, FORMULA_ALGORITHM, isLegalConcept } from './configurable-formulas.js';
import { SYSTEM_CONCEPT_CODES } from '../payroll-run/system-concepts.js';
import type { PayrollEngineRegime } from '../generated/prisma/enums.js';
import { Optional } from '@nestjs/common';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { todayCivil } from '../common/time/time.js';

/** Parámetros que la ruta CT exige para un período (de alcance global). */
const CT_REQUIRED = [
  'UF', 'UTM', 'IMM_GENERAL', 'TOPE_IMPONIBLE_AFP_SALUD_UF', 'TOPE_IMPONIBLE_AFC_UF', 'AFP_COTIZACION_OBLIGATORIA_PCT', 'SALUD_COTIZACION_PCT',
  'AFC_TRABAJADOR_INDEFINIDO_PCT', 'AFC_EMPLEADOR_INDEFINIDO_PCT', 'AFC_TRABAJADOR_PLAZO_FIJO_PCT', 'AFC_EMPLEADOR_PLAZO_FIJO_PCT',
  'GRATIF_ART50_PCT', 'GRATIF_ART50_TOPE_IMM', 'APV_B_TOPE_MENSUAL_UF', 'SIS_TASA_PCT', 'APORTE_EMPLEADOR_21735_CCI_PCT',
  'APORTE_EMPLEADOR_21735_CEV_PCT', 'APORTE_EMPLEADOR_21735_CRP_PCT', 'MUTUAL_COTIZACION_BASICA_PCT', 'MUTUAL_COTIZACION_EXTRAORDINARIA_PCT', 'MUTUAL_SANNA_PCT',
];
/** Exigidos solo en ciertos casos (antigüedad de 11 años en contrato indefinido). */
const CT_CONDITIONAL = ['AFC_TRABAJADOR_INDEFINIDO_11_ANIOS_PCT', 'AFC_EMPLEADOR_INDEFINIDO_11_ANIOS_PCT'];

@UseGuards(RolesGuard)
@Controller('payroll-engine')
export class PayrollEngineController {
  constructor(
    private readonly engine: PayrollEngineService,
    private readonly legal: LegalParameterResolverService,
    private readonly prisma: PrismaService,
    private readonly functions: DataFunctionsService,
    private readonly fictitious: FictitiousSimulationService,
    @Optional() private readonly scope?: EmployerScopeService,
  ) {}

  /** Motor parametrizable: simulación con antecedentes ficticios (no lee ni escribe datos reales). */
  @Roles('ADMIN', 'RRHH')
  @Post('simulate-fictitious')
  simulateFictitious(@Body() body: FictitiousCase) {
    return this.fictitious.run(body);
  }

  /** Fase 14: catálogo de consultas especializadas a Clases de Datos y palabras temporales. */
  @Roles('ADMIN', 'RRHH')
  @Get('functions')
  functionCatalog() {
    return { functions: DATA_FUNCTIONS, temporal: Object.entries(TEMPORAL_VARIABLES).map(([code, description]) => ({ code, description })) };
  }

  /** Fase 14: prueba una expresión con las consultas especializadas para un colaborador y período. */
  @Roles('ADMIN', 'RRHH')
  @Post('functions/evaluate')
  evaluateFunction(@Body() dto: EvaluateFunctionDto) {
    return this.functions.evaluate(dto.employeeId, dto.period, dto.expression);
  }

  /**
   * Registro de algoritmos y plan de ejecución (fuente única: el registro del motor).
   * Por régimen jurídico: secuencia, dependencias, versión y tipo de cada algoritmo
   * (legal obligatorio / lectura de antecedentes / fórmulas configurables), los
   * parámetros legales que consulta con la versión vigente al día `on`, y las fórmulas
   * configurables activas indicando si el motor las aplica.
   */
  @Roles('ADMIN', 'RRHH')
  @Get('algorithms')
  async algorithms(@Query('on') onQ?: string) {
    const on = /^\d{4}-\d{2}-\d{2}$/.test(onQ ?? '') ? onQ! : todayCivil();
    const onDate = new Date(`${on}T00:00:00.000Z`);
    const describe = (a: { code: string; version: number; description: string; regimes: string[]; dependsOn: string[]; transitional?: boolean }) =>
      ({ code: a.code, version: a.version, description: a.description, regimes: a.regimes, dependsOn: a.dependsOn, transitional: !!a.transitional });
    const all = this.engine.registry.list();
    const codes = [...new Set(all.flatMap((a) => a.parameterCodes ?? []))];
    // ACUM-01: los acumuladores LOCALES se ofrecen solo de las empresas del alcance del usuario.
    const scopeIds = (await this.scope?.current()) ?? null;
    const [regimes, legalParams, formulas, maintainerVars, parameters, tables, accumulators, conceptCodes] = await Promise.all([
      this.prisma.laborRegime.findMany({ select: { id: true, code: true, name: true, engineRegime: true }, orderBy: { code: 'asc' } }),
      this.prisma.legalParameter.findMany({
        where: { parameterCode: { in: codes }, status: 'APPROVED', effectiveFrom: { lte: onDate }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: onDate } }] },
        select: { parameterCode: true, scopeKey: true, version: true, effectiveFrom: true, effectiveTo: true },
        orderBy: { effectiveFrom: 'desc' },
      }),
      this.prisma.payrollFormula.findMany({ where: { status: 'ACTIVE' }, include: { concept: true }, orderBy: [{ conceptId: 'asc' }, { version: 'desc' }] }),
      this.prisma.payrollVariable.findMany({ where: { isActive: true }, orderBy: { code: 'asc' } }),
      this.prisma.payrollParameter.findMany({ where: { isActive: true }, select: { code: true } }),
      this.prisma.payrollTable.findMany({ where: { isActive: true }, select: { code: true } }),
      this.prisma.payrollAccumulator.findMany({ where: { isActive: true, ...(scopeIds ? { OR: [{ legalEntityId: null }, { legalEntityId: { in: scopeIds } }] } : {}) }, select: { code: true, name: true, kind: true, source: true, legalEntityId: true, laborRegimeId: true, targetGroupId: true, legalEntity: { select: { name: true } }, versions: { where: { status: { in: ['ACTIVE', 'APPROVED', 'PENDING_APPROVAL', 'DRAFT'] } }, orderBy: { version: 'desc' }, take: 1, select: { stage: true, status: true } } }, orderBy: { code: 'asc' } }),
      this.prisma.payrollConcept.findMany({ where: { isActive: true }, select: { code: true, name: true }, orderBy: { code: 'asc' } }),
    ]);
    const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
    const vigencia = (code: string) => {
      const rows = legalParams.filter((p) => p.parameterCode === code);
      const global = rows.find((p) => p.scopeKey === 'GLOBAL') ?? rows[0];
      return global
        ? { code, approved: true, version: global.version, scope: global.scopeKey, scopes: rows.length, from: day(global.effectiveFrom), to: day(global.effectiveTo) }
        : { code, approved: false, version: null, scope: null, scopes: 0, from: null, to: null };
    };
    const formulaView = (f: (typeof formulas)[number]) => {
      const legal = isLegalConcept(f.concept);
      const reason = legal
        ? `${f.concept.code} es un concepto legal: lo calcula el algoritmo ${all.find((a) => a.concepts?.includes(f.concept.code))?.code ?? 'del régimen'}; esta fórmula no se aplica`
        : !f.concept.isActive ? 'Concepto inactivo' : f.concept.calculationMode !== 'FORMULA' ? `Concepto en modo ${f.concept.calculationMode}` : null;
      return {
        id: f.id, conceptCode: f.concept.code, conceptName: f.concept.name, version: f.version, expression: f.formulaExpression, condition: f.condition,
        laborRegimeId: f.laborRegimeId, legalEntityId: f.legalEntityId, from: day(f.effectiveFrom), to: day(f.effectiveTo),
        kind: legal ? 'LEGAL_CONCEPT' : 'CONFIGURABLE', appliesInEngine: !reason, reason,
      };
    };
    return {
      engineVersion: ENGINE_VERSION,
      on,
      notImplementedStatus: NOT_CALCULATED_REGIME,
      algorithms: all.map(describe),
      plans: Object.fromEntries([...IMPLEMENTED_ENGINE_REGIMES].map((r) => [r, this.engine.registry.plan(r).map((a) => `${a.code}@${a.version}`)])),
      regimes: regimes.map((r) => {
        const implemented = !!r.engineRegime && IMPLEMENTED_ENGINE_REGIMES.has(r.engineRegime as PayrollEngineRegime);
        return {
          id: r.id, code: r.code, name: r.name, engineRegime: r.engineRegime, implemented,
          steps: implemented ? this.engine.registry.plan(r.engineRegime!).map((a, i) => ({
            sequence: i + 1, code: a.code, version: a.version, kind: a.kind ?? 'LEGAL', description: a.description, dependsOn: a.dependsOn,
            concepts: a.concepts ?? [], parameters: (a.parameterCodes ?? []).map(vigencia),
          })) : [],
          formulas: formulas.filter((f) => !f.laborRegimeId || f.laborRegimeId === r.id).map((f) => ({ ...formulaView(f), appliesInEngine: implemented && formulaView(f).appliesInEngine })),
        };
      }),
      formulaStep: FORMULA_ALGORITHM,
      legalConcepts: [...SYSTEM_CONCEPT_CODES],
      variables: {
        engine: Object.entries(ENGINE_FORMULA_VARIABLES).map(([code, v]) => ({ code, ...v })),
        maintainer: maintainerVars.map((v) => ({ code: v.code, name: v.name, source: v.source, providedByEngine: !!ENGINE_FORMULA_VARIABLES[v.code] })),
        parameters: parameters.map((p) => p.code),
        tables: tables.map((t) => t.code),
        // Motor parametrizable: parámetros legales (PL_), resultados de conceptos (CONCEPTO_), acumuladores (ACUM_, etapa POST) y novedades.
        legal: LEGAL_PARAMETER_CATALOG.map((p) => ({ code: `${LEGAL_PARAM_PREFIX}${p.code}`, description: p.name })),
        concepts: conceptCodes.map((c) => ({ code: `${CONCEPT_PREFIX}${c.code}`, description: `Resultado de ${c.name}` })),
        // ACUM-01: etapa en que se resuelve cada acumulador; los LOCALES, con su empresa (solo los leen fórmulas de esa empresa).
        accumulators: accumulators.map((a) => {
          const stage = a.kind === 'SISTEMA' ? (POST_SOURCES.has(a.source ?? '') ? 'POST' : 'FINAL') : a.versions[0]?.stage ?? 'POST';
          return { code: `${ACCUMULATOR_PREFIX}${a.code}`, description: a.name, kind: a.kind, stage, legalEntityId: a.legalEntityId, legalEntityName: a.legalEntity?.name ?? null, laborRegimeId: a.laborRegimeId, targetGroupId: a.targetGroupId, availableInPre: a.kind === 'LOCAL' && stage === 'PRE', availableInPost: stage === 'PRE' || stage === 'POST' };
        }),
        occurrence: Object.entries(OCCURRENCE_VARIABLES).map(([code, description]) => ({ code, description })),
      },
      segmentations: Object.entries(SEGMENTATIONS).map(([code, description]) => ({ code, description })),
      postFormulaStep: POST_FORMULA_ALGORITHM,
    };
  }

  /**
   * C4: preparación del período para el cálculo definitivo del Código del Trabajo:
   * parámetros normativos faltantes (globales, por AFP y por empleador), los
   * condicionales sin aprobar y las incidencias bancarias abiertas.
   */
  @Roles('ADMIN', 'RRHH')
  @Get('readiness')
  async readiness(@Query('year') yearQ?: string, @Query('month') monthQ?: string) {
    const now = new Date();
    const year = Number(yearQ) || now.getUTCFullYear();
    const month = Number(monthQ) || now.getUTCMonth() + 1;
    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 0));
    const check = async (code: string, on: Date, scope?: string) => {
      try {
        const p = await this.legal.resolveNumber(code, on, scope);
        return { code, scope: scope ?? null, ok: true, version: p.version, value: p.value.toString() };
      } catch (err) {
        if (err instanceof LegalParameterResolutionError) return { code, scope: scope ?? null, ok: false, reason: err.message };
        throw err;
      }
    };
    const table = await this.legal.resolveTaxTable(start).then(() => ({ code: 'IUSC_TABLA_MENSUAL', scope: null, ok: true }))
      .catch((err) => ({ code: 'IUSC_TABLA_MENSUAL', scope: null, ok: false, reason: (err as Error).message }));
    const [afps, entities] = await Promise.all([
      this.prisma.afpEntity.findMany({ select: { id: true, name: true } }),
      this.prisma.legalEntity.findMany({ where: { status: 'ACTIVE' }, select: { id: true, name: true } }),
    ]);
    const required = [
      // CT-10 v2: la cotización extraordinaria solo se exige en períodos hasta su término legal (2019).
      ...(await Promise.all(CT_REQUIRED.filter((c) => c !== 'MUTUAL_COTIZACION_EXTRAORDINARIA_PCT' || end.toISOString().slice(0, 10) <= EXTRAORDINARY_CONTRIBUTION_UNTIL).map((c) => check(c, c === 'UTM' ? start : end)))),
      table,
      ...(await Promise.all(afps.map((a) => check('AFP_COMISION_PCT', end, a.id).then((r) => ({ ...r, scopeName: a.name }))))),
      ...(await Promise.all(entities.map((e) => check('MUTUAL_COTIZACION_ADICIONAL_PCT', end, e.id).then((r) => ({ ...r, scopeName: e.name }))))),
    ];
    const conditional = await Promise.all(CT_CONDITIONAL.map((c) => check(c, end)));
    const bankIncidents = await this.prisma.integrationException.findMany({ where: { status: 'OPEN' }, select: { id: true, kind: true, itemCode: true, employeeId: true, message: true, firstSeenAt: true } });
    return {
      period: `${year}-${String(month).padStart(2, '0')}`,
      readyForDefinitive: required.every((r) => r.ok) && bankIncidents.length === 0,
      missingRequired: required.filter((r) => !r.ok),
      conditionalPending: conditional.filter((r) => !r.ok),
      notInCatalog: ['Sobrecotización de trabajo pesado (Ley 19.404): sin código en el catálogo legal; un colaborador con trabajo pesado queda bloqueado'],
      openIncidents: bankIncidents,
      satisfied: required.filter((r) => r.ok).length,
    };
  }
}
