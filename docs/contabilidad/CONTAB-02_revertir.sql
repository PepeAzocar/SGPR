-- CONTAB-02 — Reversión de la migración 20261231090000_contab02_reglas_catalogo (vuelve al estado CONTAB-01).
-- Elimina la parametrización inicial (cuentas y reglas creadas por 'parametrizacion:CONTAB-02' que no tengan uso),
-- los roles, permisos e incompatibilidades contables nuevos, las columnas nuevas y restaura los disparadores CONTAB-01.
-- No toca conceptos, fórmulas, resultados, procesos ni nóminas. La bitácora (mantenedor_auditoria) es inmutable y
-- conserva el registro de la parametrización y de su reversión.
-- Se DETIENE si ya existen preasientos revisados, reversas o reversados (estados que CONTAB-01 no admite): en ese caso,
-- restaure el respaldo previo al despliegue. Uso: psql -v ON_ERROR_STOP=1 -d <base> -f CONTAB-02_revertir.sql
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "PayrollJournalDraft" WHERE "journalType" = 'REVERSA' OR "status" IN ('REVISADO', 'REVERSADO')) THEN
    RAISE EXCEPTION 'CONTAB-02: existen preasientos revisados o reversas: restaure el respaldo previo en lugar de esta reversión';
  END IF;
  IF EXISTS (SELECT 1 FROM "PayrollJournalDraftLine" l JOIN "TransitAccount" t ON t.id = l."transitAccountId" WHERE t."createdBy" = 'parametrizacion:CONTAB-02') THEN
    RAISE EXCEPTION 'CONTAB-02: hay preasientos que usan las cuentas del catálogo inicial: restaure el respaldo previo en lugar de esta reversión';
  END IF;
END $$;

-- 1. Parametrización inicial (las reglas y cuentas no se borran por la aplicación: se desactiva el guardia solo aquí)
ALTER TABLE "PayrollConceptAccountRule" DISABLE TRIGGER contab_concept_rule_guard;
ALTER TABLE "TransitAccount" DISABLE TRIGGER contab_transit_account_guard;
DELETE FROM "PayrollConceptAccountRule" WHERE "createdBy" = 'parametrizacion:CONTAB-02';
DELETE FROM "TransitAccount" t WHERE t."createdBy" = 'parametrizacion:CONTAB-02'
  AND NOT EXISTS (SELECT 1 FROM "PayrollConceptAccountRule" r WHERE r."transitAccountId" = t.id OR r."counterpartAccountId" = t.id)
  AND NOT EXISTS (SELECT 1 FROM "TransitAccountMapping" m WHERE m."transitAccountId" = t.id);
ALTER TABLE "PayrollConceptAccountRule" ENABLE TRIGGER contab_concept_rule_guard;
ALTER TABLE "TransitAccount" ENABLE TRIGGER contab_transit_account_guard;
INSERT INTO mantenedor_auditoria (id, entity, "entityId", action, reason, "performedBy", "performedAt")
VALUES (gen_random_uuid()::text, 'CONTAB-02', '20261231090000', 'REVERSION', 'Reversión de la parametrización y del esquema CONTAB-02', 'reversion:CONTAB-02', CURRENT_TIMESTAMP);

-- 2. Seguridad
DELETE FROM seg_rol_incompatible WHERE "createdBy" = 'migracion:CONTAB-02';
DELETE FROM "AccessRolePermission" WHERE "roleId" IN (SELECT id FROM "AccessRole" WHERE code IN ('ACCOUNTING_ADMIN', 'ACCOUNTING_REVIEWER', 'ACCOUNTING_VALIDATOR'));
DELETE FROM "UserAccessRole" WHERE "roleId" IN (SELECT id FROM "AccessRole" WHERE code IN ('ACCOUNTING_ADMIN', 'ACCOUNTING_REVIEWER', 'ACCOUNTING_VALIDATOR'));
DELETE FROM "AccessRole" WHERE code IN ('ACCOUNTING_ADMIN', 'ACCOUNTING_REVIEWER', 'ACCOUNTING_VALIDATOR');
DELETE FROM "AccessRolePermission" WHERE "roleId" = (SELECT id FROM "AccessRole" WHERE code = 'PAYROLL_OPERATOR')
  AND "permissionId" IN (SELECT id FROM "AccessPermission" WHERE code IN ('accounting.view', 'accounting.journal.prepare'));
DELETE FROM "AccessRolePermission" WHERE "permissionId" IN (SELECT id FROM "AccessPermission" WHERE code = 'accounting.journal.review');
DELETE FROM "AccessPermission" WHERE code = 'accounting.journal.review';

-- 3. Disparadores CONTAB-01 (texto original)
CREATE OR REPLACE FUNCTION contab_transit_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE used BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CONTAB: las cuentas en tránsito no se eliminan; desactívela' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."code" <> OLD."code" THEN
    RAISE EXCEPTION 'CONTAB: el código de una cuenta en tránsito no se modifica' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."nature" <> OLD."nature" OR NEW."accountClass" <> OLD."accountClass" OR NEW."imputation" <> OLD."imputation" THEN
    SELECT EXISTS (SELECT 1 FROM "PayrollConceptAccountRule" WHERE "transitAccountId" = OLD."id" OR "counterpartAccountId" = OLD."id")
        OR EXISTS (SELECT 1 FROM "TransitAccountMapping" WHERE "transitAccountId" = OLD."id")
        OR EXISTS (SELECT 1 FROM "PayrollJournalDraftLine" WHERE "transitAccountId" = OLD."id") INTO used;
    IF used THEN
      RAISE EXCEPTION 'CONTAB: la cuenta % tiene referencias: su naturaleza, tipo e imputación no se modifican retroactivamente', OLD."code" USING ERRCODE = 'P0001';
    END IF;
  END IF;
  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION contab_concept_rule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CONTAB: las asociaciones contables no se eliminan; ciérrelas o desactívelas' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."conceptId" <> OLD."conceptId" OR NEW."transitAccountId" <> OLD."transitAccountId"
      OR NEW."counterpartAccountId" IS DISTINCT FROM OLD."counterpartAccountId" OR NEW."validFrom" <> OLD."validFrom") THEN
    RAISE EXCEPTION 'CONTAB: una asociación contable no se modifica retroactivamente: ciérrela y registre una nueva versión' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" = 'ACTIVE' AND EXISTS (
    SELECT 1 FROM "PayrollConceptAccountRule" r
    WHERE r."id" <> NEW."id" AND r."status" = 'ACTIVE' AND r."conceptId" = NEW."conceptId"
      AND daterange(r."validFrom", COALESCE(r."validTo", 'infinity'::date), '[]') && daterange(NEW."validFrom", COALESCE(NEW."validTo", 'infinity'::date), '[]')
  ) THEN
    RAISE EXCEPTION 'CONTAB: el concepto ya tiene una asociación contable activa con vigencia traslapada' USING ERRCODE = 'P0001';
  END IF;
  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION contab_journal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CONTAB: los preasientos no se eliminan' USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'validatedBy', 'validatedAt', 'supersededAt']) <> (to_jsonb(OLD) - ARRAY['status', 'validatedBy', 'validatedAt', 'supersededAt']) THEN
    RAISE EXCEPTION 'CONTAB: el contenido de un preasiento es inmutable (genere una nueva versión)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
       (OLD."status" = 'BORRADOR' AND NEW."status" IN ('VALIDADO', 'REEMPLAZADO'))
    OR (OLD."status" = 'VALIDADO' AND NEW."status" = 'REEMPLAZADO')) THEN
    RAISE EXCEPTION 'CONTAB: transición de estado de preasiento no permitida (% → %)', OLD."status", NEW."status" USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" = 'VALIDADO' AND OLD."status" <> 'VALIDADO' AND NOT (NEW."readyForPosting" AND NEW."isBalanced" AND NEW."totalDebit" = NEW."totalCredit"
      AND NOT EXISTS (SELECT 1 FROM "PayrollJournalDraftLine" l WHERE l."draftId" = NEW."id" AND (l."financialAccountId" IS NULL OR l."transitAccountId" IS NULL))) THEN
    RAISE EXCEPTION 'CONTAB: un preasiento sin cuadratura o con líneas sin cuenta financiera válida no se valida' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- 4. Esquema
DROP INDEX IF EXISTS "PayrollJournalDraft_one_reversal_key";
ALTER TABLE "PayrollJournalDraft" DROP CONSTRAINT IF EXISTS "PayrollJournalDraft_type_chk";
ALTER TABLE "PayrollJournalDraft" DROP CONSTRAINT IF EXISTS "PayrollJournalDraft_status_check";
ALTER TABLE "PayrollJournalDraft" ADD CONSTRAINT "PayrollJournalDraft_status_check" CHECK ("status" IN ('BORRADOR', 'VALIDADO', 'REEMPLAZADO'));
ALTER TABLE "PayrollJournalDraft" DROP COLUMN IF EXISTS "reviewedAt", DROP COLUMN IF EXISTS "reviewedBy", DROP COLUMN IF EXISTS "periodCode", DROP COLUMN IF EXISTS "reversesDraftId", DROP COLUMN IF EXISTS "journalType";
ALTER TABLE "PayrollJournalDraftLine" DROP COLUMN IF EXISTS "resultIds", DROP COLUMN IF EXISTS "operationType";
ALTER TABLE "PayrollConceptAccountRule" DROP CONSTRAINT IF EXISTS "PayrollConceptAccountRule_side_chk", DROP CONSTRAINT IF EXISTS "PayrollConceptAccountRule_operation_chk",
  DROP CONSTRAINT IF EXISTS "PayrollConceptAccountRule_amount_chk", DROP CONSTRAINT IF EXISTS "PayrollConceptAccountRule_priority_chk";
ALTER TABLE "PayrollConceptAccountRule" DROP COLUMN IF EXISTS "replacesRuleId", DROP COLUMN IF EXISTS "conditions", DROP COLUMN IF EXISTS "priority",
  DROP COLUMN IF EXISTS "amountPercent", DROP COLUMN IF EXISTS "amountRule", DROP COLUMN IF EXISTS "operationType", DROP COLUMN IF EXISTS "side";
UPDATE "TransitAccount" SET "systemRole" = NULL WHERE "systemRole" = 'COBRO_TRABAJADOR';
ALTER TABLE "TransitAccount" DROP CONSTRAINT IF EXISTS "TransitAccount_systemRole_check";
ALTER TABLE "TransitAccount" ADD CONSTRAINT "TransitAccount_systemRole_check" CHECK ("systemRole" IS NULL OR "systemRole" IN ('LIQUIDO_POR_PAGAR'));
ALTER TABLE "TransitAccount" DROP CONSTRAINT IF EXISTS "TransitAccount_economicClass_chk";
ALTER TABLE "TransitAccount" DROP COLUMN IF EXISTS "economicClass";

DELETE FROM _prisma_migrations WHERE migration_name = '20261231090000_contab02_reglas_catalogo';
COMMIT;
