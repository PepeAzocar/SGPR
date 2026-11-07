import { Body, Controller, GoneException, Post, Req } from '@nestjs/common';
import { IsString, MaxLength } from 'class-validator';
import { AuthService } from './auth.service.js';
import { LoginDto } from './dto/login.dto.js';
import { Public } from '../common/decorators/public.decorator.js';

class MfaDto {
  @IsString() @MaxLength(2000) mfaToken: string;
  @IsString() @MaxLength(10) code: string;
}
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
  verify(@Body() dto: MfaDto, @Req() req: { ip?: string }) { return this.authService.verifyMfa(dto.mfaToken, dto.code, ipOf(req)); }

  @Public() @Post('mfa/enroll/start')
  enrollStart(@Body() dto: MfaStartDto) { return this.authService.enrollStart(dto.mfaToken); }

  @Public() @Post('mfa/enroll/confirm')
  enrollConfirm(@Body() dto: MfaDto, @Req() req: { ip?: string }) { return this.authService.enrollConfirm(dto.mfaToken, dto.code, ipOf(req)); }

  /** SEG-CIERRE: retirado. Creaba cuentas de cualquier rol sin auditoría ni segregación; use POST /security/users. */
  @Post('register')
  register() {
    throw new GoneException('Operación retirada: las cuentas se crean en Seguridad → Usuarios (auditado, con identidad y segregación de funciones)');
  }
}
