import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DataClassReader, type DataReading } from '../payroll-data/data-class-reader.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { lreClassificationIssues } from '../payroll-concepts/concept-lre.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { readStoredFile, saveFile, validateFile } from '../medical-leaves/private-storage.js';
import {
  DEFAULT_MAPPING, GROUP_ORDER, buildLreFile, incidentEffect, locationIssues, norm, parseLreFile, totalsConsistency, type ConceptIncident, type IncidentType, causeCode, computeTotals, dmy, encodeAnsi, lastDay, lreFileName, lreRut, mappingFor, mappingIssues,
  tableCodeByName, toLreAmount, validateRow, workdayCode, type Issue, type LreCatalog, type LreField, type MappingEntry, type Values,
} from './lre-rules.js';

type U = AuthenticatedUser;
export type RegimeDecision = 'INCLUIR' | 'EXCLUIR' | 'POR_DEFINIR';
export const ENGINE_REGIMES = ['CODIGO_TRABAJO', 'ESTATUTO_DOCENTE', 'ASISTENTES_EDUCACION', 'APS_19378'] as const;
/** Sin decisión registrada, solo el Código del Trabajo queda incluido (art. 62 CT); el resto no se presume. */
export const DEFAULT_REGIMES: Record<string, RegimeDecision> = { CODIGO_TRABAJO: 'INCLUIR', ESTATUTO_DOCENTE: 'POR_DEFINIR', ASISTENTES_EDUCACION: 'POR_DEFINIR', APS_19378: 'POR_DEFINIR' };

export interface BookFilters {
  legalEntityId: string; year: number; month: number; toYear?: number; toMonth?: number;
  laborRegimeId?: string; departmentId?: string; establishmentId?: string; costCenterId?: string; employeeId?: string;
  /** DEFINITIVA (oficial): solo resultados FINAL. CALCULADA: incluye calculados no cerrados (consulta interna). */
  dataStatus?: 'DEFINITIVA' | 'CALCULADA';
  mode?: 'DETALLE' | 'RESUMEN'; page?: number; pageSize?: number;
}
export interface BookRow {
  key: string; employeeId: string; name: string; rut: string | null; period: string; area: string; establishment: string; costCenter: string; regime: string; engineRegime: string | null;
  values: Values; gpr: { earnings: number; deductions: number; employerCost: number; net: number; paid: number }; resultIds: string[]; unmapped: Record<string, number>; decision?: RegimeDecision;
  identification: Record<number, string | number | null>; issues: Issue[];
}
export interface Group { key: string; label: string; count: number; values: Values }

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const num = (d: Prisma.Decimal | number | string | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const val = (v: Record<string, DataReading>, code: string) => v[code]?.value.value ?? null;
const refId = (v: Record<string, DataReading>, code: string) => (v[code]?.value.kind === 'ref' ? (v[code].value.value as string) : null);
const addInto = (target: Values, src: Values) => { for (const [k, v] of Object.entries(src)) target[Number(k)] = (target[Number(k)] ?? 0) + v; };

@Injectable()
export class PayrollBooksService {
  constructor(private readonly prisma: PrismaService, private readonly reader: DataClassReader, private readonly scope: EmployerScopeService, private readonly identity: IdentityService) {}

  // ── Catálogo, mapeo y ficha del empleador ────────────────────────────────
  async catalog(): Promise<{ id: string; label: string; sha256: string; content: LreCatalog }> {
    const c = await this.prisma.lreCatalog.findFirst({ where: { status: 'VIGENTE' }, orderBy: { loadedAt: 'desc' } });
    if (!c) throw new ConflictException('No hay un catálogo LRE vigente cargado');
    return { id: c.id, label: c.label, sha256: c.sha256, content: c.content as unknown as LreCatalog };
  }

  /** Mapeo vigente (aprobado) o, si no hay, la propuesta en borrador (se crea la versión 1 desde la propuesta documentada). */
  async mapping(): Promise<{ id: string; version: number; status: string; entries: MappingEntry[] }> {
    const ok = await this.prisma.lreMapping.findFirst({ where: { status: 'VIGENTE' }, orderBy: { version: 'desc' } });
    if (ok) return { id: ok.id, version: ok.version, status: ok.status, entries: ok.entries as unknown as MappingEntry[] };
    let draft = await this.prisma.lreMapping.findFirst({ where: { status: 'BORRADOR' }, orderBy: { version: 'desc' } });
    if (!draft) {
      const cat = await this.catalog();
      draft = await this.prisma.lreMapping.create({ data: { catalogId: cat.id, version: 1, entries: DEFAULT_MAPPING as unknown as Prisma.InputJsonValue, sha256: sha(JSON.stringify(DEFAULT_MAPPING)), notes: 'Propuesta inicial documentada (LRE-01): requiere aprobación', createdBy: 'sistema', createdByUserId: 'sistema' } }).catch(async () => (await this.prisma.lreMapping.findFirst({ where: { status: 'BORRADOR' }, orderBy: { version: 'desc' } }))!);
    }
    return { id: draft.id, version: draft.version, status: draft.status, entries: draft.entries as unknown as MappingEntry[] };
  }

  async mappings() {
    await this.mapping();
    return this.prisma.lreMapping.findMany({ orderBy: { version: 'desc' }, select: {
      id: true, version: true, status: true, entries: true, sha256: true, notes: true, createdBy: true, createdAt: true, approvedBy: true, approvedAt: true, preparedBy: true, preparedAt: true,
      events: { orderBy: { createdAt: 'asc' }, select: { event: true, notes: true, userEmail: true, createdAt: true, sha256: true } },
    } });
  }

  // ── Circuito del mapeo: preparar (config) → revisar (review, opcional) → aprobar (approve, otra persona por RUN) ──
  private async event(tx: Prisma.TransactionClient, mappingId: string, event: string, sha256: string, u: U, notes?: string | null) {
    await tx.lreMappingEvent.create({ data: { mappingId, event, notes: notes ?? null, sha256, userEmail: u.email, userId: u.userId, userRut: await this.identity.rutOf(u.userId) } });
  }

  /** CT-02: cada código asignado a un concepto configurable debe ser coherente con su clasificación (imponible, tributable, tipo). */
  private async classificationIssues(entries: MappingEntry[]) {
    const codes = entries.filter((e) => e.treatment === 'CODIGO' && !e.concept.includes('*')).map((e) => e.concept);
    const concepts = codes.length ? await this.prisma.payrollConcept.findMany({ where: { code: { in: codes }, isSystem: false }, select: { code: true, type: true, pensionTaxable: true, incomeTaxable: true, isEmployerContribution: true } }) : [];
    const byCode = new Map(concepts.map((c) => [c.code, c]));
    return entries.flatMap((e) => (e.treatment === 'CODIGO' && byCode.has(e.concept) ? lreClassificationIssues(byCode.get(e.concept)!, e.lreCode) : []));
  }

  /**
   * CT-02: integración con el maestro de conceptos. Agrega al borrador los conceptos activos que aún no tienen línea en el
   * mapeo, con el código que propone cada concepto (o PENDIENTE si no propone). Queda en borrador: lo presenta y aprueba
   * el circuito del mapeo; nada se aprueba por este medio.
   */
  async proposeFromConcepts(u: U) {
    // Parte del borrador abierto, si existe (si no, del mapeo vigente): así proponer dos veces no duplica líneas.
    const open = await this.prisma.lreMapping.findFirst({ where: { status: 'BORRADOR' }, orderBy: { version: 'desc' } });
    const cur = open ? { version: open.version, status: open.status, entries: open.entries as unknown as MappingEntry[] } : await this.mapping();
    const known = new Set(cur.entries.map((e) => e.concept));
    const concepts = await this.prisma.payrollConcept.findMany({ where: { isActive: true, isLibraryModel: false }, select: { code: true, name: true, calcFormat: true, lreProposedCode: true }, orderBy: { code: 'asc' } });
    const added = concepts.filter((c) => !known.has(c.code) && !(c.code.startsWith('SIN_') && known.has('SIN_*'))).map((c): MappingEntry => (c.lreProposedCode
      ? { concept: c.code, treatment: 'CODIGO', lreCode: c.lreProposedCode, basis: `Propuesto por el concepto${c.calcFormat ? ` (formato ${c.calcFormat})` : ''} «${c.name}»: verificar antes de presentar` }
      : { concept: c.code, treatment: 'PENDIENTE', basis: `Concepto «${c.name}» sin código LRE propuesto: definir su clasificación` }));
    if (!added.length) return { added: [], version: cur.version, status: cur.status };
    const m = await this.saveMappingDraft([...cur.entries, ...added], `Agregados desde el maestro de conceptos: ${added.map((a) => a.concept).join(', ')}`.slice(0, 1000), u);
    return { added, version: m.version, status: m.status };
  }

  async saveMappingDraft(entries: MappingEntry[], notes: string | undefined, u: U) {
    const cat = await this.catalog();
    const issues = [...mappingIssues(entries, cat.content), ...(await this.classificationIssues(entries))];
    if (issues.length) throw new BadRequestException(issues.join('; '));
    const draft = await this.prisma.lreMapping.findFirst({ where: { status: 'BORRADOR' }, orderBy: { version: 'desc' } });
    const hash = sha(JSON.stringify(entries));
    // Editar un borrador presentado lo devuelve a preparación: la aprobación siempre recae sobre lo presentado.
    const data = { entries: entries as unknown as Prisma.InputJsonValue, sha256: hash, notes: notes ?? null, createdBy: u.email, createdByUserId: u.userId, preparedBy: null, preparedByUserId: null, preparedByRut: null, preparedAt: null };
    return this.prisma.$transaction(async (tx) => {
      if (draft) { const m = await tx.lreMapping.update({ where: { id: draft.id }, data }); await this.event(tx, m.id, 'EDITADO', hash, u, notes); return m; }
      const last = await tx.lreMapping.findFirst({ orderBy: { version: 'desc' }, select: { version: true } });
      const m = await tx.lreMapping.create({ data: { ...data, catalogId: cat.id, version: (last?.version ?? 0) + 1 } });
      await this.event(tx, m.id, 'CREADO', hash, u, notes); return m;
    });
  }

  /** Presentación a aprobación: quien la presenta queda identificado (cuenta y RUN) y no podrá aprobarla. */
  async presentMapping(id: string, notes: string | undefined, u: U) {
    const m = await this.prisma.lreMapping.findUnique({ where: { id } });
    if (!m || m.status !== 'BORRADOR') throw new ConflictException('Solo se presenta un borrador');
    if (m.preparedAt) throw new ConflictException('El mapeo ya fue presentado a aprobación');
    const issues = mappingIssues(m.entries as unknown as MappingEntry[], (await this.catalog()).content);
    if (issues.length) throw new BadRequestException(issues.join('; '));
    const rut = await this.identity.rutOf(u.userId);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.lreMapping.update({ where: { id }, data: { preparedBy: u.email, preparedByUserId: u.userId, preparedByRut: rut, preparedAt: new Date() } });
      await this.event(tx, id, 'PRESENTADO', m.sha256, u, notes); return r;
    });
  }

  /** Revisión: observar (queda presentado) o devolver (vuelve a preparación). Nunca aprueba. */
  async reviewMapping(id: string, d: { action: 'OBSERVAR' | 'DEVOLVER'; notes: string }, u: U) {
    if (!hasEffectivePermission(u, 'payroll.books.review') && !hasEffectivePermission(u, 'payroll.books.approve')) throw new ForbiddenException('Requiere el permiso payroll.books.review');
    const m = await this.prisma.lreMapping.findUnique({ where: { id } });
    if (!m || m.status !== 'BORRADOR' || !m.preparedAt) throw new ConflictException('Solo se revisa un mapeo presentado a aprobación');
    if (await this.identity.same({ userId: u.userId }, { userId: m.preparedByUserId, rut: m.preparedByRut })) throw new ForbiddenException('Segregación de funciones: quien presentó el mapeo no lo revisa');
    return this.prisma.$transaction(async (tx) => {
      const r = d.action === 'DEVOLVER' ? await tx.lreMapping.update({ where: { id }, data: { preparedBy: null, preparedByUserId: null, preparedByRut: null, preparedAt: null } }) : m;
      await this.event(tx, id, d.action === 'DEVOLVER' ? 'DEVUELTO' : 'OBSERVADO', m.sha256, u, d.notes); return r;
    });
  }

  /** Aprobación por una PERSONA distinta (cuenta, correo y RUN) de quien presentó y de quien editó el borrador; la versión anterior se retira (no se borra). */
  async approveMapping(id: string, u: U) {
    if (!hasEffectivePermission(u, 'payroll.books.approve')) throw new ForbiddenException('Requiere el permiso payroll.books.approve');
    const m = await this.prisma.lreMapping.findUnique({ where: { id } });
    if (!m || m.status !== 'BORRADOR') throw new ConflictException('Solo se aprueba un borrador');
    if (!m.preparedAt) throw new ConflictException('El mapeo debe ser presentado a aprobación por quien lo preparó antes de aprobarse');
    const me = { userId: u.userId };
    if (await this.identity.same(me, { userId: m.preparedByUserId, rut: m.preparedByRut })) throw new ForbiddenException('Segregación de funciones: quien presentó el mapeo no lo aprueba');
    if (await this.identity.same(me, { userId: m.createdByUserId, email: m.createdBy })) throw new ForbiddenException('Segregación de funciones: quien preparó el mapeo no lo aprueba');
    const issues = [...mappingIssues(m.entries as unknown as MappingEntry[], (await this.catalog()).content), ...(await this.classificationIssues(m.entries as unknown as MappingEntry[]))];
    if (issues.length) throw new BadRequestException(issues.join('; '));
    const rut = await this.identity.rutOf(u.userId);
    return this.prisma.$transaction(async (tx) => {
      for (const old of await tx.lreMapping.findMany({ where: { status: 'VIGENTE' } })) { await tx.lreMapping.update({ where: { id: old.id }, data: { status: 'RETIRADO' } }); await this.event(tx, old.id, 'RETIRADO', old.sha256, u, `Reemplazado por la versión ${m.version}`); }
      const r = await tx.lreMapping.update({ where: { id }, data: { status: 'VIGENTE', approvedBy: u.email, approvedByUserId: u.userId, approvedByRut: rut, approvedAt: new Date() } });
      await this.event(tx, id, 'APROBADO', m.sha256, u); return r;
    });
  }

  async employerConfig(legalEntityId: string) {
    await this.scope.assert([legalEntityId]);
    return this.prisma.lreEmployerConfig.findFirst({ where: { legalEntityId }, orderBy: { version: 'desc' } });
  }

  /**
   * Antecedentes que GPR ya tiene del empleador, para no pedirlos de nuevo. Cada sugerencia indica su fuente; lo
   * que GPR no registra queda vacío (nunca se completa por defecto) y la persona lo confirma al guardar la ficha.
   */
  async employerSuggestions(legalEntityId: string) {
    await this.scope.assert([legalEntityId]);
    const cat = (await this.catalog()).content, t = cat.tables;
    const le = await this.prisma.legalEntity.findUnique({ where: { id: legalEntityId }, select: { name: true, legalName: true, rut: true, address: true, city: true } });
    if (!le) throw new NotFoundException('Empleador no encontrado');
    const today = new Date();
    const affs = await this.prisma.legalEntitySocialAffiliation.findMany({ where: { legalEntityId, effectiveFrom: { lte: today }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: today } }] }, orderBy: { effectiveFrom: 'desc' }, select: { kind: true, status: true, ccafId: true, mutualityId: true, effectiveFrom: true } });
    const ccafAff = affs.find((a) => a.kind === 'CCAF'), mutAff = affs.find((a) => a.kind === 'LEY_16744');
    const [ccaf, mutual] = await Promise.all([
      ccafAff?.ccafId ? this.prisma.ccaf.findUnique({ where: { id: ccafAff.ccafId }, select: { legalName: true, tradeName: true } }).then((x) => (x ? { name: x.tradeName ?? x.legalName } : null)) : null,
      mutAff?.mutualityId ? this.prisma.mutuality.findUnique({ where: { id: mutAff.mutualityId }, select: { legalName: true, tradeName: true } }).then((x) => (x ? { name: x.tradeName ?? x.legalName } : null)) : null,
    ]);
    const byName = (table: Record<string, string>, name: string | null | undefined) => { const c = tableCodeByName(table, name); return c === null ? null : Number(c); };
    const communeByCity = le.city ? Object.entries(t.COMUNA).filter(([, n]) => norm(n) === norm(le.city!)) : [];
    const contracts = await this.prisma.contract.findMany({ where: { legalEntityId, isActive: true }, select: { laborRegime: { select: { engineRegime: true, name: true } } } });
    const present = [...new Set(contracts.map((c) => c.laborRegime?.engineRegime).filter((x) => !!x).map(String))];
    return {
      employer: { name: le.legalName ?? le.name, rut: le.rut, rutValid: !!lreRut(le.rut), address: le.address, city: le.city },
      ccaf: !ccafAff ? { code: null, source: 'GPR no registra la situación del empleador respecto de una CCAF: debe ingresarse en Empresas → Afiliaciones' }
        : ccafAff.status === 'SIN_AFILIACION' ? { code: 0, source: `GPR registra al empleador sin afiliación a CCAF desde ${ccafAff.effectiveFrom.toISOString().slice(0, 10)}` }
        : { code: byName(t.CCAF, ccaf?.name), source: `Afiliación CCAF registrada en GPR: ${ccaf?.name ?? '—'} desde ${ccafAff.effectiveFrom.toISOString().slice(0, 10)}` },
      mutual: !mutAff ? { code: null, source: 'GPR no registra el organismo administrador de la Ley 16.744 del empleador: debe ingresarse en Empresas → Afiliaciones' }
        : mutAff.status === 'ISL' ? { code: 0, source: 'GPR registra al empleador en el Instituto de Seguridad Laboral (Tabla N°8, código 0)' }
        : mutAff.status === 'MUTUAL' ? { code: byName(t.MUTUAL, mutual?.name), source: `Mutualidad registrada en GPR: ${mutual?.name ?? '—'}` }
        : { code: null, source: 'Administración delegada: la Tabla N°8 no tiene un código propio; debe resolverse con respaldo' },
      commune: communeByCity.length === 1 ? { code: Number(communeByCity[0][0]), source: `Coincide con la ciudad registrada del empleador («${le.city}»): confirmar que es la comuna de prestación de servicios`, needsConfirmation: true } : { code: null, source: le.city ? `La ciudad «${le.city}» no identifica una única comuna de la Tabla N°4` : 'GPR no registra la comuna del empleador', needsConfirmation: true },
      taxType: { code: null, source: 'GPR no registra el tipo de impuesto a la renta del LRE: debe indicarse (Tabla N°5)' },
      regimesPresent: present,
    };
  }

  async saveEmployerConfig(d: { legalEntityId: string; regionCode?: number | null; communeCode?: number | null; ccafCode: number; mutualCode: number; taxType: number; regimes: Record<string, RegimeDecision>; basis: string }, u: U) {
    await this.scope.assert([d.legalEntityId]);
    const cat = (await this.catalog()).content;
    const t = cat.tables;
    const bad: string[] = [];
    if ((d.regionCode == null) !== (d.communeCode == null)) bad.push('región y comuna deben informarse juntas (o ambas vacías si se definen por establecimiento o colaborador)');
    else if (d.regionCode != null) bad.push(...locationIssues(d.regionCode, d.communeCode, cat));
    if (!(String(d.ccafCode) in t.CCAF)) bad.push('CCAF fuera de la Tabla N°7');
    if (!(String(d.mutualCode) in t.MUTUAL)) bad.push('organismo Ley 16.744 fuera de la Tabla N°8');
    if (!(String(d.taxType) in t.TIPO_IMPUESTO)) bad.push('tipo de impuesto fuera de la Tabla N°5');
    for (const [k, v] of Object.entries(d.regimes)) if (!ENGINE_REGIMES.includes(k as never) || !['INCLUIR', 'EXCLUIR', 'POR_DEFINIR'].includes(v)) bad.push(`régimen ${k}`);
    if (bad.length) throw new BadRequestException(`Ficha LRE inválida: ${bad.join('; ')}`);
    if (d.basis.trim().length < 20) throw new BadRequestException('Indique el fundamento de la configuración (decisión jurídica o documento de respaldo)');
    const last = await this.prisma.lreEmployerConfig.findFirst({ where: { legalEntityId: d.legalEntityId }, orderBy: { version: 'desc' }, select: { version: true } });
    return this.prisma.lreEmployerConfig.create({ data: { ...d, regionCode: d.regionCode ?? null, communeCode: d.communeCode ?? null, regimes: { ...DEFAULT_REGIMES, ...d.regimes }, version: (last?.version ?? 0) + 1, createdBy: u.email, createdByUserId: u.userId } });
  }

  // ── Prestación de servicios por establecimiento o colaborador (prevalece sobre la ficha del empleador) ──
  async serviceLocations(legalEntityId: string) {
    await this.scope.assert([legalEntityId]);
    return this.prisma.lreServiceLocation.findMany({ where: { legalEntityId }, orderBy: [{ scope: 'asc' }, { validFrom: 'desc' }, { createdAt: 'desc' }] });
  }

  async saveServiceLocation(d: { legalEntityId: string; scope: 'ESTABLECIMIENTO' | 'COLABORADOR'; establishmentId?: string; employeeId?: string; regionCode: number; communeCode: number; validFrom: string; basis: string }, u: U) {
    await this.scope.assert([d.legalEntityId]);
    const cat = (await this.catalog()).content;
    const bad = locationIssues(d.regionCode, d.communeCode, cat);
    if (bad.length) throw new BadRequestException(bad.join('; '));
    if (d.scope === 'ESTABLECIMIENTO') {
      if (!d.establishmentId) throw new BadRequestException('Seleccione el establecimiento');
      if (!(await this.prisma.positionCatalogItem.count({ where: { id: d.establishmentId } }))) throw new NotFoundException('Establecimiento no encontrado');
    } else {
      if (!d.employeeId) throw new BadRequestException('Seleccione el colaborador');
      if (!(await this.prisma.contract.count({ where: { employeeId: d.employeeId, legalEntityId: d.legalEntityId } }))) throw new BadRequestException('El colaborador no tiene contratos con este empleador');
    }
    if (d.basis.trim().length < 10) throw new BadRequestException('Indique el respaldo (contrato, anexo o dirección del establecimiento)');
    return this.prisma.lreServiceLocation.create({ data: { legalEntityId: d.legalEntityId, scope: d.scope, establishmentId: d.scope === 'ESTABLECIMIENTO' ? d.establishmentId! : null, employeeId: d.scope === 'COLABORADOR' ? d.employeeId! : null, regionCode: d.regionCode, communeCode: d.communeCode, validFrom: new Date(`${d.validFrom}T00:00:00.000Z`), basis: d.basis, createdBy: u.email, createdByUserId: u.userId } });
  }

  // ── Opciones de los filtros (maestros existentes) ────────────────────────
  async options() {
    const where = await this.scope.where('id');
    const [entities, periods, regimes, departments, establishments, costCenters] = await Promise.all([
      this.prisma.legalEntity.findMany({ where: where as Prisma.LegalEntityWhereInput, select: { id: true, name: true, rut: true }, orderBy: { name: 'asc' } }),
      this.prisma.payrollPeriod.findMany({ where: { processes: { some: {} } }, select: { year: true, month: true, code: true }, orderBy: [{ year: 'desc' }, { month: 'desc' }] }),
      this.prisma.laborRegime.findMany({ where: { isActive: true }, select: { id: true, name: true, engineRegime: true }, orderBy: { name: 'asc' } }),
      this.prisma.department.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      // Establecimientos: los ítems del catálogo de posiciones usados como establecimiento.
      this.prisma.positionCatalogItem.findMany({ where: { posEstablishment: { some: {} } }, select: { id: true, name: true, code: true }, orderBy: { name: 'asc' } }),
      this.prisma.costCenter.findMany({ select: { id: true, name: true, code: true }, orderBy: { name: 'asc' } }),
    ]);
    return { entities, periods, regimes, departments, establishments, costCenters, dataStatus: ['DEFINITIVA', 'CALCULADA'] };
  }

  // ── Generación del libro ─────────────────────────────────────────────────
  private months(f: BookFilters) {
    const out: Array<{ year: number; month: number }> = [];
    const toY = f.toYear ?? f.year, toM = f.toMonth ?? f.month;
    for (let y = f.year, m = f.month; y < toY || (y === toY && m <= toM); m === 12 ? (y++, m = 1) : m++) { out.push({ year: y, month: m }); if (out.length > 36) throw new BadRequestException('El rango máximo es de 36 meses'); }
    if (!out.length) throw new BadRequestException('El período final es anterior al inicial');
    return out;
  }

  /** Parcial: cualquier filtro distinto de empresa + un mes completo con datos definitivos. */
  isPartial(f: BookFilters) {
    return !!(f.laborRegimeId || f.departmentId || f.establishmentId || f.costCenterId || f.employeeId || (f.toYear && (f.toYear !== f.year || f.toMonth !== f.month)) || f.dataStatus === 'CALCULADA');
  }

  async build(f: BookFilters, u: U | undefined, opts: { forExport?: boolean } = {}) {
    if (!f.legalEntityId) throw new BadRequestException('Seleccione la empresa o empleador');
    await this.scope.assert([f.legalEntityId]);
    const entity = await this.prisma.legalEntity.findUnique({ where: { id: f.legalEntityId }, select: { id: true, name: true, legalName: true, rut: true } });
    if (!entity) throw new NotFoundException('Empleador no encontrado');
    const [cat, map, cfg] = await Promise.all([this.catalog(), this.mapping(), this.prisma.lreEmployerConfig.findFirst({ where: { legalEntityId: f.legalEntityId }, orderBy: { version: 'desc' } })]);
    const months = this.months(f);
    const periods = await this.prisma.payrollPeriod.findMany({ where: { OR: months.map((m) => ({ year: m.year, month: m.month })) }, select: { id: true, year: true, month: true, code: true } });
    const definitive = (f.dataStatus ?? 'DEFINITIVA') === 'DEFINITIVA';
    const globalIssues: Issue[] = [];

    // Resultados vigentes del período: la regular y sus correcciones (diferencias), nunca versiones reemplazadas.
    const results = await this.prisma.payrollResult.findMany({
      where: {
        payrollPeriodId: { in: periods.map((p) => p.id) }, isCurrent: true,
        status: definitive ? 'FINAL' : { in: ['FINAL', 'CALCULATED'] },
        process: { legalEntityId: f.legalEntityId, ...(f.laborRegimeId ? { laborRegimeId: f.laborRegimeId } : {}) },
        ...(f.employeeId ? { employeeId: f.employeeId } : {}),
      },
      select: {
        id: true, employeeId: true, contractId: true, payrollPeriodId: true, resultType: true, status: true, dataAsOf: true, calculationDate: true,
        totalEarnings: true, totalDeductions: true, totalEmployerCost: true, netAmount: true, isBlocked: true,
        process: { select: { id: true, type: true, correctionNumber: true, status: true, laborRegime: { select: { name: true, engineRegime: true } } } },
        employee: { select: { rut: true, firstName: true, lastName: true, secondLastName: true } },
        employment: { select: { departmentId: true, departmentName: true, costCenterId: true, costCenterName: true, positionId: true } },
        contract: { select: { startDate: true, endDate: true, workdayExemption: true, weeklyHours: true } },
      },
    });
    // Correcciones del período fuera del libro (aún no definitivas): se informan, no se suman.
    if (definitive) {
      const pending = await this.prisma.payrollProcess.findMany({ where: { legalEntityId: f.legalEntityId, payrollPeriodId: { in: periods.map((p) => p.id) }, type: 'CORRECTION', status: { notIn: ['CLOSED', 'CANCELLED'] } }, select: { correctionNumber: true, status: true } });
      for (const p of pending) globalIssues.push({ level: 'ADVERTENCIA', code: null, message: `Corrección N°${p.correctionNumber} en estado ${p.status}: no integra el libro hasta su cierre` });
    }
    const blocked = results.filter((r) => r.isBlocked);
    if (blocked.length) globalIssues.push({ level: 'ERROR', code: null, message: `${blocked.length} liquidación(es) bloqueada(s) por el motor: no son definitivas` });

    // Establecimiento: de la posición (catálogo de posiciones).
    const positionIds = [...new Set(results.map((r) => r.employment?.positionId).filter((x): x is string => !!x))];
    const positions = positionIds.length ? await this.prisma.position.findMany({ where: { id: { in: positionIds } }, select: { id: true, establishmentId: true, establishment: { select: { name: true } } } }) : [];
    const estOf = new Map(positions.map((p) => [p.id, p]));
    const kept = results.filter((r) => {
      const est = r.employment?.positionId ? estOf.get(r.employment.positionId) : undefined;
      if (f.departmentId && r.employment?.departmentId !== f.departmentId) return false;
      if (f.costCenterId && r.employment?.costCenterId !== f.costCenterId) return false;
      if (f.establishmentId && est?.establishmentId !== f.establishmentId) return false;
      return true;
    });

    // Sin duplicidades: una sola nómina regular vigente por contrato y período (las correcciones se suman como diferencias).
    const seenRegular = new Map<string, number>();
    for (const r of kept) if (r.resultType !== 'CORRECTION') { const k = `${r.contractId}:${r.payrollPeriodId}`; seenRegular.set(k, (seenRegular.get(k) ?? 0) + 1); }
    const dup = [...seenRegular.values()].filter((n) => n > 1).length;
    if (dup) globalIssues.push({ level: 'ERROR', code: null, message: `${dup} contrato(s) con más de un resultado regular vigente en el período: el libro duplicaría montos` });

    // Detalle por concepto (agregado en la base: rendimiento con miles de colaboradores).
    const ids = kept.map((r) => r.id);
    const lines = ids.length ? await this.prisma.$queryRaw<Array<{ resultId: string; code: string; employerCost: boolean; informative: boolean; amount: Prisma.Decimal; quantity: Prisma.Decimal | null; unionRut: string | null }>>`
      SELECT d."payrollResultId" AS "resultId", d."conceptCode" AS code, d."employerCost", d.informative, SUM(d.amount) AS amount, MAX(d.quantity) AS quantity, MAX(uo.rut) AS "unionRut"
      FROM "PayrollResultDetail" d LEFT JOIN "UnionOrganization" uo ON uo."conceptId" = d."conceptId"
      WHERE d."payrollResultId" IN (${Prisma.join(ids)})
      GROUP BY d."payrollResultId", d."conceptCode", d."employerCost", d.informative` : [];
    const paid = ids.length ? await this.prisma.paymentInstruction.groupBy({ by: ['payrollResultId'], where: { payrollResultId: { in: ids }, status: { not: 'REJECTED' } }, _sum: { amount: true } }) : [];
    const paidOf = new Map(paid.map((p) => [p.payrollResultId, num(p._sum.amount)]));
    const byResult = new Map<string, typeof lines>();
    for (const l of lines) byResult.set(l.resultId, [...(byResult.get(l.resultId) ?? []), l]);

    const periodOf = new Map(periods.map((p) => [p.id, p]));
    const byId = new Map(kept.map((r) => [r.id, r]));
    const rows = new Map<string, BookRow>();
    const unmappedTotals: Record<string, { amount: number; count: number; employerCost: boolean; type: IncidentType; detail?: string }> = {};
    const incident = (code: string, amount: number, employerCost: boolean, type: IncidentType, detail?: string) => { const x = unmappedTotals[code]; unmappedTotals[code] = { amount: (x?.amount ?? 0) + amount, count: (x?.count ?? 0) + 1, employerCost, type, detail }; };
    const unionNames = new Map((await this.prisma.unionOrganization.findMany({ select: { conceptId: true, name: true, rut: true } })).filter((x) => x.conceptId).map((x) => [x.conceptId!, x]));
    const proposed = new Map((await this.prisma.payrollConcept.findMany({ where: { lreProposedCode: { not: null } }, select: { code: true, lreProposedCode: true } })).map((c) => [c.code, c.lreProposedCode]));
    const conceptIds = new Map((await this.prisma.payrollConcept.findMany({ where: { code: { startsWith: 'SIN_' } }, select: { id: true, code: true } })).map((c) => [c.code, c.id]));
    let rounded = 0;
    for (const r of kept) {
      const p = periodOf.get(r.payrollPeriodId)!;
      const key = `${r.employeeId}:${p.code}`;
      const est = r.employment?.positionId ? estOf.get(r.employment.positionId) : undefined;
      let row = rows.get(key);
      if (!row) {
        row = {
          key, employeeId: r.employeeId, name: [r.employee.firstName, r.employee.lastName, r.employee.secondLastName].filter(Boolean).join(' '), rut: r.employee.rut, period: p.code ?? `${p.year}-${p.month}`,
          area: r.employment?.departmentName ?? 'Sin área', establishment: est?.establishment?.name ?? 'Sin establecimiento', costCenter: r.employment?.costCenterName ?? 'Sin centro de costo',
          regime: r.process?.laborRegime.name ?? '—', engineRegime: r.process?.laborRegime.engineRegime ?? null,
          values: {}, gpr: { earnings: 0, deductions: 0, employerCost: 0, net: 0, paid: 0 }, resultIds: [], unmapped: {}, identification: {}, issues: [],
        };
        rows.set(key, row);
      }
      row.resultIds.push(r.id);
      row.gpr.earnings += num(r.totalEarnings); row.gpr.deductions += num(r.totalDeductions); row.gpr.employerCost += num(r.totalEmployerCost); row.gpr.net += num(r.netAmount); row.gpr.paid += paidOf.get(r.id) ?? 0;
      const unionSlots: string[] = (row as BookRow & { _unions?: string[] })._unions ?? [];
      for (const l of byResult.get(r.id) ?? []) {
        const m = mappingFor(map.entries, l.code);
        const amount = num(l.amount);
        if (l.code === 'LICENCIA_MEDICA_DIAS' && l.quantity) row.identification[1116] = Number(l.quantity);
        if (l.code === 'SUELDO_BASE' && l.quantity) row.identification[1115] = Number(l.quantity);
        if (m?.treatment === 'INFORMATIVO' || l.informative) continue;
        let code: number | null = null;
        if (m?.treatment === 'CODIGO') code = m.lreCode ?? null;
        else if (m?.treatment === 'CUOTA_SINDICAL') {
          const rut = lreRut(l.unionRut);
          if (rut) { if (!unionSlots.includes(rut)) unionSlots.push(rut); const slot = unionSlots.indexOf(rut) + 1; code = slot <= 10 ? 3170 + slot : null; }
          else {
            // La cuota está clasificada (3171 a 3180): lo que falta es un RUT sindical válido. No se inventa ni se reemplaza.
            const org = unionNames.get(conceptIds.get(l.code) ?? '');
            const detail = org ? `Organización «${org.name}», RUT registrado «${org.rut ?? '—'}»` : 'Sin organización sindical asociada al concepto';
            row.issues.push({ level: 'ERROR', code: 1171, message: `Cuota sindical ${l.code} (${amount}): clasificada en 3171 a 3180, pero ${detail} no es un RUT válido para 1171 a 1180 (9 a 10 caracteres con dígito verificador)` });
            if (amount !== 0) { (row as BookRow & { _union?: number })._union = ((row as BookRow & { _union?: number })._union ?? 0) + amount; incident(l.code, amount, false, 'RUT_SINDICAL_INVALIDO', detail); }
            continue;
          }
        }
        if (code === null) {
          if (amount !== 0) { row.unmapped[l.code] = (row.unmapped[l.code] ?? 0) + amount; incident(l.code, amount, l.employerCost, m ? 'SIN_CODIGO_OFICIAL' : 'SIN_MAPEO', m?.basis ?? (proposed.get(l.code) ? `El concepto propone el código ${proposed.get(l.code)}: agréguelo al borrador (Configuración LRE → «Proponer conceptos nuevos»)` : 'El concepto no propone código LRE: defina su clasificación')); }
          continue;
        }
        const a = toLreAmount(amount); if (a.rounded) rounded++;
        row.values[code] = (row.values[code] ?? 0) + a.value;
      }
      (row as BookRow & { _unions?: string[] })._unions = unionSlots;
    }

    // Identificación y validaciones por colaborador (Clases de Datos al corte del cálculo).
    const t = cat.content.tables;
    const finCases = await this.prisma.finCase.findMany({ where: { legalEntityId: f.legalEntityId, employeeId: { in: [...new Set([...rows.values()].map((r) => r.employeeId))] }, terminationAppliedAt: { not: null } }, select: { employeeId: true, proposedEnd: true, causeCode: true } });
    const locations = await this.prisma.lreServiceLocation.findMany({ where: { legalEntityId: f.legalEntityId }, orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }] });
    const regimes = { ...DEFAULT_REGIMES, ...((cfg?.regimes as Record<string, RegimeDecision> | undefined) ?? {}) };
    // Catálogos de instituciones en memoria (miles de colaboradores, pocas instituciones).
    const [afps, healths] = await Promise.all([this.prisma.afpEntity.findMany({ select: { id: true, name: true } }), this.prisma.healthInstitution.findMany({ select: { id: true, name: true } })]);
    const afpNames = new Map(afps.map((a) => [a.id, { name: a.name }])), healthNames = new Map(healths.map((h) => [h.id, { name: h.name }]));
    for (const row of rows.values()) {
      const mine = row.resultIds.map((rid) => byId.get(rid)!);
      const r = mine.find((x) => x.resultType !== 'CORRECTION') ?? mine[0];
      const [y, m] = row.period.split('-').map(Number);
      const end = lastDay(y, m), start = `${row.period}-01`;
      const asOf = r.dataAsOf ?? r.calculationDate;
      const [cv, ev] = await Promise.all([this.reader.contractValues(r.contractId, end, asOf), this.reader.employeeValues(r.employeeId, end, asOf)]);
      const afpId = refId(ev, 'PRE.AFP'), healthId = refId(ev, 'SAL.INSTITUCION');
      const afp = afpId ? (afpNames.get(afpId) ?? null) : null, health = healthId ? (healthNames.get(healthId) ?? null) : null;
      const id = row.identification;
      const issue = (level: Issue['level'], code: number | null, message: string) => row.issues.push({ level, code, message });
      id[1101] = lreRut(row.rut);
      const startDay = (val(cv, 'CTR.INICIO_RELACION') ?? val(cv, 'CTR.FECHA_INICIO')) as string | null;
      id[1102] = dmy(startDay ?? (r.contract.startDate ? r.contract.startDate.toISOString().slice(0, 10) : null)) || null;
      const endDay = (val(cv, 'CTR.FECHA_TERMINO') as string | null) ?? (r.contract.endDate ? r.contract.endDate.toISOString().slice(0, 10) : null);
      if (endDay && endDay >= start && endDay <= end) {
        id[1103] = dmy(endDay);
        const fc = finCases.find((c) => c.employeeId === row.employeeId && c.proposedEnd.toISOString().slice(0, 10) === endDay);
        const cc = causeCode(fc?.causeCode);
        id[1104] = cc;
        if (!cc) issue('ERROR', 1104, fc ? `Causal ${fc.causeCode} sin equivalente en la Tabla N°1 de la DT (requiere precisión, p. ej. numeral del art. 160)` : 'Término de contrato en el mes sin expediente de finiquito con causal aplicada');
      }
      // Prestación de servicios: colaborador → establecimiento → ficha del empleador (lo más específico prevalece).
      const estId = r.employment?.positionId ? estOf.get(r.employment.positionId)?.establishmentId ?? null : null;
      const loc = locations.find((x) => x.scope === 'COLABORADOR' && x.employeeId === row.employeeId && x.validFrom.toISOString().slice(0, 10) <= end)
        ?? (estId ? locations.find((x) => x.scope === 'ESTABLECIMIENTO' && x.establishmentId === estId && x.validFrom.toISOString().slice(0, 10) <= end) : undefined);
      id[1105] = loc?.regionCode ?? cfg?.regionCode ?? null; id[1106] = loc?.communeCode ?? cfg?.communeCode ?? null;
      if (id[1105] === null || id[1106] === null) issue('ERROR', 1105, 'Sin región y comuna de prestación de servicios: regístrelas para el colaborador, su establecimiento o en la ficha del empleador');
      id[1170] = cfg?.taxType ?? 1; id[1146] = 0;
      const hours = val(cv, 'CTR.JORNADA_SEMANAL') !== null ? Number(val(cv, 'CTR.JORNADA_SEMANAL')) : r.contract.weeklyHours ? Number(r.contract.weeklyHours) : null;
      id[1107] = workdayCode(hours, r.contract.workdayExemption === 'ART_22_INC_2').code;
      id[1108] = 0; id[1109] = 0;
      const afpCode = afp ? tableCodeByName(t.AFP, afp.name) : '100';
      id[1141] = afpCode ? Number(afpCode) : null; if (afp && !afpCode) issue('ERROR', 1141, `AFP «${afp.name}» sin equivalente en la Tabla N°9`);
      id[1142] = 0;
      const hCode = health ? tableCodeByName(t.SALUD, health.name) : null;
      id[1143] = hCode ? Number(hCode) : null; if (!hCode) issue('ERROR', 1143, health ? `Institución de salud «${health.name}» sin equivalente en la Tabla N°11` : 'Sin institución de salud en las Clases de Datos');
      id[1151] = (row.values[3151] ?? 0) > 0 || (row.values[4151] ?? 0) > 0 ? 1 : 0;
      id[1110] = cfg?.ccafCode ?? null; id[1152] = cfg?.mutualCode ?? null;
      const cargas = val(ev, 'AFA.CARGAS'); const tramo = val(ev, 'AFA.TRAMO');
      if (cargas !== null && Number(cargas) > 0) { id[1111] = Number(cargas); id[1114] = typeof tramo === 'string' && /^[A-DS]$/.test(tramo) ? tramo : 'S'; }
      const unions = (row as BookRow & { _unions?: string[] })._unions ?? [];
      unions.slice(0, 10).forEach((rut, i) => { id[1171 + i] = rut; });
      if (unions.length > 10) issue('ERROR', null, 'Más de 10 organizaciones sindicales con cuota: el formato admite 10');
      if (id[1115] === undefined) { id[1115] = 30; issue('ADVERTENCIA', 1115, 'Días trabajados sin registro en la liquidación: se informa 30'); }
      id[1118] = 0; id[1155] = (row.values[3155] ?? 0) + (row.values[3156] ?? 0) > 0 ? 1 : 0; id[1157] = 0; id[1131] = 0;
      for (const [code, amount] of Object.entries(row.values)) if (amount < 0) issue('ERROR', Number(code), `Monto negativo ${amount} en ${code}: el LRE solo admite montos positivos`);
      // Sin código: un aporte del empleador no altera el líquido (advertencia); un haber o descuento sí (bloquea la exportación).
      for (const [c, a] of Object.entries(row.unmapped)) {
        const x = unmappedTotals[c]; const eff = incidentEffect(x?.type ?? 'SIN_MAPEO', !!x?.employerCost);
        issue(eff.blocking && opts.forExport ? 'ERROR' : 'ADVERTENCIA', null, `Concepto ${c} (${a}) ${x?.type === 'SIN_MAPEO' ? 'sin mapeo LRE' : 'sin código oficial verificable de la DT'}: ${eff.effect}`);
      }
      row.values = computeTotals(row.values, cat.content);
      for (const m of totalsConsistency(row.values)) issue('ERROR', null, `Cuadratura interna del LRE: ${m}`);
      // Conciliación individual con la liquidación (fuente oficial). Lo no informado por falta de código o de RUT sindical explica la diferencia.
      const explained = Object.entries(row.unmapped).filter(([c]) => !unmappedTotals[c]?.employerCost).length > 0 || !!(row as BookRow & { _union?: number })._union;
      if (Math.round(row.gpr.net) !== row.values[5501]) issue(explained ? 'ADVERTENCIA' : 'ERROR', 5501, `Total líquido LRE ${row.values[5501]} ≠ líquido de la liquidación ${Math.round(row.gpr.net)}${explained ? ' (diferencia explicada por conceptos sin informar)' : ''}`);
      delete (row as BookRow & { _union?: number })._union;
      const decision = row.engineRegime ? regimes[row.engineRegime] ?? 'POR_DEFINIR' : 'POR_DEFINIR';
      if (decision === 'POR_DEFINIR') issue('ERROR', null, `Régimen ${row.regime}: falta la decisión documentada sobre su inclusión en el LRE (no se presume)`);
      row.decision = decision;
      if (opts.forExport) row.issues.push(...validateRow({ ...id, ...row.values }, cat.content).filter((i) => !row.issues.some((x) => x.code === i.code && x.level === 'ERROR')));
      delete (row as BookRow & { _unions?: string[] })._unions;
    }
    if (rounded) globalIssues.push({ level: 'ADVERTENCIA', code: null, message: `${rounded} línea(s) con decimales redondeadas a pesos enteros` });
    if (!cfg) globalIssues.push({ level: opts.forExport ? 'ERROR' : 'ADVERTENCIA', code: null, message: 'Falta la ficha LRE del empleador (región, comuna, CCAF, organismo Ley 16.744 y decisión por régimen)' });
    if (map.status !== 'VIGENTE') globalIssues.push({ level: opts.forExport ? 'ERROR' : 'ADVERTENCIA', code: null, message: `Mapeo de conceptos v${map.version} en BORRADOR: requiere aprobación antes de exportar` });
    globalIssues.push({ level: 'ADVERTENCIA', code: null, message: 'Campos 1108, 1109, 1118, 1146, 1131 y 1157 informados como 0 y 1117 vacío: GPR no registra esos antecedentes' });

    const list = [...rows.values()].sort((a, b) => a.area.localeCompare(b.area) || a.establishment.localeCompare(b.establishment) || a.costCenter.localeCompare(b.costCenter) || a.name.localeCompare(b.name) || a.period.localeCompare(b.period));
    const group = (by: (r: BookRow) => string): Group[] => {
      const m = new Map<string, Group>();
      for (const r of list) { const k = by(r); const g = m.get(k) ?? { key: k, label: k, count: 0, values: {} }; g.count++; addInto(g.values, r.values); m.set(k, g); }
      return [...m.values()];
    };
    const total: Group = { key: 'TOTAL', label: 'Total general', count: list.length, values: {} };
    for (const r of list) addInto(total.values, r.values);
    const gprTotals = list.reduce((s, r) => ({ earnings: s.earnings + r.gpr.earnings, deductions: s.deductions + r.gpr.deductions, employerCost: s.employerCost + r.gpr.employerCost, net: s.net + r.gpr.net, paid: s.paid + r.gpr.paid }), { earnings: 0, deductions: 0, employerCost: 0, net: 0, paid: 0 });
    const usedCodes = new Set(list.flatMap((r) => Object.entries(r.values).filter(([, v]) => v !== 0).map(([k]) => Number(k))));
    const columns = GROUP_ORDER.filter((g) => g !== 'IDENTIFICACION').flatMap((g) => cat.content.fields.filter((fl) => fl.group === g && (usedCodes.has(fl.code) || fl.required)).map((fl) => ({ code: fl.code, name: fl.name, group: fl.group, subgroup: fl.subgroup })));
    return {
      meta: {
        legalEntity: { id: entity.id, name: entity.legalName ?? entity.name, rut: entity.rut }, from: `${f.year}-${String(f.month).padStart(2, '0')}`, to: `${f.toYear ?? f.year}-${String(f.toMonth ?? f.month).padStart(2, '0')}`,
        scope: this.isPartial(f) ? 'PARCIAL' : 'OFICIAL', dataStatus: definitive ? 'DEFINITIVA' : 'CALCULADA', filters: f,
        catalog: { id: cat.id, label: cat.label, sha256: cat.sha256 }, mapping: { id: map.id, version: map.version, status: map.status }, employerConfig: cfg ? { version: cfg.version } : null, generatedAt: new Date().toISOString(),
      },
      columns, rows: list, total, gprTotals,
      subtotals: { area: group((r) => r.area), establishment: group((r) => r.establishment), costCenter: group((r) => r.costCenter) },
      unmapped: Object.entries(unmappedTotals).map(([concept, v]): ConceptIncident => ({ concept, ...v, ...incidentEffect(v.type, v.employerCost) })),
      issues: globalIssues,
      fields: cat.content.fields as LreField[],
    };
  }

  /** Vista: el resumen no expone remuneraciones individuales; el detalle exige payroll.books.detail. */
  async view(f: BookFilters, u: U) {
    const b = await this.build(f, u);
    const detail = (f.mode ?? 'RESUMEN') === 'DETALLE';
    if (detail && !hasEffectivePermission(u, 'payroll.books.detail')) throw new ForbiddenException('El detalle por colaborador exige el permiso payroll.books.detail');
    const pageSize = Math.min(Math.max(f.pageSize ?? 100, 10), 500), page = Math.max(f.page ?? 1, 1);
    const rows = detail ? b.rows.slice((page - 1) * pageSize, page * pageSize).map(({ identification, ...r }) => ({ ...r, identification })) : [];
    return { ...b, rows, page, pageSize, totalRows: b.rows.length, mode: detail ? 'DETALLE' : 'RESUMEN', fields: undefined };
  }

  /** Conciliación del libro con nóminas definitivas, recibos (liquidaciones), descuentos, aportes, pagos y correcciones. */
  async conciliation(f: BookFilters, u: U) {
    const b = await this.build(f, u);
    const T = b.total.values, G = b.gprTotals;
    const unmappedEmployer = b.unmapped.filter((x) => x.employerCost).reduce((s, x) => s + x.amount, 0);
    const unmappedDeductions = b.unmapped.filter((x) => !x.employerCost).reduce((s, x) => s + x.amount, 0);
    const check = (name: string, book: number, gpr: number, explained = 0) => ({ name, book, gpr: Math.round(gpr), difference: book - Math.round(gpr), explainedByUnmapped: Math.round(explained), ok: book - Math.round(gpr) === 0 || book - Math.round(gpr) === -Math.round(explained) });
    const corrections = await this.prisma.payrollProcess.findMany({ where: { legalEntityId: f.legalEntityId, type: 'CORRECTION', payrollPeriod: { year: f.year, month: f.month } }, select: { correctionNumber: true, status: true, _count: { select: { results: true } } } });
    return {
      meta: b.meta,
      checks: [
        check('Total haberes (5201) vs haberes de las liquidaciones', T[5201] ?? 0, G.earnings),
        check('Total descuentos (5301) vs descuentos de las liquidaciones', T[5301] ?? 0, G.deductions, unmappedDeductions),
        check('Total aportes del empleador (5410) vs costo del empleador', T[5410] ?? 0, G.employerCost, unmappedEmployer),
        check('Total líquido (5501) vs líquido de las liquidaciones', T[5501] ?? 0, G.net, -unmappedDeductions),
        check('Total líquido (5501) vs pagos autorizados o pagados', T[5501] ?? 0, G.paid),
      ],
      corrections: corrections.map((c) => ({ number: c.correctionNumber, status: c.status, results: c._count.results, integrated: c.status === 'CLOSED' })),
      unmapped: b.unmapped, issues: b.issues, rowsWithErrors: b.rows.filter((r) => r.issues.some((i) => i.level === 'ERROR')).length, rows: b.rows.length,
    };
  }

  // ── Emisiones (PDF / impresión) y exportación oficial ────────────────────
  async record(kind: 'PDF' | 'IMPRESION', f: BookFilters, b: Awaited<ReturnType<PayrollBooksService['build']>>, content: string | Buffer, u: U) {
    return this.prisma.lreEmission.create({ data: {
      kind, legalEntityId: f.legalEntityId, year: f.year, month: f.month, toYear: f.toYear ?? null, toMonth: f.toMonth ?? null, scope: b.meta.scope, mode: f.mode ?? 'RESUMEN',
      filters: f as unknown as Prisma.InputJsonValue, catalogId: b.meta.catalog.id, mappingId: b.meta.mapping.id, mappingStatus: b.meta.mapping.status,
      rowCount: b.rows.length, totals: b.total.values as unknown as Prisma.InputJsonValue, issues: b.issues as unknown as Prisma.InputJsonValue, status: 'GENERADO', sha256: sha(content), createdBy: u.email, createdByUserId: u.userId,
    } });
  }

  /**
   * Exportación LRE para Mi DT: siempre empleador completo y mes completo con nóminas definitivas. Se valida
   * todo; con errores la emisión queda BLOQUEADA (con su informe) y no se genera archivo. El archivo se
   * guarda en el almacenamiento privado con su SHA-256. GPR no se conecta con la DT ni declara presentado nada.
   */
  async exportLre(d: { legalEntityId: string; year: number; month: number; ext?: 'csv' | 'txt'; rectificationReason?: string }, u: U) {
    if (!hasEffectivePermission(u, 'payroll.books.export')) throw new ForbiddenException('Requiere el permiso payroll.books.export');
    const f: BookFilters = { legalEntityId: d.legalEntityId, year: d.year, month: d.month, dataStatus: 'DEFINITIVA' };
    const b = await this.build(f, u, { forExport: true });
    // INCLUIR va al archivo; EXCLUIR queda fuera con advertencia; POR_DEFINIR bloquea (error en la fila).
    const included = b.rows.filter((r) => r.decision !== 'EXCLUIR');
    const excluded = b.rows.length - included.length;
    const issues: Array<Issue & { employee?: string; rut?: string | null }> = [...b.issues];
    for (const r of included) for (const i of r.issues) issues.push({ ...i, employee: r.name, rut: r.rut });
    if (excluded) issues.push({ level: 'ADVERTENCIA', code: null, message: `${excluded} colaborador(es) excluido(s) por la decisión de régimen registrada en la ficha del empleador` });
    if (!included.length) issues.push({ level: 'ERROR', code: null, message: 'No hay liquidaciones definitivas del empleador para el mes' });
    if (!lreRut(b.meta.legalEntity.rut)) issues.push({ level: 'ERROR', code: null, message: 'El RUT del empleador no es válido' });
    const errors = issues.filter((i) => i.level === 'ERROR');
    const cat = (await this.catalog()).content;
    const previous = await this.prisma.lreEmission.findFirst({ where: { legalEntityId: d.legalEntityId, year: d.year, month: d.month, kind: 'EXPORTACION_LRE', status: 'GENERADO' }, orderBy: { number: 'desc' }, select: { id: true, number: true, submissions: { select: { status: true } } } });
    // Rectificación controlada: si la exportación anterior ya fue cargada en Mi DT, la nueva exige un motivo; la anterior se conserva.
    const presented = !!previous?.submissions.some((s) => !['RECHAZADO', 'FINALIZADO_CON_ERROR'].includes(s.status));
    const reason = d.rectificationReason?.trim() ?? '';
    if (presented && reason.length < 20) throw new ConflictException(`La exportación N°${previous!.number} ya fue presentada en Mi DT: una nueva es una RECTIFICACIÓN e indica su motivo (mínimo 20 caracteres)`);
    const base = { kind: 'EXPORTACION_LRE', legalEntityId: d.legalEntityId, year: d.year, month: d.month, scope: 'OFICIAL', mode: 'DETALLE', filters: f as unknown as Prisma.InputJsonValue, catalogId: b.meta.catalog.id, mappingId: b.meta.mapping.id, mappingStatus: b.meta.mapping.status, rowCount: included.length, totals: b.total.values as unknown as Prisma.InputJsonValue, issues: issues as unknown as Prisma.InputJsonValue, createdBy: u.email, createdByUserId: u.userId, rectifies: previous?.id ?? null, rectificationReason: reason || null };
    if (errors.length) {
      const e = await this.prisma.lreEmission.create({ data: { ...base, status: 'BLOQUEADO', sha256: sha(JSON.stringify(issues)) } });
      return { emissionId: e.id, number: e.number, status: 'BLOQUEADO', errors: errors.length, warnings: issues.length - errors.length, issues };
    }
    const text = buildLreFile(included.map((r) => ({ ...r.identification, ...r.values })), cat);
    const file = encodeAnsi(text);
    // Autocomprobación: el archivo se vuelve a leer con las reglas de estructura antes de entregarse.
    const back = parseLreFile(file, cat);
    if (back.issues.length || back.rows.length !== included.length) throw new ConflictException(`El archivo generado no supera su propia verificación: ${back.issues.slice(0, 3).join('; ')}`);
    const fileName = lreFileName(b.meta.legalEntity.rut!, d.year, d.month, d.ext ?? 'csv', cat);
    const fileKey = saveFile('lre', file);
    const e = await this.prisma.lreEmission.create({ data: { ...base, status: 'GENERADO', fileName, fileKey, sha256: sha(file) } });
    return { emissionId: e.id, number: e.number, status: 'GENERADO', fileName, sha256: e.sha256, rows: included.length, rectifies: previous?.id ?? null, warnings: issues.length, issues };
  }

  /** Verificación local de estructura y contenido de un archivo LRE contra el catálogo vigente (nada sale de GPR). */
  async verifyFile(file: { originalname: string; size: number; buffer: Buffer } | undefined) {
    if (!file) throw new BadRequestException('Adjunte el archivo LRE (.csv o .txt)');
    if (!/\.(csv|txt)$/i.test(file.originalname)) throw new BadRequestException('El LRE se carga como .csv o .txt');
    const cat = (await this.catalog()).content;
    const parsed = parseLreFile(file.buffer, cat);
    const rowIssues = parsed.rows.flatMap((r, i) => {
      const asValues: Record<number, string | number | null> = {};
      for (const [k, v] of Object.entries(r)) asValues[Number(k)] = v === '' ? null : v;
      const nums: Record<number, number> = {};
      for (const fl of cat.fields) if (fl.group === 'TOTALES' || fl.group === 'HABERES' || fl.group === 'DESCUENTOS' || fl.group === 'APORTES') nums[fl.code] = Number(r[fl.code] || 0);
      return [...validateRow(asValues, cat).map((x) => `Fila ${i + 2}, ${x.code ?? ''}: ${x.message}`), ...totalsConsistency(nums).map((m) => `Fila ${i + 2}: ${m}`)];
    });
    const m = /^(\d{7,9}[\dK])_(\d{6})\.(csv|txt)$/i.exec(file.originalname);
    return {
      fileName: file.originalname, sha256: sha(file.buffer), rows: parsed.rows.length, catalog: cat.id,
      fileNameOk: !!m, structure: parsed.issues, content: rowIssues.slice(0, 500), contentCount: rowIssues.length,
      ok: !!m && !parsed.issues.length && !rowIssues.length,
      unverified: cat.format.unverified ?? [],
    };
  }

  async emissionFile(id: string, u: U) {
    if (!hasEffectivePermission(u, 'payroll.books.export')) throw new ForbiddenException('Requiere el permiso payroll.books.export');
    const e = await this.prisma.lreEmission.findUnique({ where: { id } });
    if (!e || !e.fileKey) throw new NotFoundException('La emisión no tiene archivo');
    await this.scope.assert([e.legalEntityId]);
    const buffer = readStoredFile(e.fileKey);
    if (sha(buffer) !== e.sha256) throw new ConflictException('El archivo no coincide con su huella registrada: no se entrega');
    return { buffer, name: e.fileName! };
  }

  async emissions(legalEntityId: string, year?: number, month?: number) {
    await this.scope.assert([legalEntityId]);
    return this.prisma.lreEmission.findMany({ where: { legalEntityId, ...(year ? { year } : {}), ...(month ? { month } : {}) }, orderBy: { number: 'desc' }, take: 200, select: { id: true, number: true, kind: true, year: true, month: true, toYear: true, toMonth: true, scope: true, mode: true, status: true, rowCount: true, fileName: true, sha256: true, mappingStatus: true, catalogId: true, rectifies: true, rectificationReason: true, createdBy: true, createdAt: true, issues: true, submissions: { orderBy: { createdAt: 'asc' } } } });
  }

  /** Registro posterior de lo ocurrido en Mi DT, con evidencia documental. Nada se envía a la DT desde GPR. */
  async registerSubmission(emissionId: string, d: { status: string; occurredOn: string; folio?: string; notes: string }, file: { originalname: string; size: number; buffer: Buffer } | undefined, u: U) {
    if (!hasEffectivePermission(u, 'payroll.books.export')) throw new ForbiddenException('Requiere el permiso payroll.books.export');
    const e = await this.prisma.lreEmission.findUnique({ where: { id: emissionId } });
    if (!e || e.kind !== 'EXPORTACION_LRE' || e.status !== 'GENERADO') throw new ConflictException('Solo se registra la presentación de una exportación LRE generada');
    await this.scope.assert([e.legalEntityId]);
    if (!file) throw new BadRequestException('Adjunte la evidencia (comprobante o informe descargado de Mi DT)');
    const { sha256 } = validateFile(file);
    const key = saveFile('lre-evidencias', file.buffer);
    return this.prisma.lreSubmission.create({ data: { emissionId, status: d.status, occurredOn: new Date(`${d.occurredOn}T00:00:00.000Z`), folio: d.folio ?? null, notes: d.notes, evidenceKey: key, evidenceName: file.originalname.slice(0, 255), evidenceSha256: sha256, registeredBy: u.email, registeredByUserId: u.userId } });
  }
}
