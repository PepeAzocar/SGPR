import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApsContractProfilesService } from './aps-contract-profiles.service.js';
import { CreateApsContractProfileDto } from './dto/create-aps-contract-profile.dto.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { StrictBody } from '../common/validators/strict-body.pipe.js';
import { ProtectOwnRemuneration } from '../common/identity/own-remuneration.guard.js';
import { ApsCareerService } from '../aps-career/aps-career.service.js';

// Extiende Contratos: solo contratos Ley N°19.378 (validado en el servicio).
// APS-01 (F1-02/F1-07/F1-12): permisos aps.*; el perfil se versiona desde las decisiones y la determinación aprobadas.
@StrictBody()
@Controller('contracts/:contractId/aps-profile')
export class ApsContractProfilesController {
  constructor(private readonly service: ApsContractProfilesService, private readonly career: ApsCareerService) {}

  @Get() @Permissions('aps.view')
  findCurrent(@Param('contractId') contractId: string) {
    return this.service.findCurrent(contractId);
  }

  @Get('history') @Permissions('aps.view')
  history(@Param('contractId') contractId: string) {
    return this.service.history(contractId);
  }

  @Post() @Permissions('aps.manage')
  @ProtectOwnRemuneration({ from: 'param', key: 'contractId', model: 'contract' })
  create(@Param('contractId') contractId: string, @Body() dto: CreateApsContractProfileDto, @CurrentUser() user: AuthenticatedUser) {
    return this.career.createProfile(contractId, dto.facilityId, user);
  }
}
