import { PayrollDataCatalogService } from './payroll-data-catalog.service.js';
import { Module } from '@nestjs/common';
import { PayrollDataController } from './payroll-data.controller.js';
import { PayrollDataSourcesService } from './payroll-data-sources.service.js';
import { PayrollDataLoaderService } from './payroll-data-loader.service.js';
import { DataClassReader } from './data-class-reader.service.js';

@Module({
  controllers: [PayrollDataController],
  providers: [PayrollDataCatalogService, PayrollDataSourcesService, PayrollDataLoaderService, DataClassReader],
  exports: [PayrollDataSourcesService, PayrollDataLoaderService, DataClassReader],
})
export class PayrollDataModule {}
