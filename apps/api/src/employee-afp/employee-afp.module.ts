import { Module } from '@nestjs/common';
import { EmployeeAfpService } from './employee-afp.service.js';
import { EmployeeAfpController } from './employee-afp.controller.js';
import { LegalParametersModule } from '../legal-parameters/legal-parameters.module.js';

@Module({
  imports: [LegalParametersModule],
  controllers: [EmployeeAfpController],
  providers: [EmployeeAfpService],
  exports: [EmployeeAfpService],
})
export class EmployeeAfpModule {}
