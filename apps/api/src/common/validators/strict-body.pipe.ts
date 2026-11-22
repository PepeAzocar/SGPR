import { BadRequestException, CanActivate, ExecutionContext, Injectable, UseGuards, applyDecorators } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants.js';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum.js';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';

function extras(errors: ValidationError[], prefix = ''): string[] {
  return errors.flatMap((e) => [
    ...(e.constraints?.whitelistValidation ? [`${prefix}${e.property}`] : []),
    ...extras(e.children ?? [], `${prefix}${e.property}.`),
  ]);
}

/**
 * APS-01 (F1-01): en las rutas APS un campo no declarado en el DTO (p. ej. calculatedPoints, recognizedPoints,
 * baseSalaryAmount, careerLevel, annualLimit) se RECHAZA con 400. Es un guard porque la validación global (whitelist)
 * descarta en silencio los campos extra antes de cualquier pipe del controlador.
 */
@Injectable()
export class StrictBodyGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const cls = context.getClass(), handler = context.getHandler();
    const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, cls, handler.name) ?? {}) as Record<string, { index: number; data?: unknown }>;
    const types = (Reflect.getMetadata('design:paramtypes', cls.prototype, handler.name) ?? []) as Array<new () => object>;
    for (const [key, arg] of Object.entries(args)) {
      if (Number(key.split(':')[0]) !== RouteParamtypes.BODY || arg.data) continue;
      const dto = types[arg.index];
      if (!dto || dto === (Object as unknown)) continue;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const found = extras(await validate(plainToInstance(dto, body, { enableImplicitConversion: true }) as object, { whitelist: true, forbidNonWhitelisted: true }));
      if (found.length) throw new BadRequestException(found.map((p) => `La propiedad ${p} no está permitida (APS: los resultados no se digitan)`));
    }
    return true;
  }
}

export const StrictBody = () => applyDecorators(UseGuards(StrictBodyGuard));
