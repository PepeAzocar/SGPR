import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LegalParameterResolutionError, LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { IMPLEMENTED_ENGINE_REGIMES, NOT_CALCULATED_REGIME } from '../payroll/regime-resolver.js';
import { ENGINE_VERSION, PayrollEngineService } from './payroll-engine.service.js';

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
  ) {}

  /** Registro de algoritmos y plan de ejecución por régimen implementado. */
  @Roles('ADMIN', 'RRHH')
  @Get('algorithms')
  algorithms() {
    const describe = (a: { code: string; version: number; description: string; regimes: string[]; dependsOn: string[]; transitional?: boolean }) =>
      ({ code: a.code, version: a.version, description: a.description, regimes: a.regimes, dependsOn: a.dependsOn, transitional: !!a.transitional });
    return {
      engineVersion: ENGINE_VERSION,
      notImplementedStatus: NOT_CALCULATED_REGIME,
      algorithms: this.engine.registry.list().map(describe),
      plans: Object.fromEntries([...IMPLEMENTED_ENGINE_REGIMES].map((r) => [r, this.engine.registry.plan(r).map((a) => `${a.code}@${a.version}`)])),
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
      ...(await Promise.all(CT_REQUIRED.map((c) => check(c, c === 'UTM' ? start : end)))),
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
