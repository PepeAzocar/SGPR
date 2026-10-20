import { GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

const VERSIONED_MAINTAINER =
  'Los tramos del Impuesto Único se administran como versiones de la tabla IUSC_TABLA_MENSUAL en Parámetros legales; ' +
  'esta ruta es solo de consulta.';

/**
 * Consulta de tramos de Impuesto Único. Desde B2 la tabla se versiona en
 * LegalParameter (IUSC_TABLA_MENSUAL) y sus tramos solo se escriben desde ese
 * mantenedor; las escrituras sueltas de esta ruta saltarían el versionado.
 */
@Injectable()
export class TaxBracketsService {
  constructor(private prisma: PrismaService) {}

  create(): never {
    throw new GoneException(VERSIONED_MAINTAINER);
  }

  findAll() {
    return this.prisma.taxBracket.findMany({
      include: { legalParameter: { select: { id: true, version: true, status: true, isExample: true, effectiveFrom: true, effectiveTo: true } } },
      orderBy: [{ validFrom: 'desc' }, { fromUtm: 'asc' }],
    });
  }

  async findOne(id: string) {
    const bracket = await this.prisma.taxBracket.findUnique({ where: { id }, include: { legalParameter: true } });
    if (!bracket) throw new NotFoundException('Tramo de impuesto no encontrado');
    return bracket;
  }

  update(): never {
    throw new GoneException(VERSIONED_MAINTAINER);
  }

  remove(): never {
    throw new GoneException(VERSIONED_MAINTAINER);
  }
}
