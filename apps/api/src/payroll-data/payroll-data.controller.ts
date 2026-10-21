import { BadRequestException, Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { IsBoolean, IsDateString, IsOptional, IsString } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DataClassReader } from './data-class-reader.service.js';
import { PayrollDataLoaderService } from './payroll-data-loader.service.js';

export class LoadPayrollDataDto {
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsBoolean() dryRun?: boolean;
}

export class SnapshotQueryDto {
  @IsString() employeeId: string;
  @IsOptional() @IsString() contractId?: string;
  @IsDateString() date: string;
  /** Instante de corte (ISO): lo que se sabía en ese momento. */
  @IsOptional() @IsDateString() asOf?: string;
}

export class RecordsQueryDto {
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsString() contractId?: string;
  @IsOptional() @IsString() legalEntityId?: string;
  @IsOptional() @IsString() itemCode?: string;
}

@UseGuards(RolesGuard)
@Controller('payroll-data')
export class PayrollDataController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly loader: PayrollDataLoaderService,
    private readonly reader: DataClassReader,
  ) {}

  /** Catálogo de Clases de Datos con sus elementos y reglas. */
  @Roles('ADMIN', 'RRHH')
  @Get('classes')
  classes() {
    return this.prisma.payrollDataClass.findMany({
      orderBy: { sortOrder: 'asc' },
      include: { items: { orderBy: { code: 'asc' } } },
    });
  }

  /** Carga inicial / recarga controlada e idempotente desde Gestión de Personas. */
  @Roles('ADMIN')
  @Post('load')
  load(@Body() dto: LoadPayrollDataDto, @CurrentUser() user: AuthenticatedUser) {
    return this.loader.load({ employeeId: dto.employeeId, dryRun: dto.dryRun, user: user.email });
  }

  /** Antecedentes vigentes a una fecha, según lo conocido al instante de corte. */
  @Roles('ADMIN', 'RRHH')
  @Get('snapshot')
  snapshot(@Query() q: SnapshotQueryDto) {
    return this.reader.snapshot({ employeeId: q.employeeId, contractId: q.contractId, on: q.date.slice(0, 10), asOf: q.asOf ? new Date(q.asOf) : undefined });
  }

  /** Historia completa (incluye registros superados) de un sujeto. */
  @Roles('ADMIN', 'RRHH')
  @Get('records')
  records(@Query() q: RecordsQueryDto) {
    if (!q.employeeId && !q.contractId && !q.legalEntityId) throw new BadRequestException('Indique colaborador, contrato o empleador');
    return this.prisma.payrollDataRecord.findMany({
      where: {
        ...(q.employeeId ? { employeeId: q.employeeId } : {}),
        ...(q.contractId ? { contractId: q.contractId } : {}),
        ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}),
        ...(q.itemCode ? { dataItem: { code: q.itemCode } } : {}),
      },
      include: { dataItem: { select: { code: true, name: true, valueType: true } } },
      orderBy: [{ dataItem: { code: 'asc' } }, { validFrom: 'asc' }, { recordedAt: 'asc' }],
    });
  }
}
