import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';

const include = { category: true, facility: { include: { commune: true } } };

// Perfil remuneracional APS del contrato — puente hacia Nómina (ver
// docs/ley-19378-modelo-fisico.md sección 13). Nunca se edita una versión:
// cada cambio crea una nueva versión y cierra (SUPERSEDED) la anterior, igual
// que PayrollFormula y ContractTemplateVersion.
@Injectable()
export class ApsContractProfilesService {
  constructor(private prisma: PrismaService, private scope: EmployerScopeService) {}

  private async assertApsContract(contractId: string) {
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
      include: { laborRegime: true },
    });
    if (!contract) throw new NotFoundException('Contrato no encontrado');
    await this.scope.assert([contract.legalEntityId]);
    if (contract.laborRegime.code !== 'LEY_19378') {
      throw new BadRequestException(
        'El perfil remuneracional APS sólo aplica a contratos bajo el Estatuto de Atención Primaria de Salud Municipal (Ley N°19.378)',
      );
    }
    return contract;
  }

  async findCurrent(contractId: string) {
    await this.assertApsContract(contractId);
    const profile = await this.prisma.apsContractProfile.findFirst({
      where: { contractId, status: 'ACTIVE' },
      include,
      orderBy: { version: 'desc' },
    });
    if (!profile) throw new NotFoundException('El contrato aún no tiene un perfil remuneracional APS');
    return profile;
  }

  async history(contractId: string) {
    await this.assertApsContract(contractId);
    return this.prisma.apsContractProfile.findMany({
      where: { contractId },
      include,
      orderBy: { version: 'desc' },
    });
  }
}
