import {
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { TaxBracketsService } from './tax-brackets.service.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';

/** Solo consulta: la escritura de tramos está en /legal-parameters (tabla versionada). */
@UseGuards(RolesGuard)
@Roles('ADMIN')
@Controller('tax-brackets')
export class TaxBracketsController {
  constructor(private readonly taxBracketsService: TaxBracketsService) {}

  @Post()
  create() {
    return this.taxBracketsService.create();
  }

  @Get()
  findAll() {
    return this.taxBracketsService.findAll();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.taxBracketsService.findOne(id);
  }

  @Patch(':id')
  update() {
    return this.taxBracketsService.update();
  }

  @Delete(':id')
  remove() {
    return this.taxBracketsService.remove();
  }
}
