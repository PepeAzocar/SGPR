import { Module } from '@nestjs/common';
import { EmployeePhonesService } from './employee-phones.service.js';
import { EmployeePhonesController, PhoneTypesController } from './employee-phones.controller.js';

@Module({
  controllers: [EmployeePhonesController, PhoneTypesController],
  providers: [EmployeePhonesService],
})
export class EmployeePhonesModule {}
