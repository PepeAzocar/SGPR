import { Body, Controller, Delete, BadRequestException, Get, HttpCode, Param, Patch, Post, Query, Req, Res, StreamableFile, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { ElectronicSignatureService } from './electronic-signature.service.js';
import { SignatureConfigService } from './signature-config.service.js';
import { FeEnabledGuard } from './fe-enabled.guard.js';
import { CircuitActiveDto, CircuitDto, CreateRequestDto, ListRequestsQuery, NoteDto, ProviderConfigDto, ProviderStateDto, ReasonDto, SimulateDeliveryDto, SimulateDto } from './dto.js';

/**
 * GPR-FE — Gestión de Personas → Firma Electrónica. Permisos: signature.view, .request,
 * .approve (distinto del solicitante), .cancel, .evidence, .config (proveedores y circuitos),
 * .simulate (proveedor MOCK). Desactivable con GPR_FE_ENABLED=false sin afectar a GPR-GD.
 */
@Controller('electronic-signature')
@UseGuards(FeEnabledGuard)
export class ElectronicSignatureController {
  constructor(private readonly fe: ElectronicSignatureService, private readonly config: SignatureConfigService) {}

  // ── Solicitudes ─────────────────────────────────────────────────────────────────────────
  @Get('requests') @Permissions('signature.view')
  list(@Query() q: ListRequestsQuery, @CurrentUser() user: AuthenticatedUser) { return this.fe.list(q, user); }

  @Post('requests') @Permissions('signature.request')
  create(@Body() dto: CreateRequestDto, @CurrentUser() user: AuthenticatedUser) { return this.fe.create(dto, user); }

  @Post('requests/expire-overdue') @Permissions('signature.config')
  expire() { return this.fe.expireOverdue(); }

  @Get('requests/:id') @Permissions('signature.view')
  get(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.fe.get(id, user); }

  @Post('requests/:id/approve') @Permissions('signature.approve')
  approve(@Param('id') id: string, @Body() dto: NoteDto, @CurrentUser() user: AuthenticatedUser) { return this.fe.approve(id, dto.note, user); }

  @Post('requests/:id/reject-approval') @Permissions('signature.approve')
  rejectApproval(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthenticatedUser) { return this.fe.rejectApproval(id, dto.reason, user); }

  @Post('requests/:id/send') @Permissions('signature.request')
  send(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.fe.send(id, user); }

  @Post('requests/:id/cancel') @Permissions('signature.cancel')
  cancel(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthenticatedUser) { return this.fe.cancel(id, dto.reason, user); }

  @Delete('requests/:id') @Permissions('signature.cancel')
  remove() { throw new BadRequestException('Las solicitudes de firma no se eliminan: anúlelas con motivo'); }

  @Get('requests/:id/verify') @Permissions('signature.evidence')
  verify(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.fe.verify(id, user); }

  @Get('requests/:id/artifacts/:artifactId') @Permissions('signature.evidence')
  async artifact(@Param('id') id: string, @Param('artifactId') artifactId: string, @CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) res: Response) {
    const file = await this.fe.artifact(id, artifactId, user);
    res.set({ 'Content-Type': file.mimeType, 'Content-Disposition': `attachment; filename="${file.fileName}"`, 'X-Document-SHA256': file.sha256, ...(file.simulation ? { 'X-Document-Simulation': 'true' } : {}) });
    return new StreamableFile(file.buffer);
  }

  @Get('requests/:id/evidence') @Permissions('signature.evidence')
  evidence(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.fe.evidence(id, user); }

  // ── Simulación (MOCK, sin validez jurídica) ─────────────────────────────────────────────
  @Post('requests/:id/simulate') @Permissions('signature.simulate')
  simulate(@Param('id') id: string, @Body() dto: SimulateDto, @CurrentUser() user: AuthenticatedUser) { return this.fe.simulate(id, dto.action, dto.participantId, dto.reason, user); }

  @Post('simulation/documents/:documentId/delivery') @Permissions('signature.simulate')
  simulateDelivery(@Param('documentId') documentId: string, @Body() dto: SimulateDeliveryDto, @CurrentUser() user: AuthenticatedUser) { return this.fe.simulateDelivery(documentId, dto, user); }

  // ── Configuración: proveedores y circuitos ──────────────────────────────────────────────
  @Get('providers/catalog') @Permissions('signature.view')
  catalog() { return this.config.providerCatalog(); }

  @Get('providers') @Permissions('signature.view')
  providers(@CurrentUser() user: AuthenticatedUser) { return this.config.providers(user); }

  @Post('providers') @Permissions('signature.config')
  createProvider(@Body() dto: ProviderConfigDto, @CurrentUser() user: AuthenticatedUser) { return this.config.createProvider(dto, user); }

  @Post('providers/:id/state') @Permissions('signature.config')
  providerState(@Param('id') id: string, @Body() dto: ProviderStateDto, @CurrentUser() user: AuthenticatedUser) { return this.config.changeProviderState(id, dto.action, dto.note, user); }

  @Get('circuits') @Permissions('signature.view')
  circuits(@CurrentUser() user: AuthenticatedUser) { return this.config.circuits(user); }

  @Post('circuits') @Permissions('signature.config')
  createCircuit(@Body() dto: CircuitDto, @CurrentUser() user: AuthenticatedUser) { return this.config.createCircuit(dto, user); }

  @Patch('circuits/:id') @Permissions('signature.config')
  circuitActive(@Param('id') id: string, @Body() dto: CircuitActiveDto, @CurrentUser() user: AuthenticatedUser) { return this.config.setCircuitActive(id, dto.active, user); }
}

/**
 * Eventos de proveedores (webhooks). Sin sesión de usuario: la autenticidad se valida con la firma
 * HMAC del cuerpo crudo y el secreto referenciado en la configuración; los duplicados se descartan.
 */
@Controller('electronic-signature/webhooks')
@UseGuards(FeEnabledGuard)
export class SignatureWebhookController {
  constructor(private readonly fe: ElectronicSignatureService) {}

  @Public() @Post(':providerCode') @HttpCode(200)
  receive(@Param('providerCode') providerCode: string, @Req() req: Request & { rawBody?: Buffer }) {
    return this.fe.webhook(providerCode, req.headers as Record<string, string | string[] | undefined>, req.rawBody);
  }
}
