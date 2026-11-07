import { Body, Controller, GoneException, Post, Req } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from './jwt.strategy.js';
import { AuthService } from './auth.service.js';
import { LoginDto } from './dto/login.dto.js';
import { Public } from '../common/decorators/public.decorator.js';

class MfaDto {
  @IsString() @MaxLength(2000) mfaToken: string;
  @IsOptional() @IsString() @MaxLength(10) code?: string;
  /** SEG-CRIT: alternativa de un solo uso si no se dispone de la aplicación autenticadora. */
  @IsOptional() @IsString() @MaxLength(20) recoveryCode?: string;
}
class RegenerateDto { @IsString() @MaxLength(10) code: string; }
class MfaStartDto { @IsString() @MaxLength(2000) mfaToken: string; }
const ipOf = (req: { ip?: string; headers?: Record<string, unknown> }) => req.ip ?? null;

@Controller('auth')
export class AuthController {
  constructor(private authService: AuthService) {}

  @Public()
  @Post('login')
  login(@Body() dto: LoginDto, @Req() req: { ip?: string }) {
    return this.authService.login(dto, ipOf(req));
  }

  /** SEG-CIERRE: segundo factor (TOTP) de operadores administrativos. */
  @Public() @Post('mfa/verify')
  verify(@Body() dto: MfaDto, @Req() req: { ip?: string }) { return this.authService.verifyMfa(dto.mfaToken, dto.code, ipOf(req), dto.recoveryCode); }

  /** SEG-CRIT: regenerar los códigos de recuperación (sesión vigente + código actual). */
  @Post('mfa/recovery-codes')
  regenerate(@Body() dto: RegenerateDto, @CurrentUser() user: AuthenticatedUser, @Req() req: { ip?: string }) { return this.authService.regenerateRecoveryCodes(user.userId, dto.code, ipOf(req)); }

  @Public() @Post('mfa/enroll/start')
  enrollStart(@Body() dto: MfaStartDto) { return this.authService.enrollStart(dto.mfaToken); }

  @Public() @Post('mfa/enroll/confirm')
  enrollConfirm(@Body() dto: MfaDto, @Req() req: { ip?: string }) { return this.authService.enrollConfirm(dto.mfaToken, dto.code ?? '', ipOf(req)); }

  /** SEG-CIERRE: retirado. Creaba cuentas de cualquier rol sin auditoría ni segregación; use POST /security/users. */
  @Post('register')
  register() {
    throw new GoneException('Operación retirada: las cuentas se crean en Seguridad → Usuarios (auditado, con identidad y segregación de funciones)');
  }
}
