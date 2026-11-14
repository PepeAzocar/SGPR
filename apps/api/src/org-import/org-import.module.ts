import { Module } from '@nestjs/common';
import { LegalEntitiesModule } from '../legal-entities/legal-entities.module.js';
import { CostCentersModule } from '../cost-centers/cost-centers.module.js';
import { OrgUnitsModule } from '../org-units/org-units.module.js';
import { PositionCatalogsModule } from '../position-catalogs/position-catalogs.module.js';
import { CargosModule } from '../cargos/cargos.module.js';
import { PositionsModule } from '../positions/positions.module.js';
import { OrgImportController } from './org-import.controller.js';
import { OrgImportService } from './org-import.service.js';

@Module({
  imports: [LegalEntitiesModule, CostCentersModule, OrgUnitsModule, PositionCatalogsModule, CargosModule, PositionsModule],
  controllers: [OrgImportController],
  providers: [OrgImportService],
})
export class OrgImportModule {}
