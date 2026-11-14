import { CallHandler, ExecutionContext, ForbiddenException, Injectable, NestInterceptor, NotFoundException } from '@nestjs/common';
import { from, Observable, switchMap } from 'rxjs';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { AUDITED_CATALOGS } from '../common/maintainer-audit/catalog-audit.interceptor.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MasterDataService } from './master-data.service.js';
import { MAINTAINERS, resolveMaintainer } from './registry.js';
import { inScope } from './scope.js';
import { canonicalPath } from './canonical-path.js';

type Target =
  | { kind: 'list'; table: string }
  | { kind: 'row'; table: string; id: string; extraRefs?: Array<{ table: string; id: string }> }
  | { kind: 'create'; table: string; arrayRefs?: Record<string, string> }
  | { kind: 'update'; table: string; id: string; arrayRefs?: Record<string, string> }
  | { kind: 'history'; table: string; id: string };

const ORG_TABLE: Record<string, string> = { cargo: 'Cargo', costCenter: 'CostCenter', workplace: 'PositionCatalogItem' };
const OUT = 'El registro pertenece a una empresa fuera de su alcance';

/**
 * MNT-01 — Alcance por empresa OBLIGATORIO en todas las rutas oficiales de los mantenedores registrados (consulta,
 * listado, alta, modificación, cambio de estado, eliminación), en sus historiales y en el análisis de impacto ORG-DEL.
 * - Listados: solo registros de las empresas del usuario y los comunes.
 * - Consulta/modificación/eliminación: el registro debe estar en su alcance (si no, 404 en consulta y 403 al escribir).
 * - Alta y modificación: la empresa resultante y TODAS las referencias (centro padre, unidad responsable, catálogos,
 *   competencias…) deben estar en su alcance y, si el registro es de una empresa, pertenecer a ella o ser comunes.
 * - Convertir un registro de una empresa en común exige alcance sin restricción.
 * Sin restricción (null): ADMIN legado (excepción documentada) y payroll.scope.global. La regla está en scope.ts.
 */
@Injectable()
export class MasterDataScopeInterceptor implements NestInterceptor {
  constructor(private readonly md: MasterDataService, private readonly prisma: PrismaService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<{ method: string; originalUrl?: string; url?: string; user?: AuthenticatedUser; body?: Record<string, unknown> }>();
    const path = canonicalPath(ctx);
    const target = this.target(path, req.method.toUpperCase(), req.body ?? {});
    if (!target || !req.user) return next.handle();
    const user = req.user;
    return from(this.md.scope(user)).pipe(switchMap((scope) => {
      if (scope === null) return next.handle();
      return from(this.before(target, scope, req.body ?? {})).pipe(
        switchMap(() => next.handle()),
        switchMap((res) => from(target.kind === 'list' ? this.filter(target.table, scope, res) : Promise.resolve(res))),
      );
    }));
  }

  private target(path: string, method: string, body: Record<string, unknown>): Target | null {
    const segs = path.split('/').filter(Boolean);
    const org = /^org-objects\/(cargo|costCenter|workplace)\/([^/]+)\/(impact|execute)$/.exec(path);
    if (org) {
      const extra = typeof body.targetId === 'string' && body.targetId ? [{ table: ORG_TABLE[org[1]], id: body.targetId }] : [];
      return { kind: 'row', table: ORG_TABLE[org[1]], id: org[2], extraRefs: extra };
    }
    if (segs[0] === 'master-data-history' && segs.length === 3) return { kind: 'history', table: segs[1], id: segs[2] };
    if (segs[0] === 'maintainer-audit' && segs.length === 3) {
      const def = MAINTAINERS.find((m) => m.resource === segs[1]);
      return def && AUDITED_CATALOGS[segs[1]] ? { kind: 'history', table: def.table, id: segs[2] } : null;
    }
    const hit = resolveMaintainer(path);
    if (!hit) return null;
    const { def, rest } = hit;
    if (method === 'GET') return rest.length === 0 ? { kind: 'list', table: def.table } : { kind: 'row', table: def.table, id: rest[0] };
    if (method === 'POST' && rest.length === 0) return { kind: 'create', table: def.table, arrayRefs: def.arrayRefs };
    if ((method === 'PATCH' || method === 'PUT') && rest.length === 1) return { kind: 'update', table: def.table, id: rest[0], arrayRefs: def.arrayRefs };
    if (rest.length >= 1) return { kind: 'row', table: def.table, id: rest[0] };
    return null;
  }

  private async before(t: Target, scope: string[], body: Record<string, unknown>) {
    if (t.kind === 'list') return;
    if (t.kind === 'history') {
      const cur = await this.md.companiesOf(t.table, [t.id]).catch(() => new Map<string, string | null>());
      let company = cur.get(t.id);
      if (!cur.has(t.id)) {
        // Registro eliminado: la empresa se toma de la copia que quedó en la bitácora.
        const r = await this.prisma.$queryRawUnsafe<Array<{ le: string | null }>>(`select coalesce(changes ->> 'legalEntityId', null) le from "MasterDataHistory" where "entityId" = $1 and action in ('CREACION', 'ELIMINACION') order by "performedAt" desc limit 1`, t.id);
        company = r[0]?.le ?? null;
      }
      if (!inScope(scope, company)) throw new NotFoundException('Registro no encontrado');
      return;
    }
    if (t.kind === 'row') {
      const map = await this.md.companiesOf(t.table, [t.id]);
      if (map.has(t.id) && !inScope(scope, map.get(t.id))) throw new ForbiddenException(OUT);
      for (const x of t.extraRefs ?? []) {
        const m = await this.md.companiesOf(x.table, [x.id]);
        if (m.has(x.id) && !inScope(scope, m.get(x.id))) throw new ForbiddenException('El destino pertenece a una empresa fuera de su alcance');
      }
      return;
    }
    let company: string | null;
    if (t.kind === 'update') {
      const map = await this.md.companiesOf(t.table, [t.id]);
      if (!map.has(t.id)) return; // el endpoint oficial responde 404
      const current = map.get(t.id) ?? null;
      if (!inScope(scope, current)) throw new ForbiddenException(OUT);
      const next = await this.md.companyFromBody(t.table, body);
      if (next === null && current) throw new ForbiddenException('Convertir un registro de una empresa en común (todas las empresas) requiere alcance sin restricción');
      company = next === undefined ? current : next;
    } else {
      const c = await this.md.companyFromBody(t.table, body);
      company = c ?? null;
    }
    if (!inScope(scope, company)) throw new ForbiddenException('La empresa indicada está fuera de su alcance');
    for (const r of await this.md.referenceCompanies(t.table, body, t.arrayRefs)) {
      if (r.missing) continue; // el endpoint oficial valida la existencia
      if (!inScope(scope, r.company)) throw new ForbiddenException(`La referencia «${r.field}» pertenece a una empresa fuera de su alcance`);
      if (company && r.company && r.company !== company) throw new ForbiddenException(`La referencia «${r.field}» pertenece a otra empresa`);
    }
  }

  /** Listados: se excluyen los registros de empresas fuera del alcance (se conservan los comunes). */
  private async filter(table: string, scope: string[], res: unknown) {
    if (!Array.isArray(res)) return res;
    const ids = res.map((r) => (r && typeof r === 'object' ? String((r as { id?: unknown }).id ?? '') : '')).filter(Boolean);
    const map = await this.md.companiesOf(table, ids);
    return res.filter((r) => { const id = String((r as { id?: unknown })?.id ?? ''); return !map.has(id) || inScope(scope, map.get(id)); });
  }
}

