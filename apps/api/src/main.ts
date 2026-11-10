import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { apiSurface, surfaceMiddleware } from './common/surface/api-surface.js';

async function bootstrap() {
  // ARQ-PORTAL-02 · E-3: superficie del proceso (portal público, administración o ambos en local).
  const surface = apiSurface();
  if (surface === 'portal' && process.env.NODE_ENV === 'production') {
    if (!process.env.CORS_ORIGIN || /\*/.test(process.env.CORS_ORIGIN)) throw new Error('Servicio público: defina CORS_ORIGIN con el origen exacto del portal');
    if ((process.env.PORTAL_COOKIE_SECURE ?? 'true').toLowerCase() === 'false') throw new Error('Servicio público: PORTAL_COOKIE_SECURE=false no se admite en producción');
  }
  // Secreto de las sesiones administrativas: nunca el valor por defecto ni uno corto.
  const secret = process.env.JWT_SECRET ?? '';
  if (!secret || secret === 'change-me-in-production' || secret.length < 32) {
    if (process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET ausente, por defecto o demasiado corto: configure un secreto aleatorio de al menos 32 caracteres');
    console.warn('[seguridad] JWT_SECRET ausente, por defecto o débil: configure un secreto aleatorio antes de operar con datos reales');
  }
  // rawBody: GPR-FE valida la firma HMAC de los eventos de proveedores sobre el cuerpo crudo.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  // Primero que todo: denegación por defecto de las rutas ajenas a la superficie del proceso.
  app.use(surfaceMiddleware(surface));

  // El límite por defecto de Express (~100kb) es insuficiente para la foto del
  // colaborador (data URL en base64) que envía EmployeePhotoCapture en el
  // frontend; no hay storage de archivos en este proyecto, así que la imagen
  // ya comprimida viaja como JSON normal en el body del PATCH.
  app.useBodyParser('json', { limit: '8mb' });

  // credentials: el Portal del Colaborador usa una cookie de sesión HttpOnly (la API administrativa
  // sigue usando Authorization: Bearer). El origen permitido es explícito (nunca '*').
  app.enableCors({ origin: (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(',').map((o) => o.trim()), credentials: true });
  // Detrás de un proxy inverso con TLS (deploy/portal): IP real del cliente para la limitación de solicitudes.
  if (process.env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
  app.disable('x-powered-by');
  app.use((req: { path: string; secure: boolean }, res: { setHeader: (k: string, v: string) => void }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (req.path.startsWith('/api/portal') || req.path.startsWith('/api/public')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // HOST=127.0.0.1 en servidores: el proceso solo es alcanzable por el proxy local o por un túnel SSH.
  if (process.env.HOST) await app.listen(process.env.PORT ?? 3000, process.env.HOST);
  else await app.listen(process.env.PORT ?? 3000);
  console.log(`[gpr] API lista · superficie ${surface} · puerto ${process.env.PORT ?? 3000}${process.env.HOST ? ` · ${process.env.HOST}` : ''}`);
}
await bootstrap();
