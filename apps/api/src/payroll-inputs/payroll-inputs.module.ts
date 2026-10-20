import { Module } from '@nestjs/common';
import { PayrollInputsController } from './payroll-inputs.controller.js';
import { PayrollInputsService } from './payroll-inputs.service.js';
@Module({ controllers: [PayrollInputsController], providers: [PayrollInputsService] })
export class PayrollInputsModule {}
