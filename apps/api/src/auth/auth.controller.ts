import { Body, Controller, GoneException, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { adminCookieAuthOn, clearAdminCookies, csrfFor, setAdminCookies } from './admin-session.js';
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

/**
 * DP-02: con ADMIN_COOKIE_AUTH=on el token de acceso viaja solo en la cookie HttpOnly (no en el cuerpo):
 * la página recibe cookieSession y el token CSRF. Apagado, la respuesta es la de siempre.
 */
async function deliver<T extends object>(res: Response, pending: Promise<T>) {
  const out = await pending as T & { accessToken?: string };
  if (!adminCookieAuthOn() || !out.accessToken) return out;
  setAdminCookies(res, out.accessToken);
  const { accessToken, ...rest } = out;
  return { ...rest, cookieSession: true, csrfToken: csrfFor(accessToken) };
}

@Controller('auth')
export class AuthController {
  constructor(private authService: AuthService) {}

  @Public()
  @Post('login')
  login(@Body() dto: LoginDto, @Req() req: { ip?: string }, @Res({ passthrough: true }) res: Response) {
    return deliver(res, this.authService.login(dto, ipOf(req)));
  }

  /** DP-02: cierra la sesión por cookie (sin efecto para sesiones Bearer, que se descartan en la página). */
  @Public() @Post('logout') @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) { clearAdminCookies(res); return { ok: true }; }

  /** SEG-CIERRE: segundo factor (TOTP) de operadores administrativos. */
  @Public() @Post('mfa/verify')
  verify(@Body() dto: MfaDto, @Req() req: { ip?: string }, @Res({ passthrough: true }) res: Response) { return deliver(res, this.authService.verifyMfa(dto.mfaToken, dto.code, ipOf(req), dto.recoveryCode)); }

  /** SEG-CRIT: regenerar los códigos de recuperación (sesión vigente + código actual). */
  @Post('mfa/recovery-codes')
  regenerate(@Body() dto: RegenerateDto, @CurrentUser() user: AuthenticatedUser, @Req() req: { ip?: string }) { return this.authService.regenerateRecoveryCodes(user.userId, dto.code, ipOf(req)); }

  @Public() @Post('mfa/enroll/start')
  enrollStart(@Body() dto: MfaStartDto) { return this.authService.enrollStart(dto.mfaToken); }

  @Public() @Post('mfa/enroll/confirm')
  enrollConfirm(@Body() dto: MfaDto, @Req() req: { ip?: string }, @Res({ passthrough: true }) res: Response) { return deliver(res, this.authService.enrollConfirm(dto.mfaToken, dto.code ?? '', ipOf(req))); }

  /** SEG-CIERRE: retirado. Creaba cuentas de cualquier rol sin auditoría ni segregación; use POST /security/users. */
  @Post('register')
  register() {
    throw new GoneException('Operación retirada: las cuentas se crean en Seguridad → Usuarios (auditado, con identidad y segregación de funciones)');
  }
}
