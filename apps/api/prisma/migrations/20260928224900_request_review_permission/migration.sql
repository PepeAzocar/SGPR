-- Permiso aditivo para revisar solicitudes del Portal del Colaborador.
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_requests_review','requests.review','Revisar solicitudes de colaboradores','PEOPLE','Aprobar o rechazar solicitudes pendientes del Portal del Colaborador',CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId","permissionId")
SELECT r.id,p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE r.code IN ('HR_OPERATOR','SYSTEM_ADMIN') AND p.code='requests.review'
ON CONFLICT DO NOTHING;
