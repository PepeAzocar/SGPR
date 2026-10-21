import { Controller, Get, UseGuards } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { IMPLEMENTED_ENGINE_REGIMES, NOT_CALCULATED_REGIME } from '../payroll/regime-resolver.js';
import { ENGINE_VERSION, PayrollEngineService } from './payroll-engine.service.js';

@UseGuards(RolesGuard)
@Controller('payroll-engine')
export class PayrollEngineController {
  constructor(private readonly engine: PayrollEngineService) {}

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
}
