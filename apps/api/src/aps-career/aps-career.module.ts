import { Module } from '@nestjs/common';
import { TwoLevelModule } from '../common/two-level/two-level.module.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';
import { ApsCareerController } from './aps-career.controller.js';
import { ApsCareerService } from './aps-career.service.js';

/** APS-01: carrera funcionaria APS (Ley 19.378). */
@Module({ imports: [TwoLevelModule, LegalParametersModule], controllers: [ApsCareerController], providers: [ApsCareerService], exports: [ApsCareerService] })
export class ApsCareerModule {}
