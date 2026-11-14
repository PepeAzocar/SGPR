import type { ExecutionContext } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants.js';

/**
 * MNT-01 — Ruta canónica de la solicitud: la plantilla de la ruta que Nest efectivamente atiende (controlador + método)
 * con sus parámetros ya resueltos. Evita interpretar la URL cruda, que Express acepta con otras mayúsculas, barras
 * repetidas o segmentos codificados (%2F, %47…): las decisiones de permisos y alcance se toman sobre lo mismo que
 * ejecuta el controlador.
 */
export function canonicalPath(ctx: ExecutionContext): string {
  const cls = ([] as string[]).concat(Reflect.getMetadata(PATH_METADATA, ctx.getClass()) ?? '')[0] ?? '';
  const hnd = ([] as string[]).concat(Reflect.getMetadata(PATH_METADATA, ctx.getHandler()) ?? '')[0] ?? '';
  const params: Record<string, string> = ctx.switchToHttp().getRequest()?.params ?? {};
  return `${cls}/${hnd}`.split('/').filter(Boolean).map((s) => (s.startsWith(':') ? String(params[s.slice(1)] ?? s) : s)).join('/');
}
