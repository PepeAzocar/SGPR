import { Body, Controller, ForbiddenException, Get, Param, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import { CurrentPortalUser, PortalSessionGuard, type PortalUser } from '../portal/security/portal-session.guard.js';
import { PrivacyService } from './privacy.service.js';
import { DSR_KINDS, type DsrKind } from './privacy-rules.js';

class MyRequestBody { @IsString() legalEntityId: string; @IsIn([...DSR_KINDS]) kind: DsrKind; @IsString() @Length(10, 2000) description: string; @IsOptional() @IsString() decisionRefId?: string; }

/** Portal del Colaborador → Privacidad / Mis Datos. La sesión con MFA es la verificación de identidad. */
@UseGuards(PortalSessionGuard)
@Controller('portal/privacy')
export class PortalPrivacyController {
  constructor(private readonly s: PrivacyService) {}
  @Get() mine(@CurrentPortalUser() p: PortalUser) { return this.s.myPrivacy(p.employeeId, p.legalEntityIds); }
  @Post('requests') create(@CurrentPortalUser() p: PortalUser, @Body() d: MyRequestBody) {
    if (!p.legalEntityIds.includes(d.legalEntityId)) throw new ForbiddenException('La empresa no corresponde a tu relación laboral');
    return this.s.createRequest({ ...d, employeeId: p.employeeId, channel: 'PORTAL', identityMethod: p.mfaEnabled ? 'Sesión del Portal con segundo factor' : 'Sesión del Portal' }, { userId: p.userId, email: p.email });
  }
  @Get('requests/:id/copy') copy(@CurrentPortalUser() p: PortalUser, @Param('id') id: string) { return this.s.myCopy(p.employeeId, id); }
}
