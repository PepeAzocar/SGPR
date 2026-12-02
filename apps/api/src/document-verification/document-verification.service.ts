import { createHash, createHmac, randomBytes } from 'node:crypto';
import { ConflictException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { DocumentManagementService, type SubjectRef } from '../document-management/document-management.service.js';
import { IdentityService } from '../common/identity/identity.service.js';

type Db = PrismaService | Prisma.TransactionClient;
const json = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as Prisma.InputJsonValue;

/** JSON canónico (claves ordenadas): la huella del contenido no depende del orden de las propiedades. */
export const canonicalJson = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonicalJson).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v ?? null);
export const contentSha256 = (content: unknown) => createHash('sha256').update(canonicalJson(content)).digest('hex');

/** Código de verificación: 80 bits aleatorios en Crockford base32 (sin I, L, O, U), 4 grupos de 4: no enumerable. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function newVerificationCode(): string {
  const b = randomBytes(10); let bits = 0, value = 0, out = '';
  for (const byte of b) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  return out.match(/.{4}/g)!.join('-');
}
/** Normaliza lo que escribe una persona (minúsculas, espacios, O→0, I/L→1). */
export function normalizeCode(raw: string): string | null {
  const c = String(raw ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{16}$/.test(c) ? c.match(/.{4}/g)!.join('-') : null;
}

export interface VerificationStatus {
  documentTypeLabel: string; subjectLabel: string; title?: string | null;
  versionStatus: 'VIGENTE' | 'HISTORICA' | 'SUSTITUIDA' | 'ANULADA' | 'EN_TRAMITE'; versionStatusLabel: string;
  approval: { status: string; label: string; approvedAt?: string | null; approvedBy?: unknown };
  signature: { status: string; label: string; simulated: boolean; legend?: string | null; signers?: unknown[]; completedAt?: string | null };
  contentIntact: boolean; currentContentSha256: string | null; internal?: Record<string, unknown>;
}
/** Cada tipo de documento registra cómo se describe su estado (vigencia, aprobación, firma, integridad). */
export interface VerificationResolver { describe(v: { sourceTable: string; sourceId: string; contentSha256: string; legalEntityId: string; subjectId: string }): Promise<VerificationStatus> }

type Bucket = { start: number; count: number; fails: number; blockedUntil: number };

/**
 * DOC-01 — Verificación documental transversal (reutilizable por cualquier módulo):
 *  - IDENTIDAD de la versión documental: código estable por versión (doc_verificacion); volver a emitir la misma
 *    versión reutiliza el código.
 *  - INTEGRIDAD DEL CONTENIDO versionado: SHA-256 del contenido canónico registrado, recalculado en cada consulta.
 *  - INTEGRIDAD DEL ARCHIVO: SHA-256 de cada PDF emitido (doc_emision); un archivo con otra fecha de emisión o firmado
 *    tiene otra huella, pero corresponde al mismo contenido.
 *  - Aprobación, firma y vigencia los informa el módulo dueño mediante su VerificationResolver.
 *  - Consulta pública limitada (sin remuneraciones, presupuestos ni datos personales), con límites por cliente contra
 *    la enumeración y el abuso; la consulta interna respeta el alcance por empresa.
 */
@Injectable()
export class DocumentVerificationService {
  private readonly resolvers = new Map<string, VerificationResolver>();
  private readonly buckets = new Map<string, Bucket>();
  static readonly WINDOW_MS = 10 * 60_000;
  static readonly PUBLIC_LIMIT = 30;
  static readonly FAIL_LIMIT = 8;
  static readonly BLOCK_MS = 15 * 60_000;

  constructor(private readonly prisma: PrismaService, private readonly gd: DocumentManagementService, private readonly identity: IdentityService) {}

  register(documentType: string, resolver: VerificationResolver) { this.resolvers.set(documentType, resolver); }
  publicEnabled() { return (process.env.GPR_VERIFICACION_PUBLICA ?? 'true').toLowerCase() !== 'false'; }

  /** Registro (idempotente) de la verificación de una versión documental; el código nunca cambia. */
  async ensure(db: Db, d: { documentType: string; legalEntityId: string; subject: SubjectRef; sourceTable: string; sourceId: string; sourceVersion?: number | null; subjectCode?: string | null; content: unknown; registeredAt?: Date | null; registeredBy?: string | null; registeredByIdentity?: unknown }, by?: string | null) {
    const sha = contentSha256(d.content);
    const found = await db.documentVerification.findUnique({ where: { documentType_sourceTable_sourceId: { documentType: d.documentType, sourceTable: d.sourceTable, sourceId: d.sourceId } } });
    if (found) {
      if (found.contentSha256 !== sha) throw new ConflictException('Integridad comprometida: el contenido registrado de la versión no coincide con su huella de verificación');
      return found;
    }
    const subject = await this.gd.ensureSubject(db, d.subject, by);
    for (let i = 0; i < 5; i++) {
      try {
        return await db.documentVerification.create({ data: {
          id: `dv_${randomBytes(12).toString('hex')}`, code: newVerificationCode(), documentType: d.documentType, legalEntityId: d.legalEntityId, subjectId: subject.id,
          sourceTable: d.sourceTable, sourceId: d.sourceId, sourceVersion: d.sourceVersion ?? null, subjectCode: d.subjectCode ?? null, contentSha256: sha,
          registeredAt: d.registeredAt ?? null, registeredBy: d.registeredBy ?? null, registeredByIdentity: d.registeredByIdentity === undefined ? undefined : json(d.registeredByIdentity),
        } });
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002') throw e;
        const again = await db.documentVerification.findUnique({ where: { documentType_sourceTable_sourceId: { documentType: d.documentType, sourceTable: d.sourceTable, sourceId: d.sourceId } } });
        if (again) return again; // emisión concurrente de la misma versión
      }
    }
    throw new ConflictException('No se pudo asignar un código de verificación');
  }

  /** Registra un archivo emitido (huella del PDF específico). Idempotente por (código, huella). */
  async issue(code: string, d: { fileSha256: string; sizeBytes?: number | null; channel: 'DESCARGA' | 'GESTION_DOCUMENTAL' | 'FIRMA'; approvalStatus?: string | null; signatureStatus?: string | null; watermark?: string | null; gdDocumentId?: string | null; gdVersionId?: string | null }, user: AuthenticatedUser | null, db: Db = this.prisma) {
    const norm = normalizeCode(code);
    const v = norm ? await db.documentVerification.findUnique({ where: { code: norm } }) : null;
    if (!v) throw new NotFoundException('Código de verificación no encontrado');
    await this.gd.assertScope(user, v.legalEntityId);
    if (!/^[0-9a-f]{64}$/.test(d.fileSha256)) throw new ConflictException('Huella SHA-256 del archivo no válida');
    const prev = await db.documentIssuance.findFirst({ where: { verificationId: v.id, fileSha256: d.fileSha256, channel: d.channel } });
    if (prev) return prev;
    return db.documentIssuance.create({ data: {
      id: `de_${randomBytes(12).toString('hex')}`, verificationId: v.id, fileSha256: d.fileSha256, sizeBytes: d.sizeBytes ?? null, channel: d.channel,
      approvalStatus: d.approvalStatus ?? null, signatureStatus: d.signatureStatus ?? null, watermark: d.watermark ?? null,
      issuedBy: user?.email ?? null, issuedByIdentity: user ? json(await this.identity.describe({ userId: user.userId, email: user.email })) : undefined,
      gdDocumentId: d.gdDocumentId ?? null, gdVersionId: d.gdVersionId ?? null,
    } });
  }

  /** Límite por cliente (huella con secreto de la IP: no se guarda la IP). */
  clientHash(ip: string | undefined) { return createHmac('sha256', process.env.JWT_SECRET ?? 'gpr').update(String(ip ?? '?')).digest('hex').slice(0, 16); }
  private throttle(client: string, limit: number) {
    const now = Date.now(); let b = this.buckets.get(client);
    if (!b || now - b.start > DocumentVerificationService.WINDOW_MS) { b = { start: now, count: 0, fails: b && b.blockedUntil > now ? b.fails : 0, blockedUntil: b?.blockedUntil ?? 0 }; this.buckets.set(client, b); }
    if (b.blockedUntil > now) throw new HttpException('Demasiados intentos de verificación. Intente nuevamente más tarde.', HttpStatus.TOO_MANY_REQUESTS);
    if (++b.count > limit) throw new HttpException('Demasiadas consultas de verificación. Intente nuevamente más tarde.', HttpStatus.TOO_MANY_REQUESTS);
    return b;
  }
  private fail(b: Bucket) { if (++b.fails >= DocumentVerificationService.FAIL_LIMIT) b.blockedUntil = Date.now() + DocumentVerificationService.BLOCK_MS; }

  /**
   * Verificación de un código. `user` null = consulta pública (solo antecedentes no confidenciales). Un código de otra
   * empresa responde igual que un código inexistente (no revela su existencia).
   */
  async verify(rawCode: string, opts: { user: AuthenticatedUser | null; client: string; fileSha256?: string | null }) {
    const isPublic = !opts.user;
    const bucket = this.throttle(opts.client, isPublic ? DocumentVerificationService.PUBLIC_LIMIT : DocumentVerificationService.PUBLIC_LIMIT * 4);
    const ch = this.clientHash(opts.client);
    const code = normalizeCode(rawCode);
    let v = code ? await this.prisma.documentVerification.findUnique({ where: { code } }) : null;
    if (v && opts.user) { const scope = await this.gd.scope(opts.user); if (scope && !scope.includes(v.legalEntityId)) v = null; }
    const file = opts.fileSha256 && /^[0-9a-f]{64}$/i.test(opts.fileSha256) ? opts.fileSha256.toLowerCase() : null;
    if (!v) {
      this.fail(bucket);
      await this.prisma.documentVerificationQuery.create({ data: { verificationId: null, public: isPublic, found: false, fileChecked: !!file, clientHash: ch, userEmail: opts.user?.email ?? null } });
      throw new NotFoundException('El código de verificación no corresponde a un documento registrado en GPR');
    }
    const resolver = this.resolvers.get(v.documentType);
    if (!resolver) throw new NotFoundException('Tipo de documento sin verificación habilitada');
    const st = await resolver.describe(v);
    const le = await this.prisma.legalEntity.findUnique({ where: { id: v.legalEntityId }, select: { code: true, name: true, legalName: true, rut: true, timeZone: true } });
    const issuances = await this.prisma.documentIssuance.findMany({ where: { verificationId: v.id }, orderBy: { issuedAt: 'asc' } });
    const match = file ? issuances.find((i) => i.fileSha256 === file) ?? null : null;
    await this.prisma.documentVerificationQuery.create({ data: { verificationId: v.id, public: isPublic, found: true, fileChecked: !!file, fileMatched: file ? !!match : null, clientHash: ch, userEmail: opts.user?.email ?? null } });
    const base = {
      code: v.code, documentType: v.documentType, documentTypeLabel: st.documentTypeLabel,
      issuer: { legalName: le?.legalName || le?.name || null, rut: le?.rut ?? null, timeZone: le?.timeZone ?? 'America/Santiago' },
      subject: { code: v.subjectCode, label: st.subjectLabel }, version: v.sourceVersion, registeredAt: v.registeredAt,
      versionStatus: st.versionStatus, versionStatusLabel: st.versionStatusLabel,
      approval: { status: st.approval.status, label: st.approval.label, approvedAt: st.approval.approvedAt ?? null },
      signature: { status: st.signature.status, label: st.signature.label, simulated: st.signature.simulated, legend: st.signature.legend ?? null, completedAt: st.signature.completedAt ?? null },
      contentIntegrity: { intact: st.contentIntact, label: st.contentIntact ? 'El contenido registrado de esta versión está íntegro (su huella coincide con la registrada al emitirla)' : 'ALERTA: el contenido registrado no coincide con su huella de verificación' },
      file: file ? { checked: true, matched: !!match, issuedAt: match?.issuedAt ?? null, channel: match?.channel ?? null, label: match ? 'El archivo consultado coincide exactamente con un PDF emitido por GPR para esta versión' : 'El archivo consultado NO coincide con ningún PDF registrado para esta versión: pudo ser alterado o no fue emitido por GPR' } : { checked: false },
      notice: 'Un código de verificación o un QR no constituyen por sí mismos una firma electrónica ni garantizan que cualquier PDF que los contenga sea auténtico: compare el archivo con su huella o con la información de esta consulta.',
    };
    if (isPublic) return base;
    return { ...base, contentSha256: v.contentSha256, registeredBy: v.registeredBy, registeredByIdentity: v.registeredByIdentity, approvalDetail: st.approval, signatureDetail: st.signature,
      issuances: issuances.map((i) => ({ fileSha256: i.fileSha256, channel: i.channel, issuedAt: i.issuedAt, issuedBy: i.issuedBy, approvalStatus: i.approvalStatus, watermark: i.watermark, gdDocumentId: i.gdDocumentId })),
      internal: st.internal ?? null };
  }
}
