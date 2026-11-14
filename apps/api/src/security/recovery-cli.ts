/**
 * SEG-CIERRE: recuperación administrativa LOCAL (evita quedar sin acceso). Solo se ejecuta en el
 * servidor, con acceso al sistema operativo y a la base de datos; no existe por HTTP. Cada uso queda
 * en SecurityAuditLog (RECUPERACION_LOCAL) con el usuario del sistema operativo y el equipo.
 *
 * Uso (desde apps/api):
 *   node dist/security/recovery-cli.js --email admin@gpr.local --motivo "Teléfono extraviado; identidad verificada en persona" [--desbloquear] [--restablecer-mfa] [--clave-temporal] [--alcance-empresas]
 * --alcance-empresas: asigna a la cuenta TODAS las empresas existentes (evita perder la nómina tras crear una empresa
 *   cuando no hay otro administrador). No otorga el privilegio global; queda auditado.
 * --registrar-run <RUN>: IDN-01, DECLARA una vez el RUN de una cuenta sin identidad. Queda VALIDADO (formato y dígito
 *   verificador), que NO acredita identidad. Si el RUN coincide con otra cuenta o ficha se rechaza: no se vincula nada
 *   automáticamente (la declaración con coincidencias se hace en «Mi identidad» y la resuelve otro administrador).
 * --verificar-inicial <RUN> --documento CEDULA_IDENTIDAD --evidencia "..." [--confirmar-coincidencias "a@x,b@y"]:
 *   IDN-01, procedimiento EXCEPCIONAL y único para el administrador inicial (rol legado ADMIN) cuando NO existe ningún
 *   administrador con identidad verificada. Deja su identidad VERIFICADA (vía INICIAL_EXCEPCIONAL), con evidencia, usuario
 *   y equipo del sistema operativo. No otorga roles, permisos, empresas ni contraseñas; no sirve para otras cuentas y queda
 *   cerrado en cuanto exista un administrador verificado. Las coincidencias del RUN con cuentas SIN privilegios deben
 *   confirmarse una a una (restringen, no otorgan) y las de cuentas privilegiadas lo impiden.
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
  const initialArg = arg('--verificar-inicial');
  const actions = { unlock: flag('--desbloquear'), resetMfa: flag('--restablecer-mfa'), tempPassword: flag('--clave-temporal'), scope: flag('--alcance-empresas'), run: runArg !== undefined, initial: initialArg !== undefined };
  const acting = actions.unlock || actions.resetMfa || actions.tempPassword || actions.scope || actions.run || actions.initial;
  if (actions.run && actions.initial) throw new Error('Use --registrar-run o --verificar-inicial, no ambos');
  if (actions.initial && (actions.unlock || actions.resetMfa || actions.tempPassword || actions.scope)) throw new Error('--verificar-inicial se ejecuta sola (no se combina con otras acciones)');
  if (acting && reason.length < 10) throw new Error('Indique --motivo (mínimo 10 caracteres: causa y cómo se verificó la identidad)');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const prisma = app.get(PrismaService);
    const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
    if (!user) throw new Error(`No existe la cuenta ${email}`);
    const cred = await prisma.portalCredential.upsert({ where: { userId: user.id }, update: {}, create: { userId: user.id } });
    const empRut = user.employeeId ? (await prisma.employee.findUnique({ where: { id: user.employeeId }, select: { rut: true } }))?.rut ?? null : null;
    console.log(`Cuenta ${user.email} · activa=${user.isActive} · bloqueada=${!!cred.lockedUntil && cred.lockedUntil > new Date()} · segundo factor=${cred.mfaEnabledAt ? 'enrolado' : 'no enrolado'} · identidad=${user.personRut ?? empRut ?? 'SIN RUN REGISTRADO'}${user.personRut ? ` (${user.identityLevel ?? 'VALIDADO'})` : ''}`);
    const operator = `local:${userInfo().username}@${hostname()}`;
    const coincidences = async (rut: string) => {
      const users = await prisma.user.findMany({ where: { id: { not: user.id }, OR: [{ personRut: rut }, { employee: { rut } }] }, select: { email: true, role: true, _count: { select: { accessRoles: true } } } });
      const emps = await prisma.employee.findMany({ where: { rut, user: { is: null }, ...(user.employeeId ? { id: { not: user.employeeId } } : {}) }, select: { id: true } });
      return { users: users.map((u) => ({ ref: u.email, privileged: u._count.accessRoles > 0 || u.role === 'ADMIN' || u.role === 'RRHH' })), fichas: emps.map((e) => `ficha:${e.id}`) };
    };
    if (actions.initial) {
      const DOCS = ['CEDULA_IDENTIDAD', 'PASAPORTE', 'OTRO_DOCUMENTO_OFICIAL'];
      const documento = arg('--documento') ?? '', evidencia = (arg('--evidencia') ?? '').trim();
      if (!DOCS.includes(documento)) throw new Error(`Indique --documento (${DOCS.join(', ')})`);
      if (evidencia.length < 20) throw new Error('Indique --evidencia (mínimo 20 caracteres: documento, número de serie, quién lo revisó y cómo)');
      if (user.role !== 'ADMIN' || !user.isActive) throw new Error('El procedimiento excepcional solo aplica a la cuenta activa del administrador inicial (rol legado ADMIN)');
      if (user.identityLevel === 'VERIFICADO') throw new Error('La identidad de esta cuenta ya está verificada');
      const verifiedAdmins = await prisma.user.findMany({ where: { identityLevel: 'VERIFICADO', isActive: true, OR: [{ role: 'ADMIN' }, { accessRoles: { some: { role: { isActive: true, permissions: { some: { permission: { code: 'security.manage' } } } } } } }] }, select: { email: true } });
      if (verifiedAdmins.length) throw new Error(`Ya existe un administrador con identidad verificada (${verifiedAdmins.map((v) => v.email).join(', ')}): la verificación la hace él desde Seguridad, no este procedimiento`);
      const c = checkRut(initialArg ?? '');
      if (!c.valid) throw new Error(c.reason === 'DV' ? 'RUN con dígito verificador incorrecto' : 'RUN con formato inválido');
      if (user.personRut && user.personRut !== c.normalized) throw new Error('El RUN no coincide con el registrado en la cuenta; un RUN erróneo se corrige con aprobación de otro administrador');
      const co = await coincidences(c.normalized);
      const priv = co.users.filter((u) => u.privileged);
      if (priv.length) throw new Error(`El RUN coincide con cuentas privilegiadas (${priv.map((u) => u.ref).join(', ')}): requiere verificación por un administrador independiente`);
      const refs = [...co.users.map((u) => u.ref), ...co.fichas];
      const confirmed = (arg('--confirmar-coincidencias') ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
      if (refs.length && (refs.length !== confirmed.length || !refs.every((r) => confirmed.includes(r.toLowerCase())))) {
        throw new Error(`El RUN coincide con: ${refs.join(', ')}. No se vincula automáticamente: si son de su misma persona, confírmelas todas con --confirmar-coincidencias "${refs.join(',')}" (solo agregan restricciones de segregación).`);
      }
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('gpr.identity_actor', ${operator}, true)`;
        await tx.user.update({ where: { id: user.id }, data: { personRut: c.normalized, identityLevel: 'VERIFICADO', identityVerifiedAt: new Date(), identityVerifiedBy: operator, identityVerifiedById: null, identityVerifiedVia: 'INICIAL_EXCEPCIONAL', updatedBy: 'recuperacion-local' } });
        // Una declaración pendiente de la misma cuenta se resuelve: aprobada si es el mismo RUN, rechazada si no.
        const pend = await tx.segIdentidadSolicitud.findFirst({ where: { userId: user.id, estado: 'PENDIENTE' } });
        if (pend) await tx.segIdentidadSolicitud.update({ where: { id: pend.id }, data: { estado: pend.rutPropuesto === c.normalized && pend.tipo === 'DECLARACION' ? 'APROBADA' : 'RECHAZADA', resueltoPor: operator, resueltoEn: new Date(), resolucion: 'Resuelta por la verificación inicial excepcional', evidenciaVerificacion: `${documento}: ${evidencia}` } });
        await tx.securityAuditLog.create({ data: { action: 'RECUPERACION_LOCAL', targetUserId: user.id, targetEmail: user.email, performedBy: operator,
          detail: { motivo: reason, solicitudPendienteResuelta: pend?.id ?? null, verificacionInicialExcepcional: { rut: c.normalized, documento, evidencia, coincidenciasConfirmadas: refs, nota: 'Única; no otorga roles, permisos, empresas ni contraseñas. Se cierra al existir un administrador verificado.' } } } });
      });
      console.log(`Identidad del administrador inicial VERIFICADA por procedimiento excepcional: ${c.normalized}. No se otorgó ningún privilegio. El procedimiento queda cerrado.`);
      return;
    }
    if (!acting) return;
    let newRut: string | null = null;
    if (actions.run) {
      if (user.personRut || empRut) throw new Error('La cuenta ya tiene identidad registrada; el RUN no se modifica');
      const c = checkRut(runArg ?? '');
      if (!c.valid) throw new Error(c.reason === 'DV' ? 'RUN con dígito verificador incorrecto' : 'RUN con formato inválido');
      // Nunca vincula: con coincidencias, la declaración la resuelve otro administrador tras verificar la identidad.
      const co = await coincidences(c.normalized);
      const refs = [...co.users.map((u) => u.ref), ...co.fichas];
      if (refs.length) throw new Error(`El RUN coincide con otra cuenta o ficha (${refs.join(', ')}): no se vincula automáticamente. Declárelo en Seguridad → «Mi identidad» (queda pendiente) para que otro administrador lo verifique, o use --verificar-inicial si es el administrador inicial`);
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
      if (newRut) {
        await tx.$executeRaw`SELECT set_config('gpr.identity_actor', ${operator}, true)`;
        await tx.user.update({ where: { id: user.id }, data: { personRut: newRut, identityLevel: 'VALIDADO', updatedBy: 'recuperacion-local' } });
      }
      if (actions.resetMfa || actions.tempPassword) await tx.portalSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'RECUPERACION_LOCAL' } });
      await tx.securityAuditLog.create({ data: {
        action: 'RECUPERACION_LOCAL', targetUserId: user.id, targetEmail: user.email, performedBy: operator,
        detail: { motivo: reason, desbloqueo: actions.unlock, mfaRestablecido: actions.resetMfa, claveTemporal: actions.tempPassword, alcanceEmpresas: actions.scope, registroIdentidad: newRut ? { antes: null, despues: newRut } : false },
      } });
    });
    console.log('Recuperación aplicada y auditada (RECUPERACION_LOCAL).');
    if (actions.resetMfa) console.log('En el próximo ingreso la cuenta deberá enrolar nuevamente su aplicación autenticadora.');
    if (newRut) console.log(`RUN declarado y VALIDADO formalmente: ${newRut} (no acredita identidad; inmutable; no otorga privilegios).`);
    if (actions.scope) console.log('Empresas agregadas al alcance de la cuenta: ' + added + ' (sin privilegio global).');
    if (password) console.log(`Clave temporal (se muestra UNA vez; entréguela en persona y cámbiela): ${password}`);
  } finally {
    await app.close();
  }
}

main().catch((err) => { console.error(`ERROR: ${(err as Error).message}`); process.exit(1); });
