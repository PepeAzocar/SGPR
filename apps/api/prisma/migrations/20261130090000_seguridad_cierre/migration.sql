-- SEG-CIERRE (prioridades 2 y 3 de la auditoría de seguridad). Solo configuración de seguridad:
-- no modifica usuarios existentes, remuneraciones, liquidaciones ni aprobaciones.
--  * Matriz configurable de roles incompatibles (evaluada por persona/RUN sobre todas sus cuentas).
--  * Roles de aprobación separados (revisión, aprobación y cierre de correcciones; autorización de pagos).
--  * Permiso explícito payroll.payments.authorize (el rol ADMIN legado ya no autoriza pagos por sí mismo).
--  * Las aprobaciones económicas dejan de estar en SYSTEM_ADMIN: administrar no es aprobar.

CREATE TABLE "seg_rol_incompatible" (
  "id"        TEXT PRIMARY KEY,
  "roleAId"   TEXT NOT NULL REFERENCES "AccessRole"("id") ON DELETE RESTRICT,
  "roleBId"   TEXT NOT NULL REFERENCES "AccessRole"("id") ON DELETE RESTRICT,
  "reason"    VARCHAR(300) NOT NULL,
  "active"    BOOLEAN NOT NULL DEFAULT true,
  "createdBy" VARCHAR(150) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedBy" VARCHAR(150),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "seg_rol_incompatible_distintos" CHECK ("roleAId" <> "roleBId")
);
-- El par es simétrico: (A,B) = (B,A).
CREATE UNIQUE INDEX "seg_rol_incompatible_par_uq" ON "seg_rol_incompatible" (LEAST("roleAId", "roleBId"), GREATEST("roleAId", "roleBId"));

INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_pay_authorize', 'payroll.payments.authorize', 'Autorizar y conciliar pagos de nómina', 'PAYROLL', 'Autorización, archivo, conciliación y reemisión de lotes de pago (control económico: requiere asignación explícita)', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_corr_reviewer', 'PAYROLL_CORRECTION_REVIEWER', 'Revisor de correcciones de nómina', 'Nivel 1 del circuito de correcciones', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_corr_approver', 'PAYROLL_CORRECTION_APPROVER', 'Aprobador de correcciones de nómina', 'Nivel 2 del circuito de correcciones', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_corr_closer', 'PAYROLL_CORRECTION_CLOSER', 'Cierre de correcciones de nómina', 'Cierre definitivo de correcciones aprobadas', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_pay_authorizer', 'PAYROLL_PAYMENT_AUTHORIZER', 'Autorizador de pagos de nómina', 'Autorización y conciliación de lotes de pago', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "AccessRole" r JOIN "AccessPermission" p ON
     (r.code = 'PAYROLL_CORRECTION_REVIEWER' AND p.code IN ('payroll.correction.review', 'payroll.view'))
  OR (r.code = 'PAYROLL_CORRECTION_APPROVER' AND p.code IN ('payroll.correction.approve', 'payroll.view'))
  OR (r.code = 'PAYROLL_CORRECTION_CLOSER' AND p.code IN ('payroll.correction.close', 'payroll.view'))
  OR (r.code = 'PAYROLL_PAYMENT_AUTHORIZER' AND p.code IN ('payroll.payments.authorize', 'payroll.view'))
ON CONFLICT DO NOTHING;

-- SYSTEM_ADMIN conserva la administración; las aprobaciones económicas se asignan con roles propios.
DELETE FROM "AccessRolePermission" rp USING "AccessRole" r, "AccessPermission" p
WHERE rp."roleId" = r.id AND rp."permissionId" = p.id AND r.code = 'SYSTEM_ADMIN'
  AND p.code IN ('payroll.correction.review', 'payroll.correction.approve', 'payroll.correction.close', 'payroll.payments.authorize',
                 'medical_leaves.economic.approve', 'medical_leaves.economic.reverse', 'signature.approve', 'vacations.adjust.approve', 'family_allowance.approve');

-- Matriz inicial (configurable desde Seguridad → Roles incompatibles).
INSERT INTO "seg_rol_incompatible" ("id", "roleAId", "roleBId", "reason", "createdBy")
SELECT 'inc_' || md5(a.code || b.code), a.id, b.id, x.reason, 'migracion'
FROM (VALUES
  ('PAYROLL_OPERATOR', 'PAYROLL_CORRECTION_REVIEWER', 'Quien opera y calcula la nómina no revisa sus correcciones'),
  ('PAYROLL_OPERATOR', 'PAYROLL_CORRECTION_APPROVER', 'Quien opera y calcula la nómina no aprueba sus correcciones'),
  ('PAYROLL_OPERATOR', 'PAYROLL_PAYMENT_AUTHORIZER', 'Quien calcula la nómina no autoriza sus pagos'),
  ('PAYROLL_CORRECTION_REVIEWER', 'PAYROLL_CORRECTION_APPROVER', 'Los dos niveles del circuito deben ser personas distintas'),
  ('SYSTEM_ADMIN', 'PAYROLL_CORRECTION_APPROVER', 'Quien administra la seguridad no aprueba operaciones económicas'),
  ('SYSTEM_ADMIN', 'PAYROLL_PAYMENT_AUTHORIZER', 'Quien administra la seguridad no autoriza pagos'),
  ('SIGNATURE_REQUESTER', 'SIGNATURE_APPROVER', 'Quien solicita firmas no las aprueba')
) AS x(a, b, reason)
JOIN "AccessRole" a ON a.code = x.a JOIN "AccessRole" b ON b.code = x.b
ON CONFLICT DO NOTHING;
