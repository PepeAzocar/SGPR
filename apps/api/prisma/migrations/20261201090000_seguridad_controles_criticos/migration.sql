-- SEG-CRIT: cierre de controles críticos. Solo seguridad: no modifica datos económicos.
--  * Alcance por empleador estricto: sin empresas asignadas no hay acceso a la nómina. El acceso a todas
--    las empresas exige el permiso explícito payroll.scope.global (rol PAYROLL_GLOBAL_SCOPE), auditado.
--  * Transición segura: las cuentas operadoras ACTIVAS sin empresas asignadas reciben explícitamente las
--    empresas existentes (hoy solo admin@gpr.local), con registro en SecurityAuditLog.
--  * Códigos de recuperación MFA de un solo uso (hash bcrypt).

INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_payroll_scope_global', 'payroll.scope.global', 'Acceso a la nómina de todas las empresas', 'PAYROLL', 'Privilegio global explícito: sin él, solo las empresas asignadas a la cuenta. Restringido a operadores con RUN; auditado', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_payroll_global', 'PAYROLL_GLOBAL_SCOPE', 'Alcance global de nómina', 'Acceso a la nómina de todas las empresas (privilegio restringido y auditado)', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "AccessRole" r JOIN "AccessPermission" p ON r.code = 'PAYROLL_GLOBAL_SCOPE' AND p.code = 'payroll.scope.global'
ON CONFLICT DO NOTHING;

-- Concentración de alcance global con autorización de pagos o aprobación de correcciones: incompatible.
INSERT INTO "seg_rol_incompatible" ("id", "roleAId", "roleBId", "reason", "createdBy")
SELECT 'inc_' || md5(a.code || b.code), a.id, b.id, x.reason, 'migracion'
FROM (VALUES
  ('PAYROLL_GLOBAL_SCOPE', 'PAYROLL_PAYMENT_AUTHORIZER', 'El alcance global no se combina con la autorización de pagos'),
  ('PAYROLL_GLOBAL_SCOPE', 'PAYROLL_CORRECTION_APPROVER', 'El alcance global no se combina con la aprobación de correcciones')
) AS x(a, b, reason)
JOIN "AccessRole" a ON a.code = x.a JOIN "AccessRole" b ON b.code = x.b
ON CONFLICT DO NOTHING;

-- Transición: alcance explícito para operadores activos sin empresas (evita perder el acceso).
WITH ops AS (
  SELECT u.id, u.email FROM "User" u
  WHERE u."isActive"
    AND (u.role IN ('ADMIN', 'RRHH') OR u."userType" = 'OPERADOR' OR EXISTS (SELECT 1 FROM "UserAccessRole" ur WHERE ur."userId" = u.id))
    AND NOT EXISTS (SELECT 1 FROM "UserLegalEntityScope" s WHERE s."userId" = u.id)
), ins AS (
  INSERT INTO "UserLegalEntityScope" ("userId", "legalEntityId", "createdAt")
  SELECT o.id, le.id, CURRENT_TIMESTAMP FROM ops o CROSS JOIN "LegalEntity" le
  ON CONFLICT DO NOTHING
  RETURNING "userId", "legalEntityId"
)
INSERT INTO "SecurityAuditLog" (id, action, "targetUserId", "targetEmail", "performedById", "performedBy", detail, "createdAt")
SELECT 'mig_scope_' || md5(o.id), 'ALCANCE_EMPRESAS_TRANSICION', o.id, o.email, NULL, 'migracion',
       jsonb_build_object('motivo', 'Alcance por empleador estricto: se asignan explícitamente las empresas existentes a una cuenta operadora sin alcance', 'empresas', (SELECT jsonb_agg(i."legalEntityId") FROM ins i WHERE i."userId" = o.id)),
       CURRENT_TIMESTAMP
FROM ops o WHERE EXISTS (SELECT 1 FROM ins i WHERE i."userId" = o.id);

CREATE TABLE "seg_codigo_recuperacion_mfa" (
  "id"        TEXT PRIMARY KEY,
  "userId"    TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "codeHash"  VARCHAR(100) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "usedAt"    TIMESTAMP(3),
  "usedIp"    VARCHAR(64),
  "revokedAt" TIMESTAMP(3)
);
CREATE INDEX "seg_codigo_recuperacion_mfa_user_idx" ON "seg_codigo_recuperacion_mfa" ("userId") WHERE "usedAt" IS NULL AND "revokedAt" IS NULL;
-- Un código usado o revocado no vuelve a quedar disponible.
CREATE OR REPLACE FUNCTION seg_codigo_recuperacion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD."usedAt" IS NOT NULL AND NEW."usedAt" IS DISTINCT FROM OLD."usedAt")
     OR (OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt")
     OR NEW."codeHash" <> OLD."codeHash" OR NEW."userId" <> OLD."userId" THEN
    RAISE EXCEPTION 'SEG_GUARD: un código de recuperación usado o revocado no se reutiliza ni se modifica';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "seg_codigo_recuperacion_guard" BEFORE UPDATE ON "seg_codigo_recuperacion_mfa"
  FOR EACH ROW EXECUTE FUNCTION seg_codigo_recuperacion_guard();
