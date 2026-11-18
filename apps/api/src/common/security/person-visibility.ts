import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { EmployerScopeService } from './employer-scope.js';
import { canSeePerson } from '../../employees/person-context.js';

/**
 * ACC-FIX: visibilidad de una persona para el usuario de la solicitud en curso, con el MISMO criterio que
 * el contexto de la Ficha (/employees/:id/context):
 * - sin restricción de empresas (payroll.scope.global o proceso interno): visible;
 * - persona sin relaciones laborales ni de honorarios (aún no contratada): visible, como en la ficha;
 * - en otro caso, debe tener al menos un contrato o prestación de honorarios en una empresa del alcance.
 * 404 si la persona no existe; 403 si existe pero está fuera del alcance (nunca se confunde con un enlace roto).
 */
export async function assertPersonVisible(prisma: PrismaService, scope: EmployerScopeService, employeeId: string): Promise<void> {
  const exists = await prisma.employee.count({ where: { id: employeeId } });
  if (!exists) throw new NotFoundException('Persona no encontrada');
  const allowed = await scope.current();
  if (!allowed) return;
  const [labor, hon] = await Promise.all([
    prisma.contract.findMany({ where: { employeeId }, select: { legalEntityId: true } }),
    prisma.honContract.findMany({ where: { employeeId }, select: { legalEntityId: true } }),
  ]);
  if (!canSeePerson(labor, hon, allowed)) throw new ForbiddenException('El colaborador no pertenece a las empresas de su alcance');
}
