-- GPR · Procedimiento de recuperación de la migración 20261217090000_prev01_previred (PREV-01).
-- Úsese SOLO si la migración presenta una inconsistencia y ANTES de generar archivos Previred: se detiene si ya hay
-- emisiones o eventos registrados, o si los roles nuevos fueron asignados (en ese caso: restaurar el respaldo previo).
-- No toca nóminas, liquidaciones ni históricos.
-- Ejecutar con la API detenida:  psql -d gpr -v ON_ERROR_STOP=1 -f revertir_20261217090000_prev01_previred.sql

BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "prev_emision") OR EXISTS (SELECT 1 FROM "prev_evento") THEN RAISE EXCEPTION 'Ya existen emisiones o eventos Previred: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "UserAccessRole" WHERE "roleId" IN ('role_prev_operator','role_prev_authorizer')) THEN RAISE EXCEPTION 'Los roles Previred ya están asignados: retire las asignaciones o use el respaldo previo completo'; END IF;
END $$;

DELETE FROM "seg_rol_incompatible" WHERE "id" LIKE 'inc_prev01_%';
DELETE FROM "AccessRolePermission" WHERE "roleId" IN ('role_prev_operator','role_prev_authorizer') OR "permissionId" IN ('perm_prev_view','perm_prev_export','perm_prev_authorize','perm_prev_register');
DELETE FROM "AccessRole" WHERE "id" IN ('role_prev_operator','role_prev_authorizer');
DELETE FROM "AccessPermission" WHERE "id" IN ('perm_prev_view','perm_prev_export','perm_prev_authorize','perm_prev_register');
DROP TABLE "prev_evento";
DROP TABLE "prev_emision";
DROP FUNCTION prev_emision_guard();
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261217090000_prev01_previred';
COMMIT;
