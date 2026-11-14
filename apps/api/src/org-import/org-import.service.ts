import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { LegalEntitiesService } from '../legal-entities/legal-entities.service.js';
import { CreateLegalEntityDto } from '../legal-entities/dto/create-legal-entity.dto.js';
import { CostCentersService } from '../cost-centers/cost-centers.service.js';
import { CreateCostCenterDto } from '../cost-centers/dto/create-cost-center.dto.js';
import { APPROVED_LEVELS, OrgUnitsService } from '../org-units/org-units.service.js';
import { CreateOrgUnitDto, OrgLevelsDto } from '../org-units/dto/org-unit.dto.js';
import { PositionCatalogsService } from '../position-catalogs/position-catalogs.service.js';
import { CatalogItemDto } from '../position-catalogs/dto/position-catalog.dto.js';
import { CargosService } from '../cargos/cargos.service.js';
import { CreateCargoDto } from '../cargos/dto/create-cargo.dto.js';
import { PositionsService } from '../positions/positions.service.js';
import { CreatePositionDto } from '../positions/dto/create-position.dto.js';

/**
 * ORG-IMP — Importación de estructuras organizacionales entre ambientes GPR.
 *
 * Paquete «GPR-ESTRUCTURA-1» (JSON): empresa, denominaciones de nivel, centros de costo, unidades,
 * establecimientos (catálogo WORKPLACE), cargos y posiciones, todos referenciados por CÓDIGO.
 *
 * Reglas:
 * - Solo CREA. Nunca modifica ni elimina registros existentes. Única excepción: completa la unidad
 *   responsable de un centro de costo DE LA EMPRESA IMPORTADA cuando está vacía.
 * - Idempotente: lo que ya existe con los mismos datos se reutiliza; si existe con datos distintos
 *   (o el código pertenece a otra empresa) es CONFLICTO y la importación no se ejecuta.
 * - Cada registro se crea con el servicio oficial del módulo correspondiente, validado con el mismo
 *   DTO que la API (mismas reglas de negocio, triggers e historial).
 * - Coherencia interna obligatoria: toda referencia (unidad superior, centro de costo, establecimiento,
 *   cargo) debe resolverse dentro del paquete o, para cargos, en el catálogo existente; nunca hacia
 *   registros de otra empresa.
 * - La ejecución exige la huella (SHA-256) de la previsualización confirmada y queda en la bitácora
 *   de seguridad (IMPORTACION_ESTRUCTURA) con el usuario autenticado.
 */
export const PACKAGE_FORMAT = 'GPR-ESTRUCTURA-1';
const MAX_ITEMS = 5000;

type Str = string | null | undefined;
export interface StructurePackage {
  formato: string;
  generadoEl?: string;
  origen?: string;
  empresa: { code: string; name: string; description?: Str; effectiveFrom: string; employerNature?: Str };
  niveles: Array<{ level: number; name: string; description?: Str }>;
  centrosCosto: Array<{ code: string; name: string; description?: Str; effectiveFrom: string; parentCode?: Str; responsibleUnitCode?: Str; accountingCode?: Str }>;
  unidades: Array<{ code: string; name: string; level: number; parentCode?: Str; description?: Str; effectiveFrom: string; costCenterCode?: Str; location?: Str }>;
  establecimientos: Array<{ code: string; name: string; description?: Str; effectiveFrom: string; unitCode?: Str; attributes?: Record<string, unknown> | null }>;
  cargos: Array<{ code: string; name: string; description?: Str; effectiveFrom: string }>;
  posiciones: Array<{ code: string; title: string; description?: Str; effectiveFrom: string; unitCode: string; cargoCode: string; costCenterCode?: Str; establishmentCode?: Str; workplaceCode?: Str; authorizedSlots?: number | null }>;
}
type Estado = 'CREAR' | 'EXISTE' | 'CONFLICTO';
interface Item { seccion: string; codigo: string; estado: Estado; detalle?: string }
export interface ImportPlan {
  formato: string; huella: string; empresa: { code: string; name: string; existe: boolean };
  resumen: Record<string, { crear: number; existe: number; conflicto: number }>;
  conflictos: Item[]; advertencias: string[]; items: Item[]; ejecutable: boolean;
}
const SECCIONES = ['empresa', 'niveles', 'centrosCosto', 'unidades', 'establecimientos', 'cargos', 'posiciones', 'responsablesCC'] as const;
const day = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const norm = (s: Str) => (s ?? '').trim() || null;

@Injectable()
export class OrgImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly legalEntities: LegalEntitiesService,
    private readonly costCenters: CostCentersService,
    private readonly orgUnits: OrgUnitsService,
    private readonly catalogs: PositionCatalogsService,
    private readonly cargos: CargosService,
    private readonly positions: PositionsService,
  ) {}

  // ── Exportación ─────────────────────────────────────────────────────────────────────────
  async exportPackage(legalEntityId: string, user: AuthenticatedUser, excludePrefix = 'PRUEBA'): Promise<StructurePackage> {
    const le = await this.prisma.legalEntity.findUnique({ where: { id: legalEntityId } });
    if (!le) throw new NotFoundException('Empresa no encontrada');
    await this.assertScope(user, le.id);
    const skip = (code: Str) => !!excludePrefix && !!code && code.toUpperCase().startsWith(excludePrefix.toUpperCase());
    const [labels, ccs, units, wps, positions] = await Promise.all([
      this.prisma.orgLevelLabel.findMany({ where: { legalEntityId: le.id }, orderBy: { level: 'asc' } }),
      this.prisma.costCenter.findMany({ where: { legalEntityId: le.id }, orderBy: { code: 'asc' } }),
      this.prisma.department.findMany({ where: { legalEntityId: le.id, status: 'ACTIVE' }, orderBy: [{ level: 'asc' }, { code: 'asc' }] }),
      this.prisma.positionCatalogItem.findMany({ where: { legalEntityId: le.id, catalogType: 'WORKPLACE' }, orderBy: { code: 'asc' } }),
      this.prisma.position.findMany({ where: { legalEntityId: le.id }, orderBy: { code: 'asc' } }),
    ]);
    const uCode = new Map(units.map((u) => [u.id, u.code]));
    const ccCode = new Map(ccs.map((c) => [c.id, c.code]));
    const wpCode = new Map(wps.map((w) => [w.id, w.code]));
    const pos = positions.filter((p) => p.code && p.cargoId && !skip(p.code) && uCode.get(p.departmentId));
    const cargoRows = await this.prisma.cargo.findMany({ where: { id: { in: [...new Set(pos.map((p) => p.cargoId!))] } }, orderBy: { code: 'asc' } });
    const cargoCode = new Map(cargoRows.map((c) => [c.id, c.code]));
    // Centros de costo en orden padre → hijo.
    const ccOrdered: typeof ccs = []; const pending = ccs.filter((c) => !skip(c.code)); const done = new Set<string>();
    while (pending.length) {
      const i = pending.findIndex((c) => !c.parentId || done.has(c.parentId) || !ccCode.has(c.parentId));
      if (i < 0) throw new BadRequestException('Jerarquía circular de centros de costo');
      const [c] = pending.splice(i, 1); ccOrdered.push(c); done.add(c.id);
    }
    const unitsOut = units.filter((u) => u.code && !skip(u.code));
    const exported = new Set(unitsOut.map((u) => u.code!));
    return {
      formato: PACKAGE_FORMAT, generadoEl: new Date().toISOString(), origen: `${le.code} · ${le.name}`,
      empresa: { code: le.code, name: le.name, description: le.description, effectiveFrom: day(le.effectiveFrom)!, employerNature: le.employerNature },
      niveles: labels.map((l) => ({ level: l.level, name: l.name, description: l.description })),
      centrosCosto: ccOrdered.map((c) => ({ code: c.code, name: c.name, description: c.description, effectiveFrom: day(c.effectiveFrom)!, parentCode: c.parentId ? ccCode.get(c.parentId) ?? null : null, responsibleUnitCode: c.responsibleUnitId ? uCode.get(c.responsibleUnitId) ?? null : null, accountingCode: c.accountingCode })),
      unidades: unitsOut.map((u) => ({ code: u.code!, name: u.name, level: u.level, parentCode: u.parentId ? uCode.get(u.parentId) ?? null : null, description: u.description, effectiveFrom: day(u.effectiveFrom ?? le.effectiveFrom)!, costCenterCode: u.costCenterId ? ccCode.get(u.costCenterId) ?? null : null, location: u.location })),
      establecimientos: wps.filter((w) => !skip(w.code)).map((w) => {
        const attrs = (w.attributes ?? null) as Record<string, unknown> | null;
        const unitId = typeof attrs?.unidadOrganizacionalId === 'string' ? attrs.unidadOrganizacionalId : null;
        const { unidadOrganizacionalId: _omit, ...rest } = attrs ?? {};
        return { code: w.code, name: w.name, description: w.description, effectiveFrom: day(w.effectiveFrom)!, unitCode: (unitId && uCode.get(unitId)) || (typeof attrs?.unidadOrganizacionalCodigo === 'string' && exported.has(attrs.unidadOrganizacionalCodigo) ? attrs.unidadOrganizacionalCodigo : null), attributes: attrs ? rest : null };
      }),
      cargos: cargoRows.map((c) => ({ code: c.code, name: c.name, description: c.description, effectiveFrom: day(c.effectiveFrom)! })),
      posiciones: pos.map((p) => ({ code: p.code!, title: p.title, description: p.description, effectiveFrom: day(p.effectiveFrom)!, unitCode: uCode.get(p.departmentId)!, cargoCode: cargoCode.get(p.cargoId!)!, costCenterCode: p.costCenterId ? ccCode.get(p.costCenterId) ?? null : null, establishmentCode: p.establishmentId ? wpCode.get(p.establishmentId) ?? null : null, workplaceCode: p.workplaceId ? wpCode.get(p.workplaceId) ?? null : null, authorizedSlots: p.authorizedSlots })),
    };
  }

  // ── Previsualización ────────────────────────────────────────────────────────────────────
  async preview(raw: unknown, user: AuthenticatedUser): Promise<ImportPlan> {
    const pkg = this.parse(raw);
    return this.plan(pkg, user);
  }

  // ── Ejecución ──────────────────────────────────────────────────────────────────────────
  async apply(raw: unknown, confirmHash: string, user: AuthenticatedUser) {
    const pkg = this.parse(raw);
    const plan = await this.plan(pkg, user);
    if (!confirmHash || confirmHash !== plan.huella) throw new BadRequestException('El paquete no coincide con la previsualización confirmada: vuelva a previsualizar');
    if (!plan.ejecutable) throw new ConflictException({ message: 'La importación tiene conflictos y no se ejecutó', conflictos: plan.conflictos });
    const email = user.email;
    const stats = { creados: 0, reutilizados: 0, completados: 0 };
    await this.audit(user, 'IMPORTACION_ESTRUCTURA_INICIO', { empresa: pkg.empresa.code, huella: plan.huella, resumen: plan.resumen });

    // Empresa
    let le = await this.prisma.legalEntity.findUnique({ where: { code: pkg.empresa.code } });
    if (le) stats.reutilizados++;
    else {
      const dto = await this.dto(CreateLegalEntityDto, { code: pkg.empresa.code, name: pkg.empresa.name, description: norm(pkg.empresa.description) ?? undefined, effectiveFrom: pkg.empresa.effectiveFrom, ...(norm(pkg.empresa.employerNature) ? { employerNature: pkg.empresa.employerNature } : {}) }, 'empresa');
      le = await this.legalEntities.create(dto, email); stats.creados++;
    }
    // Denominaciones de nivel (solo si faltan)
    if (pkg.niveles.length) {
      const cur = await this.prisma.orgLevelLabel.findMany({ where: { legalEntityId: le.id } });
      if (pkg.niveles.every((n) => cur.some((c) => c.level === n.level && c.name === n.name))) stats.reutilizados++;
      else {
        const dto = await this.dto(OrgLevelsDto, { legalEntityId: le.id, levels: pkg.niveles.map((n) => ({ level: n.level, name: n.name, ...(norm(n.description) ? { description: n.description } : {}) })) }, 'niveles');
        await this.orgUnits.saveLevels(dto, user); stats.creados++;
      }
    }
    // Centros de costo (sin unidad responsable; se completa al final)
    const ccId = new Map<string, string>();
    for (const c of pkg.centrosCosto) {
      const ex = await this.prisma.costCenter.findUnique({ where: { code: c.code } });
      if (ex) { ccId.set(c.code, ex.id); stats.reutilizados++; continue; }
      const dto = await this.dto(CreateCostCenterDto, { code: c.code, name: c.name, description: norm(c.description) ?? undefined, effectiveFrom: c.effectiveFrom, legalEntityId: le.id, ...(c.parentCode ? { parentId: ccId.get(c.parentCode) } : {}), ...(norm(c.accountingCode) ? { accountingCode: c.accountingCode } : {}) }, `centro de costo ${c.code}`);
      const r = await this.costCenters.create(dto, email); ccId.set(c.code, r!.id); stats.creados++;
    }
    // Unidades (padre antes que hijo)
    const uId = new Map<string, string>();
    for (const u of this.unitsInOrder(pkg)) {
      const ex = await this.prisma.department.findUnique({ where: { code: u.code } });
      if (ex) { uId.set(u.code, ex.id); stats.reutilizados++; continue; }
      const dto = await this.dto(CreateOrgUnitDto, { legalEntityId: le.id, level: u.level, ...(u.parentCode ? { parentId: uId.get(u.parentCode) } : {}), code: u.code, name: u.name, ...(norm(u.description) ? { description: u.description } : {}), effectiveFrom: u.effectiveFrom, ...(u.costCenterCode ? { costCenterId: ccId.get(u.costCenterCode) } : {}), ...(norm(u.location) ? { location: u.location } : {}), reason: `Importación de estructura (${pkg.empresa.code})` }, `unidad ${u.code}`);
      const r = await this.orgUnits.create(dto, user); uId.set(u.code, (r as { id: string }).id); stats.creados++;
    }
    // Establecimientos
    const wId = new Map<string, string>();
    for (const w of pkg.establecimientos) {
      const ex = await this.prisma.positionCatalogItem.findFirst({ where: { catalogType: 'WORKPLACE', code: w.code, legalEntityId: le.id } });
      if (ex) { wId.set(w.code, ex.id); stats.reutilizados++; continue; }
      const attributes = { ...(w.attributes ?? {}), ...(w.unitCode ? { unidadOrganizacionalCodigo: w.unitCode, unidadOrganizacionalId: uId.get(w.unitCode) } : {}) };
      const dto = await this.dto(CatalogItemDto, { code: w.code, name: w.name, ...(norm(w.description) ? { description: w.description } : {}), legalEntityId: le.id, effectiveFrom: w.effectiveFrom, attributes }, `establecimiento ${w.code}`);
      const r = await this.catalogs.create('WORKPLACE', dto, email); wId.set(w.code, r!.id); stats.creados++;
    }
    // Unidad responsable de los centros de costo de esta empresa (solo si está vacía)
    for (const c of pkg.centrosCosto) {
      if (!c.responsibleUnitCode) continue;
      const cc = await this.prisma.costCenter.findUnique({ where: { code: c.code } });
      const target = uId.get(c.responsibleUnitCode);
      if (!cc || cc.legalEntityId !== le.id || !target) continue;
      if (cc.responsibleUnitId === target) { stats.reutilizados++; continue; }
      if (cc.responsibleUnitId) continue; // nunca reemplaza un responsable existente (la previsualización ya lo informa)
      await this.costCenters.update(cc.id, { responsibleUnitId: target }, email); stats.completados++;
    }
    // Cargos (catálogo común: se reutilizan por código)
    const cId = new Map<string, string>();
    for (const c of pkg.cargos) {
      const ex = await this.prisma.cargo.findUnique({ where: { code: c.code } });
      if (ex) { cId.set(c.code, ex.id); stats.reutilizados++; continue; }
      const dto = await this.dto(CreateCargoDto, { code: c.code, name: c.name, ...(norm(c.description) ? { description: c.description } : {}), effectiveFrom: c.effectiveFrom }, `cargo ${c.code}`);
      const r = await this.cargos.create(dto, email); cId.set(c.code, r.id); stats.creados++;
    }
    // Posiciones
    for (const p of pkg.posiciones) {
      const ex = await this.prisma.position.findFirst({ where: { code: p.code, legalEntityId: le.id } });
      if (ex) { stats.reutilizados++; continue; }
      const dto = await this.dto(CreatePositionDto, {
        code: p.code, title: p.title, ...(norm(p.description) ? { description: p.description } : {}), effectiveFrom: p.effectiveFrom,
        departmentId: uId.get(p.unitCode), cargoId: cId.get(p.cargoCode),
        ...(p.costCenterCode ? { costCenterId: ccId.get(p.costCenterCode) } : {}),
        ...(p.establishmentCode ? { establishmentId: wId.get(p.establishmentCode) } : {}),
        ...(p.workplaceCode ? { workplaceId: wId.get(p.workplaceCode) } : {}),
        ...(p.authorizedSlots ? { authorizedSlots: p.authorizedSlots } : {}),
        reason: `Importación de estructura (${pkg.empresa.code})`,
      }, `posición ${p.code}`);
      await this.positions.create(dto, email, user); stats.creados++;
    }
    await this.audit(user, 'IMPORTACION_ESTRUCTURA', { empresa: pkg.empresa.code, huella: plan.huella, ...stats });
    return { ok: true, empresa: { id: le.id, code: le.code, name: le.name }, ...stats, verificacion: await this.plan(pkg, user).then((p) => p.resumen) };
  }

  // ── Plan (lectura) ───────────────────────────────────────────────────────────────────
  private async plan(pkg: StructurePackage, user: AuthenticatedUser): Promise<ImportPlan> {
    const items: Item[] = []; const warn: string[] = [];
    const add = (seccion: string, codigo: string, estado: Estado, detalle?: string) => items.push({ seccion, codigo, estado, ...(detalle ? { detalle } : {}) });
    const diff = (pairs: Array<[string, unknown, unknown]>) => pairs.filter(([, a, b]) => (a ?? null) !== (b ?? null)).map(([f, a, b]) => `${f}: existe «${a ?? ''}», paquete «${b ?? ''}»`).join('; ');

    const le = await this.prisma.legalEntity.findUnique({ where: { code: pkg.empresa.code } });
    if (le) {
      await this.assertScope(user, le.id);
      const d = diff([['nombre', le.name, pkg.empresa.name]]);
      add('empresa', le.code, d ? 'CONFLICTO' : 'EXISTE', d || undefined);
    } else add('empresa', pkg.empresa.code, 'CREAR');
    const leId = le?.id ?? null;

    // Niveles
    if (pkg.niveles.length) {
      const cur = leId ? await this.prisma.orgLevelLabel.findMany({ where: { legalEntityId: leId } }) : [];
      const clash = pkg.niveles.filter((n) => cur.some((c) => c.level === n.level && c.name !== n.name));
      if (clash.length) add('niveles', 'ORG_N', 'CONFLICTO', clash.map((n) => `N${n.level}: existe «${cur.find((c) => c.level === n.level)!.name}», paquete «${n.name}»`).join('; '));
      else add('niveles', 'ORG_N', pkg.niveles.every((n) => cur.some((c) => c.level === n.level)) ? 'EXISTE' : 'CREAR');
    }
    // Centros de costo
    const ccRows = await this.prisma.costCenter.findMany({ where: { code: { in: pkg.centrosCosto.map((c) => c.code) } } });
    const ccByCode = new Map(ccRows.map((c) => [c.code, c]));
    const ccIdToCode = new Map(ccRows.map((c) => [c.id, c.code]));
    for (const c of pkg.centrosCosto) {
      const ex = ccByCode.get(c.code);
      if (!ex) { add('centrosCosto', c.code, 'CREAR'); continue; }
      if (ex.legalEntityId !== leId) { add('centrosCosto', c.code, 'CONFLICTO', 'el código ya pertenece a otra empresa'); continue; }
      const d = diff([['nombre', ex.name, c.name], ['superior', ex.parentId ? ccIdToCode.get(ex.parentId) ?? '(otro)' : null, c.parentCode ?? null]]);
      add('centrosCosto', c.code, d ? 'CONFLICTO' : 'EXISTE', d || undefined);
    }
    // Unidades
    const uRows = await this.prisma.department.findMany({ where: { code: { in: pkg.unidades.map((u) => u.code) } } });
    const uByCode = new Map(uRows.map((u) => [u.code!, u]));
    const uIdToCode = new Map(uRows.map((u) => [u.id, u.code]));
    for (const u of pkg.unidades) {
      const ex = uByCode.get(u.code);
      if (!ex) { add('unidades', u.code, 'CREAR'); continue; }
      if (ex.legalEntityId !== leId) { add('unidades', u.code, 'CONFLICTO', 'el código ya pertenece a otra empresa'); continue; }
      const d = diff([['nombre', ex.name, u.name], ['nivel', ex.level, u.level], ['superior', ex.parentId ? uIdToCode.get(ex.parentId) ?? '(otra)' : null, u.parentCode ?? null], ['centro de costo', ex.costCenterId ? ccIdToCode.get(ex.costCenterId) ?? '(otro)' : null, u.costCenterCode ?? null]]);
      add('unidades', u.code, d ? 'CONFLICTO' : 'EXISTE', d || undefined);
    }
    // Establecimientos
    const wRows = leId ? await this.prisma.positionCatalogItem.findMany({ where: { catalogType: 'WORKPLACE', legalEntityId: leId, code: { in: pkg.establecimientos.map((w) => w.code) } } }) : [];
    for (const w of pkg.establecimientos) {
      const ex = wRows.find((r) => r.code === w.code);
      if (!ex) { add('establecimientos', w.code, 'CREAR'); continue; }
      const d = diff([['nombre', ex.name, w.name]]);
      add('establecimientos', w.code, d ? 'CONFLICTO' : 'EXISTE', d || undefined);
    }
    // Responsables de centros de costo
    for (const c of pkg.centrosCosto) {
      if (!c.responsibleUnitCode) continue;
      const ex = ccByCode.get(c.code);
      if (!ex || !ex.responsibleUnitId) { add('responsablesCC', c.code, 'CREAR'); continue; }
      const cur = uIdToCode.get(ex.responsibleUnitId) ?? (await this.prisma.department.findUnique({ where: { id: ex.responsibleUnitId }, select: { code: true } }))?.code ?? '(otra)';
      add('responsablesCC', c.code, cur === c.responsibleUnitCode ? 'EXISTE' : 'CONFLICTO', cur === c.responsibleUnitCode ? undefined : `unidad responsable actual «${cur}», paquete «${c.responsibleUnitCode}»`);
    }
    // Cargos (catálogo común)
    const cRows = await this.prisma.cargo.findMany({ where: { code: { in: pkg.cargos.map((c) => c.code) } } });
    for (const c of pkg.cargos) {
      const ex = cRows.find((r) => r.code === c.code);
      if (!ex) { add('cargos', c.code, 'CREAR'); continue; }
      const d = diff([['nombre', ex.name, c.name]]);
      add('cargos', c.code, d ? 'CONFLICTO' : 'EXISTE', d || undefined);
      if (!d) warn.push(`El cargo ${c.code} ya existe en el catálogo común y se reutilizará`);
    }
    // Posiciones
    const pRows = await this.prisma.position.findMany({ where: { code: { in: pkg.posiciones.map((p) => p.code) } } });
    for (const p of pkg.posiciones) {
      const ex = pRows.find((r) => r.code === p.code && r.legalEntityId === leId);
      if (!ex) { add('posiciones', p.code, pRows.some((r) => r.code === p.code && r.legalEntityId !== leId) ? 'CONFLICTO' : 'CREAR', pRows.some((r) => r.code === p.code && r.legalEntityId !== leId) ? 'el código ya existe en otra empresa' : undefined); continue; }
      const d = diff([['título', ex.title, p.title], ['unidad', uIdToCode.get(ex.departmentId) ?? '(otra)', p.unitCode]]);
      add('posiciones', p.code, d ? 'CONFLICTO' : 'EXISTE', d || undefined);
    }
    const resumen = Object.fromEntries(SECCIONES.map((s) => [s, { crear: 0, existe: 0, conflicto: 0 }]));
    for (const it of items) resumen[it.seccion][it.estado === 'CREAR' ? 'crear' : it.estado === 'EXISTE' ? 'existe' : 'conflicto']++;
    const conflictos = items.filter((i) => i.estado === 'CONFLICTO');
    if (!pkg.empresa.description) warn.push('La empresa no trae descripción');
    warn.push('La importación no crea colaboradores, contratos, liquidaciones ni permisos; solo estructura.');
    return { formato: PACKAGE_FORMAT, huella: this.hash(pkg), empresa: { code: pkg.empresa.code, name: pkg.empresa.name, existe: !!le }, resumen, conflictos, advertencias: [...new Set(warn)], items, ejecutable: conflictos.length === 0 };
  }

  // ── Validación del paquete ───────────────────────────────────────────────────────────
  private parse(raw: unknown): StructurePackage {
    const p = raw as StructurePackage;
    const bad = (m: string) => { throw new BadRequestException(`Paquete inválido: ${m}`); };
    if (!p || typeof p !== 'object') bad('se esperaba un objeto JSON');
    if (p.formato !== PACKAGE_FORMAT) bad(`formato «${String(p.formato)}» no soportado (se espera ${PACKAGE_FORMAT})`);
    if (!p.empresa?.code || !p.empresa?.name || !p.empresa?.effectiveFrom) bad('faltan los datos de la empresa (código, nombre, vigencia)');
    for (const k of ['niveles', 'centrosCosto', 'unidades', 'establecimientos', 'cargos', 'posiciones'] as const) {
      if (p[k] === undefined) (p as unknown as Record<string, unknown[]>)[k] = [];
      if (!Array.isArray(p[k])) bad(`«${k}» debe ser una lista`);
    }
    const total = p.niveles.length + p.centrosCosto.length + p.unidades.length + p.establecimientos.length + p.cargos.length + p.posiciones.length;
    if (total > MAX_ITEMS) bad(`demasiados registros (${total}; máximo ${MAX_ITEMS})`);
    const dup = (list: Array<{ code: string }>, what: string) => { const s = new Set<string>(); for (const x of list) { if (!x?.code || typeof x.code !== 'string') bad(`${what} sin código`); if (s.has(x.code)) bad(`${what} con código repetido ${x.code}`); s.add(x.code); } return s; };
    const cc = dup(p.centrosCosto, 'centro de costo'); const un = dup(p.unidades, 'unidad'); const wp = dup(p.establecimientos, 'establecimiento'); const ca = dup(p.cargos, 'cargo'); dup(p.posiciones, 'posición');
    const lv = new Set<number>(); for (const n of p.niveles) { if (!Number.isInteger(n.level) || n.level < 1 || n.level > APPROVED_LEVELS) bad(`nivel ${n.level} fuera del modelo aprobado (1 a ${APPROVED_LEVELS})`); if (lv.has(n.level)) bad(`nivel ${n.level} repetido`); lv.add(n.level); }
    for (const c of p.centrosCosto) { if (c.parentCode && !cc.has(c.parentCode)) bad(`el centro de costo ${c.code} depende de ${c.parentCode}, que no está en el paquete`); if (c.responsibleUnitCode && !un.has(c.responsibleUnitCode)) bad(`el centro de costo ${c.code} tiene como responsable la unidad ${c.responsibleUnitCode}, que no está en el paquete`); }
    const byCode = new Map(p.unidades.map((u) => [u.code, u]));
    for (const u of p.unidades) {
      if (!Number.isInteger(u.level) || u.level < 1 || u.level > APPROVED_LEVELS) bad(`la unidad ${u.code} tiene nivel ${u.level} fuera del modelo aprobado (1 a ${APPROVED_LEVELS})`);
      if (u.level === 1 && u.parentCode) bad(`la unidad ${u.code} es de nivel 1 y no puede tener unidad superior`);
      if (u.level > 1) { const par = u.parentCode ? byCode.get(u.parentCode) : undefined; if (!par) bad(`la unidad ${u.code} (nivel ${u.level}) requiere una unidad superior incluida en el paquete`); else if (par.level !== u.level - 1) bad(`la unidad ${u.code} (nivel ${u.level}) depende de ${par.code} (nivel ${par.level})`); }
      if (u.costCenterCode && !cc.has(u.costCenterCode)) bad(`la unidad ${u.code} usa el centro de costo ${u.costCenterCode}, que no está en el paquete`);
    }
    for (const w of p.establecimientos) if (w.unitCode && !un.has(w.unitCode)) bad(`el establecimiento ${w.code} se vincula a la unidad ${w.unitCode}, que no está en el paquete`);
    for (const x of p.posiciones) {
      if (!un.has(x.unitCode)) bad(`la posición ${x.code} pertenece a la unidad ${x.unitCode}, que no está en el paquete`);
      if (!ca.has(x.cargoCode)) bad(`la posición ${x.code} usa el cargo ${x.cargoCode}, que no está en el paquete`);
      if (x.costCenterCode && !cc.has(x.costCenterCode)) bad(`la posición ${x.code} usa el centro de costo ${x.costCenterCode}, que no está en el paquete`);
      for (const k of ['establishmentCode', 'workplaceCode'] as const) if (x[k] && !wp.has(x[k]!)) bad(`la posición ${x.code} usa el establecimiento ${x[k]}, que no está en el paquete`);
    }
    // Sin ciclos: cada unidad depende de una de nivel inmediatamente superior (validado arriba).
    return p;
  }

  private unitsInOrder(p: StructurePackage) {
    return [...p.unidades].sort((a, b) => a.level - b.level || a.code.localeCompare(b.code));
  }

  /** Valida con el mismo DTO (class-validator) que usa la API para ese registro. */
  private async dto<T extends object>(cls: new () => T, plain: Record<string, unknown>, what: string): Promise<T> {
    const inst = plainToInstance(cls, plain, { enableImplicitConversion: true });
    const errors = await validate(inst, { whitelist: true });
    if (errors.length) throw new BadRequestException(`Datos inválidos en ${what}: ${errors.flatMap((e) => Object.values(e.constraints ?? {})).join('; ')}`);
    return inst;
  }

  private hash(pkg: StructurePackage) {
    const { generadoEl: _g, ...stable } = pkg;
    return createHash('sha256').update(JSON.stringify(stable)).digest('hex');
  }

  /** Mismo criterio de alcance que Estructura/Posiciones: ADMIN heredado sin restricción; si no, según sus empresas. */
  private async assertScope(user: AuthenticatedUser, legalEntityId: string) {
    if (user.role === 'ADMIN') return;
    const rows = await this.prisma.userLegalEntityScope.findMany({ where: { userId: user.userId }, select: { legalEntityId: true } });
    if (rows.length && !rows.some((r) => r.legalEntityId === legalEntityId)) throw new ForbiddenException('No tiene acceso a la estructura de esta empresa');
  }

  private audit(user: AuthenticatedUser, action: string, detail: Record<string, unknown>) {
    return this.prisma.securityAuditLog.create({ data: { action, targetUserId: user.userId, targetEmail: user.email, performedById: user.userId, performedBy: user.email, detail: detail as object } });
  }
}
