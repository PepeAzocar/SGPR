import { randomBytes, createHash } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { DocumentManagementService } from '../document-management/document-management.service.js';
import { todayCivil } from '../common/time/time.js';
import { dayOfDate } from '../common/utils/date-only.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
const json = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as Prisma.InputJsonValue;
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const day = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`);

/**
 * DOC-02 — Regla rectora de GPR: la autoridad define y autoriza; el operador registra; el revisor verifica; el aprobador
 * certifica y firma. GPR materializa y resguarda decisiones de la organización, sin sustituir a quien las adopta.
 */
export const DECLARATIONS = {
  OPERADOR: 'Declaro que la información registrada en GPR corresponde fielmente al documento de origen autorizado, sin haber incorporado ni alterado definiciones organizacionales por iniciativa propia.',
  REVISOR: 'Declaro haber verificado la concordancia entre la información registrada en GPR y el documento de origen autorizado.',
  APROBADOR: 'Certifico que la información registrada en esta versión corresponde a las definiciones previamente autorizadas por la autoridad competente y que se ha cumplido el procedimiento de control establecido.',
} as const;
export type DeclarationRole = keyof typeof DECLARATIONS;
export const ORIGIN_TYPES = ['FDSPO', 'RESOLUCION', 'DECRETO', 'ACUERDO_DIRECTORIO', 'ACTA', 'OTRO'] as const;
export const ORIGIN_TYPE_LABEL: Record<string, string> = { FDSPO: 'Formulario de Definición y Solicitud de Posición Organizacional (FDSPO)', RESOLUCION: 'Resolución', DECRETO: 'Decreto', ACUERDO_DIRECTORIO: 'Acuerdo de directorio', ACTA: 'Acta', OTRO: 'Otro documento institucionalmente autorizado' };
export const MOVEMENTS = ['CREACION', 'MODIFICACION', 'SUPRESION', 'REGULARIZACION'] as const;
export type Movement = (typeof MOVEMENTS)[number];
export const MOVEMENT_TEXT: Record<string, string> = { CREACION: 'creación', MODIFICACION: 'modificación', SUPRESION: 'supresión', REGULARIZACION: 'regularización documental' };
export const ORIGIN_SIGNATURE_MODES = ['MANUSCRITA_DIGITALIZADA', 'ELECTRONICA_SIMPLE', 'ELECTRONICA_AVANZADA'] as const;
export const ORIGIN_SIGNATURE_LABEL: Record<string, string> = { MANUSCRITA_DIGITALIZADA: 'Firma manuscrita, documento digitalizado (no es firma electrónica)', ELECTRONICA_SIMPLE: 'Firma electrónica simple', ELECTRONICA_AVANZADA: 'Firma electrónica avanzada' };
export const VERIFICATION_LABEL: Record<string, string> = {
  NO_APLICA_MANUSCRITA: 'No aplica: copia digitalizada de un documento firmado a mano (no verificable electrónicamente)',
  FIRMA_EMBEBIDA_NO_VALIDADA: 'El archivo contiene una firma electrónica embebida, preservada sin alteración; GPR no dispone de un validador criptográfico de esa firma',
  SIN_FIRMA_EMBEBIDA: 'El archivo no contiene una firma electrónica embebida verificable',
  VERIFICADA: 'Firma verificada',
};
/** Movimiento que corresponde a cada tipo de versión que genera la base. */
export const movementOf = (changeType: string): Movement => (changeType === 'CREACION' ? 'CREACION' : changeType === 'DESACTIVACION' ? 'SUPRESION' : 'MODIFICACION');
const PDF_OR_IMAGE = (b: Buffer) => b.subarray(0, 5).toString('latin1') === '%PDF-' || (b[0] === 0x89 && b[1] === 0x50) || (b[0] === 0xff && b[1] === 0xd8);
/** Firma embebida en un PDF (diccionario /Sig con /ByteRange). Se detecta su presencia; no se valida criptográficamente. */
export const hasEmbeddedSignature = (b: Buffer) => b.subarray(0, 5).toString('latin1') === '%PDF-' && b.includes('/ByteRange') && (b.includes('/Type /Sig') || b.includes('/Type/Sig') || b.includes('/adbe.pkcs7') || b.includes('/ETSI.CAdES'));

export interface OriginMeta {
  legalEntityId?: string; positionId?: string; movimiento: string; tipoDocumento: string; numeroDocumento: string; fechaEmision: string; fechaAutorizacion: string;
  autoridadNombre: string; autoridadCargo: string; autoridadRun?: string; fechaEfectiva: string; modalidadFirmaOrigen: string; contenidoSuficiente: boolean | string;
  observaciones?: string; referenciaVersion?: number | string; complementariosDescripcion?: string[] | string;
}
export type UploadFile = { buffer: Buffer; originalname?: string; mimetype?: string; size?: number };

@Injectable()
export class PositionOriginService {
  constructor(private readonly prisma: PrismaService, private readonly identity: IdentityService, private readonly gd: DocumentManagementService) {}

  // ── Políticas documentales y de firma ────────────────────────────────────────────────────────────────────
  async policy(legalEntityId: string, movimiento: string, db: Db = this.prisma) {
    const rows = await db.documentPolicy.findMany({ where: { procedimiento: 'POSICION', movimiento, activo: true, OR: [{ legalEntityId }, { legalEntityId: null }] } });
    const p = rows.find((r) => r.legalEntityId === legalEntityId) ?? rows.find((r) => r.legalEntityId === null);
    if (!p) throw new ConflictException(`No hay política documental activa para ${movimiento}: configure la política antes de registrar`);
    return p;
  }
  async policies(legalEntityId: string | undefined, user: AuthenticatedUser) {
    if (legalEntityId) await this.gd.assertScope(user, legalEntityId);
    const rows = await this.prisma.documentPolicy.findMany({ where: { procedimiento: 'POSICION', OR: [{ legalEntityId: null }, ...(legalEntityId ? [{ legalEntityId }] : [])] }, orderBy: [{ movimiento: 'asc' }, { legalEntityId: 'asc' }] });
    return MOVEMENTS.map((m) => {
      const base = rows.find((r) => r.movimiento === m && !r.legalEntityId) ?? null, own = rows.find((r) => r.movimiento === m && r.legalEntityId) ?? null;
      return { movimiento: m, base, empresa: own, efectiva: own?.activo ? own : base };
    });
  }
  /** Una empresa solo puede endurecer la política base: nunca reducir tipos a cero, firmas ni modalidad exigidas. */
  async upsertPolicy(legalEntityId: string, movimiento: string, dto: { tiposAceptados: string[]; rolesCompetentes?: string[]; modalidadFirma?: string; firmasRequeridas?: number; validaciones?: Record<string, unknown>; activo?: boolean }, user: AuthenticatedUser) {
    if (!MOVEMENTS.includes(movimiento as Movement)) throw new BadRequestException('Movimiento no válido');
    await this.gd.assertScope(user, legalEntityId);
    const base = await this.prisma.documentPolicy.findFirst({ where: { procedimiento: 'POSICION', movimiento, legalEntityId: null } });
    const tipos = [...new Set(dto.tiposAceptados ?? [])];
    if (!tipos.length || tipos.some((t) => !ORIGIN_TYPES.includes(t as (typeof ORIGIN_TYPES)[number]))) throw new BadRequestException('Indique al menos un tipo de documento habilitante válido');
    const modalidad = dto.modalidadFirma ?? base?.modalidadFirma ?? 'FES_TOTP';
    if (!['FES_TOTP', 'FEA'].includes(modalidad)) throw new BadRequestException('Modalidad de firma no válida');
    if (base?.modalidadFirma === 'FEA' && modalidad !== 'FEA') throw new BadRequestException('La política base exige firma electrónica avanzada: no puede reducirse');
    const firmas = dto.firmasRequeridas ?? base?.firmasRequeridas ?? 1;
    if (firmas < (base?.firmasRequeridas ?? 1) || firmas > 5) throw new BadRequestException(`El número de firmas no puede ser inferior al de la política base (${base?.firmasRequeridas ?? 1}) ni superior a 5`);
    const id = `dpol_${legalEntityId}_${movimiento.toLowerCase()}`;
    const data = { tiposAceptados: tipos, rolesCompetentes: (dto.rolesCompetentes ?? []).map((r) => r.trim()).filter(Boolean).slice(0, 30), modalidadFirma: modalidad, firmasRequeridas: firmas, validaciones: json(dto.validaciones ?? {}), activo: dto.activo ?? true };
    const found = await this.prisma.documentPolicy.findUnique({ where: { id } });
    return found
      ? this.prisma.documentPolicy.update({ where: { id }, data: { ...data, modificadoPor: user.email, modificadoEn: new Date() } })
      : this.prisma.documentPolicy.create({ data: { id, legalEntityId, procedimiento: 'POSICION', movimiento, ...data, creadoPor: user.email } });
  }

  // ── Documento de origen y autorización ───────────────────────────────────────────────────────────────────
  async upload(meta: OriginMeta, principal: UploadFile | undefined, complementary: UploadFile[], user: AuthenticatedUser) {
    const mov = String(meta.movimiento ?? '') as Movement;
    if (!MOVEMENTS.includes(mov)) throw new BadRequestException('Tipo de movimiento no válido');
    let legalEntityId = meta.legalEntityId ?? null, label = '';
    if (meta.positionId) {
      const p = await this.prisma.position.findUnique({ where: { id: meta.positionId }, select: { legalEntityId: true, code: true, title: true } });
      if (!p?.legalEntityId) throw new NotFoundException('Posición no encontrada o sin empresa');
      if (legalEntityId && legalEntityId !== p.legalEntityId) throw new BadRequestException('La posición pertenece a otra empresa');
      legalEntityId = p.legalEntityId; label = `${p.code ?? ''} ${p.title}`.trim();
    } else if (mov !== 'CREACION') throw new BadRequestException('Para modificar, suprimir o regularizar indique la posición');
    if (!legalEntityId) throw new BadRequestException('Indique la empresa');
    await this.gd.assertScope(user, legalEntityId);
    const policy = await this.policy(legalEntityId, mov);
    const tipo = String(meta.tipoDocumento ?? '');
    if (!policy.tiposAceptados.includes(tipo)) throw new BadRequestException(`El tipo de documento «${ORIGIN_TYPE_LABEL[tipo] ?? tipo}» no está aceptado por la política de ${MOVEMENT_TEXT[mov]} de la empresa`);
    const req = (k: keyof OriginMeta, label: string, max = 200) => { const v = String(meta[k] ?? '').trim(); if (!v) throw new BadRequestException(`${label} es obligatorio`); if (v.length > max) throw new BadRequestException(`${label} excede ${max} caracteres`); return v; };
    const numeroDocumento = req('numeroDocumento', 'El número del documento habilitante', 80), autoridadNombre = req('autoridadNombre', 'El nombre de la autoridad competente'), autoridadCargo = req('autoridadCargo', 'El cargo de la autoridad competente');
    if (policy.rolesCompetentes.length && !policy.rolesCompetentes.some((r) => r.toLowerCase() === autoridadCargo.toLowerCase())) throw new BadRequestException(`El cargo «${autoridadCargo}» no figura entre las autoridades competentes de la política: ${policy.rolesCompetentes.join(', ')}`);
    const dates = { fechaEmision: req('fechaEmision', 'La fecha de emisión', 10), fechaAutorizacion: req('fechaAutorizacion', 'La fecha de autorización', 10), fechaEfectiva: req('fechaEfectiva', 'La fecha efectiva autorizada', 10) };
    for (const [k, v] of Object.entries(dates)) if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(day(v).getTime())) throw new BadRequestException(`${k}: fecha no válida (AAAA-MM-DD)`);
    if (dates.fechaAutorizacion < dates.fechaEmision) throw new BadRequestException('La autorización no puede ser anterior a la emisión del documento');
    if (dates.fechaAutorizacion > todayCivil()) throw new BadRequestException('La fecha de autorización no puede ser futura: el documento debe estar autorizado antes de su registro');
    const modo = String(meta.modalidadFirmaOrigen ?? '');
    if (!ORIGIN_SIGNATURE_MODES.includes(modo as (typeof ORIGIN_SIGNATURE_MODES)[number])) throw new BadRequestException('Indique la modalidad de firma del documento de origen');
    const suficiente = meta.contenidoSuficiente === true || meta.contenidoSuficiente === 'true';
    if (!principal?.buffer?.length || !PDF_OR_IMAGE(principal.buffer)) throw new BadRequestException('Adjunte el documento principal firmado (PDF o imagen digitalizada)');
    const descs = Array.isArray(meta.complementariosDescripcion) ? meta.complementariosDescripcion : meta.complementariosDescripcion ? [meta.complementariosDescripcion] : [];
    if (!suficiente && !complementary.length) throw new BadRequestException('El documento no contiene todos los antecedentes requeridos: adjunte la documentación complementaria debidamente autorizada');
    for (const c of complementary) if (!c.buffer?.length || !PDF_OR_IMAGE(c.buffer)) throw new BadRequestException('Los documentos complementarios deben ser PDF o imágenes digitalizadas');
    const embedded = hasEmbeddedSignature(principal.buffer);
    if (modo === 'ELECTRONICA_AVANZADA' && !embedded) throw new BadRequestException('Declaró firma electrónica avanzada, pero el archivo no contiene una firma electrónica embebida: adjunte el archivo original firmado (no una copia impresa o escaneada)');
    const estadoVerificacionFirma = modo === 'MANUSCRITA_DIGITALIZADA' ? 'NO_APLICA_MANUSCRITA' : embedded ? 'FIRMA_EMBEBIDA_NO_VALIDADA' : 'SIN_FIRMA_EMBEBIDA';
    const fileSha = sha256(principal.buffer);
    // Prevención de sustitución documental: el mismo número de documento no puede registrarse con otro contenido.
    const dup = await this.prisma.originDocument.findFirst({ where: { legalEntityId, OR: [{ sha256: fileSha }, { tipoDocumento: tipo, numeroDocumento: { equals: numeroDocumento, mode: 'insensitive' } }] } });
    if (dup && dup.sha256 === fileSha && dup.positionId === (meta.positionId ?? dup.positionId)) throw new ConflictException(`El documento ya está registrado como ${dup.numero}: vincúlelo en lugar de volver a cargarlo`);
    if (dup && dup.sha256 !== fileSha && dup.tipoDocumento === tipo) throw new ConflictException(`Ya existe el documento ${ORIGIN_TYPE_LABEL[tipo]} N° ${numeroDocumento} (${dup.numero}) con otro contenido: un documento autorizado no se sustituye`);
    const id = `dor_${randomBytes(12).toString('hex')}`, numero = `DO-${new Date().getUTCFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
    const who = json(await this.identity.describe({ userId: user.userId, email: user.email }));
    const subject = meta.positionId ? { type: 'POSICION' as const, legalEntityId, positionId: meta.positionId, label } : { type: 'EMPRESA' as const, legalEntityId, label: 'Documentos de origen de posiciones' };
    return this.prisma.$transaction(async (tx) => {
      const main = await this.gd.createWithVersion(tx, {
        subject, legalEntityId, categoryId: 'gdcat_origen_posicion', title: `${ORIGIN_TYPE_LABEL[tipo]} N° ${numeroDocumento}`.slice(0, 200), description: `Documento de origen ${numero} · ${mov.toLowerCase()} · autoridad: ${autoridadNombre} (${autoridadCargo})`,
        sourceType: 'ORIGEN_POSICION', sourceId: id, isOfficial: true, status: 'VIGENTE', responsibleEmail: user.email,
      }, { buffer: principal.buffer, mimeType: principal.mimetype || 'application/pdf', originalName: principal.originalname || 'documento-origen.pdf', origin: 'CARGA', changeReason: `Documento de origen ${numero}` }, user.email);
      const comps: Array<{ gdDocumentId: string; gdVersionId: string; number: string; sha256: string; descripcion: string; originalName: string }> = [];
      for (const [i, c] of complementary.entries()) {
        const r = await this.gd.createWithVersion(tx, {
          subject, legalEntityId, categoryId: 'gdcat_origen_posicion', title: `Complementario ${i + 1} de ${numero}`, description: descs[i] ?? null,
          sourceType: 'ORIGEN_POSICION', sourceId: `${id}:C${i + 1}`, isOfficial: true, status: 'VIGENTE', responsibleEmail: user.email,
        }, { buffer: c.buffer, mimeType: c.mimetype || 'application/pdf', originalName: c.originalname || `complementario-${i + 1}.pdf`, origin: 'CARGA', changeReason: `Complementario de ${numero}` }, user.email);
        comps.push({ gdDocumentId: r.document.id, gdVersionId: r.version.id, number: r.document.number, sha256: r.version.sha256, descripcion: (descs[i] ?? '').slice(0, 300), originalName: c.originalname ?? '' });
      }
      return tx.originDocument.create({ data: {
        id, numero, legalEntityId, positionId: meta.positionId ?? null, movimiento: mov, tipoDocumento: tipo, numeroDocumento, fechaEmision: day(dates.fechaEmision), fechaAutorizacion: day(dates.fechaAutorizacion),
        autoridadNombre, autoridadCargo, autoridadRun: meta.autoridadRun?.trim().slice(0, 12) || null, fechaEfectiva: day(dates.fechaEfectiva), modalidadFirmaOrigen: modo, firmaEmbebida: embedded, estadoVerificacionFirma,
        contenidoSuficiente: suficiente, gdDocumentId: main.document.id, gdVersionId: main.version.id, sha256: main.version.sha256, complementarios: json(comps), observaciones: meta.observaciones?.trim().slice(0, 2000) || null,
        referenciaVersion: meta.referenciaVersion ? Number(meta.referenciaVersion) : null, registradoPor: user.email, registradoPorIdentity: who,
      } });
    });
  }

  private async withLinks(rows: Array<Prisma.OriginDocumentGetPayload<object>>) {
    const links = rows.length ? await this.prisma.originDocumentLink.findMany({ where: { origenId: { in: rows.map((r) => r.id) } } }) : [];
    const versions = links.length ? await this.prisma.positionVersion.findMany({ where: { id: { in: links.map((l) => l.versionId) } }, select: { id: true, version: true, approvalStatus: true } }) : [];
    return rows.map((r) => ({ ...r, typeLabel: ORIGIN_TYPE_LABEL[r.tipoDocumento], signatureLabel: ORIGIN_SIGNATURE_LABEL[r.modalidadFirmaOrigen], verificationLabel: VERIFICATION_LABEL[r.estadoVerificacionFirma],
      links: links.filter((l) => l.origenId === r.id).map((l) => ({ ...l, version: versions.find((v) => v.id === l.versionId)?.version ?? null, approvalStatus: versions.find((v) => v.id === l.versionId)?.approvalStatus ?? null })) }));
  }
  async list(q: { positionId?: string; legalEntityId?: string; available?: string }, user: AuthenticatedUser) {
    const scope = await this.gd.scope(user);
    if (q.legalEntityId) await this.gd.assertScope(user, q.legalEntityId);
    const rows = await this.prisma.originDocument.findMany({ where: { AND: [scope ? { legalEntityId: { in: scope } } : {}, q.legalEntityId ? { legalEntityId: q.legalEntityId } : {},
      q.positionId ? (q.available === 'true' ? { OR: [{ positionId: q.positionId }, { positionId: null }] } : { positionId: q.positionId }) : {}] }, orderBy: { registradoEn: 'desc' }, take: 200 });
    const out = await this.withLinks(rows);
    return q.available === 'true' ? out.filter((o) => o.estado === 'REGISTRADO') : out;
  }
  async get(id: string, user: AuthenticatedUser | null) {
    const o = await this.prisma.originDocument.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Documento de origen no encontrado');
    await this.gd.assertScope(user, o.legalEntityId);
    return (await this.withLinks([o]))[0];
  }

  /** Último evento de rechazo de cada versión (tipo de error). */
  private async rejectionKinds(versionIds: string[], db: Db) {
    const ev = versionIds.length ? await db.positionVersionEvent.findMany({ where: { versionId: { in: versionIds }, action: 'RECHAZAR' }, orderBy: { occurredAt: 'desc' } }) : [];
    return new Map(versionIds.map((id) => [id, ev.find((e) => e.versionId === id)?.tipoRechazo ?? null]));
  }

  /**
   * Comprueba que el documento de origen respalde el registro: misma empresa y posición, movimiento, fecha efectiva y
   * vigencia del documento. Un documento ya usado solo vuelve a sustentar una versión si todas las anteriores fueron
   * rechazadas por ERROR DE REGISTRO o quedaron en borrador sin enviarse (corrección del registro). Un error de
   * definición organizacional exige un nuevo documento autorizado.
   */
  async assertUsable(originId: string | undefined, ctx: { legalEntityId: string; positionId: string | null; movimiento: Movement; effectiveDate?: string | null }, user: AuthenticatedUser, db: Db = this.prisma) {
    if (!originId) throw new BadRequestException('Documento de origen y autorización obligatorio: incorpore y vincule el documento autorizado antes de registrar la posición');
    const o = await db.originDocument.findUnique({ where: { id: originId } });
    if (!o) throw new BadRequestException('El documento de origen indicado no existe');
    await this.gd.assertScope(user, o.legalEntityId);
    if (o.legalEntityId !== ctx.legalEntityId) throw new BadRequestException('El documento de origen pertenece a otra empresa');
    if (o.estado !== 'REGISTRADO') throw new ConflictException(`El documento de origen ${o.numero} no está vigente (${o.estado === 'OBSERVADO_DEFINICION' ? 'observado por error de definición organizacional: requiere un nuevo documento autorizado' : o.estado})`);
    if (o.positionId && o.positionId !== ctx.positionId) throw new BadRequestException(`El documento de origen ${o.numero} corresponde a otra posición`);
    if (!o.positionId && ctx.movimiento !== 'CREACION') throw new BadRequestException(`El documento de origen ${o.numero} se registró para la creación de una posición`);
    if (o.movimiento !== ctx.movimiento) throw new BadRequestException(`El documento de origen ${o.numero} autoriza una ${MOVEMENT_TEXT[o.movimiento]}, no una ${MOVEMENT_TEXT[ctx.movimiento]}`);
    const policy = await this.policy(o.legalEntityId, ctx.movimiento, db);
    const eff = dayOfDate(o.fechaEfectiva);
    if (policy.fechaEfectivaDebeCoincidir && ctx.effectiveDate && ctx.effectiveDate.slice(0, 10) !== eff && ctx.movimiento !== 'REGULARIZACION') throw new BadRequestException(`La fecha efectiva (${ctx.effectiveDate.slice(0, 10)}) no coincide con la autorizada en el documento de origen (${eff})`);
    const links = await db.originDocumentLink.findMany({ where: { origenId: o.id } });
    let tipo: 'REGISTRO' | 'CORRECCION' | 'REGULARIZACION' = ctx.movimiento === 'REGULARIZACION' ? 'REGULARIZACION' : 'REGISTRO';
    if (links.length) {
      const vs = await db.positionVersion.findMany({ where: { id: { in: links.map((l) => l.versionId) } }, select: { id: true, version: true, approvalStatus: true } });
      const kinds = await this.rejectionKinds(vs.filter((v) => v.approvalStatus === 'RECHAZADA').map((v) => v.id), db);
      const blocking = vs.find((v) => !(v.approvalStatus === 'BORRADOR' || (v.approvalStatus === 'RECHAZADA' && kinds.get(v.id) === 'ERROR_REGISTRO')));
      if (blocking) throw new ConflictException(`El documento de origen ${o.numero} ya respalda la versión ${blocking.version} («${blocking.approvalStatus}»): una nueva definición requiere un nuevo documento autorizado`);
      tipo = 'CORRECCION';
    }
    return { origin: o, tipo, policy };
  }

  /** Vincula el documento a la versión que acaba de registrar el usuario (la base la crea al confirmar la transacción). */
  async linkLatest(positionId: string, originId: string, tipo: 'REGISTRO' | 'CORRECCION' | 'REGULARIZACION', user: AuthenticatedUser) {
    const v = await this.prisma.positionVersion.findFirst({ where: { positionId }, orderBy: { version: 'desc' } });
    if (!v || v.approvalStatus !== 'BORRADOR' || (await this.prisma.originDocumentLink.count({ where: { versionId: v.id } }))) return null;
    return this.link(v.id, positionId, originId, tipo, user);
  }
  async link(versionId: string, positionId: string, originId: string, tipo: string, user: AuthenticatedUser) {
    const who = json(await this.identity.describe({ userId: user.userId, email: user.email }));
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`select id from doc_origen where id = ${originId} for update`;
      const o = await tx.originDocument.findUniqueOrThrow({ where: { id: originId } });
      if (!o.positionId) await tx.originDocument.update({ where: { id: originId }, data: { positionId } });
      return tx.originDocumentLink.create({ data: { id: `dol_${randomBytes(12).toString('hex')}`, origenId: originId, versionId, positionId, tipo, vinculadoPor: user.email, vinculadoPorIdentity: who } });
    });
  }

  /** Vinculación posterior (reintento o regularización documental de versiones existentes sin respaldo). */
  async linkVersion(positionId: string, versionNumber: number, originId: string, user: AuthenticatedUser) {
    const p = await this.prisma.position.findUnique({ where: { id: positionId }, select: { legalEntityId: true } });
    if (!p?.legalEntityId) throw new NotFoundException('Posición no encontrada');
    await this.gd.assertScope(user, p.legalEntityId);
    const all = await this.prisma.positionVersion.findMany({ where: { positionId }, orderBy: { version: 'desc' } });
    const v = all.find((x) => x.version === versionNumber);
    if (!v) throw new NotFoundException(`La posición no tiene la versión ${versionNumber}`);
    if (all[0].id !== v.id) throw new ConflictException('Solo la versión más reciente puede vincularse y tramitarse');
    if (!['BORRADOR', 'NO_SOMETIDA'].includes(v.approvalStatus)) throw new ConflictException(`La versión ${versionNumber} está «${v.approvalStatus}»: su respaldo documental ya no puede cambiar`);
    if (await this.prisma.originDocumentLink.count({ where: { versionId: v.id } })) throw new ConflictException('La versión ya tiene su documento de origen vinculado: no se sustituye');
    const legacy = v.approvalStatus === 'NO_SOMETIDA';
    const movimiento = legacy ? 'REGULARIZACION' : movementOf(v.changeType);
    const { tipo } = await this.assertUsable(originId, { legalEntityId: p.legalEntityId, positionId, movimiento, effectiveDate: dayOfDate(v.effectiveDate) }, user);
    return this.link(v.id, positionId, originId, legacy ? 'REGULARIZACION' : tipo, user);
  }

  async originOfVersion(versionId: string, db: Db = this.prisma) {
    const l = await db.originDocumentLink.findUnique({ where: { versionId } });
    if (!l) return null;
    const o = await db.originDocument.findUniqueOrThrow({ where: { id: l.origenId } });
    return { link: l, origin: o };
  }
  /** Integridad del archivo de origen (prevención de sustitución): su huella debe coincidir con la registrada. */
  async assertOriginIntact(o: { gdDocumentId: string; gdVersionId: string; sha256: string; numero: string }, user: AuthenticatedUser) {
    const v = await this.prisma.employeeDocumentVersion.findUnique({ where: { id: o.gdVersionId }, select: { sha256: true, documentId: true } });
    if (!v || v.documentId !== o.gdDocumentId || v.sha256 !== o.sha256) throw new ConflictException(`Integridad comprometida: el documento de origen ${o.numero} no coincide con su huella registrada`);
    const r = await this.gd.integrity(o.gdDocumentId, user);
    if (!r.ok) throw new ConflictException(`Integridad comprometida: el archivo del documento de origen ${o.numero} no coincide con su huella SHA-256`);
  }

  async declare(tx: Tx, versionId: string, rol: DeclarationRole, contentSha256: string, origenId: string | null, user: AuthenticatedUser, identity: Prisma.InputJsonValue) {
    return tx.responsibilityDeclaration.create({ data: { id: `ddc_${randomBytes(12).toString('hex')}`, versionId, rol, texto: DECLARATIONS[rol], contenidoSha256: contentSha256, origenId, usuario: user.email, usuarioIdentity: identity } });
  }

  // ── Supresión ─────────────────────────────────────────────────────────────────────────────────────────────
  /** Vínculos que impiden suprimir una posición a una fecha: contratos vigentes y posiciones subordinadas activas. */
  async suppressionCheck(positionId: string, onDate: string, user: AuthenticatedUser | null, db: Db = this.prisma) {
    const p = await db.position.findUnique({ where: { id: positionId }, select: { id: true, code: true, title: true, legalEntityId: true, status: true } });
    if (!p) throw new NotFoundException('Posición no encontrada');
    if (p.legalEntityId && user) await this.gd.assertScope(user, p.legalEntityId);
    const d = day(onDate);
    const contracts = await db.contract.findMany({ where: { positionId, OR: [{ endDate: null }, { endDate: { gte: d } }] }, select: { id: true, startDate: true, endDate: true, employee: { select: { firstName: true, lastName: true } } }, take: 50 });
    const children = await db.position.findMany({ where: { parentPositionId: positionId, status: 'ACTIVE', OR: [{ effectiveTo: null }, { effectiveTo: { gte: d } }] }, select: { id: true, code: true, title: true } });
    const blockers = [
      ...contracts.map((c) => `Contrato vigente de ${[c.employee?.firstName, c.employee?.lastName].filter(Boolean).join(' ') || 'un colaborador'} (desde ${dayOfDate(c.startDate)}${c.endDate ? ` hasta ${dayOfDate(c.endDate)}` : ', indefinido'})`),
      ...children.map((c) => `Posición subordinada activa ${c.code ?? ''} ${c.title}`.trim()),
    ];
    return { position: { id: p.id, code: p.code, title: p.title, status: p.status }, onDate, contracts: contracts.length, subordinatePositions: children, blockers, canSuppress: blockers.length === 0 };
  }

  // ── Regularización documental de posiciones existentes ───────────────────────────────────────────────────────
  async regularizationPending(legalEntityId: string | undefined, user: AuthenticatedUser) {
    const scope = await this.gd.scope(user);
    if (legalEntityId) await this.gd.assertScope(user, legalEntityId);
    const ps = await this.prisma.position.findMany({ where: { AND: [scope ? { legalEntityId: { in: scope } } : {}, legalEntityId ? { legalEntityId } : {}] }, select: { id: true, code: true, title: true, status: true, legalEntityId: true, versions: { orderBy: { version: 'desc' }, take: 1, select: { id: true, version: true, approvalStatus: true } } } });
    const latest = ps.map((p) => ({ p, v: p.versions[0] })).filter((x) => x.v);
    const linked = new Set((await this.prisma.originDocumentLink.findMany({ where: { versionId: { in: latest.map((x) => x.v.id) } }, select: { versionId: true } })).map((l) => l.versionId));
    const approvedAny = new Set((await this.prisma.positionVersion.findMany({ where: { positionId: { in: ps.map((p) => p.id) }, approvalStatus: 'APROBADA' }, select: { positionId: true } })).map((x) => x.positionId));
    return latest.filter((x) => !linked.has(x.v.id) && ['NO_SOMETIDA', 'BORRADOR'].includes(x.v.approvalStatus) && !approvedAny.has(x.p.id))
      .map((x) => ({ id: x.p.id, code: x.p.code, title: x.p.title, status: x.p.status, version: x.v.version, approvalStatus: x.v.approvalStatus, reason: x.v.approvalStatus === 'NO_SOMETIDA' ? 'Versión histórica sin documento de origen (anterior a DOC-02)' : 'Versión en borrador sin documento de origen vinculado' }));
  }

  /** Para el formulario FDSPO: el usuario debe tener acceso a la empresa (no crea ni modifica registros). */
  async assertCanManage(user: AuthenticatedUser) {
    if (user.role !== 'ADMIN' && !(user.permissions ?? []).includes('people.manage')) throw new ForbiddenException('Requiere el permiso people.manage');
  }
}
