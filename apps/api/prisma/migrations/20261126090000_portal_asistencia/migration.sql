-- Portal Local: modo asistencia de solo lectura (sin tablas nuevas).
-- Las sesiones de asistencia y cada consulta quedan en la bitácora encadenada e inmutable col_auditoria.
-- Solo agrega el permiso portal.assist y el rol PORTAL_SUPPORT (idempotente, no destructivo).
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_portal_assist', 'portal.assist', 'Asistir colaboradores en el portal', 'PORTAL', 'Modo asistencia de solo lectura: ver el portal de un colaborador con motivo registrado y trazabilidad (sin credenciales ni datos clínicos)', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_portal_support', 'PORTAL_SUPPORT', 'Soporte del Portal del Colaborador', 'Atención guiada de colaboradores en modo asistencia (solo lectura, auditado)', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE (r.code IN ('PORTAL_SUPPORT', 'SYSTEM_ADMIN') AND p.code = 'portal.assist')
ON CONFLICT DO NOTHING;
