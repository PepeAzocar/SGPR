import { AsyncLocalStorage } from 'node:async_hooks';
import { CallHandler, CanActivate, ExecutionContext, ForbiddenException, Injectable, NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { PrismaService } from '../../prisma/prisma.service.js';

/**
 * SEG-CIERRE: alcance por empleador en Nómina. Un usuario con empresas asignadas
 * (UserLegalEntityScope) solo consulta y opera procesos, cálculos, correcciones, aprobaciones,
 * cierres, pagos, liquidaciones y novedades de esas empresas; sin empresas asignadas no tiene
 * restricción (compatibilidad con las cuentas existentes). Aplica también al rol ADMIN.
 */
interface ScopeUser { userId?: string }
interface Ctx { user?: ScopeUser; scope?: Promise<string[] | null> }
const als = new AsyncLocalStorage<Ctx>();

@Injectable()
export class EmployerScopeService {
  constructor(private readonly prisma: PrismaService) {}

  async scopeOf(user: ScopeUser | null | undefined): Promise<string[] | null> {
    if (!user?.userId) return null;
    const rows = await this.prisma.userLegalEntityScope.findMany({ where: { userId: user.userId }, select: { legalEntityId: true } });
    return rows.length ? rows.map((r) => r.legalEntityId) : null;
  }

  /** Alcance del usuario de la solicitud en curso (null = sin restricción o proceso interno). */
  current(): Promise<string[] | null> {
    const ctx = als.getStore();
    if (!ctx?.user) return Promise.resolve(null);
    ctx.scope ??= this.scopeOf(ctx.user);
    return ctx.scope;
  }

  /** Filtro Prisma por empresa ({} si no hay restricción). */
  async where<K extends string>(field: K): Promise<Record<K, { in: string[] }> | Record<string, never>> {
    const s = await this.current();
    return s ? ({ [field]: { in: s } } as Record<K, { in: string[] }>) : {};
  }

  async assert(legalEntityIds: Array<string | null>, requireAllForNull = false) {
    const s = await this.current();
    if (!s) return;
    for (const id of legalEntityIds) {
      if (id === null) { if (requireAllForNull) throw new ForbiddenException('La configuración común afecta a todas las empresas: requiere acceso sin restricción de empresa'); continue; }
      if (!s.includes(id)) throw new ForbiddenException('No tiene acceso a la nómina de esta empresa');
    }
  }
}

/** Interceptor global: deja el usuario autenticado disponible para los filtros de alcance. */
@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const user = context.getType() === 'http' ? context.switchToHttp().getRequest()?.user : undefined;
    return new Observable((sub) => als.run({ user }, () => { const s = next.handle().subscribe(sub); return () => s.unsubscribe(); }));
  }
}

/**
 * De dónde sale la empresa de la operación. `path` recorre registros: ['payrollProcess.legalEntityId'],
 * ['paymentBatch.processId', 'payrollProcess.legalEntityId'], etc.; sin `path` el valor es la empresa.
 * `common`: un valor nulo (configuración común) exige acceso sin restricción.
 */
export interface ScopeSource { from: 'body' | 'param' | 'query'; key: string; path?: string[]; common?: boolean }
export const EMPLOYER_SCOPE_KEY = 'employerScopeSources';
export const EmployerScoped = (...sources: ScopeSource[]) => SetMetadata(EMPLOYER_SCOPE_KEY, sources);
export const PROCESS = (key = 'id', from: ScopeSource['from'] = 'param'): ScopeSource => ({ from, key, path: ['payrollProcess.legalEntityId'] });

type Finder = { findMany(args: unknown): Promise<Array<Record<string, string | null>>> };

@Injectable()
export class EmployerScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService, private readonly scope: EmployerScopeService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const sources = this.reflector.getAllAndOverride<ScopeSource[]>(EMPLOYER_SCOPE_KEY, [context.getHandler(), context.getClass()]);
    if (!sources?.length) return true;
    const req = context.switchToHttp().getRequest();
    const allowed = await this.scope.scopeOf(req.user);
    if (!allowed) return true;
    for (const s of sources) {
      const bag = s.from === 'body' ? req.body : s.from === 'param' ? req.params : req.query;
      if (!bag || !(s.key in bag)) continue;
      const raw = bag[s.key];
      let values: Array<string | null> = (Array.isArray(raw) ? raw : [raw]).map((v) => (typeof v === 'string' && v.length ? v : null));
      for (const hop of s.path ?? []) {
        const [model, field] = hop.split('.');
        const ids = values.filter((v): v is string => !!v);
        if (!ids.length) { values = []; break; }
        const delegate = (this.prisma as unknown as Record<string, Finder>)[model];
        const rows = await delegate.findMany({ where: { id: { in: ids } }, select: { [field]: true } });
        values = rows.map((r) => r[field] ?? null);
      }
      for (const v of values) {
        if (v === null) { if (s.common) throw new ForbiddenException('La configuración común afecta a todas las empresas: requiere acceso sin restricción de empresa'); continue; }
        if (!allowed.includes(v)) throw new ForbiddenException('No tiene acceso a la nómina de esta empresa');
      }
    }
    return true;
  }
}
