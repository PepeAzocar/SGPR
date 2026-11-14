import { ArgumentsHost, Catch, HttpStatus, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from '../../generated/prisma/client.js';

/**
 * Traduce los errores de base de datos que representan un CONFLICTO FUNCIONAL (reglas de integridad, triggers de
 * negocio, unicidad, registro inexistente) a respuestas HTTP comprensibles, en vez de «Internal server error».
 * Cualquier otro error conserva el tratamiento estándar (500) y queda en el registro del servidor.
 */
export interface DbConflict { status: number; message: string; codigo: string }

/** Nombres legibles de tablas frecuentes en mensajes de integridad referencial. */
const TABLE_LABEL: Record<string, string> = {
  Contract: 'contratos', ContractAnnex: 'anexos de contrato', Position: 'posiciones', Department: 'unidades organizacionales',
  OrgUnitVersion: 'historial de unidades', PositionVersion: 'historial de posiciones', CostCenter: 'centros de costo',
  PayrollResult: 'liquidaciones', PayrollResultContract: 'liquidaciones (contrato)', PayrollDataRecord: 'datos de nómina',
  Employee: 'colaboradores', Cargo: 'cargos', PositionCatalogItem: 'catálogos de posiciones', MedicalLeave: 'licencias médicas',
};
const label = (t: string) => TABLE_LABEL[t] ?? t;

export function translateDbError(e: unknown): DbConflict | null {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const meta = (e.meta ?? {}) as Record<string, unknown>;
  const dbCode = String(meta.code ?? '');
  const raw = String(meta.message ?? e.message ?? '');
  switch (e.code) {
    case 'P2002': {
      const target = Array.isArray(meta.target) ? (meta.target as string[]).join(', ') : String(meta.target ?? '');
      return { status: HttpStatus.CONFLICT, codigo: 'DUPLICADO', message: `Ya existe un registro con el mismo valor${target ? ` (${target})` : ''}.` };
    }
    case 'P2003': {
      const field = String(meta.field_name ?? meta.constraint ?? '');
      return { status: HttpStatus.CONFLICT, codigo: 'REFERENCIA', message: `La operación no se puede completar porque otros registros dependen de este${field ? ` (${field})` : ''}. No se aplicó ningún cambio.` };
    }
    case 'P2025':
      return { status: HttpStatus.NOT_FOUND, codigo: 'NO_EXISTE', message: 'El registro indicado no existe o ya fue eliminado.' };
    case 'P2034':
      return { status: HttpStatus.CONFLICT, codigo: 'CONCURRENCIA', message: 'Otro usuario modificó los mismos datos al mismo tiempo. Vuelva a intentarlo.' };
    case 'P2010': {
      // Consulta directa: el código PostgreSQL viene en meta.code.
      if (dbCode === 'P0001') {
        // RAISE EXCEPTION de un trigger de negocio: su mensaje está escrito para el usuario.
        const msg = raw.replace(/^.*?Message:\s*`?/s, '').replace(/`?\s*$/s, '').replace(/^[A-Z_]+:\s*/, '').trim();
        return { status: HttpStatus.CONFLICT, codigo: 'REGLA', message: `${msg || 'La operación infringe una regla de integridad'}. No se aplicó ningún cambio.` };
      }
      if (dbCode === '23503') {
        const t = /on table "([^"]+)"/.exec(raw)?.[1] ?? /tabla «([^»]+)»/.exec(raw)?.[1];
        const src = /referenced from table "([^"]+)"/.exec(raw)?.[1] ?? /desde la tabla «([^»]+)»/.exec(raw)?.[1];
        return { status: HttpStatus.CONFLICT, codigo: 'REFERENCIA', message: `La operación no se puede completar: existen ${src ? label(src) : t ? label(t) : 'registros'} que dependen de este objeto. No se aplicó ningún cambio.` };
      }
      if (dbCode === '23505') return { status: HttpStatus.CONFLICT, codigo: 'DUPLICADO', message: 'Ya existe un registro con el mismo valor. No se aplicó ningún cambio.' };
      if (dbCode === '40001' || dbCode === '40P01') return { status: HttpStatus.CONFLICT, codigo: 'CONCURRENCIA', message: 'Otro usuario modificó los mismos datos al mismo tiempo. Vuelva a intentarlo.' };
      return null;
    }
    default:
      return null;
  }
}

@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter extends BaseExceptionFilter {
  private readonly log = new Logger('BaseDeDatos');
  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    const t = translateDbError(exception);
    if (!t || host.getType() !== 'http') return super.catch(exception, host);
    this.log.warn(`${t.codigo} ${exception.code}: ${String(exception.message).split('\n').filter(Boolean).slice(-1)[0] ?? ''}`);
    const res = host.switchToHttp().getResponse<{ status: (n: number) => { json: (b: unknown) => void } }>();
    res.status(t.status).json({ statusCode: t.status, error: t.codigo, message: t.message });
  }
}
