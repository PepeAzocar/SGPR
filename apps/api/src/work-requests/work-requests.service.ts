import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { PayrollGateService } from '../payroll-calendar/payroll-gate.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import type { CreateWorkRequestDto } from './dto/create-work-request.dto.js';

type Decision = 'APPROVED'|'REJECTED';
@Injectable()
export class WorkRequestsService {
  constructor(private prisma: PrismaService, private gate: PayrollGateService) {}
  private employee(user: AuthenticatedUser) { if (!user.employeeId) throw new ForbiddenException('El usuario no está vinculado a un colaborador'); return user.employeeId; }
  async createMine(user: AuthenticatedUser, dto: CreateWorkRequestDto) {
    const employeeId=this.employee(user); const id=randomUUID(); const date=new Date(dto.workDate);
    if (Number.isNaN(date.getTime())) throw new BadRequestException('Fecha inválida');
    await this.prisma.$executeRaw`INSERT INTO "WorkRequest" ("id","employeeId","type","workDate","startTime","endTime","minutes","reason","status","createdAt","updatedAt") VALUES (${id},${employeeId},${dto.type},${date},${dto.startTime??null},${dto.endTime??null},${dto.minutes},${dto.reason?.trim()||null},'PENDING',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`;
    return this.one(id);
  }
  mine(user: AuthenticatedUser) { const employeeId=this.employee(user); return this.prisma.$queryRaw<Array<Record<string,unknown>>>`SELECT * FROM "WorkRequest" WHERE "employeeId"=${employeeId} ORDER BY "workDate" DESC,"createdAt" DESC`; }
  all() { return this.prisma.$queryRaw<Array<Record<string,unknown>>>`SELECT w.*,e."firstName",e."lastName",e."secondLastName" FROM "WorkRequest" w JOIN "Employee" e ON e.id=w."employeeId" ORDER BY w."workDate" DESC,w."createdAt" DESC`; }
  team(user: AuthenticatedUser) { const manager=this.employee(user); return this.prisma.$queryRaw<Array<Record<string,unknown>>>`SELECT DISTINCT w.*,e."firstName",e."lastName",e."secondLastName",(SELECT a.decision FROM "WorkRequestReviewAudit" a WHERE a."workRequestId"=w.id AND a.stage='MANAGER' ORDER BY a."createdAt" DESC LIMIT 1) AS "managerDecision" FROM "WorkRequest" w JOIN "Employee" e ON e.id=w."employeeId" JOIN "Contract" c ON c."employeeId"=e.id AND c."isActive"=true JOIN "Position" p ON p.id=c."positionId" JOIN "CostCenter" cc ON cc.id=p."costCenterId" WHERE cc."managerEmployeeId"=${manager} AND e.id<>${manager} AND c."startDate"<=CURRENT_TIMESTAMP AND (c."endDate" IS NULL OR c."endDate">=CURRENT_TIMESTAMP) ORDER BY w."workDate" DESC`; }
  private async one(id:string) { const rows=await this.prisma.$queryRaw<Array<Record<string,unknown>>>`SELECT * FROM "WorkRequest" WHERE id=${id} LIMIT 1`; if(!rows.length) throw new NotFoundException('Solicitud no encontrada'); return rows[0]; }
  private async managerId(employeeId:string) { const r=await this.prisma.$queryRaw<Array<{managerEmployeeId:string|null}>>`SELECT cc."managerEmployeeId" AS "managerEmployeeId" FROM "Contract" c JOIN "Position" p ON p.id=c."positionId" LEFT JOIN "CostCenter" cc ON cc.id=p."costCenterId" WHERE c."employeeId"=${employeeId} AND c."isActive"=true AND c."startDate"<=CURRENT_TIMESTAMP AND (c."endDate" IS NULL OR c."endDate">=CURRENT_TIMESTAMP) ORDER BY c."startDate" DESC LIMIT 1`; return r[0]?.managerEmployeeId??null; }
  private async audit(id:string,stage:'MANAGER'|'HR',decision:Decision,user:AuthenticatedUser,comment?:string){await this.prisma.$executeRaw`INSERT INTO "WorkRequestReviewAudit" ("id","workRequestId","stage","decision","reviewerUserId","reviewerEmployeeId","comment","createdAt") VALUES (${randomUUID()},${id},${stage},${decision},${user.userId},${user.employeeId},${comment??null},CURRENT_TIMESTAMP)`;}
  async managerReview(id:string,status:Decision,user:AuthenticatedUser,comment?:string){const r=await this.one(id) as any;if(r.status!=='PENDING')throw new BadRequestException('La solicitud ya fue resuelta');const manager=this.employee(user);if(await this.managerId(r.employeeId)!==manager)throw new ForbiddenException('La solicitud no pertenece a esta jefatura');const prior=await this.prisma.$queryRaw<Array<{id:string}>>`SELECT id FROM "WorkRequestReviewAudit" WHERE "workRequestId"=${id} AND stage='MANAGER' LIMIT 1`;if(prior.length)throw new BadRequestException('La jefatura ya resolvió esta solicitud');await this.audit(id,'MANAGER',status,user,comment);if(status==='REJECTED')await this.prisma.$executeRaw`UPDATE "WorkRequest" SET status='REJECTED',"updatedAt"=CURRENT_TIMESTAMP WHERE id=${id}`;return this.one(id);}
  async transferToPayroll(id:string,dto:{payrollPeriodId:string;conceptId:string},user:AuthenticatedUser){
    const request=await this.one(id) as any;
    if(request.status!=='APPROVED') throw new BadRequestException('Sólo una solicitud aprobada por RR.HH. puede pasar a Nómina');
    if(request.payrollInputId) throw new BadRequestException('La solicitud ya fue transferida a Nómina');
    // Portal del Colaborador: una hora extraordinaria compensada con descanso no se paga además (doble compensación).
    const compensated=await this.prisma.$queryRaw<Array<{id:string}>>`SELECT id FROM "dc_credito" WHERE "workRequestId"=${id} LIMIT 1`;
    if(compensated.length) throw new BadRequestException('Las horas fueron compensadas con descanso (pacto del art. 32): no se traspasan a Nómina');
    const hr=await this.prisma.$queryRaw<Array<{decision:string}>>`SELECT decision FROM "WorkRequestReviewAudit" WHERE "workRequestId"=${id} AND stage='HR' ORDER BY "createdAt" DESC LIMIT 1`;
    if(!hr.length || hr[0].decision!=='APPROVED') throw new BadRequestException('La solicitud no tiene aprobación final de RR.HH.');
    const [period,concept,contracts]=await Promise.all([
      this.prisma.payrollPeriod.findUnique({where:{id:dto.payrollPeriodId}}),
      this.prisma.payrollConcept.findUnique({where:{id:dto.conceptId},include:{laborRegimes:true}}),
      this.prisma.contract.findMany({where:{employeeId:request.employeeId,isActive:true,startDate:{lte:new Date(request.workDate)},OR:[{endDate:null},{endDate:{gte:new Date(request.workDate)}}]},orderBy:{startDate:'desc'},take:1}),
    ]);
    if(!period) throw new BadRequestException('El período de nómina no existe');
    if(!concept || !concept.isActive || concept.type!=='EARNING' || !concept.allowsManualInput || concept.inputMode!=='HOURS_MINUTES') throw new BadRequestException('El concepto debe ser un haber activo de ingreso por horas/minutos');
    const contract=contracts[0]; if(!contract) throw new BadRequestException('No existe contrato vigente para la fecha trabajada');
    // B3: el traspaso a Nómina exige la puerta de integración del proceso regular del contrato.
    await this.gate.assertIntegration(contract, period.id);
    if(concept.laborRegimes.length && !concept.laborRegimes.some(r=>r.laborRegimeId===contract.laborRegimeId && r.isActive)) throw new BadRequestException('El concepto no está habilitado para el régimen laboral del contrato');
    const total=Number(request.minutes); if(!Number.isInteger(total)||total<=0) throw new BadRequestException('La solicitud no contiene minutos válidos');
    const hours=Math.floor(total/60), minutes=total%60;
    let valuation: { ruleId:string; unitAmount:number; amount:number } | null = null;
    if(request.type==='OVERTIME'){
      const workDate=new Date(request.workDate);
      const rules=await this.prisma.$queryRaw<Array<{id:string;monthlyDivisor:unknown;surchargePercent:unknown}>>`
        SELECT id,"monthlyDivisor","surchargePercent" FROM "OvertimeValuationRule"
        WHERE "isActive"=true AND "effectiveFrom"<=${workDate}
          AND ("effectiveTo" IS NULL OR "effectiveTo">=${workDate})
          AND ("laborRegimeId" IS NULL OR "laborRegimeId"=${contract.laborRegimeId})
          AND ("legalEntityId" IS NULL OR "legalEntityId"=${contract.legalEntityId})
          AND ("weeklyHours" IS NULL OR "weeklyHours"=${contract.weeklyHours})
        ORDER BY (CASE WHEN "laborRegimeId" IS NULL THEN 0 ELSE 1 END + CASE WHEN "legalEntityId" IS NULL THEN 0 ELSE 1 END + CASE WHEN "weeklyHours" IS NULL THEN 0 ELSE 1 END) DESC,"effectiveFrom" DESC LIMIT 1`;
      if(!rules.length) throw new BadRequestException('No existe una regla de valorización de horas extra vigente para este contrato y fecha');
      const divisor=Number(rules[0].monthlyDivisor), factor=1+Number(rules[0].surchargePercent)/100;
      if(!(divisor>0) || !(factor>=1)) throw new BadRequestException('La regla de valorización vigente contiene parámetros inválidos');
      const unitAmount=Number(contract.baseSalary)/divisor*factor;
      valuation={ruleId:rules[0].id,unitAmount,amount:unitAmount*(total/60)};
    }
    return this.prisma.$transaction(async tx=>{
      const current=await tx.$queryRaw<Array<{payrollInputId:string|null}>>`SELECT "payrollInputId" FROM "WorkRequest" WHERE id=${id} FOR UPDATE`;
      if(!current.length) throw new NotFoundException('Solicitud no encontrada');
      if(current[0].payrollInputId) throw new BadRequestException('La solicitud ya fue transferida a Nómina');
      const input=await tx.payrollInput.create({data:{payrollPeriodId:dto.payrollPeriodId,employeeId:request.employeeId,contractId:contract.id,conceptId:dto.conceptId,hours,minutes,unitAmount:valuation?.unitAmount,amount:valuation?.amount,effectiveFrom:new Date(request.workDate),documentReference:`WORK_REQUEST:${id}`,externalReference:valuation?`OVERTIME_RULE:${valuation.ruleId}`:null,notes:`${request.type==='OVERTIME'?'Hora extra':'Extensión horaria'} aprobada. Antecedente generado desde solicitud ${id}.`,source:'WORK_REQUEST',status:'DRAFT',createdBy:user.email}});
      await tx.$executeRaw`UPDATE "WorkRequest" SET "payrollInputId"=${input.id},"payrollTransferredAt"=CURRENT_TIMESTAMP,"payrollTransferredBy"=${user.email},"updatedAt"=CURRENT_TIMESTAMP WHERE id=${id}`;
      return {requestId:id,payrollInput:input,valuationPending:request.type!=='OVERTIME',valuationRuleId:valuation?.ruleId??null,message:request.type==='OVERTIME'?'Antecedente DRAFT valorizado mediante regla vigente.':'Antecedente DRAFT creado sin valorización automática.'};
    });
  }
  async hrReview(id:string,status:Decision,user:AuthenticatedUser,comment?:string){const r=await this.one(id) as any;if(r.status!=='PENDING')throw new BadRequestException('Solo una solicitud pendiente puede resolverse');const manager=await this.managerId(r.employeeId);if(manager){const d=await this.prisma.$queryRaw<Array<{decision:string}>>`SELECT decision FROM "WorkRequestReviewAudit" WHERE "workRequestId"=${id} AND stage='MANAGER' ORDER BY "createdAt" DESC LIMIT 1`;if(!d.length)throw new BadRequestException('Requiere revisión previa de jefatura');if(d[0].decision!=='APPROVED')throw new BadRequestException('Fue rechazada por jefatura');}await this.audit(id,'HR',status,user,comment);await this.prisma.$executeRaw`UPDATE "WorkRequest" SET status=${status},"updatedAt"=CURRENT_TIMESTAMP WHERE id=${id}`;return this.one(id);}
}
