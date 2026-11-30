-- REVERSIÓN de la migración 20270103090000_acum01_legales_locales (ACUM-01).
-- Uso: SOLO con respaldo verificado y API detenida. Ejecutar en una transacción:
--   psql -h localhost -U postgres -d <base> -v ON_ERROR_STOP=1 -f REVERTIR_ACUM01.sql
-- Efecto: elimina los acumuladores LOCALES y LEGALES (y sus versiones, miembros y auditoría), las columnas, la
-- tabla de auditoría, los triggers y el permiso/rol de aprobación; restaura el índice único global de código y
-- los CHECK anteriores. NO toca PayrollResultAccumulator: los valores ya calculados de acumuladores LOCAL/LEGAL
-- quedan como historia (su columna accumulatorVersionId no tiene clave foránea). Revise antes:
--   SELECT kind, count(*) FROM "PayrollResultAccumulator" GROUP BY kind;
BEGIN;

DROP TRIGGER IF EXISTS "PayrollAccumulator_guard" ON "PayrollAccumulator";
DROP TRIGGER IF EXISTS "PayrollAccumulatorVersion_guard" ON "PayrollAccumulatorVersion";
DROP TRIGGER IF EXISTS "PayrollAccumulatorMember_guard" ON "PayrollAccumulatorMember";
DROP TRIGGER IF EXISTS "PayrollAccumulatorAudit_immutable" ON "PayrollAccumulatorAudit";
DROP FUNCTION IF EXISTS gpr_acum_guard();
DROP FUNCTION IF EXISTS gpr_acum_version_guard();
DROP FUNCTION IF EXISTS gpr_acum_member_guard();
DROP FUNCTION IF EXISTS gpr_acum_audit_immutable();

DROP TABLE IF EXISTS "PayrollAccumulatorAudit";

-- Acumuladores nuevos (LOCAL y LEGAL): miembros en cascada con sus versiones.
DELETE FROM "PayrollAccumulatorVersion" WHERE "accumulatorId" IN (SELECT id FROM "PayrollAccumulator" WHERE kind IN ('LOCAL', 'LEGAL'));
DELETE FROM "PayrollAccumulator" WHERE kind IN ('LOCAL', 'LEGAL');
DELETE FROM "PayrollAccumulatorMember" WHERE selector = 'CUADRANTE';

ALTER TABLE "PayrollAccumulator" DROP CONSTRAINT IF EXISTS "PayrollAccumulator_local_prefix_check";
ALTER TABLE "PayrollAccumulator" DROP CONSTRAINT IF EXISTS "PayrollAccumulator_local_scope_check";
ALTER TABLE "PayrollAccumulator" DROP CONSTRAINT IF EXISTS "PayrollAccumulator_kind_check";
ALTER TABLE "PayrollAccumulator" ADD CONSTRAINT "PayrollAccumulator_kind_check" CHECK ("kind" IN ('SISTEMA', 'CONFIGURABLE'));
ALTER TABLE "PayrollAccumulatorMember" DROP CONSTRAINT IF EXISTS "PayrollAccumulatorMember_selector_check";
ALTER TABLE "PayrollAccumulatorMember" ADD CONSTRAINT "PayrollAccumulatorMember_selector_check" CHECK ("selector" IN ('CONCEPTO', 'MARCA', 'TIPO', 'ACUMULADOR'));
ALTER TABLE "PayrollAccumulatorVersion" DROP CONSTRAINT IF EXISTS "PayrollAccumulatorVersion_stage_check";

DROP INDEX IF EXISTS "PayrollAccumulator_code_common_key";
DROP INDEX IF EXISTS "PayrollAccumulator_entity_code_key";
DROP INDEX IF EXISTS "PayrollAccumulator_legalEntityId_code_idx";
CREATE UNIQUE INDEX "PayrollAccumulator_code_key" ON "PayrollAccumulator"("code");

ALTER TABLE "PayrollAccumulator" DROP CONSTRAINT IF EXISTS "PayrollAccumulator_legalEntityId_fkey";
ALTER TABLE "PayrollAccumulator" DROP CONSTRAINT IF EXISTS "PayrollAccumulator_laborRegimeId_fkey";
ALTER TABLE "PayrollAccumulator" DROP CONSTRAINT IF EXISTS "PayrollAccumulator_targetGroupId_fkey";
ALTER TABLE "PayrollAccumulator" DROP COLUMN IF EXISTS "copiedFromId", DROP COLUMN IF EXISTS "laborRegimeId", DROP COLUMN IF EXISTS "legalEntityId", DROP COLUMN IF EXISTS "purpose", DROP COLUMN IF EXISTS "targetGroupId";
ALTER TABLE "PayrollAccumulatorVersion" DROP COLUMN IF EXISTS "approvedAt", DROP COLUMN IF EXISTS "approvedBy", DROP COLUMN IF EXISTS "inactivatedAt", DROP COLUMN IF EXISTS "inactivatedBy",
  DROP COLUMN IF EXISTS "inactivationReason", DROP COLUMN IF EXISTS "rejectedAt", DROP COLUMN IF EXISTS "rejectedBy", DROP COLUMN IF EXISTS "rejectionReason", DROP COLUMN IF EXISTS "stage",
  DROP COLUMN IF EXISTS "submittedAt", DROP COLUMN IF EXISTS "submittedBy";

DELETE FROM "UserAccessRole" WHERE "roleId" IN (SELECT id FROM "AccessRole" WHERE code = 'PAYROLL_ACCUMULATOR_APPROVER');
DELETE FROM "AccessRolePermission" WHERE "roleId" IN (SELECT id FROM "AccessRole" WHERE code = 'PAYROLL_ACCUMULATOR_APPROVER') OR "permissionId" IN (SELECT id FROM "AccessPermission" WHERE code = 'payroll.accumulators.approve');
DELETE FROM "AccessRole" WHERE code = 'PAYROLL_ACCUMULATOR_APPROVER';
DELETE FROM "AccessPermission" WHERE code = 'payroll.accumulators.approve';

DELETE FROM "_prisma_migrations" WHERE migration_name = '20270103090000_acum01_legales_locales';
COMMIT;
