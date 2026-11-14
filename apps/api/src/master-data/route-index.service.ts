import { Injectable, OnModuleInit, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../common/decorators/roles.decorator.js';
import { ANY_PERMISSIONS_KEY, PERMISSIONS_KEY } from '../common/decorators/permissions.decorator.js';
import { equivalentPermissions, sensitiveDecision } from '../common/guards/roles.guard.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import type { UserRole } from '../generated/prisma/enums.js';

interface Route { method: string; segs: string[]; controllerPath: string; roles: UserRole[]; perms: string[]; any: string[] }
interface Holder { role?: string | null; permissions?: string[] | null }

/**
 * MNT-01 — Índice de las rutas oficiales con sus exigencias (roles legados y permisos), leído de los mismos
 * decoradores que usan los guards. Permite calcular, para la interfaz, qué operaciones de cada mantenedor puede
 * ejercer el usuario con EXACTAMENTE las reglas del backend (sin listas paralelas que puedan desalinearse).
 */
@Injectable()
export class RouteIndex implements OnModuleInit {
  private routes: Route[] = [];
  constructor(private readonly discovery: DiscoveryService, private readonly scanner: MetadataScanner, private readonly reflector: Reflector) {}

  onModuleInit() {
    const out: Route[] = [];
    for (const w of this.discovery.getControllers()) {
      const cls = w.metatype as (new (...a: unknown[]) => unknown) | null;
      if (!cls || !w.instance) continue;
      const cpaths = ([] as string[]).concat(Reflect.getMetadata(PATH_METADATA, cls) ?? '');
      const proto = Object.getPrototypeOf(w.instance);
      for (const name of this.scanner.getAllMethodNames(proto)) {
        const handler = proto[name];
        const hpaths = Reflect.getMetadata(PATH_METADATA, handler);
        if (hpaths === undefined) continue;
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number] ?? 'GET';
        const roles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [handler, cls]) ?? [];
        const perms = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [handler, cls]) ?? [];
        const any = this.reflector.getAllAndOverride<string[]>(ANY_PERMISSIONS_KEY, [handler, cls]) ?? [];
        for (const cp of cpaths) for (const hp of ([] as string[]).concat(hpaths)) {
          const segs = `${cp}/${hp}`.split('/').filter(Boolean);
          out.push({ method, segs, controllerPath: String(cp).replace(/^\//, ''), roles, perms, any });
        }
      }
    }
    this.routes = out;
  }

  /** Ruta oficial que atiende METHOD path (las literales ganan a los parámetros). */
  find(method: string, path: string): Route | null {
    const segs = path.split('?')[0].split('/').filter(Boolean);
    let best: Route | null = null, bestScore = -1;
    for (const r of this.routes) {
      if (r.method !== method.toUpperCase() || r.segs.length !== segs.length) continue;
      let score = 0, ok = true;
      for (let i = 0; i < segs.length; i++) {
        if (r.segs[i].startsWith(':')) continue;
        if (r.segs[i] !== segs[i]) { ok = false; break; }
        score++;
      }
      if (ok && score > bestScore) { best = r; bestScore = score; }
    }
    return best;
  }

  /** ¿Los guards de roles y permisos dejan pasar al usuario por la vía legada (sin permisos granulares)? */
  legacyAllows(user: Holder | null | undefined, method: string, path: string): boolean {
    const r = this.find(method, path);
    if (!r || !user) return false;
    // RolesGuard
    if (r.roles.length) {
      const sensitive = sensitiveDecision(r.controllerPath, method, r.roles, user);
      if (sensitive === false) return false;
      if (sensitive === null && !r.roles.includes(user.role as UserRole)) {
        const p = user.permissions ?? [];
        if (!p.length || !equivalentPermissions(r.controllerPath, method, r.roles).some((all) => all.every((x) => p.includes(x)))) return false;
      }
    }
    // PermissionsGuard
    if (r.any.length && !r.any.some((x) => hasEffectivePermission(user, x))) return false;
    if (r.perms.length && !r.perms.every((x) => hasEffectivePermission(user, x))) {
      if (user.role !== 'RRHH') return false;
      const legacy = new Set(['people.view', 'people.manage']);
      if (!r.perms.every((x) => legacy.has(x))) return false;
    }
    return true;
  }
}
