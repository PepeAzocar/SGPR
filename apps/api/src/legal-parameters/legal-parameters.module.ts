import { Module } from '@nestjs/common';
import { LegalParametersService } from './legal-parameters.service.js';
import { LegalParameterResolverService } from './legal-parameter-resolver.service.js';
import { LegalParametersController } from './legal-parameters.controller.js';

@Module({
  controllers: [LegalParametersController],
  providers: [LegalParametersService, LegalParameterResolverService],
  exports: [LegalParameterResolverService],
})
export class LegalParametersModule {}
