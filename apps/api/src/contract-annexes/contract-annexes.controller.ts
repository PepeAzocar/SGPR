import { ProtectOwnRemuneration } from '../common/identity/own-remuneration.guard.js';
import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { ContractAnnexesService } from './contract-annexes.service.js';
import {
  AnnexDocumentDto,
  CreateContractAnnexDto,
  CreateContractAnnexTypeDto,
  UpdateContractAnnexDto,
  UpdateContractAnnexTypeDto,
} from './dto/contract-annex.dto.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

/** Mantenedor de Anexos de un contrato. Consulta: people.view; operación: people.manage. */
@Controller('contracts/:contractId/annexes')
export class ContractAnnexesController {
  constructor(private readonly service: ContractAnnexesService) {}

  @Get() @Permissions('people.view')
  list(@Param('contractId') contractId: string) {
    return this.service.list(contractId);
  }

  @Post() @Permissions('people.manage')
  @ProtectOwnRemuneration({ from: 'param', key: 'contractId', model: 'contract' })
  create(@Param('contractId') contractId: string, @Body() dto: CreateContractAnnexDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(contractId, dto, user.email);
  }

  @Patch(':id/annul') @Permissions('people.manage')
  @ProtectOwnRemuneration({ from: 'param', key: 'contractId', model: 'contract' })
  annul(@Param('contractId') contractId: string, @Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.annul(contractId, id, user.email);
  }

  @Post(':id/document/preview') @Permissions('people.manage')
  preview(@Param('contractId') contractId: string, @Param('id') id: string, @Body() dto: AnnexDocumentDto) {
    return this.service.previewDocument(contractId, id, dto);
  }

  @Post(':id/document') @Permissions('people.manage')
  generate(
    @Param('contractId') contractId: string,
    @Param('id') id: string,
    @Body() dto: AnnexDocumentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.generateDocument(contractId, id, dto, user.email);
  }

  @ProtectOwnRemuneration({ from: 'param', key: 'contractId', model: 'contract' })
  @Patch(':id') @Permissions('people.manage')
  update(
    @Param('contractId') contractId: string,
    @Param('id') id: string,
    @Body() dto: UpdateContractAnnexDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(contractId, id, dto, user.email);
  }
}

@Controller('contract-annex-types')
export class ContractAnnexTypesController {
  constructor(private readonly service: ContractAnnexesService) {}

  @Get() @Permissions('people.view') list() { return this.service.listTypes(); }
  @Post() @Permissions('utilities.manage') create(@Body() dto: CreateContractAnnexTypeDto) { return this.service.createType(dto); }
  @Patch(':id') @Permissions('utilities.manage') update(@Param('id') id: string, @Body() dto: UpdateContractAnnexTypeDto) { return this.service.updateType(id, dto); }
  @Delete(':id') @Permissions('utilities.manage') remove(@Param('id') id: string) { return this.service.removeType(id); }
}
