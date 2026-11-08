import { Module } from '@nestjs/common';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { TwoLevelModule } from '../common/two-level/two-level.module.js';
import { BankPaymentsController } from './bank-payments.controller.js';
import { BankPaymentsService } from './bank-payments.service.js';

@Module({ imports: [PayrollDataModule, TwoLevelModule], controllers: [BankPaymentsController], providers: [BankPaymentsService] })
export class BankPaymentsModule {}
