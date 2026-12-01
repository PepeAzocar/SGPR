import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { masterScope } from '../master-data/scope.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { inspectLogo } from './logo-image.js';

export type LogoUpload = { originalname: string; size: number; buffer: Buffer; mimetype: string };
type Meta = { mimeType: string; sizeBytes: number; width: number; height: number; sha256: string; originalName: string | null };
const META = { legalEntityId: true, mimeType: true, sizeBytes: true, width: true, height: true, sha256: true, originalName: true, uploadedBy: true, uploadedAt: true, updatedAt: true } as const;
const meta = (m: Meta): Meta => ({ mimeType: m.mimeType, sizeBytes: m.sizeBytes, width: m.width, height: m.height, sha256: m.sha256, originalName: m.originalName });

/**
 * LOGO-01 — Logotipo corporativo por empresa. Cada logotipo pertenece exclusivamente a su empresa: se lee y se
 * administra dentro del alcance por empresa del usuario (MNT-01); fuera de su alcance la empresa «no existe» (404).
 * Las cargas, reemplazos y eliminaciones quedan en la bitácora común (entidad LegalEntityLogo: usuario, fecha, acción
 * y metadatos antes/después, sin el contenido binario). Los documentos PDF lo incrustan con dataUri().
 */
@Injectable()
export class CompanyLogoService {
  constructor(private readonly prisma: PrismaService) {}

  private async assertCompany(id: string, user: AuthenticatedUser | null) {
    const scope = user ? await masterScope(this.prisma, user) : null;
    if (scope && !scope.includes(id)) throw new NotFoundException('Empresa no encontrada');
    const le = await this.prisma.legalEntity.findUnique({ where: { id }, select: { id: true, code: true, name: true } });
    if (!le) throw new NotFoundException('Empresa no encontrada');
    return le;
  }

  async meta(id: string, user: AuthenticatedUser) {
    await this.assertCompany(id, user);
    return (await this.prisma.legalEntityLogo.findUnique({ where: { legalEntityId: id }, select: META })) ?? null;
  }

  async file(id: string, user: AuthenticatedUser) {
    await this.assertCompany(id, user);
    const l = await this.prisma.legalEntityLogo.findUnique({ where: { legalEntityId: id }, select: { data: true, mimeType: true, sha256: true } });
    if (!l) throw new NotFoundException('La empresa no tiene logotipo corporativo registrado');
    return { data: Buffer.from(l.data), mimeType: l.mimeType, sha256: l.sha256 };
  }

  async upload(id: string, file: LogoUpload | undefined, user: AuthenticatedUser) {
    const le = await this.assertCompany(id, user);
    if (!file) throw new BadRequestException('Seleccione un archivo de imagen (PNG, JPG, JPEG o WEBP)');
    const r = inspectLogo(file);
    if (!r.ok) throw new BadRequestException(r.error);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const name = (file.originalname ?? '').replace(/[^\p{L}\p{N}._ -]/gu, '').slice(0, 200) || null;
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.legalEntityLogo.findUnique({ where: { legalEntityId: id }, select: META });
      const data = { mimeType: r.info.mimeType, data: new Uint8Array(file.buffer), sizeBytes: file.buffer.length, width: r.info.width, height: r.info.height, sha256, originalName: name, uploadedBy: user.email };
      const saved = await tx.legalEntityLogo.upsert({ where: { legalEntityId: id }, create: { legalEntityId: id, ...data }, update: { ...data, uploadedAt: new Date() }, select: META });
      await recordMaintainerAudit(tx, { entity: 'LegalEntityLogo', entityId: id, action: before ? 'LOGO_REEMPLAZO' : 'LOGO_CARGA', before: before ? meta(before) : null,
        after: { ...meta(saved), empresa: le.code }, performedBy: user.email, reason: before ? 'Reemplazo del logotipo corporativo' : 'Carga del logotipo corporativo' });
      return saved;
    });
  }

  async remove(id: string, user: AuthenticatedUser) {
    const le = await this.assertCompany(id, user);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.legalEntityLogo.findUnique({ where: { legalEntityId: id }, select: META });
      if (!before) throw new NotFoundException('La empresa no tiene logotipo corporativo registrado');
      await tx.legalEntityLogo.delete({ where: { legalEntityId: id } });
      await recordMaintainerAudit(tx, { entity: 'LegalEntityLogo', entityId: id, action: 'LOGO_ELIMINACION', before: { ...meta(before), empresa: le.code }, after: null, performedBy: user.email, reason: 'Eliminación del logotipo corporativo' });
      return { eliminado: true };
    });
  }

  async history(id: string, user: AuthenticatedUser) {
    await this.assertCompany(id, user);
    return this.prisma.maintainerAudit.findMany({ where: { entity: 'LegalEntityLogo', entityId: id }, orderBy: { performedAt: 'desc' }, select: { id: true, action: true, before: true, after: true, reason: true, performedBy: true, performedAt: true } });
  }

  /**
   * Para los documentos que genera el servidor (liquidaciones, certificados, finiquitos, libros): logotipo de la
   * empresa como data URI, o null si no tiene (el documento muestra solo la identificación corporativa).
   */
  async dataUri(legalEntityId: string | null | undefined): Promise<string | null> {
    if (!legalEntityId) return null;
    const l = await this.prisma.legalEntityLogo.findUnique({ where: { legalEntityId }, select: { data: true, mimeType: true } });
    return l ? `data:${l.mimeType};base64,${Buffer.from(l.data).toString('base64')}` : null;
  }

  /** Logotipo en bruto (tipo y bytes originales) para el generador PDF mínimo; null si la empresa no tiene. */
  async raw(legalEntityId: string | null | undefined): Promise<{ mimeType: string; data: Buffer } | null> {
    if (!legalEntityId) return null;
    const l = await this.prisma.legalEntityLogo.findUnique({ where: { legalEntityId }, select: { data: true, mimeType: true } });
    return l ? { mimeType: l.mimeType, data: Buffer.from(l.data) } : null;
  }

  async dataUriByCode(code: string | null | undefined): Promise<string | null> {
    if (!code) return null;
    const le = await this.prisma.legalEntity.findUnique({ where: { code }, select: { id: true } });
    return le ? this.dataUri(le.id) : null;
  }
}
