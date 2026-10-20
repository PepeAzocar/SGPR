import { Module } from '@nestjs/common';
import { EmployeeAddressesService } from './employee-addresses.service.js';
import { AddressTypesController, EmployeeAddressesController } from './employee-addresses.controller.js';

@Module({
  controllers: [EmployeeAddressesController, AddressTypesController],
  providers: [EmployeeAddressesService],
})
export class EmployeeAddressesModule {}
