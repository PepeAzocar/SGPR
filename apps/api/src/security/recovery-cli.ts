/**
 * SEG-CIERRE: recuperación administrativa LOCAL (evita quedar sin acceso). Solo se ejecuta en el
 * servidor, con acceso al sistema operativo y a la base de datos; no existe por HTTP. Cada uso queda
 * en SecurityAuditLog (RECUPERACION_LOCAL) con el usuario del sistema operativo y el equipo.
 *
 * Uso (desde apps/api):
 *   node dist/security/recovery-cli.js --email admin@gpr.local --motivo "Teléfono extraviado; identidad verificada en persona" [--desbloquear] [--restablecer-mfa] [--clave-temporal] [--alcance-empresas]
 * --alcance-empresas: asigna a la cuenta TODAS las empresas existentes (evita perder la nómina tras crear una empresa
 *   cuando no hay otro administrador). No otorga el privilegio global; queda auditado.
 * --registrar-run <RUN>: IDN-01, registra UNA vez el RUN de una cuenta que no tiene identidad (p. ej. el administrador
 *   inicial), cuando no puede hacerlo desde Seguridad → «Mi identidad». No otorga roles ni permisos; el RUN no puede
 *   pertenecer a otra cuenta y luego es inmutable. Queda auditado (RECUPERACION_LOCAL con registroIdentidad).
 * Sin opciones de acción solo informa el estado de la cuenta.
 */
import 'reflect-metadata';
import { hostname, userInfo } from 'node:os';
import { randomInt } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { passwordPolicyViolations } from './password-policy.js';
import { checkRut } from '../common/validators/rut.util.js';

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const flag = (name: string) => process.argv.includes(name);

function temporaryPassword(email: string) {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '#$%&*+-=?@'];
  for (;;) {
    const chars = Array.from({ length: 18 }, (_, i) => { const set = sets[i % sets.length]; return set[randomInt(set.length)]; });
    for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
    const pwd = chars.join('');
    if (!passwordPolicyViolations(pwd, email).length) return pwd;
  }
}

async function main() {
  const email = (arg('--email') ?? '').trim().toLowerCase();
  const reason = (arg('--motivo') ?? '').trim();
  if (!email) throw new Error('Indique --email');
  const runArg = arg('--registrar-run');
  const actions = { unlock: flag('--desbloquear'), resetMfa: flag('--restablecer-mfa'), tempPassword: flag('--clave-temporal'), scope: flag('--alcance-empresas'), run: runArg !== undefined };
  const acting = actions.unlock || actions.resetMfa || actions.tempPassword || actions.scope || actions.run;
  if (acting && reason.length < 10) throw new Error('Indique --motivo (mínimo 10 caracteres: causa y cómo se verificó la identidad)');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const prisma = app.get(PrismaService);
    const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
    if (!user) throw new Error(`No existe la cuenta ${email}`);
    const cred = await prisma.portalCredential.upsert({ where: { userId: user.id }, update: {}, create: { userId: user.id } });
    const empRut = user.employeeId ? (await prisma.employee.findUnique({ where: { id: user.employeeId }, select: { rut: true } }))?.rut ?? null : null;
    console.log(`Cuenta ${user.email} · activa=${user.isActive} · bloqueada=${!!cred.lockedUntil && cred.lockedUntil > new Date()} · segundo factor=${cred.mfaEnabledAt ? 'enrolado' : 'no enrolado'} · identidad=${user.personRut ?? empRut ?? 'SIN RUN REGISTRADO'}`);
    if (!acting) return;
    let newRut: string | null = null;
    if (actions.run) {
      if (user.personRut || empRut) throw new Error('La cuenta ya tiene identidad registrada; el RUN no se modifica');
      const c = checkRut(runArg ?? '');
      if (!c.valid) throw new Error(c.reason === 'DV' ? 'RUN con dígito verificador incorrecto' : 'RUN con formato inválido');
      // Misma regla que «Mi identidad»: puede coincidir con cuentas SIN privilegios de la misma persona (quedan vinculadas).
      const owners = await prisma.user.findMany({ where: { id: { not: user.id }, OR: [{ personRut: c.normalized }, { employee: { rut: c.normalized } }] }, select: { email: true, role: true, _count: { select: { accessRoles: true } } } });
      const privileged = owners.filter((o) => o._count.accessRoles > 0 || o.role === 'ADMIN' || o.role === 'RRHH');
      if (privileged.length) throw new Error(`El RUN ya está asociado a otra cuenta con privilegios administrativos (${privileged.map((o) => o.email).join(', ')}); la vinculación la registra otro administrador desde Seguridad`);
      if (owners.length) console.log(`Cuentas sin privilegios de la misma persona que quedan vinculadas: ${owners.map((o) => o.email).join(', ')}`);
      newRut = c.normalized;
    }
    let password: string | null = null;
    let added = 0;
    await prisma.$transaction(async (tx) => {
      if (actions.unlock || actions.resetMfa) {
        await tx.portalCredential.update({ where: { userId: user.id }, data: { failedCount: 0, lockedUntil: null, updatedAt: new Date(), ...(actions.resetMfa ? { mfaSecretEnc: null, mfaPendingSecretEnc: null, mfaEnabledAt: null, mfaLastStep: null } : {}) } });
      }
      if (actions.tempPassword) {
        password = temporaryPassword(user.email);
        await tx.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(password, 12), updatedBy: 'recuperacion-local' } });
      }
      if (actions.resetMfa) await tx.mfaRecoveryCode.updateMany({ where: { userId: user.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      if (actions.scope) {
        const entities = await tx.legalEntity.findMany({ select: { id: true } });
        const r = await tx.userLegalEntityScope.createMany({ data: entities.map((e) => ({ userId: user.id, legalEntityId: e.id })), skipDuplicates: true });
        added = r.count;
      }
      if (newRut) await tx.user.update({ where: { id: user.id }, data: { personRut: newRut, updatedBy: 'recuperacion-local' } });
      if (actions.resetMfa || actions.tempPassword) await tx.portalSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'RECUPERACION_LOCAL' } });
      await tx.securityAuditLog.create({ data: {
        action: 'RECUPERACION_LOCAL', targetUserId: user.id, targetEmail: user.email, performedBy: `local:${userInfo().username}@${hostname()}`,
        detail: { motivo: reason, desbloqueo: actions.unlock, mfaRestablecido: actions.resetMfa, claveTemporal: actions.tempPassword, alcanceEmpresas: actions.scope, registroIdentidad: newRut ? { antes: null, despues: newRut } : false },
      } });
    });
    console.log('Recuperación aplicada y auditada (RECUPERACION_LOCAL).');
    if (actions.resetMfa) console.log('En el próximo ingreso la cuenta deberá enrolar nuevamente su aplicación autenticadora.');
    if (newRut) console.log(`Identidad registrada: ${newRut} (inmutable; no otorga privilegios).`);
    if (actions.scope) console.log('Empresas agregadas al alcance de la cuenta: ' + added + ' (sin privilegio global).');
    if (password) console.log(`Clave temporal (se muestra UNA vez; entréguela en persona y cámbiela): ${password}`);
  } finally {
    await app.close();
  }
}

main().catch((err) => { console.error(`ERROR: ${(err as Error).message}`); process.exit(1); });
