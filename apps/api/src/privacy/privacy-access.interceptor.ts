import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { tap } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { classifyAccess } from './privacy-rules.js';

type Req = { method: string; originalUrl?: string; url: string; route?: { path?: string }; params?: Record<string, string>; query?: Record<string, unknown>; user?: { userId?: string; email?: string }; ip?: string };

/**
 * Registro de accesos administrativos a datos personales (consultas, descargas y exportaciones) en
 * dp_acceso, inalterable. Guarda quién, cuándo, qué ruta y qué identificadores, nunca los valores.
 * Un fallo al registrar no interrumpe la operación, pero se informa en el log técnico sin datos.
 */
@Injectable()
export class PrivacyAccessInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Req>();
    const url = (req.originalUrl ?? req.url).split('?')[0];
    const access = classifyAccess(url, req.method);
    if (!access || !req.user?.userId) return next.handle();
    return next.handle().pipe(tap(() => {
      const params = req.params ?? {};
      const employeeId = params.employeeId ?? (typeof req.query?.employeeId === 'string' ? req.query.employeeId : null) ?? (/^\/?(api\/)?employees\//.test(url) ? params.id : null) ?? null;
      void this.prisma.dpAccess.create({ data: {
        userId: req.user!.userId!, userEmail: req.user!.email ?? '', category: access.category, kind: access.kind, route: (req.route?.path ?? url).slice(0, 200),
        resourceId: params.id ?? null, employeeId, ip: (req.ip ?? '').slice(0, 64),
      } }).catch(() => console.warn('[privacidad] no se pudo registrar un acceso'));
    }));
  }
}
