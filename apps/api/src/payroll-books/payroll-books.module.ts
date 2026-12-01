import { Body, Controller, Get, Module, Param, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, Length, Matches, Max, Min, ValidateNested } from 'class-validator';
import type { Response } from 'express';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PayrollDataModule } from '../payroll-data/payroll-data.module.js';
import { PayrollResultsModule } from '../payroll-results/payroll-results.module.js';
import { PayslipPdfService } from '../payroll-results/payslip-pdf.service.js';
import { MAX_DOCUMENT_BYTES } from '../medical-leaves/private-storage.js';
import { PayrollBooksService, type BookFilters } from './payroll-books.service.js';
import { renderBook } from './lre-render.js';
import type { MappingEntry } from './lre-rules.js';

const VIEW = ['payroll.books.view', 'payroll.books.detail', 'payroll.books.export', 'payroll.books.config', 'payroll.books.approve', 'payroll.books.review'];
const upload = FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 } });
type U = AuthenticatedUser;

class BookQuery implements BookFilters {
  @IsString() legalEntityId: string;
  @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(12) month: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) toYear?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) toMonth?: number;
  @IsOptional() @IsString() laborRegimeId?: string;
  @IsOptional() @IsString() departmentId?: string;
  @IsOptional() @IsString() establishmentId?: string;
  @IsOptional() @IsString() costCenterId?: string;
  @IsOptional() @IsString() employeeId?: string;
  @IsOptional() @IsIn(['DEFINITIVA', 'CALCULADA']) dataStatus?: 'DEFINITIVA' | 'CALCULADA';
  @IsOptional() @IsIn(['DETALLE', 'RESUMEN']) mode?: 'DETALLE' | 'RESUMEN';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(10) @Max(500) pageSize?: number;
}
class PrintBody extends BookQuery { @IsOptional() @IsArray() @IsString({ each: true }) filterLabels?: string[]; }
class ExportBody { @IsString() legalEntityId: string; @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year: number; @Type(() => Number) @IsInt() @Min(1) @Max(12) month: number; @IsOptional() @IsIn(['csv', 'txt']) ext?: 'csv' | 'txt'; @IsOptional() @IsString() @Length(0, 1000) rectificationReason?: string; }
class NotesBody { @IsOptional() @IsString() @Length(0, 2000) notes?: string; }
class ReviewBody { @IsIn(['OBSERVAR', 'DEVOLVER']) action: 'OBSERVAR' | 'DEVOLVER'; @IsString() @Length(10, 2000) notes: string; }
class LocationBody {
  @IsString() legalEntityId: string; @IsIn(['ESTABLECIMIENTO', 'COLABORADOR']) scope: 'ESTABLECIMIENTO' | 'COLABORADOR';
  @IsOptional() @IsString() establishmentId?: string; @IsOptional() @IsString() employeeId?: string;
  @Type(() => Number) @IsInt() regionCode: number; @Type(() => Number) @IsInt() communeCode: number;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) validFrom: string; @IsString() @Length(10, 1000) basis: string;
}
class EntryDto implements MappingEntry { @IsString() @Length(1, 60) concept: string; @IsIn(['CODIGO', 'CUOTA_SINDICAL', 'INFORMATIVO', 'PENDIENTE']) treatment: MappingEntry['treatment']; @IsOptional() @Type(() => Number) @IsInt() lreCode?: number; @IsString() @Length(5, 500) basis: string; }
class MappingBody { @IsArray() @ValidateNested({ each: true }) @Type(() => EntryDto) entries: EntryDto[]; @IsOptional() @IsString() @Length(0, 1000) notes?: string; }
class EmployerBody {
  @IsString() legalEntityId: string;
  @IsOptional() @Type(() => Number) @IsInt() regionCode?: number | null; @IsOptional() @Type(() => Number) @IsInt() communeCode?: number | null;
  @Type(() => Number) @IsInt() ccafCode: number; @Type(() => Number) @IsInt() mutualCode: number; @Type(() => Number) @IsInt() taxType: number;
  @IsObject() regimes: Record<string, 'INCLUIR' | 'EXCLUIR' | 'POR_DEFINIR'>; @IsString() @Length(20, 2000) basis: string;
}
class SubmissionBody { @IsIn(['DECLARADO', 'DECLARADO_CON_OBSERVACIONES', 'RECTIFICADO', 'RECTIFICADO_CON_OBSERVACIONES', 'RECHAZADO', 'FINALIZADO_CON_ERROR']) status: string; @Matches(/^\d{4}-\d{2}-\d{2}$/) occurredOn: string; @IsOptional() @IsString() @Length(0, 100) folio?: string; @IsString() @Length(10, 2000) notes: string; }

const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;

/** Nómina → Libros. Libro de Remuneraciones funcional; Libro de Honorarios pendiente de habilitación. */
@Controller('payroll-books')
export class PayrollBooksController {
  constructor(private readonly s: PayrollBooksService, private readonly pdf: PayslipPdfService) {}

  @AnyPermissions(...VIEW) @Get('options') options() { return this.s.options(); }
  @AnyPermissions(...VIEW) @Get('catalog') async catalog() { const c = await this.s.catalog(); return { id: c.id, label: c.label, sha256: c.sha256, format: c.content.format, fields: c.content.fields, tables: c.content.tables, totals: c.content.totals, sources: (c.content as unknown as { sources: unknown }).sources }; }
  @AnyPermissions(...VIEW) @Get('mappings') mappings() { return this.s.mappings(); }
  @AnyPermissions('payroll.books.config') @Post('mappings') saveMapping(@Body() d: MappingBody, @CurrentUser() u: U) { return this.s.saveMappingDraft(d.entries, d.notes, u); }
  @AnyPermissions('payroll.books.config') @Post('mappings/propose-from-concepts') propose(@CurrentUser() u: U) { return this.s.proposeFromConcepts(u); }
  @AnyPermissions('payroll.books.config') @Post('mappings/:id/present') present(@Param('id') id: string, @Body() d: NotesBody, @CurrentUser() u: U) { return this.s.presentMapping(id, d.notes, u); }
  @AnyPermissions('payroll.books.review', 'payroll.books.approve') @Post('mappings/:id/review') review(@Param('id') id: string, @Body() d: ReviewBody, @CurrentUser() u: U) { return this.s.reviewMapping(id, d, u); }
  @AnyPermissions('payroll.books.approve') @Post('mappings/:id/approve') approve(@Param('id') id: string, @CurrentUser() u: U) { return this.s.approveMapping(id, u); }
  @AnyPermissions(...VIEW) @Get('employer-config') employer(@Query('legalEntityId') id: string) { return this.s.employerConfig(id); }
  @AnyPermissions(...VIEW) @Get('employer-config/suggestions') suggestions(@Query('legalEntityId') id: string) { return this.s.employerSuggestions(id); }
  @AnyPermissions(...VIEW) @Get('service-locations') locations(@Query('legalEntityId') id: string) { return this.s.serviceLocations(id); }
  @AnyPermissions('payroll.books.config') @Post('service-locations') saveLocation(@Body() d: LocationBody, @CurrentUser() u: U) { return this.s.saveServiceLocation(d, u); }
  @AnyPermissions('payroll.books.config') @Post('employer-config') saveEmployer(@Body() d: EmployerBody, @CurrentUser() u: U) { return this.s.saveEmployerConfig(d, u); }

  @AnyPermissions(...VIEW) @Get('remuneraciones') book(@Query() q: BookQuery, @CurrentUser() u: U) { return this.s.view(q, u); }
  @AnyPermissions(...VIEW) @Get('remuneraciones/conciliacion') conciliation(@Query() q: BookQuery, @CurrentUser() u: U) { return this.s.conciliation(q, u); }

  /** Impresión: el mismo documento del PDF, registrado como emisión (devuelve el HTML para imprimir). */
  @AnyPermissions(...VIEW) @Post('remuneraciones/impresion')
  async print(@Body() q: PrintBody, @CurrentUser() u: U) {
    const { html, emission } = await this.document('IMPRESION', q, u);
    return { html, emissionNumber: emission.number, sha256: emission.sha256 };
  }

  @AnyPermissions(...VIEW) @Post('remuneraciones/pdf')
  async pdfFile(@Body() q: PrintBody, @CurrentUser() u: U, @Res({ passthrough: true }) res: Response) {
    const { pdf, emission, name } = await this.document('PDF', q, u);
    res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${encodeURIComponent(name)}"`, 'X-GPR-Emision': String(emission.number), 'X-GPR-SHA256': emission.sha256 });
    return new StreamableFile(pdf!);
  }

  private async document(kind: 'PDF' | 'IMPRESION', q: PrintBody, u: U) {
    const mode = q.mode ?? 'RESUMEN';
    const book = await this.s.view({ ...q, mode, page: 1, pageSize: 500 }, u);
    const full = await this.s.build(q, u);
    const input = { meta: book.meta, columns: book.columns, rows: mode === 'DETALLE' ? full.rows : [], total: book.total, subtotals: book.subtotals, filterLabels: q.filterLabels ?? [], mode, issuedBy: u.email } as Parameters<typeof renderBook>[0];
    const preview = renderBook(input);
    const pdf = kind === 'PDF' ? await this.pdf.renderHtml(preview, { legalEntityId: q.legalEntityId }) : null;
    const emission = await this.s.record(kind, q, full, pdf ?? preview, u);
    const html = kind === 'IMPRESION' ? await this.pdf.brand(renderBook({ ...input, emissionNumber: emission.number }), q.legalEntityId) : preview;
    const name = `libro_remuneraciones_${book.meta.from}${book.meta.to !== book.meta.from ? `_${book.meta.to}` : ''}_${book.meta.scope.toLowerCase()}_${emission.number}.pdf`;
    return { html, pdf, emission, name };
  }

  /** Verificación local de un archivo LRE (generado por GPR o de otra fuente) contra el catálogo: no se envía a la DT. */
  @AnyPermissions('payroll.books.export', 'payroll.books.config') @Post('lre/verify') @UseInterceptors(upload)
  verify(@UploadedFile() file: { originalname: string; size: number; buffer: Buffer } | undefined) { return this.s.verifyFile(file); }
  @AnyPermissions('payroll.books.export') @Post('lre/export') exportLre(@Body() d: ExportBody, @CurrentUser() u: U) { return this.s.exportLre(d, u); }
  @AnyPermissions(...VIEW) @Get('emissions') emissions(@Query('legalEntityId') id: string, @Query('year') y?: string, @Query('month') m?: string) { return this.s.emissions(id, y ? Number(y) : undefined, m ? Number(m) : undefined); }

  @AnyPermissions('payroll.books.export') @Get('emissions/:id/file')
  async file(@Param('id') id: string, @CurrentUser() u: U, @Res({ passthrough: true }) res: Response) {
    const f = await this.s.emissionFile(id, u);
    res.set({ 'Content-Type': 'text/csv; charset=windows-1252', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${encodeURIComponent(f.name)}"` });
    return new StreamableFile(f.buffer);
  }

  /** Informe de errores y advertencias de una exportación (colaborador, concepto y causa). */
  @AnyPermissions('payroll.books.export') @Get('emissions/:id/issues')
  async issues(@Param('id') id: string, @Query('legalEntityId') le: string, @Res({ passthrough: true }) res: Response) {
    const e = (await this.s.emissions(le)).find((x) => x.id === id);
    const rows = ((e?.issues as Array<{ level: string; code: number | null; message: string; employee?: string; rut?: string }>) ?? []);
    const text = ['Nivel;Colaborador;RUT;Código LRE;Causa', ...rows.map((i) => [i.level, i.employee ?? 'General', i.rut ?? '', i.code ?? '', i.message].map(csvCell).join(';'))].join('\r\n');
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="lre_informe_errores_${e?.number ?? 'x'}.csv"` });
    return new StreamableFile(Buffer.from('﻿' + text, 'utf8'));
  }

  @AnyPermissions('payroll.books.export') @Post('emissions/:id/submissions') @UseInterceptors(upload)
  submission(@Param('id') id: string, @Body() d: SubmissionBody, @UploadedFile() file: { originalname: string; size: number; buffer: Buffer } | undefined, @CurrentUser() u: U) { return this.s.registerSubmission(id, d, file, u); }

  /** Libro de Honorarios: visible, sin procesos activos (especificación en docs/libros). */
  @AnyPermissions(...VIEW) @Get('honorarios') honorarios() {
    return { enabled: false, status: 'PENDIENTE_DE_HABILITACION', message: 'El Libro de Honorarios no está habilitado. No usa el catálogo del LRE: su especificación funcional (boletas electrónicas, retenciones y registros del SII) está en docs/libros/LIBRO_HONORARIOS_ESPECIFICACION.md.' };
  }
}

@Module({ imports: [PayrollDataModule, PayrollResultsModule], controllers: [PayrollBooksController], providers: [PayrollBooksService], exports: [PayrollBooksService] })
export class PayrollBooksModule {}
