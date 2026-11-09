import { BadRequestException, Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { AnyPermissions } from '../common/decorators/permissions.decorator.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { formatRut, markHomonyms, parseQuery, searchable, situation, sqlNormalize, type Situation } from './people-search.js';

const PAGE = 10;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

export interface PersonHit { id: string; fullName: string; rut: string | null; situation: Situation; companies: string[]; establishments: string[]; similarName: boolean }

/**
 * Buscador transversal de colaboradores: por RUT parcial o nombres y apellidos, sin distinguir
 * mayúsculas ni tildes, paginado y limitado a las empresas que el usuario puede ver. Solo entrega
 * lo necesario para identificar a la persona.
 */
@Injectable()
export class PeopleSearchService {
  constructor(private readonly prisma: PrismaService, private readonly scope: EmployerScopeService) {}

  async search(q: { q?: string; page?: string; legalEntityId?: string; situation?: string }, scopeOverride?: string[] | null) {
    const terms = parseQuery(q.q ?? '');
    if (!searchable(terms)) return { items: [] as PersonHit[], page: 0, hasMore: false };
    const page = Math.max(0, Number(q.page ?? 0) || 0);
    const allowed = scopeOverride !== undefined ? scopeOverride : await this.scope.current();
    if (q.legalEntityId) { if (allowed && !allowed.includes(q.legalEntityId)) return { items: [], page, hasMore: false }; }
    const entities = q.legalEntityId ? [q.legalEntityId] : allowed;
    const name = sqlNormalize(`concat_ws(' ', e."firstName", e."lastName", e."secondLastName", e."socialName")`);
    const conds: Prisma.Sql[] = [];
    if (terms.rut) conds.push(Prisma.sql`regexp_replace(lower(coalesce(e."rut", '')), '[^0-9k]', '', 'g') LIKE ${`%${terms.rut}%`}`);
    for (const w of terms.words) conds.push(Prisma.sql`${Prisma.raw(name)} LIKE ${`%${w}%`}`);
    const scoped = entities ? Prisma.sql`AND EXISTS (SELECT 1 FROM "Contract" c WHERE c."employeeId" = e."id" AND c."legalEntityId" = ANY(${entities}::text[]))` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT e."id" FROM "Employee" e
      WHERE ${Prisma.join(conds, ' AND ')} ${scoped}
      ORDER BY ${Prisma.raw(sqlNormalize('e."lastName"'))}, ${Prisma.raw(sqlNormalize('e."firstName"'))}, e."id"
      LIMIT ${PAGE * 5 + 1} OFFSET ${page * PAGE}`;
    if (!rows.length) return { items: [], page, hasMore: false };
    const people = await this.prisma.employee.findMany({
      where: { id: { in: rows.map((r) => r.id) } },
      select: { id: true, firstName: true, lastName: true, secondLastName: true, socialName: true, rut: true, contracts: { where: entities ? { legalEntityId: { in: entities } } : {}, select: { startDate: true, endDate: true, legalEntity: { select: { name: true } }, position: { select: { workplace: { select: { name: true } } } } } } },
    });
    const today = dayOf(new Date());
    let items = rows.map((r) => people.find((p) => p.id === r.id)!).filter(Boolean).map((p) => ({
      id: p.id, rut: formatRut(p.rut), fullName: [p.socialName ? `${p.socialName} (${p.firstName})` : p.firstName, p.lastName, p.secondLastName].filter(Boolean).join(' '),
      situation: situation(p.contracts.map((c) => ({ startDate: dayOf(c.startDate), endDate: c.endDate ? dayOf(c.endDate) : null })), today),
      companies: [...new Set(p.contracts.map((c) => c.legalEntity.name))], establishments: [...new Set(p.contracts.map((c) => c.position?.workplace?.name).filter((x): x is string => !!x))],
    }));
    if (q.situation === 'ACTIVO') items = items.filter((i) => i.situation === 'ACTIVO' || i.situation === 'FUTURO_INGRESO');
    const hasMore = items.length > PAGE;
    return { items: markHomonyms(items.slice(0, PAGE)), page, hasMore };
  }
}

const VIEW = ['people.view', 'people.manage', 'payroll.view', 'judicial.view', 'finiquito.view', 'medical_leaves.view', 'documents.view', 'signature.view', 'honorarios.view', 'vacations.view', 'family_allowance.view', 'security.view'];

@Controller('people')
export class PeopleSearchController {
  constructor(private readonly s: PeopleSearchService) {}
  @AnyPermissions(...VIEW) @Get('search')
  search(@Query('q') q?: string, @Query('page') page?: string, @Query('legalEntityId') legalEntityId?: string, @Query('situation') sit?: string) {
    if ((q ?? '').length > 80) throw new BadRequestException('Búsqueda demasiado larga');
    return this.s.search({ q, page, legalEntityId, situation: sit });
  }
}

@Module({ controllers: [PeopleSearchController], providers: [PeopleSearchService], exports: [PeopleSearchService] })
export class PeopleSearchModule {}
