-- GPR · Procedimiento de recuperación de la migración 20261216090000_lre02_roles_aprobacion (LRE-02).
-- Úsese SOLO si la migración presenta una inconsistencia y ANTES de operar el circuito nuevo. Se detiene si:
--  - algún mapeo fue presentado o aprobado con el circuito LRE-02, o la bitácora tiene eventos posteriores a la migración;
--  - hay prestaciones registradas, exportaciones con motivo de rectificación o roles nuevos asignados a personas.
-- En esos casos: restaurar el respaldo previo completo. No toca nóminas, liquidaciones ni emisiones.
-- Ejecutar con la API detenida:  psql -d gpr -v ON_ERROR_STOP=1 -f revertir_20261216090000_lre02_roles_aprobacion.sql

BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "lre_mapeo" WHERE "preparedAt" IS NOT NULL OR "approvedByRut" IS NOT NULL) THEN RAISE EXCEPTION 'Hay mapeos presentados o aprobados con LRE-02: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "lre_mapeo_evento" WHERE "id" NOT LIKE 'lre-ev-ini-%') THEN RAISE EXCEPTION 'La bitácora del mapeo tiene eventos nuevos: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "lre_prestacion") THEN RAISE EXCEPTION 'Hay prestaciones registradas: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "lre_emision" WHERE "rectificationReason" IS NOT NULL) THEN RAISE EXCEPTION 'Hay rectificaciones con motivo: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "UserAccessRole" WHERE "roleId" IN ('role_lre_admin','role_lre_reviewer','role_lre_approver','role_rj_verifier','role_rj_approver','role_legal_reviewer','role_fin_l1','role_fin_l2','role_extra_reviewer','role_extra_approver')) THEN RAISE EXCEPTION 'Los roles nuevos ya están asignados: retire las asignaciones o use el respaldo previo completo'; END IF;
END $$;

DELETE FROM "seg_rol_incompatible" WHERE "id" LIKE 'inc_lre02_%';
DELETE FROM "AccessRolePermission" WHERE "roleId" IN ('role_lre_admin','role_lre_reviewer','role_lre_approver','role_rj_verifier','role_rj_approver','role_legal_reviewer','role_fin_l1','role_fin_l2','role_extra_reviewer','role_extra_approver');
DELETE FROM "AccessRole" WHERE "id" IN ('role_lre_admin','role_lre_reviewer','role_lre_approver','role_rj_verifier','role_rj_approver','role_legal_reviewer','role_fin_l1','role_fin_l2','role_extra_reviewer','role_extra_approver');
DELETE FROM "AccessRolePermission" WHERE "permissionId" = 'perm_lre_review';
DELETE FROM "AccessPermission" WHERE "id" = 'perm_lre_review';

ALTER TABLE "lre_emision" DROP COLUMN "rectificationReason";
DROP TABLE "lre_prestacion";
DROP TABLE "lre_mapeo_evento";
ALTER TABLE "lre_mapeo" DROP CONSTRAINT "lre_mapeo_preparado_distinto";
ALTER TABLE "lre_mapeo" DROP COLUMN "approvedByRut", DROP COLUMN "preparedAt", DROP COLUMN "preparedByRut", DROP COLUMN "preparedByUserId", DROP COLUMN "preparedBy";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261216090000_lre02_roles_aprobacion';
COMMIT;
