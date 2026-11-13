import { Body, Controller, Get, Module, Param, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import type { Response } from 'express';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { MAX_DOCUMENT_BYTES } from '../medical-leaves/private-storage.js';
import { PreviredService } from './previred.service.js';
import { FIELDS, PREVIRED_FORMAT, TABLES } from './previred-format.js';

const VIEW = ['payroll.previred.view', 'payroll.previred.export', 'payroll.previred.authorize', 'payroll.previred.register'];
const upload = FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 } });
type U = AuthenticatedUser;

class PeriodQuery { @IsString() legalEntityId: string; @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year: number; @Type(() => Number) @IsInt() @Min(1) @Max(12) month: number; }
class GenerateBody extends PeriodQuery { @IsIn(['FIJO', 'VARIABLE']) format: 'FIJO' | 'VARIABLE'; @IsOptional() @IsString() @Length(0, 1000) rectificationReason?: string; }
class WorkerBody { @IsString() legalEntityId: string; @IsString() employeeId: string; @IsOptional() @IsString() @Length(0, 16) funNumber?: string; @IsOptional() @IsIn(['0', '1', '2', '3', '8', '9']) workerType?: string; @Matches(/^\d{4}-\d{2}-\d{2}$/) validFrom: string; @IsString() @Length(10, 1000) basis: string; }
class AuthorizeBody { @IsString() @Length(10, 1000) notes: string; }
class EventBody {
  @IsIn(['CARGADO', 'ACEPTADO', 'OBSERVADO', 'RECHAZADO', 'DECLARADO', 'PAGADO', 'RECTIFICADO']) status: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) occurredOn: string; @IsOptional() @IsString() @Length(0, 100) folio?: string; @IsString() @Length(10, 2000) notes: string;
  /** Montos de la planilla por institución (JSON), obligatorios para DECLARADO y PAGADO. */
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' && value ? JSON.parse(value) : value)) @IsObject() amounts?: Record<string, number>;
}

/** Nómina → Previred: nómina previsional, validación, cuadratura, archivo (con autorización) y trazabilidad. */
@Controller('previred')
export class PreviredController {
  constructor(private readonly s: PreviredService) {}

  @AnyPermissions(...VIEW) @Get('options') options() { return this.s.options(); }
  @AnyPermissions(...VIEW) @Get('workers') workers(@Query('legalEntityId') le: string) { return this.s.workers(le); }
  @AnyPermissions('payroll.previred.export') @Post('workers') saveWorker(@Body() d: WorkerBody, @CurrentUser() u: U) { return this.s.saveWorker(d, u); }
  @AnyPermissions(...VIEW) @Get('format') format() { return { ...PREVIRED_FORMAT, fields: FIELDS, tables: TABLES }; }
  @AnyPermissions(...VIEW) @Get('payroll') payroll(@Query() q: PeriodQuery, @CurrentUser() u: U) { return this.s.view(q.legalEntityId, q.year, q.month, u); }
  @AnyPermissions(...VIEW) @Get('reconciliation') reconciliation(@Query() q: PeriodQuery) { return this.s.reconciliation(q.legalEntityId, q.year, q.month); }
  @AnyPermissions('payroll.previred.export') @Post('generate') generate(@Body() d: GenerateBody, @CurrentUser() u: U) { return this.s.generate(d, u); }
  @AnyPermissions('payroll.previred.authorize') @Post('emissions/:id/authorize') authorize(@Param('id') id: string, @Body() d: AuthorizeBody, @CurrentUser() u: U) { return this.s.authorize(id, d.notes, u); }
  @AnyPermissions(...VIEW) @Get('emissions') emissions(@Query('legalEntityId') le: string, @Query('year') y?: string, @Query('month') m?: string) { return this.s.emissions(le, y ? Number(y) : undefined, m ? Number(m) : undefined); }

  @AnyPermissions('payroll.previred.export', 'payroll.previred.authorize') @Get('emissions/:id/file')
  async file(@Param('id') id: string, @CurrentUser() u: U, @Res({ passthrough: true }) res: Response) {
    const f = await this.s.file(id, u);
    res.set({ 'Content-Type': 'text/plain; charset=windows-1252', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${encodeURIComponent(f.name)}"` });
    return new StreamableFile(f.buffer);
  }

  @AnyPermissions('payroll.previred.register') @Post('emissions/:id/events') @UseInterceptors(upload)
  event(@Param('id') id: string, @Body() d: EventBody, @UploadedFile() file: { originalname: string; size: number; buffer: Buffer } | undefined, @CurrentUser() u: U) { return this.s.registerEvent(id, d, file, u); }

  @AnyPermissions('payroll.previred.export', 'payroll.previred.authorize') @Post('verify') @UseInterceptors(upload)
  verify(@UploadedFile() file: { originalname: string; buffer: Buffer } | undefined) { return this.s.verify(file); }
}

@Module({ imports: [PayrollDataModule], controllers: [PreviredController], providers: [PreviredService], exports: [PreviredService] })
export class PreviredModule {}
