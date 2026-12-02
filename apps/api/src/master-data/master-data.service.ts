import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { workbook, type Cell } from '../common/utils/xlsx.js';
import { excelDate, readSheet, type ReadCell } from '../common/utils/xlsx-reader.js';
import { BY_KEY, CATEGORIES, granularAllows, MAINTAINERS, OPS, type MaintainerDef, type Op } from './registry.js';
import { RouteIndex } from './route-index.service.js';
import { inScope, masterScope } from './scope.js';
import { todayCivil } from '../common/time/time.js';

type Col = { name: string; type: string; udt: string; nullable: boolean; hasDefault: boolean; enumValues: string[] | null; ref: { table: string; hasCode: boolean; hasStatus: 'status' | 'isActive' | null } | null };
type Capabilities = Record<Op, boolean>;
export type ImportMode = 'CREATE' | 'UPSERT';
export interface PreviewRow { fila: number; accion: 'CREAR' | 'ACTUALIZAR' | 'ERROR'; codigo: string | null; id: string | null; payload: Record<string, unknown>; errores: string[] }

const TECH = new Set(['id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy']);
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const LABELS: Record<string, string> = {
  code: 'Código', name: 'Denominación', description: 'Descripción', effectiveFrom: 'Vigencia desde', effectiveTo: 'Vigencia hasta', status: 'Estado',
  isActive: 'Activo', legalEntityId: 'Empresa', parentId: 'Superior', occupationalFamilyId: 'Familia ocupacional', classificationId: 'Clasificación del cargo',
  responsibilityLevelId: 'Nivel de responsabilidad', professionalCategoryId: 'Categoría profesional', competencyProfileId: 'Perfil de competencias',
  educationRequirements: 'Requisitos de formación', competencies: 'Competencias', accountingCode: 'Cuenta contable', responsibleUnitId: 'Unidad responsable',
  gradeId: 'Grado', currency: 'Moneda', minValue: 'Valor mínimo', referenceValue: 'Valor referencial', maxValue: 'Valor máximo', periodicity: 'Periodicidad',
  referenceWeeklyHours: 'Jornada de referencia (horas)', laborRegimeId: 'Régimen jurídico', regionId: 'Región', countryId: 'País', rut: 'RUT',
  legalName: 'Razón social', tradeName: 'Nombre de fantasía', sortOrder: 'Orden', location: 'Ubicación',
  administrativeEntityId: 'Entidad administradora', facilityTypeId: 'Tipo de establecimiento', communeId: 'Comuna', healthServiceId: 'Servicio de salud',
  divisionId: 'División', businessUnitId: 'Unidad de negocio',
};
const label = (c: string) => LABELS[c] ?? c;
const TABLES: Record<string, string> = {
  Contract: 'contratos', ContractAnnex: 'anexos de contrato', Position: 'posiciones', Cargo: 'cargos', CostCenter: 'centros de costo', Department: 'unidades organizacionales',
  Employee: 'fichas de colaboradores', EmployeeBankAccount: 'cuentas bancarias de colaboradores', EmployeeAddress: 'domicilios de colaboradores', EmployeePhone: 'teléfonos de colaboradores',
  EmployeeEvent: 'eventos de colaboradores', EmployeeAfp: 'afiliaciones AFP', HealthAffiliation: 'afiliaciones de salud', SalaryBand: 'bandas salariales', PositionCatalogItem: 'elementos de catálogo',
  PayrollDataRecord: 'datos de nómina', PayrollResultContract: 'liquidaciones', hon_contrato: 'contratos de honorarios', lre_prestacion: 'prestaciones LRE', Region: 'regiones', Commune: 'comunas',
  CargoCatalogItem: 'cargos (competencias o requisitos de formación)', ContractType: 'tipos de contrato', StaffCategory: 'estamentos', EventReason: 'motivos de evento', LegalEntity: 'entidades legales', SectorProfile: 'perfiles sectoriales',
};
const tableLabel = (t: string) => TABLES[t] ?? t;
const today = () => todayCivil();

/**
 * MNT-01 — Servicio transversal de mantenedores: capacidades por usuario, dependencias, eliminación definitiva
 * controlada, exportación filtrada, plantilla, validación e informe de importación.
 * El alta y la modificación de registros (también en la importación) usan SIEMPRE los endpoints oficiales de cada
 * módulo: mismas validaciones, permisos, bitácora y servicios que el mantenedor.
 */
@Injectable()
export class MasterDataService {
  private colCache = new Map<string, Col[]>();
  private previews = new Map<string, { user: string; key: string; mode: ImportMode; rows: number; at: number; hash: string }>();
  constructor(private readonly prisma: PrismaService, private readonly routes: RouteIndex) {}

  // ── Capacidades ──────────────────────────────────────────────────────────────────────
  def(key: string): MaintainerDef {
    const d = BY_KEY.get(key);
    if (!d) throw new NotFoundException(`Mantenedor desconocido: ${key}`);
    return d;
  }

  capabilities(user: AuthenticatedUser, d: MaintainerDef): Capabilities {
    const legacy = (m: string, p: string) => this.routes.legacyAllows(user, m, p);
    const g = (op: Op) => granularAllows(user, d, op);
    const r = d.resource, x = `${r}/__id__`;
    const orgDelete = (mode: string) => legacy('POST', `org-objects/${d.key === 'cargos' ? 'cargo' : d.key === 'cost-centers' ? 'costCenter' : 'workplace'}/__id__/execute`) || (mode === 'DELETE' ? g('delete') : g('status'));
    const view = legacy('GET', r) || g('view');
    const create = legacy('POST', r) || g('create');
    const update = legacy('PATCH', x) || legacy('PUT', x) || g('update');
    const status = legacy('PATCH', x) || (d.deleteDeactivates && legacy('DELETE', x)) || g('status');
    const del = d.deleteMode === 'org' ? orgDelete('DELETE') : legacy('DELETE', x) || g('delete');
    return {
      view, create: view && create, update: view && update, status: view && status, delete: view && del,
      // Nuevas capacidades: solo con el permiso explícito (no se conceden implícitamente a ningún rol, tampoco a ADMIN).
      import: view && !!d.importable && create && g('import'), export: view && g('export'),
    };
  }

  registry(user: AuthenticatedUser) {
    const maintainers = MAINTAINERS.map((d) => ({
      key: d.key, label: d.label, category: d.category, categoryLabel: CATEGORIES[d.category].label, dataClass: d.dataClass, resource: `/${d.resource}`,
      sensitive: !!d.sensitive, deleteMode: d.deleteMode, deleteDeactivates: !!d.deleteDeactivates, importable: !!d.importable, route: d.route ?? null,
      can: this.capabilities(user, d),
      permisos: Object.fromEntries(OPS.map((op) => [op, `masterdata.${d.category}.${op}`])),
    })).filter((m) => m.can.view);
    return { categories: Object.entries(CATEGORIES).map(([key, v]) => ({ key, ...v })).sort((a, b) => a.order - b.order), maintainers };
  }

  private need(user: AuthenticatedUser, d: MaintainerDef, op: Op) {
    if (!this.capabilities(user, d)[op]) {
      const why = op === 'import' || op === 'export' ? ` (requiere el permiso explícito masterdata.${d.category}.${op}, asignable en Seguridad → Define Roles y perfiles)` : '';
      throw new ForbiddenException(`No tiene autorización para ${({ view: 'consultar', create: 'crear en', update: 'modificar', delete: 'eliminar en', status: 'cambiar el estado en', import: 'importar en', export: 'exportar' } as Record<Op, string>)[op]} «${d.label}»${why}`);
    }
  }

  // ── Introspección del esquema real ───────────────────────────────────────────────────
  private async columns(table: string): Promise<Col[]> {
    const hit = this.colCache.get(table); if (hit) return hit;
    const cols = await this.prisma.$queryRawUnsafe<Array<{ name: string; type: string; udt: string; nullable: string; def: string | null }>>(
      `select column_name as name, data_type as type, udt_name as udt, is_nullable as nullable, column_default as def from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position`, table);
    const fks = await this.prisma.$queryRawUnsafe<Array<{ col: string; ref: string }>>(
      `select a.attname as col, ct.relname as ref from pg_constraint c join pg_class cl on cl.oid = c.conrelid join pg_class ct on ct.oid = c.confrelid join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1] where c.contype = 'f' and cl.relname = $1 and array_length(c.conkey, 1) = 1`, table);
    const out: Col[] = [];
    for (const c of cols) {
      let enumValues: string[] | null = null;
      if (c.type === 'USER-DEFINED') enumValues = (await this.prisma.$queryRawUnsafe<Array<{ v: string }>>(`select e.enumlabel v from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = $1 order by e.enumsortorder`, c.udt)).map((r) => r.v);
      const fk = fks.find((f) => f.col === c.name);
      let ref: Col['ref'] = null;
      if (fk) {
        const rc = await this.prisma.$queryRawUnsafe<Array<{ name: string }>>(`select column_name as name from information_schema.columns where table_schema = 'public' and table_name = $1`, fk.ref);
        const names = new Set(rc.map((r) => r.name));
        ref = { table: fk.ref, hasCode: names.has('code'), hasStatus: names.has('status') ? 'status' : names.has('isActive') ? 'isActive' : null };
      }
      out.push({ name: c.name, type: c.type, udt: c.udt, nullable: c.nullable === 'YES', hasDefault: c.def !== null, enumValues, ref });
    }
    this.colCache.set(table, out);
    return out;
  }
  private async dataColumns(d: MaintainerDef) {
    const ex = new Set([...(d.importExclude ?? []), ...Object.keys(d.fixed ?? {})]);
    const base = (await this.columns(d.table)).filter((c) => !TECH.has(c.name) && !c.name.startsWith('legacy') && !ex.has(c.name) && c.type !== 'jsonb' && c.type !== 'bytea');
    // Asociaciones múltiples (columnas virtuales con códigos separados por «;»).
    const links: Col[] = Object.entries(d.links ?? {}).map(([name, l]) => ({ name, type: 'array', udt: '', nullable: true, hasDefault: true, enumValues: null, ref: { table: l.refTable, hasCode: true, hasStatus: 'status' } }));
    return [...base, ...links];
  }
  private refFilterOf(d: MaintainerDef, col: string) { return d.links?.[col]?.refFilter ?? d.refFilters?.[col]; }
  private linkLabel(d: MaintainerDef, col: string) { return d.links?.[col]?.label ?? d.colLabels?.[col] ?? label(col);
  }
  private fixedWhere(d: MaintainerDef, startAt: number) {
    const keys = Object.keys(d.fixed ?? {});
    return { sql: keys.map((k, i) => `${q(k)} = $${startAt + i}`).join(' and '), params: keys.map((k) => d.fixed![k]) };
  }
  /** Empresas del usuario (null = sin restricción). Regla obligatoria común: master-data/scope.ts. */
  scope(user: AuthenticatedUser): Promise<string[] | null> { return masterScope(this.prisma, user); }

  // ── Empresa de cada registro (alcance) ───────────────────────────────────────────────
  private modeCache = new Map<string, { mode: 'self' | 'column' | 'via' | 'none'; col?: string; ref?: string; refSelf?: boolean }>();
  /** Cómo se determina la empresa de una fila: la propia entidad legal, su columna legalEntityId o una referencia. */
  async companyMode(table: string) {
    const hit = this.modeCache.get(table); if (hit) return hit;
    let m: { mode: 'self' | 'column' | 'via' | 'none'; col?: string; ref?: string; refSelf?: boolean } = { mode: 'none' };
    if (table === 'LegalEntity') m = { mode: 'self' };
    else {
      const cols = await this.columns(table);
      if (cols.some((c) => c.name === 'legalEntityId')) m = { mode: 'column' };
      else for (const c of cols) {
        if (!c.ref) continue;
        if (c.ref.table === 'LegalEntity') { m = { mode: 'via', col: c.name, ref: 'LegalEntity', refSelf: true }; break; }
        if ((await this.columns(c.ref.table)).some((x) => x.name === 'legalEntityId')) { m = { mode: 'via', col: c.name, ref: c.ref.table }; break; }
      }
    }
    this.modeCache.set(table, m);
    return m;
  }
  /** Empresa (null = común) de cada id de la tabla; los ids inexistentes no aparecen en el resultado. */
  async companiesOf(table: string, ids: string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    if (!ids.length) return out;
    const m = await this.companyMode(table);
    const sql = m.mode === 'self' ? `select id, id as le from "LegalEntity" where id = any($1::text[])`
      : m.mode === 'column' ? `select id, "legalEntityId" as le from ${q(table)} where id = any($1::text[])`
      : m.mode === 'via' ? `select t.id, ${m.refSelf ? 'r.id' : 'r."legalEntityId"'} as le from ${q(table)} t left join ${q(m.ref!)} r on r.id = t.${q(m.col!)} where t.id = any($1::text[])`
      : `select id, null::text as le from ${q(table)} where id = any($1::text[])`;
    for (const r of await this.prisma.$queryRawUnsafe<Array<{ id: string; le: string | null }>>(sql, ids)) out.set(r.id, r.le);
    return out;
  }
  /** Empresa que tendría un registro con estos datos. undefined = el cuerpo no la determina. */
  async companyFromBody(table: string, body: Record<string, unknown>): Promise<string | null | undefined> {
    const m = await this.companyMode(table);
    if (m.mode === 'column') return 'legalEntityId' in body ? ((body.legalEntityId as string) || null) : undefined;
    if (m.mode === 'via' && m.col! in body) {
      const v = body[m.col!];
      if (!v) return null;
      return m.refSelf ? String(v) : (await this.companiesOf(m.ref!, [String(v)])).get(String(v)) ?? null;
    }
    return undefined;
  }
  /** Referencias del cuerpo a registros con empresa: campo, empresa y si existe. Incluye listas declaradas (competencyIds). */
  async referenceCompanies(table: string, body: Record<string, unknown>, arrayRefs: Record<string, string> = {}): Promise<Array<{ field: string; company: string | null; missing: boolean }>> {
    const out: Array<{ field: string; company: string | null; missing: boolean }> = [];
    const pairs: Array<[string, string, string[]]> = [];
    for (const c of await this.columns(table)) {
      if (!c.ref || c.name === 'legalEntityId' || !(c.name in body) || !body[c.name]) continue;
      pairs.push([c.name, c.ref.table, [String(body[c.name])]]);
    }
    for (const [f, t] of Object.entries(arrayRefs)) if (Array.isArray(body[f])) pairs.push([f, t, (body[f] as unknown[]).map(String)]);
    for (const [field, t, ids] of pairs) {
      if ((await this.companyMode(t)).mode === 'none') continue;
      const map = await this.companiesOf(t, ids);
      for (const id of ids) out.push({ field, company: map.get(id) ?? null, missing: !map.has(id) });
    }
    return out;
  }
  private async loadRow(d: MaintainerDef, id: string) {
    const f = this.fixedWhere(d, 2);
    const rows = await this.prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(`select * from ${q(d.table)} where id = $1${f.sql ? ` and ${f.sql}` : ''}`, id, ...f.params);
    if (!rows.length) throw new NotFoundException(`No existe el registro indicado en «${d.label}»`);
    return rows[0];
  }
  private async assertRowScope(user: AuthenticatedUser, row: Record<string, unknown>, table: string) {
    const s = await this.scope(user);
    if (s === null) return;
    const company = (await this.companiesOf(table, [String(row.id)])).get(String(row.id));
    if (!inScope(s, company)) throw new ForbiddenException('El registro pertenece a una empresa fuera de su alcance');
  }

  // ── Dependencias y eliminación definitiva ────────────────────────────────────────────
  async dependencies(user: AuthenticatedUser, key: string, id: string) {
    const d = this.def(key); this.need(user, d, 'view');
    const row = await this.loadRow(d, id);
    await this.assertRowScope(user, row, d.table);
    const fks = await this.prisma.$queryRawUnsafe<Array<{ src: string; col: string }>>(
      `select cl.relname as src, a.attname as col from pg_constraint c join pg_class cl on cl.oid = c.conrelid join pg_class ct on ct.oid = c.confrelid join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1] where c.contype = 'f' and ct.relname = $1 order by 1, 2`, d.table);
    const bloqueos: Array<{ tabla: string; columna: string; cantidad: number; detalle: string }> = [];
    for (const f of fks) {
      const n = (await this.prisma.$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from ${q(f.src)} where ${q(f.col)} = $1`, id))[0].n;
      if (n) bloqueos.push({ tabla: f.src, columna: f.col, cantidad: n, detalle: f.src === d.table ? `${n} elemento(s) dependen de este (${label(f.col)})` : `${n} registro(s) en ${tableLabel(f.src)} (${label(f.col)})` });
    }
    // Referencias por texto o JSON conocidas (sin llave foránea) que deben conservarse.
    const textRefs: Array<[string, string]> = [['PayrollDataRecord', 'refId'], ['hon_contrato', 'workplaceId'], ['lre_prestacion', 'establishmentId']];
    for (const [t, c] of textRefs) {
      const has = (await this.prisma.$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = $2`, t, c))[0].n;
      if (!has) continue;
      const n = (await this.prisma.$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from ${q(t)} where ${q(c)} = $1`, id))[0].n;
      if (n) bloqueos.push({ tabla: t, columna: c, cantidad: n, detalle: `${n} registro(s) de nómina, honorarios o LRE lo referencian` });
    }
    for (const t of ['Position', 'Contract', 'SectorProfile']) {
      const jcols = await this.prisma.$queryRawUnsafe<Array<{ c: string }>>(`select column_name c from information_schema.columns where table_schema = 'public' and table_name = $1 and data_type = 'jsonb'`, t);
      for (const { c } of jcols) {
        const n = (await this.prisma.$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from ${q(t)} where ${q(c)}::text like $1`, `%${id}%`))[0].n;
        if (n) bloqueos.push({ tabla: t, columna: c, cantidad: n, detalle: `${n} registro(s) en ${tableLabel(t)} lo usan en sus atributos` });
      }
    }
    const statusCol = 'status' in row ? 'status' : 'isActive' in row ? 'isActive' : null;
    const activo = statusCol === 'status' ? row.status === 'ACTIVE' : statusCol === 'isActive' ? row.isActive === true : null;
    return {
      mantenedor: d.label, id, codigo: (row.code as string) ?? null, nombre: (row.name as string) ?? (row.legalName as string) ?? null, activo,
      eliminable: bloqueos.length === 0, bloqueos,
      mensaje: bloqueos.length ? 'No se puede eliminar definitivamente: hay registros que deben conservarse o que dependen de este. Puede desactivarlo; quedará disponible para consultas históricas, pero no para nuevas asignaciones.' : 'Sin dependencias: puede eliminarse definitivamente.',
      puedeDesactivar: activo === true && !!statusCol,
    };
  }

  /** Eliminación definitiva de catálogos cuyo DELETE oficial solo desactiva (previa verificación de dependencias). */
  async remove(user: AuthenticatedUser, key: string, id: string, reason: string | null) {
    const d = this.def(key);
    if (d.deleteMode !== 'generic') throw new BadRequestException(`«${d.label}» se elimina con su propio procedimiento`);
    this.need(user, d, 'delete');
    const dep = await this.dependencies(user, key, id);
    if (!dep.eliminable) throw new ConflictException({ message: `No se puede eliminar «${dep.codigo ?? dep.nombre}»: ${dep.bloqueos.map((b) => b.detalle).join('; ')}. Puede desactivarlo.`, motivos: dep.bloqueos.map((b) => b.detalle), dependencias: dep });
    const f = this.fixedWhere(d, 2);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`select set_config('gpr.org_user', $1, true), set_config('gpr.org_reason', $2, true)`, user.email, (reason ?? '').trim() || 'Eliminación definitiva (sin dependencias)');
      const n = await tx.$executeRawUnsafe(`delete from ${q(d.table)} where id = $1${f.sql ? ` and ${f.sql}` : ''}`, id, ...f.params);
      if (!n) throw new NotFoundException('El registro ya no existe');
    });
    return { ok: true, eliminado: { codigo: dep.codigo, nombre: dep.nombre } };
  }

  // ── Exportación ──────────────────────────────────────────────────────────────────────
  async export(user: AuthenticatedUser, key: string, format: 'xlsx' | 'csv', ids?: string[] | null) {
    const d = this.def(key); this.need(user, d, 'export');
    if (format !== 'xlsx' && format !== 'csv') throw new BadRequestException('Formato no soportado (xlsx o csv)');
    const cols = await this.dataColumns(d);
    const all = await this.columns(d.table);
    const f = this.fixedWhere(d, 1);
    const conds: string[] = []; const params: unknown[] = [];
    if (f.sql) { conds.push(f.sql); params.push(...f.params); }
    if (ids) { params.push(ids); conds.push(`id = any($${params.length}::text[])`); }
    const s = await this.scope(user);
    const order = all.some((c) => c.name === 'code') ? 'code' : all.some((c) => c.name === 'name') ? 'name' : 'id';
    let rows = await this.prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(`select * from ${q(d.table)}${conds.length ? ` where ${conds.join(' and ')}` : ''} order by ${q(order)}`, ...params);
    if (s !== null) { const comp = await this.companiesOf(d.table, rows.map((r) => String(r.id))); rows = rows.filter((r) => inScope(s, comp.get(String(r.id)))); }
    for (const [name, l] of Object.entries(d.links ?? {})) {
      const w = Object.keys(l.where);
      const agg = await this.prisma.$queryRawUnsafe<Array<{ o: string; codes: string }>>(
        `select l.${q(l.ownerCol)} o, string_agg(r.code, '; ' order by r.code) codes from ${q(l.linkTable)} l join ${q(l.refTable)} r on r.id = l.${q(l.itemCol)} where l.${q(l.ownerCol)} = any($1::text[])${w.map((k, i) => ` and l.${q(k)} = $${i + 2}`).join('')} group by 1`,
        rows.map((r) => String(r.id)), ...w.map((k) => l.where[k]));
      const m = new Map(agg.map((a) => [a.o, a.codes]));
      for (const r of rows) r[name] = m.get(String(r.id)) ?? null;
    }
    const refMaps = await this.refMaps(cols.filter((c) => c.type !== 'array'), rows);
    const header = cols.map((c) => `${this.linkLabel(d, c.name)} [${c.name}]`);
    const body = rows.map((r) => cols.map((c) => this.cellOut(c, r[c.name], refMaps)));
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const base = `${d.key.replace(/[^a-z0-9.-]/gi, '_')}_${stamp}`;
    await this.audit(user, 'ExportacionMaestros', d.key, 'EXPORTACION', { mantenedor: d.label, formato: format, registros: rows.length, filtrado: !!ids });
    if (format === 'csv') {
      const esc = (v: Cell) => { const t = v == null ? '' : String(v); return /[;"\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
      const text = '﻿' + [header, ...body].map((r) => r.map(esc).join(';')).join('\r\n');
      return { fileName: `${base}.csv`, mime: 'text/csv;charset=utf-8', base64: Buffer.from(text, 'utf8').toString('base64'), registros: rows.length };
    }
    const buf = workbook([{ name: d.label.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '), rows: [header, ...body] }]);
    return { fileName: `${base}.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: buf.toString('base64'), registros: rows.length };
  }
  private async refMaps(cols: Col[], rows: Array<Record<string, unknown>>) {
    const maps = new Map<string, Map<string, string>>();
    for (const c of cols) {
      if (!c.ref?.hasCode) continue;
      const ids = [...new Set(rows.map((r) => r[c.name]).filter((v): v is string => typeof v === 'string'))];
      const m = new Map<string, string>();
      if (ids.length) for (const r of await this.prisma.$queryRawUnsafe<Array<{ id: string; code: string }>>(`select id, code from ${q(c.ref.table)} where id = any($1::text[])`, ids)) m.set(r.id, r.code);
      maps.set(c.name, m);
    }
    return maps;
  }
  private cellOut(c: Col, v: unknown, maps: Map<string, Map<string, string>>): Cell {
    if (v === null || v === undefined) return null;
    if (c.type === 'array') return String(v);
    if (c.ref?.hasCode) return maps.get(c.name)?.get(String(v)) ?? String(v);
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (typeof v === 'boolean') return v ? 'SI' : 'NO';
    if (typeof v === 'number') return v;
    if (typeof v === 'bigint') return Number(v);
    if (typeof v === 'object' && v && 'toNumber' in (v as object)) return (v as { toNumber(): number }).toNumber();
    if (c.name === 'status') return v === 'ACTIVE' ? 'ACTIVO' : v === 'INACTIVE' ? 'INACTIVO' : String(v);
    return String(v);
  }

  // ── Importación: plantilla, validación y vista previa ────────────────────────────────
  async template(user: AuthenticatedUser, key: string) {
    const d = this.def(key); this.need(user, d, 'import');
    const cols = await this.dataColumns(d);
    const header = cols.map((c) => `${this.linkLabel(d, c.name)} [${c.name}]`);
    const example = cols.map((c) => (c.name === 'code' ? 'EJEMPLO-01' : c.name === 'name' ? 'Denominación de ejemplo' : c.name === 'effectiveFrom' ? today() : c.name === 'status' ? 'ACTIVO' : c.name === 'isActive' ? 'SI' : null));
    const help: Cell[][] = [['Columna', 'Obligatoria', 'Formato o valores admitidos']];
    for (const c of cols) help.push([`${this.linkLabel(d, c.name)} [${c.name}]`, this.required(c, d) ? 'Sí' : 'No', this.formatHelp(c, d)]);
    help.push([], ['Reglas'], ['• Una fila por registro; la primera fila contiene los encabezados (no los modifique).'], ['• Las referencias a otros catálogos se indican por su CÓDIGO y deben estar activas.'],
      ['• Modalidad «Crear»: un código existente se informa como error (no se sobrescribe).'], ['• Modalidad «Crear y actualizar»: un código existente se actualiza; una celda vacía no modifica el valor actual.'],
      ['• Elimine la fila de ejemplo antes de importar.']);
    const sheets = [{ name: 'Datos', rows: [header, example] }, { name: 'Instrucciones', rows: help }];
    // AUT-01: las hojas de referencia ofrecen solo códigos utilizables por el usuario: empresas de su alcance y registros
    // de esas empresas o comunes (la validación de la carga ya lo exige; la plantilla no debe sugerir otros).
    const scope = await this.scope(user);
    for (const c of cols.filter((x) => x.ref?.hasCode)) {
      const f = this.refFilterOf(d, c.name);
      const conds = f ? Object.keys(f).map((k, i) => `${q(k)} = $${i + 1}`) : [];
      const args: unknown[] = f ? Object.values(f) : [];
      if (scope !== null) {
        if (c.ref!.table === 'LegalEntity') { args.push(scope); conds.push(`id = any($${args.length}::text[])`); }
        else if ((await this.columns(c.ref!.table)).some((x) => x.name === 'legalEntityId')) { args.push(scope); conds.push(`("legalEntityId" is null or "legalEntityId" = any($${args.length}::text[]))`); }
      }
      const where = conds.length ? ` where ${conds.join(' and ')}` : '';
      const st = c.ref!.hasStatus;
      const refs = await this.prisma.$queryRawUnsafe<Array<{ code: string; name: string | null; activo: boolean | null }>>(
        `select code, ${(await this.columns(c.ref!.table)).some((x) => x.name === 'name') ? 'name' : 'null::text as name'}, ${st === 'status' ? `status = 'ACTIVE'` : st === 'isActive' ? '"isActive"' : 'true'} as activo from ${q(c.ref!.table)}${where} order by code limit 5000`, ...args);
      sheets.push({ name: `Ref ${this.linkLabel(d, c.name)}`.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '), rows: [['Código', 'Denominación', 'Activo'], ...refs.map((r) => [r.code, r.name, r.activo ? 'SI' : 'NO'] as Cell[])] });
    }
    return { fileName: `plantilla_${d.key.replace(/[^a-z0-9.-]/gi, '_')}.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: workbook(sheets).toString('base64') };
  }
  private required(c: Col, d?: MaintainerDef) { return (!c.nullable && !c.hasDefault && c.name !== 'id') || !!d?.requiredCols?.includes(c.name); }
  private formatHelp(c: Col, d: MaintainerDef) {
    if (c.type === 'array') return `Códigos separados por «;» (ver hoja «Ref ${this.linkLabel(d, c.name)}»). Vacío = sin cambio`;
    if (c.ref) return c.ref.hasCode ? `Código de ${this.linkLabel(d, c.name).toLowerCase()} (ver hoja «Ref ${this.linkLabel(d, c.name)}»)` : 'Identificador interno';
    if (c.name === 'status') return 'ACTIVO o INACTIVO';
    if (c.enumValues) return c.enumValues.join(', ');
    if (c.type === 'boolean') return 'SI o NO';
    if (c.type.startsWith('timestamp') || c.type === 'date') return 'Fecha AAAA-MM-DD (o fecha de Excel)';
    if (['integer', 'smallint', 'bigint'].includes(c.type)) return 'Número entero';
    if (['numeric', 'double precision', 'real'].includes(c.type)) return 'Número (decimales con punto o coma)';
    return 'Texto';
  }

  async preview(user: AuthenticatedUser, key: string, fileBase64: string, mode: ImportMode) {
    const d = this.def(key); this.need(user, d, 'import');
    if (mode !== 'CREATE' && mode !== 'UPSERT') throw new BadRequestException('Modalidad no reconocida (CREATE o UPSERT)');
    if (mode === 'UPSERT') this.need(user, d, 'update');
    if (!fileBase64) throw new BadRequestException('Seleccione un archivo Excel (.xlsx)');
    const buf = Buffer.from(fileBase64, 'base64');
    if (buf.length > 5 * 1024 * 1024) throw new BadRequestException('El archivo supera 5 MB');
    let rows: ReadCell[][];
    try { rows = readSheet(buf, 1).rows; } catch { throw new BadRequestException('El archivo no es un Excel (.xlsx) válido'); }
    if (rows.length < 2) throw new BadRequestException('El archivo no contiene registros (la fila 1 son los encabezados)');
    if (rows.length > 2001) throw new BadRequestException('Máximo 2.000 registros por importación');
    const cols = await this.dataColumns(d);
    const byKey = new Map(cols.map((c) => [c.name.toLowerCase(), c]));
    const byLabel = new Map(cols.map((c) => [this.linkLabel(d, c.name).toLowerCase(), c]));
    const headers = rows[0].map((h) => {
      const t = String(h ?? '').trim();
      const m = /\[([^\]]+)\]\s*$/.exec(t);
      return (m ? byKey.get(m[1].toLowerCase()) : null) ?? byKey.get(t.toLowerCase()) ?? byLabel.get(t.toLowerCase()) ?? null;
    });
    const unknown = rows[0].filter((h, i) => String(h ?? '').trim() && !headers[i]).map(String);
    if (!headers.some((h) => h?.name === 'code')) throw new BadRequestException('Falta la columna «Código [code]». Use la plantilla oficial.');
    const missing = cols.filter((c) => this.required(c, d) && !headers.some((h) => h?.name === c.name)).map((c) => this.linkLabel(d, c.name));
    // Datos existentes para duplicados y referencias.
    const f = this.fixedWhere(d, 1);
    const existing = new Map((await this.prisma.$queryRawUnsafe<Array<{ id: string; code: string; legalEntityId?: string | null }>>(`select * from ${q(d.table)}${f.sql ? ` where ${f.sql}` : ''}`, ...f.params)).map((r) => [String(r.code).toUpperCase(), r]));
    const refIndex = new Map<string, Map<string, { id: string; activo: boolean }>>();
    for (const c of cols.filter((x) => x.ref)) {
      const rf = this.refFilterOf(d, c.name);
      const st = c.ref!.hasStatus;
      const where = rf ? ` where ${Object.keys(rf).map((k, i) => `${q(k)} = $${i + 1}`).join(' and ')}` : '';
      const list = await this.prisma.$queryRawUnsafe<Array<{ id: string; code: string | null; activo: boolean }>>(
        `select id, ${c.ref!.hasCode ? 'code' : 'id as code'}, ${st === 'status' ? `status = 'ACTIVE'` : st === 'isActive' ? '"isActive"' : 'true'} as activo from ${q(c.ref!.table)}${where}`, ...(rf ? Object.values(rf) : []));
      refIndex.set(c.name, new Map(list.map((r) => [String(r.code).toUpperCase(), { id: r.id, activo: r.activo }])));
    }
    const s = await this.scope(user);
    const seen = new Map<string, number>();
    const out: PreviewRow[] = [];
    for (let i = 1; i < rows.length; i++) {
      const raw = rows[i];
      if (!raw || raw.every((v) => v === null || String(v).trim() === '')) continue;
      const errores: string[] = [];
      const payload: Record<string, unknown> = {};
      headers.forEach((c, j) => {
        if (!c) return;
        const v = raw[j];
        if (v === null || v === undefined || String(v).trim() === '') return;
        const r = this.parseCell(c, v, refIndex.get(c.name));
        if (r.error) errores.push(`${label(c.name)}: ${r.error}`); else payload[c.name] = r.value;
      });
      const code = typeof payload.code === 'string' ? payload.code : null;
      if (!code) errores.push('Código: obligatorio');
      const ex = code ? existing.get(code.toUpperCase()) : undefined;
      if (code) {
        const prev = seen.get(code.toUpperCase());
        if (prev) errores.push(`Código duplicado en el archivo (también en la fila ${prev})`); else seen.set(code.toUpperCase(), i + 1);
      }
      let accion: PreviewRow['accion'] = ex ? 'ACTUALIZAR' : 'CREAR';
      if (ex && mode === 'CREATE') errores.push('El código ya existe: no se sobrescribe en la modalidad «Crear» (use «Crear y actualizar» si corresponde)');
      if (!ex) for (const c of cols) if (this.required(c, d) && (payload[c.name] === undefined || payload[c.name] === null) && c.name !== 'code') errores.push(`${this.linkLabel(d, c.name)}: obligatorio`);
      const exFrom = (ex as Record<string, unknown> | undefined)?.effectiveFrom;
      const from = (payload.effectiveFrom as string | undefined) ?? (exFrom instanceof Date ? exFrom.toISOString().slice(0, 10) : exFrom ? String(exFrom).slice(0, 10) : undefined);
      if (payload.effectiveTo && from && String(payload.effectiveTo) < String(from).slice(0, 10)) errores.push('Vigencia hasta anterior a Vigencia desde');
      if (s !== null) {
        const exCompany = ex ? (await this.companiesOf(d.table, [ex.id])).get(ex.id) : undefined;
        if (ex && !inScope(s, exCompany)) errores.push('El registro existente pertenece a una empresa fuera de su alcance');
        const target = (await this.companyFromBody(d.table, payload)) ?? exCompany ?? null;
        if (!inScope(s, target)) errores.push('Empresa fuera de su alcance');
        for (const r of await this.referenceCompanies(d.table, payload, d.arrayRefs)) {
          if (!inScope(s, r.company)) errores.push(`${label(r.field)}: referencia a una empresa fuera de su alcance`);
          else if (target && r.company && r.company !== target) errores.push(`${label(r.field)}: pertenece a otra empresa`);
        }
      }
      if (errores.length) accion = 'ERROR';
      out.push({ fila: i + 1, accion, codigo: code, id: ex?.id ?? null, payload, errores });
    }
    const hash = createHash('sha256').update(buf).update(mode).digest('hex');
    const token = randomUUID();
    this.previews.set(token, { user: user.userId, key, mode, rows: out.length, at: Date.now(), hash });
    for (const [k, v] of this.previews) if (Date.now() - v.at > 3600_000) this.previews.delete(k);
    const resumen = { filas: out.length, crear: out.filter((r) => r.accion === 'CREAR').length, actualizar: out.filter((r) => r.accion === 'ACTUALIZAR').length, errores: out.filter((r) => r.accion === 'ERROR').length };
    return { token, huella: hash.slice(0, 16), mantenedor: d.label, recurso: `/${d.resource}`, modalidad: mode, columnasNoReconocidas: unknown, columnasObligatoriasFaltantes: missing, resumen, filas: out };
  }

  private parseCell(c: Col, v: ReadCell, refs?: Map<string, { id: string; activo: boolean }>): { value?: unknown; error?: string } {
    const t = String(v).trim();
    if (c.type === 'array') {
      const codes = [...new Set(t.split(/[;,]/).map((x) => x.trim()).filter(Boolean))];
      const ids: string[] = []; const bad: string[] = [];
      for (const code of codes) {
        const hit = refs?.get(code.toUpperCase());
        if (!hit) bad.push(`«${code}» no existe`); else if (!hit.activo) bad.push(`«${code}» está inactivo`); else ids.push(hit.id);
      }
      return bad.length ? { error: bad.join(', ') } : { value: ids };
    }
    if (c.ref) {
      const hit = refs?.get(t.toUpperCase());
      if (!hit) return { error: `código «${t}» no existe en el catálogo de referencia` };
      if (!hit.activo) return { error: `«${t}» está inactivo y no admite nuevas asignaciones` };
      return { value: hit.id };
    }
    if (c.name === 'status') {
      const u = t.toUpperCase();
      if (['ACTIVO', 'ACTIVE', 'A'].includes(u)) return { value: 'ACTIVE' };
      if (['INACTIVO', 'INACTIVE', 'I'].includes(u)) return { value: 'INACTIVE' };
      return { error: 'use ACTIVO o INACTIVO' };
    }
    if (c.enumValues) return c.enumValues.includes(t.toUpperCase()) ? { value: t.toUpperCase() } : c.enumValues.includes(t) ? { value: t } : { error: `valor no admitido (${c.enumValues.join(', ')})` };
    if (c.type === 'boolean') {
      const u = t.toUpperCase();
      if (['SI', 'SÍ', 'S', 'TRUE', '1', 'ACTIVO', 'VERDADERO'].includes(u)) return { value: true };
      if (['NO', 'N', 'FALSE', '0', 'INACTIVO', 'FALSO'].includes(u)) return { value: false };
      return { error: 'use SI o NO' };
    }
    if (c.type.startsWith('timestamp') || c.type === 'date') {
      if (typeof v === 'number') return { value: excelDate(v) };
      let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
      if (m) return { value: `${m[1]}-${m[2]}-${m[3]}` };
      m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(t);
      if (m) return { value: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` };
      return { error: 'fecha inválida (AAAA-MM-DD)' };
    }
    if (['integer', 'smallint', 'bigint'].includes(c.type)) { const n = Number(t.replace(',', '.')); return Number.isInteger(n) ? { value: n } : { error: 'número entero inválido' }; }
    if (['numeric', 'double precision', 'real'].includes(c.type)) {
      // Formato chileno «1.234,5» o internacional «1234.5».
      const n = typeof v === 'number' ? v : Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
      return Number.isFinite(n) ? { value: n } : { error: 'número inválido' };
    }
    return { value: t };
  }

  /** Informe y bitácora de la importación ejecutada (cada registro ya quedó auditado por su endpoint oficial). */
  async report(user: AuthenticatedUser, key: string, token: string, results: Array<{ fila: number; ok: boolean; accion?: string; id?: string | null; error?: string | null }>) {
    const d = this.def(key); this.need(user, d, 'import');
    const p = this.previews.get(token);
    if (!p || p.user !== user.userId || p.key !== key) throw new BadRequestException('La vista previa no corresponde a esta sesión o expiró');
    this.previews.delete(token);
    const ok = results.filter((r) => r.ok).length;
    const summary = { mantenedor: d.label, modalidad: p.mode, huella: p.hash, filasPrevisualizadas: p.rows, procesadas: results.length, exitosas: ok, fallidas: results.length - ok,
      creadas: results.filter((r) => r.ok && r.accion === 'CREAR').length, actualizadas: results.filter((r) => r.ok && r.accion === 'ACTUALIZAR').length,
      errores: results.filter((r) => !r.ok).slice(0, 200).map((r) => ({ fila: r.fila, error: String(r.error ?? '').slice(0, 300) })) };
    await this.audit(user, 'ImportacionMaestros', token, 'IMPORTACION', summary);
    return { ok: true, ...summary };
  }

  private audit(user: AuthenticatedUser, entity: string, entityId: string, action: string, changes: Record<string, unknown>) {
    return this.prisma.$executeRawUnsafe(`insert into "MasterDataHistory" (id, entity, "entityId", action, changes, "performedBy") values ($1, $2, $3, $4, $5::jsonb, $6)`,
      `mdh_${randomUUID().replace(/-/g, '')}`, entity, entityId, action, JSON.stringify(changes), user.email);
  }

  /** Bitácora de importaciones y exportaciones de un mantenedor. */
  async operations(user: AuthenticatedUser, key: string) {
    const d = this.def(key); this.need(user, d, 'view');
    return this.prisma.$queryRawUnsafe(`select id, entity, action, changes, "performedBy", "performedAt" from "MasterDataHistory" where entity in ('ImportacionMaestros', 'ExportacionMaestros') and changes ->> 'mantenedor' = $1 order by "performedAt" desc limit 100`, d.label);
  }
}
