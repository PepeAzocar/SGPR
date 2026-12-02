import { randomBytes, createHash } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { RoleIncompatibilityService } from '../security/role-incompatibility.service.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { DocumentManagementService } from '../document-management/document-management.service.js';
import { DocumentVerificationService, contentSha256, type VerificationStatus } from '../document-verification/document-verification.service.js';
import { MOCK_SIGNATURE_LEGEND } from '../electronic-signature/providers/mock.provider.js';
import { canonicalJson } from '../document-verification/document-verification.service.js';
import { decryptSecret, mfaAvailable, verifyTotp } from '../portal/security/portal-crypto.js';
import { DECLARATIONS, ORIGIN_SIGNATURE_LABEL, ORIGIN_TYPE_LABEL, PositionOriginService, VERIFICATION_LABEL, movementOf } from './position-origin.service.js';
import { dayOfDate } from '../common/utils/date-only.js';

/** DOC-02: modalidad de la firma de aprobación GPR. Nunca se presenta como firma electrónica avanzada. */
export const FES_LABEL = 'Firma electrónica simple interna GPR con autenticación reforzada (TOTP). No constituye firma electrónica avanzada';
export const INTENT_MINUTES = 10;

const json = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as Prisma.InputJsonValue;
export const FICHA = 'FICHA_POSICION';
export const FICHA_CATEGORY_ID = 'gdcat_ficha_posicion';
export const APPROVAL_LABEL: Record<string, string> = {
  NO_SOMETIDA: 'No sometida a aprobación', BORRADOR: 'Borrador (no enviada a revisión)', PENDIENTE_REVISION: 'Pendiente de revisión',
  PENDIENTE_APROBACION: 'Pendiente de aprobación', APROBADA: 'Aprobada', RECHAZADA: 'Rechazada',
};
export type ApprovalAction = 'ENVIAR_REVISION' | 'REVISAR' | 'APROBAR' | 'RECHAZAR';
/** Transiciones del flujo (la base las vuelve a validar en position_version_guard). */
export const TRANSITIONS: Record<ApprovalAction, { from: string[]; to: string }> = {
  ENVIAR_REVISION: { from: ['BORRADOR', 'NO_SOMETIDA'], to: 'PENDIENTE_REVISION' },
  REVISAR: { from: ['PENDIENTE_REVISION'], to: 'PENDIENTE_APROBACION' },
  APROBAR: { from: ['PENDIENTE_APROBACION'], to: 'APROBADA' },
  RECHAZAR: { from: ['PENDIENTE_REVISION', 'PENDIENTE_APROBACION'], to: 'RECHAZADA' },
};
const ACTIVE_SIGNATURE = ['BORRADOR', 'PENDIENTE_APROBACION', 'APROBADA', 'EN_FIRMA'];

type Version = Prisma.PositionVersionGetPayload<object>;

/**
 * DOC-01 — Aprobación de versiones de posiciones y su ficha oficial.
 *  - El estado de aprobación es propio de cada versión e independiente del estado administrativo, la vigencia, el
 *    estado presupuestario, la ocupación y la firma. El contenido de una versión es inmutable (snapshot).
 *  - Segregación por PERSONA (IdentityService: misma cuenta, correo, RUN o colaborador): quien registra la versión no
 *    la revisa ni la aprueba; quien la envía no la revisa; quien la revisa no la aprueba. Además se aplica la matriz de
 *    roles incompatibles (RoleIncompatibilityService) y los permisos explícitos de APPROVAL_PERMISSIONS.
 *  - Una versión nueva en trámite NO sustituye a la última versión aprobada: la versión oficial es siempre la última
 *    APROBADA; los datos operativos de la posición siguen rigiendo como hasta ahora.
 */
@Injectable()
export class PositionDocumentsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityService,
    private readonly roles: RoleIncompatibilityService,
    private readonly gd: DocumentManagementService,
    private readonly verification: DocumentVerificationService,
    private readonly origin: PositionOriginService,
  ) {}

  onModuleInit() { this.verification.register(FICHA, { describe: (v) => this.describeForVerification(v.sourceId, v.contentSha256) }); }

  private async position(id: string, user: AuthenticatedUser | null) {
    const p = await this.prisma.position.findUnique({ where: { id }, select: { id: true, code: true, title: true, status: true, legalEntityId: true } });
    if (!p) throw new NotFoundException('Posición no encontrada');
    if (!p.legalEntityId) throw new BadRequestException('La posición no tiene empresa: no admite documentos oficiales');
    await this.gd.assertScope(user, p.legalEntityId);
    return p as typeof p & { legalEntityId: string };
  }
  private versions(positionId: string) { return this.prisma.positionVersion.findMany({ where: { positionId }, orderBy: { version: 'desc' } }); }

  /** Identidad histórica de quien registró las versiones nuevas (se fija una sola vez, al registrarlas). */
  async stampRegistrant(positionId: string, user: AuthenticatedUser) {
    const pending = (await this.prisma.positionVersion.findMany({ where: { positionId, approvalStatus: 'BORRADOR', performedBy: { equals: user.email, mode: 'insensitive' } }, select: { id: true, performedAt: true, performedByIdentity: true } }))
      .filter((v) => v.performedByIdentity === null);
    for (const v of pending) await this.prisma.positionVersion.update({ where: { id: v.id }, data: { performedByIdentity: json(await this.identity.describe({ userId: user.userId, email: user.email }, v.performedAt)) } });
  }

  // ── Flujo de aprobación ────────────────────────────────────────────────────────────────────
  async transition(positionId: string, versionNumber: number, action: ApprovalAction, note: string | undefined, user: AuthenticatedUser, extra: { declaration?: boolean; rejectionKind?: string } = {}) {
    const p = await this.position(positionId, user);
    const t = TRANSITIONS[action];
    if (!t) throw new BadRequestException('Acción de aprobación desconocida');
    const all = await this.versions(positionId);
    const v = all.find((x) => x.version === versionNumber);
    if (!v) throw new NotFoundException(`La posición no tiene la versión ${versionNumber}`);
    if (!t.from.includes(v.approvalStatus)) throw new ConflictException(`La versión ${versionNumber} está «${APPROVAL_LABEL[v.approvalStatus] ?? v.approvalStatus}»: no admite la acción ${action}`);
    if (action !== 'RECHAZAR' && all[0].version !== v.version) throw new ConflictException(`La versión ${versionNumber} fue reemplazada por la versión ${all[0].version} antes de concluir su aprobación: corresponde tramitar la versión más reciente`);
    const reason = note?.trim() ?? '';
    if (action === 'RECHAZAR' && !reason) throw new BadRequestException('El rechazo exige una observación');
    if (action === 'APROBAR') throw new ConflictException('La aprobación exige la certificación del aprobador y su firma electrónica: use «Aprobar y firmar» (autenticación TOTP)');
    const rejectionKind = action === 'RECHAZAR' ? extra.rejectionKind : undefined;
    if (action === 'RECHAZAR' && !['ERROR_REGISTRO', 'ERROR_DEFINICION'].includes(rejectionKind ?? '')) throw new BadRequestException('Indique si el rechazo obedece a un error de registro o a un error de definición organizacional');
    if ((action === 'ENVIAR_REVISION' || action === 'REVISAR') && extra.declaration !== true) throw new BadRequestException(`Debe aceptar expresamente la declaración: «${action === 'ENVIAR_REVISION' ? DECLARATIONS.OPERADOR : DECLARATIONS.REVISOR}»`);
    await this.assertActor(v, action, user);
    const me = { userId: user.userId, email: user.email };
    const od = await this.origin.originOfVersion(v.id);
    if (action !== 'RECHAZAR') {
      if (!od) throw new ConflictException(`La versión ${versionNumber} no tiene documento de origen y autorización vinculado: no puede ${action === 'ENVIAR_REVISION' ? 'enviarse a revisión' : 'revisarse'}`);
      if (od.origin.estado !== 'REGISTRADO') throw new ConflictException(`El documento de origen ${od.origin.numero} no está vigente`);
      await this.origin.assertOriginIntact(od.origin, user);
      if (action === 'ENVIAR_REVISION' && movementOf(v.changeType) === 'SUPRESION') {
        const chk = await this.origin.suppressionCheck(positionId, dayOfDate(v.effectiveDate), user);
        if (!chk.canSuppress) throw new ConflictException(`La supresión no procede a ${chk.onDate}: ${chk.blockers.join('; ')}`);
      }
    }
    const who = json(await this.identity.describe(me));
    const now = new Date();
    const data: Prisma.PositionVersionUpdateInput = { approvalStatus: t.to };
    if (action === 'ENVIAR_REVISION') Object.assign(data, { submittedBy: user.email, submittedAt: now, submittedByIdentity: who });
    if (action === 'REVISAR') Object.assign(data, { reviewedBy: user.email, reviewedAt: now, reviewedByIdentity: who });
    if (action === 'RECHAZAR') Object.assign(data, { rejectedBy: user.email, rejectedAt: now, rejectedByIdentity: who, rejectionReason: reason.slice(0, 500) });
    await this.prisma.$transaction(async (tx) => {
      if (action === 'ENVIAR_REVISION' || action === 'REVISAR') await this.origin.declare(tx, v.id, action === 'ENVIAR_REVISION' ? 'OPERADOR' : 'REVISOR', contentSha256(v.snapshot), od?.origin.id ?? null, user, who);
      const upd = await tx.positionVersion.updateMany({ where: { id: v.id, approvalStatus: v.approvalStatus }, data: data as Prisma.PositionVersionUpdateManyMutationInput });
      if (upd.count !== 1) throw new ConflictException('La versión cambió de estado mientras se procesaba la acción; vuelva a consultarla');
      // Error de definición organizacional: el documento de origen deja de respaldar nuevas versiones.
      if (action === 'RECHAZAR' && rejectionKind === 'ERROR_DEFINICION' && od?.origin.estado === 'REGISTRADO')
        await tx.originDocument.update({ where: { id: od.origin.id }, data: { estado: 'OBSERVADO_DEFINICION', estadoMotivo: `Rechazo de la versión ${v.version} por error de definición: ${reason}`.slice(0, 500) } });
      await tx.positionVersionEvent.create({ data: { id: `pve_${randomBytes(12).toString('hex')}`, versionId: v.id, positionId: p.id, action, fromStatus: v.approvalStatus, toStatus: t.to, note: reason || null, actor: user.email, actorIdentity: who, occurredAt: now, tipoRechazo: rejectionKind ?? null } });
    });
    return this.approval(positionId, user);
  }

  /** Permisos explícitos y segregación por persona (RUN, correo, colaborador) para cada actuación. */
  private async assertActor(v: Version, action: ApprovalAction, user: AuthenticatedUser, priorSigners: string[] = []) {
    const perm = action === 'ENVIAR_REVISION' ? 'people.manage' : action === 'REVISAR' || v.approvalStatus === 'PENDIENTE_REVISION' ? 'positions.review' : 'positions.approve';
    if (!hasEffectivePermission(user, perm)) throw new ForbiddenException(`Requiere el permiso ${perm}${perm.startsWith('positions.') ? ' asignado explícitamente mediante un rol' : ''}`);
    if (action === 'ENVIAR_REVISION') return;
    const me = { userId: user.userId, email: user.email };
    const others: Array<[string | null, string]> = [[v.performedBy, 'registró esta versión'], [v.submittedBy, 'envió esta versión a revisión'], ...priorSigners.map((s) => [s, 'ya firmó esta versión'] as [string, string])];
    if (v.approvalStatus === 'PENDIENTE_APROBACION') others.push([v.reviewedBy, 'revisó esta versión']);
    for (const [o, what] of others) if (o) await this.identity.assertNotSelf(me, { email: o }, `quien ${what} no puede ${action === 'RECHAZAR' ? 'rechazarla' : action === 'REVISAR' ? 'revisarla' : 'aprobarla'} (misma persona, aunque use otra cuenta)`);
    await this.roles.assertCompatible(me);
  }

  // ── Aprobación y firma electrónica simple interna (TOTP) ────────────────────────────────────────────
  private async signingContext(positionId: string, versionNumber: number, user: AuthenticatedUser) {
    const p = await this.position(positionId, user);
    const all = await this.versions(positionId);
    const v = all.find((x) => x.version === versionNumber);
    if (!v) throw new NotFoundException(`La posición no tiene la versión ${versionNumber}`);
    if (v.approvalStatus !== 'PENDIENTE_APROBACION') throw new ConflictException(`La versión ${versionNumber} está «${APPROVAL_LABEL[v.approvalStatus] ?? v.approvalStatus}»: solo se aprueba una versión revisada`);
    if (all[0].id !== v.id) throw new ConflictException(`La versión ${versionNumber} fue reemplazada por la versión ${all[0].version}`);
    const od = await this.origin.originOfVersion(v.id);
    if (!od || od.origin.estado !== 'REGISTRADO') throw new ConflictException('La versión no tiene un documento de origen vigente: la firma GPR no sustituye ni subsana la autorización de origen');
    const policy = await this.origin.policy(p.legalEntityId, od.link.tipo === 'REGULARIZACION' ? 'REGULARIZACION' : movementOf(v.changeType));
    if (policy.modalidadFirma === 'FEA') throw new ConflictException('La política exige firma electrónica avanzada para esta aprobación y GPR no tiene habilitado un proveedor de firma avanzada: la versión permanece pendiente de aprobación');
    const prior = await this.prisma.internalSignature.findMany({ where: { versionId: v.id }, orderBy: { firmadoEn: 'asc' } });
    await this.assertActor(v, 'APROBAR', user, prior.map((x) => x.firmante));
    const cred = await this.prisma.portalCredential.findUnique({ where: { userId: user.userId } });
    if (!cred?.mfaSecretEnc || !cred.mfaEnabledAt) throw new ForbiddenException('La firma exige autenticación reforzada: active la verificación en dos pasos (TOTP) en su cuenta');
    if (!mfaAvailable()) throw new ConflictException('La verificación en dos pasos no está configurada en el servidor (PORTAL_MFA_KEY): no es posible firmar');
    return { p, all, v, od, policy, prior, cred };
  }

  /**
   * Paso 1 de la firma: fija la hora e identidad de la firma (intención de un solo uso, 10 minutos) y entrega los
   * antecedentes con que el navegador compone la ficha OFICIAL que se firmará. No cambia el estado de la versión.
   */
  async signatureIntent(positionId: string, versionNumber: number, user: AuthenticatedUser) {
    const c = await this.signingContext(positionId, versionNumber, user);
    const now = new Date();
    const intent = await this.prisma.signatureIntent.create({ data: { id: `dfi_${randomBytes(12).toString('hex')}`, versionId: c.v.id, usuario: user.email, userId: user.userId, emitidaEn: now, expiraEn: new Date(now.getTime() + INTENT_MINUTES * 60000) } });
    const f = await this.ficha(positionId, versionNumber, user);
    const identity = await this.identity.describe({ userId: user.userId, email: user.email }, now);
    const final = c.prior.length + 1 >= c.policy.firmasRequeridas;
    const signers = [...c.prior.map((x) => ({ fullName: (x.firmanteIdentity as { fullName?: string } | null)?.fullName ?? x.firmante, at: x.firmadoEn.toISOString() })), { fullName: identity.fullName ?? user.email, at: now.toISOString() }];
    return {
      intentId: intent.id, expiresAt: intent.expiraEn, signedAt: now.toISOString(), final, requiredSignatures: c.policy.firmasRequeridas, priorSignatures: c.prior.length, declaration: DECLARATIONS.APROBADOR, modality: FES_LABEL,
      // Antecedentes de la ficha oficial tal como quedarán al firmar (los confirma el servidor al recibir el PDF).
      prospective: final ? {
        ...f, versionStatus: 'VIGENTE', versionStatusLabel: 'Versión oficial aprobada y firmada', officialVersion: versionNumber,
        approval: { ...f.approval, status: 'APROBADA', label: APPROVAL_LABEL.APROBADA, approved: true, approvedBy: { by: user.email, at: now.toISOString(), identity } },
        signature: { status: 'FIRMADO_FES', label: `${FES_LABEL} · intención ${intent.id}`, simulated: false, legend: null, signers: signers.map((s) => ({ role: 'APROBADOR', fullName: s.fullName, status: 'FIRMADO', actedAt: s.at })), completedAt: now.toISOString(), requestNumber: intent.id },
        finalIssue: { intentId: intent.id, signedAt: now.toISOString() },
      } : null,
    };
  }

  /**
   * Paso 2: verifica TOTP (sin reutilizar pasos), la declaración del aprobador, la intención y el PDF, y en UNA sola
   * transacción registra declaración, firma, ficha oficial en Gestión Documental, emisión verificable y la aprobación.
   * Cualquier falla revierte todo: la versión sigue pendiente de aprobación.
   */
  async approveAndSign(positionId: string, versionNumber: number, body: { intentId?: string; totp?: string; declaration?: boolean | string }, file: { buffer: Buffer } | undefined, user: AuthenticatedUser) {
    if (body.declaration !== true && body.declaration !== 'true') throw new BadRequestException(`Debe aceptar expresamente la certificación: «${DECLARATIONS.APROBADOR}»`);
    const c = await this.signingContext(positionId, versionNumber, user);
    const intent = body.intentId ? await this.prisma.signatureIntent.findUnique({ where: { id: body.intentId } }) : null;
    if (!intent || intent.userId !== user.userId || intent.versionId !== c.v.id) throw new BadRequestException('Intención de firma no válida para esta versión y usuario');
    if (intent.usadaEn) throw new ConflictException('La intención de firma ya fue utilizada: inicie una nueva firma');
    if (intent.expiraEn.getTime() < Date.now()) throw new ConflictException('La intención de firma expiró: inicie una nueva firma');
    const final = c.prior.length + 1 >= c.policy.firmasRequeridas;
    if (!file?.buffer?.length || file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw new BadRequestException('Adjunte el PDF de la ficha a firmar');
    const f = await this.ficha(positionId, versionNumber, user);
    if (!file.buffer.includes(Buffer.from(f.verification.code, 'latin1')) || !file.buffer.includes(Buffer.from(intent.id, 'latin1'))) throw new BadRequestException('El PDF no corresponde a esta versión y firma (código de verificación o intención ausentes)');
    await this.origin.assertOriginIntact(c.od.origin, user);
    const step = verifyTotp(decryptSecret(c.cred.mfaSecretEnc!), String(body.totp ?? '').trim(), c.cred.mfaLastStep === null ? null : Number(c.cred.mfaLastStep));
    if (step === null) throw new BadRequestException('Código de autenticación (TOTP) incorrecto o ya utilizado: la versión permanece pendiente de aprobación');
    const me = { userId: user.userId, email: user.email };
    const who = json(await this.identity.describe(me, intent.emitidaEn));
    const run = await this.identity.rutOf(user.userId);
    const content = contentSha256(c.v.snapshot), docSha = createHash('sha256').update(file.buffer).digest('hex');
    const signedAt = intent.emitidaEn, now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const used = await tx.portalCredential.updateMany({ where: { userId: user.userId, OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: BigInt(step) } }] }, data: { mfaLastStep: BigInt(step) } });
      if (used.count !== 1) throw new ConflictException('El código TOTP ya fue utilizado');
      const took = await tx.signatureIntent.updateMany({ where: { id: intent.id, usadaEn: null }, data: { usadaEn: now, resultado: final ? 'APROBADA' : 'FIRMA_PARCIAL' } });
      if (took.count !== 1) throw new ConflictException('La intención de firma ya fue utilizada');
      const decl = await this.origin.declare(tx, c.v.id, 'APROBADOR', content, c.od.origin.id, user, who);
      let gdDocumentId: string | null = null, gdVersionId: string | null = null;
      if (final) {
        const { document, version } = await this.gd.createWithVersion(tx, {
          subject: { type: 'POSICION', legalEntityId: c.p.legalEntityId, positionId: c.p.id, label: `${c.p.code ?? ''} ${c.p.title}`.trim() },
          legalEntityId: c.p.legalEntityId, categoryId: FICHA_CATEGORY_ID, title: `Ficha de Posición ${c.p.code ?? ''} v${versionNumber}`.trim(), description: `Ficha oficial aprobada y firmada (FES-TOTP) de la versión ${versionNumber} · verificación ${f.verification.code} · origen ${c.od.origin.numero}`,
          sourceType: FICHA, sourceId: c.v.id, isOfficial: true, status: 'VIGENTE', responsibleEmail: user.email,
        }, { buffer: file.buffer, mimeType: 'application/pdf', originalName: `ficha-posicion-${c.p.code ?? positionId}-v${versionNumber}-oficial.pdf`, origin: 'GENERADO', changeReason: 'Ficha oficial aprobada y firmada' }, user.email);
        gdDocumentId = document.id; gdVersionId = version.id;
        await this.verification.issue(f.verification.code, { fileSha256: version.sha256, sizeBytes: version.sizeBytes, channel: 'FIRMA', approvalStatus: 'APROBADA', signatureStatus: 'FIRMADO_FES', gdDocumentId: document.id, gdVersionId: version.id }, user, tx);
      }
      const evidence = { versionId: c.v.id, contenidoSha256: content, documentoSha256: docSha, origenId: c.od.origin.id, origenSha256: c.od.origin.sha256, intencionId: intent.id, totpPaso: step, declaracion: DECLARATIONS.APROBADOR, firmante: user.email, run, firmadoEn: signedAt.toISOString() };
      await tx.internalSignature.create({ data: {
        id: `dfs_${randomBytes(12).toString('hex')}`, versionId: c.v.id, legalEntityId: c.p.legalEntityId, modalidad: 'FES_TOTP', firmante: user.email, firmanteUserId: user.userId, firmanteRun: run, firmanteIdentity: who,
        intencionId: intent.id, totpPaso: BigInt(step), declaracionId: decl.id, contenidoSha256: content, documentoSha256: docSha, origenId: c.od.origin.id, origenSha256: c.od.origin.sha256,
        gdDocumentId, gdVersionId, evidenciaSha256: createHash('sha256').update(canonicalJson(evidence)).digest('hex'), firmadoEn: signedAt,
      } });
      if (final) {
        const upd = await tx.positionVersion.updateMany({ where: { id: c.v.id, approvalStatus: 'PENDIENTE_APROBACION' }, data: { approvalStatus: 'APROBADA', approvedBy: user.email, approvedAt: signedAt, approvedByIdentity: who } });
        if (upd.count !== 1) throw new ConflictException('La versión cambió de estado mientras se firmaba; vuelva a consultarla');
      }
      await tx.positionVersionEvent.create({ data: { id: `pve_${randomBytes(12).toString('hex')}`, versionId: c.v.id, positionId: c.p.id, action: final ? 'APROBAR' : 'FIRMA_PARCIAL', fromStatus: 'PENDIENTE_APROBACION', toStatus: final ? 'APROBADA' : 'PENDIENTE_APROBACION', note: `Firma ${FES_LABEL.split('.')[0]} · documento ${docSha.slice(0, 16)}…`, actor: user.email, actorIdentity: who, occurredAt: now } });
    });
    return { ...(await this.approval(positionId, user)), signed: true, final, documentSha256: docSha };
  }

  /** Descarga del PDF oficial conservado (original inmutable): nunca se regenera. */
  async officialPdf(positionId: string, versionNumber: number, user: AuthenticatedUser) {
    await this.position(positionId, user);
    const v = (await this.versions(positionId)).find((x) => x.version === versionNumber);
    if (!v) throw new NotFoundException(`La posición no tiene la versión ${versionNumber}`);
    const { official } = await this.signatureOf(v.id);
    if (!official) throw new NotFoundException('La versión no tiene ficha oficial conservada');
    return this.gd.download(official.id, undefined, user);
  }

  async approval(positionId: string, user: AuthenticatedUser | null) {
    const p = await this.position(positionId, user);
    const all = await this.versions(positionId);
    const events = await this.prisma.positionVersionEvent.findMany({ where: { positionId }, orderBy: { occurredAt: 'asc' } });
    const official = all.find((v) => v.approvalStatus === 'APROBADA') ?? null;
    return {
      position: { id: p.id, code: p.code, title: p.title },
      latestVersion: all[0]?.version ?? null, officialVersion: official?.version ?? null,
      versions: all.map((v) => ({
        id: v.id, version: v.version, changeType: v.changeType, effectiveDate: v.effectiveDate, performedBy: v.performedBy, performedAt: v.performedAt, performedByIdentity: v.performedByIdentity,
        approvalStatus: v.approvalStatus, approvalLabel: APPROVAL_LABEL[v.approvalStatus] ?? v.approvalStatus,
        submittedBy: v.submittedBy, submittedAt: v.submittedAt, reviewedBy: v.reviewedBy, reviewedAt: v.reviewedAt, approvedBy: v.approvedBy, approvedAt: v.approvedAt,
        rejectedBy: v.rejectedBy, rejectedAt: v.rejectedAt, rejectionReason: v.rejectionReason,
        events: events.filter((e) => e.versionId === v.id).map((e) => ({ action: e.action, fromStatus: e.fromStatus, toStatus: e.toStatus, note: e.note, actor: e.actor, actorIdentity: e.actorIdentity, occurredAt: e.occurredAt })),
      })),
    };
  }

  // ── Estado documental de una versión (vigencia, aprobación y firma) ─────────────────────────
  private versionStatus(v: Version, all: Version[], annulled: boolean): Pick<VerificationStatus, 'versionStatus' | 'versionStatusLabel'> {
    const latest = all[0], approved = all.filter((x) => x.approvalStatus === 'APROBADA'), lastApproved = approved[0];
    if (annulled) return { versionStatus: 'ANULADA', versionStatusLabel: 'Anulada: su documento oficial fue anulado en Gestión Documental' };
    if (v.approvalStatus === 'APROBADA') {
      if (lastApproved && lastApproved.version > v.version) return { versionStatus: 'SUSTITUIDA', versionStatusLabel: `Sustituida por la versión ${lastApproved.version}, aprobada` };
      const pending = latest.version > v.version ? ` La versión ${latest.version} está en trámite («${APPROVAL_LABEL[latest.approvalStatus]}») y no la reemplaza mientras no sea aprobada.` : '';
      return { versionStatus: 'VIGENTE', versionStatusLabel: `Versión oficial vigente (aprobada).${pending}` };
    }
    if (v.version === latest.version) {
      return { versionStatus: 'EN_TRAMITE', versionStatusLabel: `Versión actual de la posición, no aprobada («${APPROVAL_LABEL[v.approvalStatus]}»)${lastApproved ? `; la versión oficial vigente es la ${lastApproved.version}` : ''}` };
    }
    return { versionStatus: 'HISTORICA', versionStatusLabel: `Versión histórica, reemplazada por la versión ${latest.version}` };
  }

  private async signatureOf(versionId: string) {
    const docs = await this.prisma.employeeDocument.findMany({ where: { sourceType: FICHA, sourceId: versionId }, select: { id: true, number: true, status: true, isSimulation: true, simulationOfId: true } });
    const official = docs.find((d) => !d.isSimulation) ?? null;
    const copies = official ? await this.prisma.employeeDocument.findMany({ where: { simulationOfId: official.id }, select: { id: true } }) : [];
    const reqs = await this.prisma.signatureRequest.findMany({ where: { documentId: { in: [...docs.map((d) => d.id), ...copies.map((c) => c.id)] } }, include: { participants: { orderBy: { stepOrder: 'asc' } } }, orderBy: { requestedAt: 'desc' } });
    const real = reqs.find((r) => !r.isSimulation && r.status === 'COMPLETADA'), sim = reqs.find((r) => r.isSimulation && r.status === 'COMPLETADA'), active = reqs.find((r) => ACTIVE_SIGNATURE.includes(r.status));
    const internal = await this.prisma.internalSignature.findMany({ where: { versionId }, orderBy: { firmadoEn: 'asc' } });
    const pick = real ?? sim ?? active ?? null;
    const signers = pick?.participants.map((x) => ({ role: x.role, fullName: x.fullName, status: x.status, actedAt: x.actedAt, identity: x.identity })) ?? [];
    const fes = internal.length ? { status: 'FIRMADO_FES', label: `${FES_LABEL} — ${internal.length} firma(s) de aprobación`, simulated: false, legend: null,
      signers: internal.map((x) => ({ role: 'APROBADOR', fullName: (x.firmanteIdentity as { fullName?: string } | null)?.fullName ?? x.firmante, status: 'FIRMADO', actedAt: x.firmadoEn, identity: x.firmanteIdentity })), completedAt: internal[internal.length - 1].firmadoEn.toISOString(), requestNumber: null } : null;
    const signature = real ? { status: 'FIRMADO', label: `Firmado electrónicamente (${real.providerCode ?? 'proveedor'} ${real.signatureMode ?? ''}) — solicitud ${real.number}`.trim(), simulated: false, legend: null, signers, completedAt: real.completedAt?.toISOString() ?? null, requestNumber: real.number }
      : sim ? { status: 'FIRMA_SIMULADA', label: `${MOCK_SIGNATURE_LEGEND} — solicitud ${sim.number}`, simulated: true, legend: MOCK_SIGNATURE_LEGEND, signers, completedAt: sim.completedAt?.toISOString() ?? null, requestNumber: sim.number }
      : active ? { status: 'EN_PROCESO', label: `Solicitud de firma ${active.number} en curso (${active.status})${active.isSimulation ? ` — ${MOCK_SIGNATURE_LEGEND}` : ''}`, simulated: active.isSimulation, legend: active.isSimulation ? MOCK_SIGNATURE_LEGEND : null, signers, completedAt: null, requestNumber: active.number }
      : fes ?? { status: 'SIN_FIRMA', label: 'Sin firma electrónica', simulated: false, legend: null, signers: [], completedAt: null, requestNumber: null };
    return { official, signature, internalSignatures: internal.map((x) => ({ firmante: x.firmante, identity: x.firmanteIdentity, modalidad: x.modalidad, firmadoEn: x.firmadoEn, documentoSha256: x.documentoSha256, evidenciaSha256: x.evidenciaSha256 })) };
  }

  private async describeForVerification(versionId: string, registeredSha: string): Promise<VerificationStatus> {
    const v = await this.prisma.positionVersion.findUnique({ where: { id: versionId } });
    if (!v) throw new NotFoundException('Versión no encontrada');
    const all = await this.versions(v.positionId);
    const p = await this.prisma.position.findUnique({ where: { id: v.positionId }, select: { code: true, title: true } });
    const { official, signature } = await this.signatureOf(v.id);
    const st = this.versionStatus(v, all, official?.status === 'ANULADO');
    const current = contentSha256(v.snapshot);
    return {
      documentTypeLabel: 'Ficha de Posición Organizacional', subjectLabel: `Posición ${p?.code ?? ''}`.trim(), title: p?.title ?? null, ...st,
      approval: { status: v.approvalStatus, label: APPROVAL_LABEL[v.approvalStatus] ?? v.approvalStatus, approvedAt: v.approvedAt?.toISOString() ?? null, approvedBy: v.approvedByIdentity ?? null },
      signature, contentIntact: current === registeredSha, currentContentSha256: current,
      internal: { positionId: v.positionId, versionId: v.id, title: p?.title, officialDocument: official, performedBy: v.performedBy, performedAt: v.performedAt },
    };
  }

  // ── Datos de la ficha (la emisión NO crea versiones) ───────────────────────────────────────
  async ficha(positionId: string, versionNumber: number | undefined, user: AuthenticatedUser) {
    const p = await this.position(positionId, user);
    const all = await this.versions(positionId);
    const v = versionNumber ? all.find((x) => x.version === versionNumber) : all[0];
    if (!v) throw new NotFoundException('La posición no tiene versiones registradas');
    const registeredIdentity = v.performedByIdentity ?? (v.performedBy ? { ...(await this.identity.describe({ email: v.performedBy }, v.performedAt)), historical: false } : null);
    const ver = await this.verification.ensure(this.prisma, {
      documentType: FICHA, legalEntityId: p.legalEntityId, subject: { type: 'POSICION', legalEntityId: p.legalEntityId, positionId: p.id, label: `${p.code ?? ''} ${p.title}`.trim() },
      sourceTable: 'PositionVersion', sourceId: v.id, sourceVersion: v.version, subjectCode: p.code, content: v.snapshot,
      registeredAt: v.performedAt, registeredBy: v.performedBy, registeredByIdentity: v.performedByIdentity ?? undefined,
    }, user.email);
    const le = await this.prisma.legalEntity.findUniqueOrThrow({ where: { id: p.legalEntityId }, select: { code: true, name: true, legalName: true, rut: true, address: true, city: true, timeZone: true, legalRepresentativeName: true } });
    const { official, signature, internalSignatures } = await this.signatureOf(v.id);
    const st = this.versionStatus(v, all, official?.status === 'ANULADO');
    const od = await this.origin.originOfVersion(v.id);
    const o = od?.origin;
    return {
      origin: o ? { numero: o.numero, tipo: o.tipoDocumento, tipoLabel: ORIGIN_TYPE_LABEL[o.tipoDocumento], numeroDocumento: o.numeroDocumento, fechaEmision: dayOfDate(o.fechaEmision), fechaAutorizacion: dayOfDate(o.fechaAutorizacion),
        autoridad: `${o.autoridadNombre} - ${o.autoridadCargo}`, fechaEfectiva: dayOfDate(o.fechaEfectiva), firmaOrigen: ORIGIN_SIGNATURE_LABEL[o.modalidadFirmaOrigen], verificacionFirma: VERIFICATION_LABEL[o.estadoVerificacionFirma],
        sha256: o.sha256, estado: o.estado, vinculo: od.link.tipo, complementarios: (o.complementarios as unknown[]).length } : null,
      pendingRegularization: !o && ['NO_SOMETIDA', 'BORRADOR'].includes(v.approvalStatus),
      internalSignatures, finalIssue: null as null | { intentId: string; signedAt: string },
      position: { id: p.id, code: p.code, title: p.title, legalEntityId: p.legalEntityId }, latestVersion: all[0].version, officialVersion: all.find((x) => x.approvalStatus === 'APROBADA')?.version ?? null,
      version: { id: v.id, number: v.version, changeType: v.changeType, effectiveDate: v.effectiveDate, performedAt: v.performedAt, performedBy: v.performedBy, registrant: registeredIdentity },
      approval: {
        status: v.approvalStatus, label: APPROVAL_LABEL[v.approvalStatus] ?? v.approvalStatus, approved: v.approvalStatus === 'APROBADA',
        submitted: v.submittedBy ? { by: v.submittedBy, at: v.submittedAt, identity: v.submittedByIdentity } : null,
        reviewed: v.reviewedBy ? { by: v.reviewedBy, at: v.reviewedAt, identity: v.reviewedByIdentity } : null,
        approvedBy: v.approvedBy ? { by: v.approvedBy, at: v.approvedAt, identity: v.approvedByIdentity } : null,
        rejected: v.rejectedBy ? { by: v.rejectedBy, at: v.rejectedAt, identity: v.rejectedByIdentity, reason: v.rejectionReason } : null,
      },
      ...st, signature, officialDocument: official,
      verification: { code: ver.code, path: `/verificar-documento/${ver.code}`, contentSha256: ver.contentSha256 },
      company: { code: le.code, legalName: le.legalName || le.name, rut: le.rut, address: le.address, city: le.city, timeZone: le.timeZone },
      // La ficha refleja los datos actuales de la posición: solo la versión más reciente puede emitirse con su contenido.
      renderable: v.version === all[0].version,
    };
  }

  /**
   * Registro de la ficha OFICIAL en Gestión Documental (solo versiones APROBADAS). Una versión tiene un único documento
   * oficial: volver a emitir no lo reemplaza ni invalida una firma previa.
   */
  async registerOfficial(positionId: string, versionNumber: number, file: { buffer: Buffer; originalname?: string; mimetype?: string } | undefined, user: AuthenticatedUser) {
    const f = await this.ficha(positionId, versionNumber, user);
    if (!f.approval.approved) throw new ConflictException('Solo una versión APROBADA se registra como documento oficial; las demás se emiten como borrador');
    if (f.officialDocument) return { existing: true, document: f.officialDocument, message: `La versión ya tiene su documento oficial ${f.officialDocument.number}: no se reemplaza` };
    if (!f.renderable) throw new ConflictException(`La versión ${versionNumber} ya no es la versión actual de la posición: su ficha oficial debió registrarse antes de la versión ${f.latestVersion}`);
    if (!file?.buffer?.length || file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw new BadRequestException('Adjunte el PDF de la ficha');
    if (!file.buffer.includes(Buffer.from(f.verification.code, 'latin1'))) throw new BadRequestException('El PDF no contiene el código de verificación de esta versión');
    const le = f.company;
    const { document, version } = await this.prisma.$transaction((tx) => this.gd.createWithVersion(tx, {
      subject: { type: 'POSICION', legalEntityId: f.position.legalEntityId, positionId: f.position.id, label: `${f.position.code ?? ''} ${f.position.title}`.trim() },
      legalEntityId: f.position.legalEntityId, categoryId: FICHA_CATEGORY_ID, title: `Ficha de Posición ${f.position.code ?? ''} v${versionNumber}`.trim(), description: `Ficha oficial de la versión ${versionNumber} (aprobada) · verificación ${f.verification.code}`,
      sourceType: FICHA, sourceId: f.version.id, isOfficial: true, status: 'VIGENTE', responsibleEmail: user.email,
    }, { buffer: file.buffer, mimeType: 'application/pdf', originalName: `ficha-posicion-${f.position.code ?? positionId}-v${versionNumber}.pdf`, origin: 'GENERADO', changeReason: `Ficha oficial ${le.code}` }, user.email));
    await this.verification.issue(f.verification.code, { fileSha256: version.sha256, sizeBytes: version.sizeBytes, channel: 'GESTION_DOCUMENTAL', approvalStatus: 'APROBADA', signatureStatus: f.signature.status, gdDocumentId: document.id, gdVersionId: version.id }, user);
    return { existing: false, document: { id: document.id, number: document.number, status: document.status }, versionSha256: version.sha256 };
  }
}
