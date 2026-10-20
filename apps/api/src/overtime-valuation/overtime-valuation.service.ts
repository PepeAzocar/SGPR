import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreateOvertimeValuationRuleDto } from './dto/create-overtime-valuation-rule.dto.js';

type Rule = { id:string; name:string; laborRegimeId:string|null; legalEntityId:string|null; weeklyHours:number|null; monthlyDivisor:unknown; surchargePercent:unknown; effectiveFrom:Date; effectiveTo:Date|null; isActive:boolean };
@Injectable()
export class OvertimeValuationService {
  constructor(private prisma: PrismaService) {}
  list(){ return this.prisma.$queryRaw<Array<Rule>>`SELECT * FROM "OvertimeValuationRule" ORDER BY "effectiveFrom" DESC,"createdAt" DESC`; }
  async create(dto:CreateOvertimeValuationRuleDto, user:string){
    const from=new Date(dto.effectiveFrom), to=dto.effectiveTo?new Date(dto.effectiveTo):null;
    if(to && to<from) throw new BadRequestException('La vigencia final no puede ser anterior a la inicial');
    const id=randomUUID();
    await this.prisma.$executeRaw`INSERT INTO "OvertimeValuationRule" ("id","name","laborRegimeId","legalEntityId","weeklyHours","monthlyDivisor","surchargePercent","effectiveFrom","effectiveTo","isActive","createdBy","createdAt","updatedAt") VALUES (${id},${dto.name.trim()},${dto.laborRegimeId??null},${dto.legalEntityId??null},${dto.weeklyHours??null},${dto.monthlyDivisor},${dto.surchargePercent},${from},${to},${dto.isActive??true},${user},CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`;
    return this.one(id);
  }
  async one(id:string){ const r=await this.prisma.$queryRaw<Array<Rule>>`SELECT * FROM "OvertimeValuationRule" WHERE id=${id} LIMIT 1`; if(!r.length)throw new NotFoundException('Regla de valorización no encontrada'); return r[0]; }
  async deactivate(id:string){ await this.one(id); await this.prisma.$executeRaw`UPDATE "OvertimeValuationRule" SET "isActive"=false,"updatedAt"=CURRENT_TIMESTAMP WHERE id=${id}`; return this.one(id); }
  async preview(ruleId:string, baseSalary:number, minutes:number){
    if(baseSalary<0 || minutes<=0) throw new BadRequestException('Sueldo base y minutos deben ser válidos');
    const r=await this.one(ruleId); const divisor=Number(r.monthlyDivisor), factor=1+Number(r.surchargePercent)/100;
    const unitAmount=baseSalary/divisor*factor; const amount=unitAmount*(minutes/60);
    return {ruleId:r.id,baseSalary,minutes,monthlyDivisor:divisor,surchargePercent:Number(r.surchargePercent),hourlyBase:baseSalary/divisor,multiplier:factor,unitAmount,amount};
  }
}
