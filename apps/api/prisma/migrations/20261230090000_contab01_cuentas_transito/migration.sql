-- CONTAB-01 — Plan de Cuentas en Tránsito de Nómina, asociación de conceptos, mapeo al plan financiero por
-- empleador y preasientos de nómina (sin contabilización definitiva).
-- ADITIVA E IDEMPOTENTE: solo crea tablas, funciones, disparadores y permisos nuevos. No modifica
-- PayrollConcept, fórmulas, parámetros legales, resultados ni procesos; no recalcula nada. No crea cuentas
-- contables (ni en tránsito ni financieras) ni asigna los permisos nuevos a ningún rol.
-- Reversión: docs/contabilidad/CONTAB-01_revertir.sql

-- ── 1. Plan de cuentas en tránsito (común a todos los empleadores, como los conceptos) ─────────────
CREATE TABLE IF NOT EXISTS "TransitAccount" (
  "id"            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "code"          VARCHAR(30)  NOT NULL CHECK ("code" ~ '^[A-Z0-9][A-Z0-9._-]{1,29}$'),
  "name"          VARCHAR(150) NOT NULL CHECK (length(btrim("name")) > 0),
  "description"   VARCHAR(500),
  -- Naturaleza contable: saldo normal deudor o acreedor.
  "nature"        VARCHAR(10)  NOT NULL CHECK ("nature" IN ('DEUDORA', 'ACREEDORA')),
  -- Tipo de cuenta: gasto (haberes y aportes), pasivo (por pagar), activo (recuperables) o puente.
  "accountClass"  VARCHAR(10)  NOT NULL CHECK ("accountClass" IN ('GASTO', 'PASIVO', 'ACTIVO', 'PUENTE')),
  -- Comportamiento de imputación: por centro de costo, consolidada por empleador o por trabajador.
  "imputation"    VARCHAR(15)  NOT NULL CHECK ("imputation" IN ('CENTRO_COSTO', 'EMPLEADOR', 'TRABAJADOR')),
  -- Rol de sistema: contrapartida por defecto de haberes y descuentos (remuneraciones líquidas por pagar).
  "systemRole"    VARCHAR(30)  CHECK ("systemRole" IS NULL OR "systemRole" IN ('LIQUIDO_POR_PAGAR')),
  "validFrom"     DATE NOT NULL,
  "validTo"       DATE,
  "status"        VARCHAR(10)  NOT NULL DEFAULT 'ACTIVE' CHECK ("status" IN ('ACTIVE', 'INACTIVE')),
  "createdBy"     VARCHAR(150),
  "updatedBy"     VARCHAR(150),
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TransitAccount_validity_chk" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom")
);
CREATE UNIQUE INDEX IF NOT EXISTS "TransitAccount_code_key" ON "TransitAccount" ("code");
CREATE UNIQUE INDEX IF NOT EXISTS "TransitAccount_systemRole_active_key" ON "TransitAccount" ("systemRole") WHERE "systemRole" IS NOT NULL AND "status" = 'ACTIVE';

-- ── 2. Registro mínimo del plan financiero definitivo, por empleador (se crea VACÍO) ─────────────
CREATE TABLE IF NOT EXISTS "FinancialAccount" (
  "id"            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "code"          VARCHAR(40)  NOT NULL CHECK (length(btrim("code")) > 0),
  "name"          VARCHAR(150) NOT NULL CHECK (length(btrim("name")) > 0),
  "description"   VARCHAR(500),
  "validFrom"     DATE NOT NULL,
  "validTo"       DATE,
  "status"        VARCHAR(10)  NOT NULL DEFAULT 'ACTIVE' CHECK ("status" IN ('ACTIVE', 'INACTIVE')),
  "createdBy"     VARCHAR(150),
  "updatedBy"     VARCHAR(150),
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FinancialAccount_validity_chk" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom")
);
CREATE UNIQUE INDEX IF NOT EXISTS "FinancialAccount_entity_code_key" ON "FinancialAccount" ("legalEntityId", "code");

-- ── 3. Mapeo cuenta en tránsito → cuenta financiera, por empleador y dimensiones, con vigencia ──────
CREATE TABLE IF NOT EXISTS "TransitAccountMapping" (
  "id"                 TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "legalEntityId"      TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "transitAccountId"   TEXT NOT NULL REFERENCES "TransitAccount"("id") ON DELETE RESTRICT,
  "financialAccountId" TEXT NOT NULL REFERENCES "FinancialAccount"("id") ON DELETE RESTRICT,
  -- Dimensiones de imputación opcionales (NULL = cualquiera).
  "costCenterId"       TEXT REFERENCES "CostCenter"("id") ON DELETE RESTRICT,
  "laborRegimeId"      TEXT REFERENCES "LaborRegime"("id") ON DELETE RESTRICT,
  "validFrom"          DATE NOT NULL,
  "validTo"            DATE,
  "status"             VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK ("status" IN ('ACTIVE', 'INACTIVE')),
  "notes"              VARCHAR(300),
  "createdBy"          VARCHAR(150),
  "updatedBy"          VARCHAR(150),
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TransitAccountMapping_validity_chk" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom")
);
CREATE INDEX IF NOT EXISTS "TransitAccountMapping_lookup_idx" ON "TransitAccountMapping" ("legalEntityId", "transitAccountId", "validFrom");

-- ── 4. Asociación versionada concepto de nómina → cuenta en tránsito (+ contrapartida) ──────────────
CREATE TABLE IF NOT EXISTS "PayrollConceptAccountRule" (
  "id"                   TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "conceptId"            TEXT NOT NULL REFERENCES "PayrollConcept"("id") ON DELETE RESTRICT,
  -- Cuenta del concepto: Debe en haberes y aportes del empleador; Haber en descuentos del trabajador.
  "transitAccountId"     TEXT NOT NULL REFERENCES "TransitAccount"("id") ON DELETE RESTRICT,
  -- Contrapartida: obligatoria en aportes del empleador; en haberes y descuentos, por defecto la cuenta
  -- de remuneraciones líquidas por pagar.
  "counterpartAccountId" TEXT REFERENCES "TransitAccount"("id") ON DELETE RESTRICT,
  "validFrom"            DATE NOT NULL,
  "validTo"              DATE,
  "status"               VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK ("status" IN ('ACTIVE', 'INACTIVE')),
  "notes"                VARCHAR(300),
  "createdBy"            VARCHAR(150),
  "updatedBy"            VARCHAR(150),
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PayrollConceptAccountRule_validity_chk" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom"),
  CONSTRAINT "PayrollConceptAccountRule_counterpart_chk" CHECK ("counterpartAccountId" IS NULL OR "counterpartAccountId" <> "transitAccountId")
);
CREATE INDEX IF NOT EXISTS "PayrollConceptAccountRule_concept_idx" ON "PayrollConceptAccountRule" ("conceptId", "validFrom");
CREATE INDEX IF NOT EXISTS "PayrollConceptAccountRule_account_idx" ON "PayrollConceptAccountRule" ("transitAccountId");

-- ── 5. Preasientos de nómina (borradores versionados; nunca contabilización definitiva) ─────────────
CREATE TABLE IF NOT EXISTS "PayrollJournalDraft" (
  "id"                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "processId"           TEXT NOT NULL REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT,
  "legalEntityId"       TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "payrollPeriodId"     TEXT NOT NULL REFERENCES "PayrollPeriod"("id") ON DELETE RESTRICT,
  "laborRegimeId"       TEXT NOT NULL REFERENCES "LaborRegime"("id") ON DELETE RESTRICT,
  "processType"         VARCHAR(12) NOT NULL,
  "correctionNumber"    INTEGER,
  "referenceDate"       DATE NOT NULL,
  "version"             INTEGER NOT NULL CHECK ("version" > 0),
  -- BORRADOR → VALIDADO (listo para contabilizar) · BORRADOR/VALIDADO → REEMPLAZADO (nueva versión).
  "status"              VARCHAR(12) NOT NULL DEFAULT 'BORRADOR' CHECK ("status" IN ('BORRADOR', 'VALIDADO', 'REEMPLAZADO')),
  "fingerprint"         VARCHAR(64) NOT NULL,
  "resultCount"         INTEGER NOT NULL DEFAULT 0,
  "totalDebit"          NUMERIC(18, 2) NOT NULL DEFAULT 0,
  "totalCredit"         NUMERIC(18, 2) NOT NULL DEFAULT 0,
  "netFromResults"      NUMERIC(18, 2) NOT NULL DEFAULT 0,
  "netFromJournal"      NUMERIC(18, 2),
  "isBalanced"          BOOLEAN NOT NULL DEFAULT FALSE,
  "pendingConcepts"     INTEGER NOT NULL DEFAULT 0,
  "pendingTransitLines" INTEGER NOT NULL DEFAULT 0,
  "pendingFinancialLines" INTEGER NOT NULL DEFAULT 0,
  "readyForPosting"     BOOLEAN NOT NULL DEFAULT FALSE,
  "issues"              JSONB NOT NULL DEFAULT '[]'::jsonb,
  "generatedBy"         VARCHAR(150) NOT NULL,
  "generatedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "validatedBy"         VARCHAR(150),
  "validatedAt"         TIMESTAMP(3),
  "supersededAt"        TIMESTAMP(3),
  CONSTRAINT "PayrollJournalDraft_process_version_key" UNIQUE ("processId", "version")
);
CREATE INDEX IF NOT EXISTS "PayrollJournalDraft_entity_idx" ON "PayrollJournalDraft" ("legalEntityId", "payrollPeriodId");

CREATE TABLE IF NOT EXISTS "PayrollJournalDraftLine" (
  "id"                   TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "draftId"              TEXT NOT NULL REFERENCES "PayrollJournalDraft"("id") ON DELETE RESTRICT,
  "lineNo"               INTEGER NOT NULL,
  "side"                 VARCHAR(5) NOT NULL CHECK ("side" IN ('DEBE', 'HABER')),
  -- HABER_IMPONIBLE | HABER_NO_IMPONIBLE | DESCUENTO_LEGAL | DESCUENTO_VOLUNTARIO | RETENCION_JUDICIAL |
  -- APORTE_EMPLEADOR | LIQUIDO_POR_PAGAR
  "groupCode"            VARCHAR(30) NOT NULL,
  "transitAccountId"     TEXT REFERENCES "TransitAccount"("id") ON DELETE RESTRICT,
  "transitAccountCode"   VARCHAR(30),
  "financialAccountId"   TEXT REFERENCES "FinancialAccount"("id") ON DELETE RESTRICT,
  "financialAccountCode" VARCHAR(40),
  "costCenterId"         TEXT REFERENCES "CostCenter"("id") ON DELETE RESTRICT,
  "employeeId"           TEXT REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "amount"               NUMERIC(18, 2) NOT NULL CHECK ("amount" >= 0),
  "conceptCodes"         TEXT[] NOT NULL DEFAULT '{}',
  "ruleIds"              TEXT[] NOT NULL DEFAULT '{}',
  "detailCount"          INTEGER NOT NULL DEFAULT 0,
  -- SIN_CUENTA_TRANSITO | SIN_CONTRAPARTIDA | SIN_CUENTA_FINANCIERA
  "pendingReason"        VARCHAR(30),
  CONSTRAINT "PayrollJournalDraftLine_draft_line_key" UNIQUE ("draftId", "lineNo")
);

-- ── 6. Reglas de integridad en la base (además de las del servicio) ───────────────────────────────
-- 6.1 Cuenta en tránsito: el código no cambia; naturaleza, tipo e imputación no cambian si la cuenta ya
--     tiene asociaciones, mapeos o líneas de preasiento (se crea una cuenta nueva). Nunca se borra con uso.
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
DROP TRIGGER IF EXISTS contab_transit_account_guard ON "TransitAccount";
CREATE TRIGGER contab_transit_account_guard BEFORE UPDATE OR DELETE ON "TransitAccount" FOR EACH ROW EXECUTE FUNCTION contab_transit_account_guard();

-- 6.2 Cuenta financiera: código y empleador fijos; no se elimina.
CREATE OR REPLACE FUNCTION contab_financial_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CONTAB: las cuentas financieras no se eliminan; desactívela' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."code" <> OLD."code" OR NEW."legalEntityId" <> OLD."legalEntityId" THEN
    RAISE EXCEPTION 'CONTAB: el código y el empleador de una cuenta financiera no se modifican' USING ERRCODE = 'P0001';
  END IF;
  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS contab_financial_account_guard ON "FinancialAccount";
CREATE TRIGGER contab_financial_account_guard BEFORE UPDATE OR DELETE ON "FinancialAccount" FOR EACH ROW EXECUTE FUNCTION contab_financial_account_guard();

-- 6.3 Mapeo: coherencia de empleador y sin traslapo de vigencias activas para la misma combinación.
--     Empleador, cuentas, dimensiones e inicio de vigencia no cambian (se cierra y se crea otra versión).
CREATE OR REPLACE FUNCTION contab_mapping_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fa_entity TEXT; cc_entity TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CONTAB: los mapeos no se eliminan; ciérrelos o desactívelos' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."legalEntityId" <> OLD."legalEntityId" OR NEW."transitAccountId" <> OLD."transitAccountId"
      OR NEW."financialAccountId" <> OLD."financialAccountId" OR NEW."costCenterId" IS DISTINCT FROM OLD."costCenterId"
      OR NEW."laborRegimeId" IS DISTINCT FROM OLD."laborRegimeId" OR NEW."validFrom" <> OLD."validFrom") THEN
    RAISE EXCEPTION 'CONTAB: un mapeo vigente no se modifica retroactivamente: ciérrelo y registre una nueva versión' USING ERRCODE = 'P0001';
  END IF;
  SELECT "legalEntityId" INTO fa_entity FROM "FinancialAccount" WHERE "id" = NEW."financialAccountId";
  IF fa_entity <> NEW."legalEntityId" THEN
    RAISE EXCEPTION 'CONTAB: la cuenta financiera pertenece a otro empleador' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."costCenterId" IS NOT NULL THEN
    SELECT "legalEntityId" INTO cc_entity FROM "CostCenter" WHERE "id" = NEW."costCenterId";
    IF cc_entity IS NOT NULL AND cc_entity <> NEW."legalEntityId" THEN
      RAISE EXCEPTION 'CONTAB: el centro de costo pertenece a otro empleador' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW."status" = 'ACTIVE' AND EXISTS (
    SELECT 1 FROM "TransitAccountMapping" m
    WHERE m."id" <> NEW."id" AND m."status" = 'ACTIVE' AND m."legalEntityId" = NEW."legalEntityId"
      AND m."transitAccountId" = NEW."transitAccountId"
      AND m."costCenterId" IS NOT DISTINCT FROM NEW."costCenterId" AND m."laborRegimeId" IS NOT DISTINCT FROM NEW."laborRegimeId"
      AND daterange(m."validFrom", COALESCE(m."validTo", 'infinity'::date), '[]') && daterange(NEW."validFrom", COALESCE(NEW."validTo", 'infinity'::date), '[]')
  ) THEN
    RAISE EXCEPTION 'CONTAB: ya existe un mapeo activo con vigencia traslapada para esta cuenta, empleador y dimensiones' USING ERRCODE = 'P0001';
  END IF;
  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS contab_mapping_guard ON "TransitAccountMapping";
CREATE TRIGGER contab_mapping_guard BEFORE INSERT OR UPDATE OR DELETE ON "TransitAccountMapping" FOR EACH ROW EXECUTE FUNCTION contab_mapping_guard();

-- 6.4 Asociación de concepto: sin traslapo de vigencias activas; cuentas e inicio de vigencia fijos.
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
DROP TRIGGER IF EXISTS contab_concept_rule_guard ON "PayrollConceptAccountRule";
CREATE TRIGGER contab_concept_rule_guard BEFORE INSERT OR UPDATE OR DELETE ON "PayrollConceptAccountRule" FOR EACH ROW EXECUTE FUNCTION contab_concept_rule_guard();

-- 6.5 Preasientos: las líneas son inmutables; la cabecera solo cambia de estado (BORRADOR→VALIDADO,
--     BORRADOR/VALIDADO→REEMPLAZADO); no se validan sin cuadratura ni con pendientes; no se borran.
CREATE OR REPLACE FUNCTION contab_journal_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CONTAB: las líneas de un preasiento son inmutables (genere una nueva versión)' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS contab_journal_line_guard ON "PayrollJournalDraftLine";
CREATE TRIGGER contab_journal_line_guard BEFORE UPDATE OR DELETE ON "PayrollJournalDraftLine" FOR EACH ROW EXECUTE FUNCTION contab_journal_line_guard();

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
DROP TRIGGER IF EXISTS contab_journal_guard ON "PayrollJournalDraft";
CREATE TRIGGER contab_journal_guard BEFORE UPDATE OR DELETE ON "PayrollJournalDraft" FOR EACH ROW EXECUTE FUNCTION contab_journal_guard();

-- ── 7. Permisos (no se asignan a ningún rol) ───────────────────────────────────────────────────────
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_contab_view', 'accounting.view', 'Consultar contabilización de nómina', 'PAYROLL', 'Plan de cuentas en tránsito, asociaciones, mapeo financiero y preasientos', CURRENT_TIMESTAMP),
('perm_contab_transit', 'accounting.transit.manage', 'Mantener cuentas en tránsito', 'PAYROLL', 'Plan de cuentas en tránsito y asociación de conceptos de nómina', CURRENT_TIMESTAMP),
('perm_contab_mapping', 'accounting.mapping.manage', 'Mantener mapeo financiero', 'PAYROLL', 'Cuentas financieras por empleador y mapeo de cuentas en tránsito', CURRENT_TIMESTAMP),
('perm_contab_prepare', 'accounting.journal.prepare', 'Generar preasientos de nómina', 'PAYROLL', 'Construir preasientos desde los resultados de un proceso (sin contabilizar)', CURRENT_TIMESTAMP),
('perm_contab_validate', 'accounting.journal.validate', 'Validar preasientos de nómina', 'PAYROLL', 'Declarar un preasiento cuadrado y mapeado como listo para contabilizar (control económico)', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
