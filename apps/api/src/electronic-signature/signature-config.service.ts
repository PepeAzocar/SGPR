import { IdentityService } from '../common/identity/identity.service.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { DocumentManagementService } from '../document-management/document-management.service.js';
import { SignatureProviderRegistry } from './providers/provider-registry.js';
import type { CircuitDto, ProviderConfigDto } from './dto.js';

/**
 * GPR-FE — configuración por empresa cliente: proveedor y modalidad de firma (independientes por
 * empresa) y circuitos por empresa, categoría documental y régimen. Las credenciales nunca se
 * guardan: solo su referencia; la respuesta informa si están presentes en el entorno.
 */
@Injectable()
export class SignatureConfigService {
  constructor(private readonly prisma: PrismaService, private readonly gd: DocumentManagementService, private readonly registry: SignatureProviderRegistry, private readonly identity: IdentityService) {}

  providerCatalog() { return this.registry.list(); }

  private present(c: { providerCode: string; credentialRef: string | null; webhookSecretRef: string | null } & Record<string, unknown>) {
    const p = this.registry.get(c.providerCode);
    const creds = this.registry.credentials(c.credentialRef, p.requiredCredentials) ?? {};
    return {
      ...c,
      implemented: p.implemented, simulation: p.simulation,
      credentialsPresent: p.requiredCredentials.every((n) => !!creds[n]),
      missingCredentials: p.requiredCredentials.filter((n) => !creds[n]),
      webhookSecretPresent: !!this.registry.webhookSecret(c.webhookSecretRef),
    };
  }

  async providers(user: AuthenticatedUser | null) {
    const scope = await this.gd.scope(user);
    const rows = await this.prisma.signatureProviderConfig.findMany({ where: scope ? { legalEntityId: { in: scope } } : {}, include: { legalEntity: { select: { code: true, name: true } } }, orderBy: [{ legalEntityId: 'asc' }, { createdAt: 'desc' }] });
    return rows.map((r) => this.present(r));
  }

  async createProvider(dto: ProviderConfigDto, user: AuthenticatedUser) {
    await this.gd.assertScope(user, dto.legalEntityId);
    const p = this.registry.get(dto.providerCode);
    if (p.simulation && dto.environment !== 'SIMULACION') throw new BadRequestException('El proveedor MOCK solo puede configurarse en el ambiente SIMULACION');
    if (!p.simulation && dto.environment === 'SIMULACION') throw new BadRequestException('Un proveedor real no se configura en el ambiente de simulación');
    if (!p.supportedModes.includes(dto.signatureMode as 'FES' | 'FEA')) throw new BadRequestException(`El proveedor ${p.code} no admite la modalidad ${dto.signatureMode}`);
    const row = await this.prisma.signatureProviderConfig.create({
      data: { legalEntityId: dto.legalEntityId, providerCode: p.code, signatureMode: dto.signatureMode, environment: dto.environment, credentialRef: dto.credentialRef ?? null, webhookSecretRef: dto.webhookSecretRef ?? null, settings: (dto.settings ?? undefined) as Prisma.InputJsonValue | undefined, notes: dto.notes ?? null, status: p.simulation ? 'VALIDADO' : 'CONFIGURADO', createdBy: user.email, updatedBy: user.email },
    });
    return this.present(row);
  }

  /**
   * Ciclo de vida de la configuración. Un proveedor real solo se habilita si su integración está
   * implementada, sus credenciales existen en el entorno y fue VALIDADO por un usuario distinto de
   * quien lo configuró (segregación). Hoy ningún proveedor real está implementado.
   */
  async changeProviderState(id: string, action: string, note: string | undefined, user: AuthenticatedUser) {
    const c = await this.prisma.signatureProviderConfig.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Configuración de proveedor no encontrada');
    await this.gd.assertScope(user, c.legalEntityId);
    const p = this.registry.get(c.providerCode);
    const data: Prisma.SignatureProviderConfigUpdateInput = { updatedBy: user.email, ...(note ? { notes: note } : {}) };
    if (action === 'SOLICITAR_VALIDACION') {
      if (p.simulation) throw new BadRequestException('El proveedor MOCK no requiere validación');
      data.status = 'PENDIENTE_VALIDACION';
    } else if (action === 'VALIDAR') {
      if (p.simulation) throw new BadRequestException('El proveedor MOCK no requiere validación');
      if (c.createdBy === user.email) throw new ForbiddenException('La validación debe hacerla un usuario distinto de quien configuró el proveedor');
      await this.identity.assertNotSelf(user, { email: c.createdBy }, 'la validación debe hacerla una persona distinta de quien configuró el proveedor');
      if (!p.implemented) throw new ConflictException(`${p.name}: integración no implementada; no puede validarse hasta contratar y desarrollar la integración`);
      const creds = this.registry.credentials(c.credentialRef, p.requiredCredentials) ?? {};
      if (!p.requiredCredentials.every((n) => creds[n])) throw new ConflictException('Faltan credenciales del proveedor en el entorno');
      data.status = 'VALIDADO'; data.validatedAt = new Date(); data.validatedBy = user.email;
    } else if (action === 'HABILITAR') {
      if (!p.implemented) throw new ConflictException(`${p.name}: integración real desactivada hasta la contratación y validación del proveedor`);
      if (!p.simulation && c.status !== 'VALIDADO') throw new ConflictException('Solo un proveedor VALIDADO puede habilitarse');
      data.enabled = true;
    } else if (action === 'DESHABILITAR') {
      data.enabled = false;
    } else if (action === 'DESACTIVAR') {
      data.enabled = false; data.status = 'DESACTIVADO';
    }
    try {
      return this.present(await this.prisma.signatureProviderConfig.update({ where: { id }, data }));
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('La empresa ya tiene otro proveedor habilitado en ese ambiente: deshabilítelo primero');
      throw e;
    }
  }

  // ── Circuitos ───────────────────────────────────────────────────────────────────────────
  async circuits(user: AuthenticatedUser | null) {
    const scope = await this.gd.scope(user);
    return this.prisma.signatureCircuit.findMany({
      where: scope ? { OR: [{ legalEntityId: null }, { legalEntityId: { in: scope } }] } : {},
      include: { steps: { orderBy: [{ stepOrder: 'asc' }, { role: 'asc' }] }, category: { select: { code: true, name: true } }, legalEntity: { select: { code: true, name: true } }, laborRegime: { select: { code: true, name: true } } },
      orderBy: [{ code: 'asc' }],
    });
  }

  async createCircuit(dto: CircuitDto, user: AuthenticatedUser) {
    if (dto.legalEntityId) await this.gd.assertScope(user, dto.legalEntityId);
    if (!dto.categoryId && !dto.documentKind) throw new BadRequestException('Indique la categoría documental o la clase de documento del circuito');
    if (!dto.steps.length) throw new BadRequestException('El circuito necesita al menos un firmante');
    if (dto.mode === 'PARALELO' && new Set(dto.steps.map((s) => s.stepOrder)).size > 1) throw new BadRequestException('En un circuito PARALELO todos los firmantes comparten el mismo orden');
    try {
      return await this.prisma.signatureCircuit.create({
        data: {
          code: dto.code.toUpperCase(), name: dto.name, legalEntityId: dto.legalEntityId ?? null, laborRegimeId: dto.laborRegimeId ?? null, categoryId: dto.categoryId ?? null,
          documentKind: dto.documentKind?.toUpperCase() ?? null, mode: dto.mode, requiresApproval: dto.requiresApproval ?? true, signatureOptional: dto.signatureOptional ?? false,
          expiresInDays: dto.expiresInDays ?? 15, createdBy: user.email,
          steps: { create: dto.steps.map((s) => ({ stepOrder: s.stepOrder, role: s.role, action: s.action ?? 'FIRMAR', required: s.required ?? true })) },
        },
        include: { steps: true },
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Ya existe un circuito con ese código para el mismo ámbito (o un firmante repetido)');
      throw e;
    }
  }

  /** Los circuitos no se eliminan ni se reescriben (hay solicitudes que los referencian): se desactivan. */
  async setCircuitActive(id: string, active: boolean, user: AuthenticatedUser) {
    const c = await this.prisma.signatureCircuit.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Circuito no encontrado');
    if (c.legalEntityId) await this.gd.assertScope(user, c.legalEntityId);
    return this.prisma.signatureCircuit.update({ where: { id }, data: { active } });
  }
}
