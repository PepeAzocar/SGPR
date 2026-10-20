import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ContractsService } from './contracts.service.js';
import { CreateContractDto } from './dto/create-contract.dto.js';
import { UpdateContractDto } from './dto/update-contract.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { ContractDocumentDto } from './dto/contract-document.dto.js';

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('contracts')
export class ContractsController {
  constructor(private readonly contractsService: ContractsService) {}

  @Post()
  create(@Body() dto: CreateContractDto) {
    return this.contractsService.create(dto);
  }

  @Get()
  findAll(@Query('employeeId') employeeId?: string) {
    return this.contractsService.findAll(employeeId || undefined);
  }

  @Post(':id/document/preview')
  previewDocument(@Param('id') id: string, @Body() dto: ContractDocumentDto) {
    return this.contractsService.previewDocument(id, dto);
  }

  @Post(':id/document')
  generateDocument(@Param('id') id: string, @Body() dto: ContractDocumentDto, @CurrentUser() user: AuthenticatedUser) {
    return this.contractsService.generateDocument(id, dto, user.email);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.contractsService.findOne(id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateContractDto) {
    return this.contractsService.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.contractsService.remove(id);
  }
}
