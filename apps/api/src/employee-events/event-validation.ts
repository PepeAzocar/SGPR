import { BadRequestException } from '@nestjs/common';
import { formatDay, isEffectiveOn, toDay } from '../common/effective-dating/effective-dating.js';

/**
 * MOV-01: un movimiento se identifica por Evento + Motivo y se fecha por su FECHA EFECTIVA.
 * Igual que en Contratos y Anexos (event-reason-usage), el motivo se resuelve a la fecha
 * efectiva del hecho laboral, nunca a la fecha de registro.
 */
export function assertEventReasonUsable(
  eventType: { id: string; isActive: boolean; name: string } | null,
  reason: { eventTypeId: string; isActive: boolean; name: string; effectiveFrom: Date; effectiveTo: Date | null } | null,
  effectiveDate: Date,
) {
  if (!eventType) throw new BadRequestException('Tipo de evento no válido');
  if (!eventType.isActive) throw new BadRequestException(`El evento «${eventType.name}» está inactivo en el catálogo`);
  if (!reason || reason.eventTypeId !== eventType.id) throw new BadRequestException('El motivo seleccionado no corresponde al evento elegido');
  if (!reason.isActive) throw new BadRequestException(`El motivo «${reason.name}» está inactivo en el catálogo`);
  const day = toDay(effectiveDate);
  if (!isEffectiveOn(reason, day)) {
    throw new BadRequestException(`El motivo «${reason.name}» no está vigente al ${formatDay(day)} (vigencia ${formatDay(reason.effectiveFrom)} a ${formatDay(reason.effectiveTo)})`);
  }
}
