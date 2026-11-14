import { Body, Controller, Delete, Get, Headers, Param, Post } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { MasterDataService, type ImportMode } from './master-data.service.js';

/**
 * MNT-01 — Mantenedores de datos maestros y parámetros del sistema.
 * Cada operación verifica la capacidad del usuario sobre el mantenedor con las reglas de su endpoint oficial
 * (roles y permisos legados) o con el permiso granular explícito masterdata.<categoría>.<operación>.
 * Importar y exportar a Excel/CSV exigen siempre el permiso explícito (no se conceden por rol, tampoco a ADMIN).
 */
@Controller('master-data')
export class MasterDataController {
  constructor(private readonly service: MasterDataService) {}

  @Get('registry')
  registry(@CurrentUser() user: AuthenticatedUser) { return this.service.registry(user); }

  @Get(':key/dependencies/:id')
  dependencies(@Param('key') key: string, @Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.dependencies(user, key, id); }

  @Delete(':key/records/:id')
  remove(@Param('key') key: string, @Param('id') id: string, @Headers('x-change-reason') reason: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    return this.service.remove(user, key, id, reason ? decodeURIComponent(reason) : null);
  }

  @Post(':key/export')
  export(@Param('key') key: string, @Body() body: { format: 'xlsx' | 'csv'; ids?: string[] | null }, @CurrentUser() user: AuthenticatedUser) {
    return this.service.export(user, key, body?.format, Array.isArray(body?.ids) ? body.ids.map(String) : null);
  }

  @Get(':key/template')
  template(@Param('key') key: string, @CurrentUser() user: AuthenticatedUser) { return this.service.template(user, key); }

  @Post(':key/import/preview')
  preview(@Param('key') key: string, @Body() body: { fileBase64: string; mode: ImportMode }, @CurrentUser() user: AuthenticatedUser) {
    return this.service.preview(user, key, body?.fileBase64, body?.mode);
  }

  @Post(':key/import/report')
  report(@Param('key') key: string, @Body() body: { token: string; results: Array<{ fila: number; ok: boolean; accion?: string; id?: string | null; error?: string | null }> }, @CurrentUser() user: AuthenticatedUser) {
    return this.service.report(user, key, body?.token, Array.isArray(body?.results) ? body.results : []);
  }

  @Get(':key/operations')
  operations(@Param('key') key: string, @CurrentUser() user: AuthenticatedUser) { return this.service.operations(user, key); }
}
