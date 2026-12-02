import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { checkRut, formatRut, normalizeRut } from '../common/validators/rut.util.js';
import { HON_VIEW_PERMISSIONS } from '../honorarios/hon-constants.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { RELATION_LABEL, canSeePerson, employersOf, honActive, inScope, laborActive, relationType } from './person-context.js';
import { todayCivil } from '../common/time/time.js';

/**
 * FICHA-ACC: contexto de la persona para los accesos rápidos de la Ficha del Colaborador. Solo lectura:
 * - identifica por ID interno y, si se envía, comprueba que el RUN esperado corresponda (protección
 *   contra contextos desfasados o identificadores manipulados);
 * - aplica el alcance por empresa del usuario sobre las relaciones laborales y de honorarios;
 * - informa los honorarios solo a quien tiene algún permiso de consulta del módulo Honorarios.
 * No reemplaza los controles propios de cada módulo de destino.
 */
@Injectable()
export class PersonContextService {
  constructor(private readonly prisma: PrismaService, private readonly scope: EmployerScopeService) {}

  async context(id: string, user: AuthenticatedUser, expectedRut?: string) {
    const person = await this.prisma.employee.findUnique({
      where: { id },
      select: { id: true, rut: true, documentType: true, documentNumber: true, firstName: true, lastName: true, secondLastName: true, socialName: true, status: true },
    });
    if (!person) throw new NotFoundException('Persona no encontrada');
    if (expectedRut !== undefined && expectedRut !== '') {
      const expected = normalizeRut(expectedRut);
      if (!expected || expected !== person.rut) throw new ConflictException('El RUN indicado no corresponde a la persona seleccionada: vuelva a abrir la ficha');
    }

    const [labor, hon] = await Promise.all([
      this.prisma.contract.findMany({ where: { employeeId: id }, select: { id: true, legalEntityId: true, startDate: true, endDate: true, isActive: true } }),
      this.prisma.honContract.findMany({ where: { employeeId: id }, select: { id: true, legalEntityId: true, status: true, startDate: true, endDate: true } }),
    ]);
    const allowed = await this.scope.scopeOf(user);
    if (!canSeePerson(labor, hon, allowed)) throw new ForbiddenException('La persona no tiene relaciones con las empresas de su alcance');

    const canHon = HON_VIEW_PERMISSIONS.some((p) => hasEffectivePermission(user, p));
    const visibleLabor = inScope(labor, allowed);
    const visibleHon = canHon ? inScope(hon, allowed) : null;
    const entityIds = [...new Set([...visibleLabor, ...(visibleHon ?? [])].map((r) => r.legalEntityId))];
    const entities = await this.prisma.legalEntity.findMany({ where: { id: { in: entityIds } }, select: { id: true, name: true, rut: true } });
    const today = todayCivil();
    const type = relationType(visibleLabor.length, visibleHon ? visibleHon.length : null);
    const rutCheck = person.rut ? checkRut(person.rut) : null;

    return {
      person: {
        id: person.id,
        kind: 'PERSONA_NATURAL' as const,
        name: [person.socialName || person.firstName, person.lastName, person.secondLastName].filter(Boolean).join(' '),
        rut: person.rut,
        rutDisplay: person.rut ? formatRut(person.rut) : null,
        rutValid: rutCheck ? rutCheck.valid : null,
        documentType: person.documentType,
        documentNumber: person.documentNumber,
        status: person.status,
      },
      relationType: type,
      relationLabel: RELATION_LABEL[type],
      labor: { total: visibleLabor.length, active: visibleLabor.filter((c) => laborActive(c, today)).length },
      // null = el usuario no tiene permisos de Honorarios: no se revela si existen prestaciones.
      honorarios: visibleHon ? { total: visibleHon.length, active: visibleHon.filter(honActive).length } : null,
      employers: employersOf(visibleLabor, visibleHon, new Map(entities.map((e) => [e.id, { name: e.name, rut: e.rut }]))),
      scopeRestricted: allowed !== null,
    };
  }
}
