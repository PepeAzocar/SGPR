import { Controller, Get, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../decorators/public.decorator.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { apiSurface } from './api-surface.js';

/**
 * Estado del servicio para el monitor externo (ARQ-PORTAL-02 · E-3). No entrega datos personales,
 * versiones, rutas internas ni detalles del error: solo si el proceso y la base responden.
 */
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get() @HttpCode(200)
  async health(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    let db = 'ok';
    try { await this.prisma.$queryRaw`SELECT 1`; } catch { db = 'error'; res.status(503); }
    return { status: db === 'ok' ? 'ok' : 'degradado', surface: apiSurface(), db, time: new Date().toISOString() };
  }
}
