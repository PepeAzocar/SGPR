-- Initial additive RBAC catalogue. Safe to rerun conceptually through unique codes.
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_people_view','people.view','Consultar Gestión de Personas','PEOPLE','Acceso de consulta a Gestión de Personas',CURRENT_TIMESTAMP),
('perm_people_manage','people.manage','Gestionar Personas','PEOPLE','Crear y modificar información de personas',CURRENT_TIMESTAMP),
('perm_payroll_view','payroll.view','Consultar Nómina','PAYROLL','Acceso de consulta a Nómina',CURRENT_TIMESTAMP),
('perm_payroll_manage','payroll.manage','Operar Nómina','PAYROLL','Ingresar movimientos y ejecutar procesos de nómina',CURRENT_TIMESTAMP),
('perm_utilities_view','utilities.view','Consultar Utilidades','UTILITIES','Acceso a utilidades y parametrización',CURRENT_TIMESTAMP),
('perm_utilities_manage','utilities.manage','Gestionar Utilidades','UTILITIES','Modificar parámetros y definiciones',CURRENT_TIMESTAMP),
('perm_security_view','security.view','Consultar Seguridad','SECURITY','Consultar roles, perfiles y usuarios',CURRENT_TIMESTAMP),
('perm_security_manage','security.manage','Administrar Seguridad','SECURITY','Administrar roles, permisos y asignaciones',CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_hr_operator','HR_OPERATOR','Operador RR.HH.','Operación de Gestión de Personas',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_payroll_operator','PAYROLL_OPERATOR','Operador de Nómina','Operación de remuneraciones',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_system_admin','SYSTEM_ADMIN','Administrador del Sistema','Administración integral del sistema',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId","permissionId")
SELECT r.id,p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE (r.code='HR_OPERATOR' AND p.code IN ('people.view','people.manage'))
   OR (r.code='PAYROLL_OPERATOR' AND p.code IN ('people.view','payroll.view','payroll.manage'))
   OR (r.code='SYSTEM_ADMIN')
ON CONFLICT DO NOTHING;
