-- B5 — Servicio persistente de integración (Transactional Outbox, D7). Migración aditiva: no modifica ni elimina datos existentes.
-- CreateEnum
CREATE TYPE "IntegrationAggregateType" AS ENUM ('EMPLOYEE', 'LEGAL_ENTITY');

-- CreateEnum
CREATE TYPE "IntegrationOperation" AS ENUM ('CREATE', 'UPDATE', 'DELETE', 'CANCEL', 'RECONCILE');

-- CreateEnum
CREATE TYPE "IntegrationEventStatus" AS ENUM ('PENDING', 'HELD', 'RETRY', 'INTEGRATED', 'OBSERVED', 'NOT_APPLICABLE', 'FAILED');

-- CreateEnum
CREATE TYPE "IntegrationRunOutcome" AS ENUM ('INTEGRATED', 'OBSERVED', 'NOT_APPLICABLE', 'HELD', 'ERROR');

-- CreateEnum
CREATE TYPE "IntegrationExceptionStatus" AS ENUM ('OPEN', 'RESOLVED');

-- AlterEnum
ALTER TYPE "PayrollDataOrigin" ADD VALUE 'PENSION_SAVING';

-- AlterTable
ALTER TABLE "PayrollDataItem" ADD COLUMN     "multiInstance" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "PayrollDataRecord" ADD COLUMN     "instanceKey" VARCHAR(191);

-- CreateTable
CREATE TABLE "IntegrationEvent" (
    "id" TEXT NOT NULL,
    "sequence" BIGSERIAL NOT NULL,
    "aggregateType" "IntegrationAggregateType" NOT NULL,
    "aggregateId" VARCHAR(191) NOT NULL,
    "sourceType" VARCHAR(40) NOT NULL,
    "sourceTable" VARCHAR(60) NOT NULL,
    "sourceId" VARCHAR(191) NOT NULL,
    "operation" "IntegrationOperation" NOT NULL,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "idempotencyKey" VARCHAR(300) NOT NULL,
    "payload" JSONB,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedBy" VARCHAR(150),
    "status" "IntegrationEventStatus" NOT NULL DEFAULT 'PENDING',
    "classification" VARCHAR(40),
    "statusReason" VARCHAR(1000),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lastError" VARCHAR(2000),
    "processedAt" TIMESTAMP(3),
    "impactFrom" TIMESTAMP(3),
    "impactTo" TIMESTAMP(3),
    "retroactive" BOOLEAN NOT NULL DEFAULT false,
    "lastRunId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationRun" (
    "id" TEXT NOT NULL,
    "aggregateType" "IntegrationAggregateType" NOT NULL,
    "aggregateId" VARCHAR(191) NOT NULL,
    "processorId" VARCHAR(120) NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" "IntegrationRunOutcome" NOT NULL,
    "eventIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "insertedRecordIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supersededRecordIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "affectedProcessIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "retroactiveProcessIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "heldProcessIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "conflicts" JSONB,
    "message" VARCHAR(2000),

    CONSTRAINT "IntegrationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationException" (
    "id" TEXT NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "itemCode" VARCHAR(40) NOT NULL,
    "subjectId" VARCHAR(191) NOT NULL,
    "employeeId" VARCHAR(191),
    "legalEntityId" VARCHAR(191),
    "message" VARCHAR(1000) NOT NULL,
    "status" "IntegrationExceptionStatus" NOT NULL DEFAULT 'OPEN',
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "firstRunId" VARCHAR(191),
    "lastRunId" VARCHAR(191),

    CONSTRAINT "IntegrationException_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationRetroactivity" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "processId" TEXT NOT NULL,
    "employeeId" VARCHAR(191),
    "itemCode" VARCHAR(40) NOT NULL,
    "subjectId" VARCHAR(191) NOT NULL,
    "impactFrom" TIMESTAMP(3) NOT NULL,
    "impactTo" TIMESTAMP(3),
    "eventIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" VARCHAR(30) NOT NULL DEFAULT 'PENDING_CORRECTION',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationRetroactivity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationEvent_sequence_key" ON "IntegrationEvent"("sequence");

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationEvent_idempotencyKey_key" ON "IntegrationEvent"("idempotencyKey");

-- CreateIndex
CREATE INDEX "IntegrationEvent_aggregateType_aggregateId_sequence_idx" ON "IntegrationEvent"("aggregateType", "aggregateId", "sequence");

-- CreateIndex
CREATE INDEX "IntegrationEvent_status_nextAttemptAt_idx" ON "IntegrationEvent"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "IntegrationEvent_lastRunId_idx" ON "IntegrationEvent"("lastRunId");

-- CreateIndex
CREATE INDEX "IntegrationRun_aggregateType_aggregateId_finishedAt_idx" ON "IntegrationRun"("aggregateType", "aggregateId", "finishedAt");

-- CreateIndex
CREATE INDEX "IntegrationException_status_employeeId_idx" ON "IntegrationException"("status", "employeeId");

-- CreateIndex
CREATE INDEX "IntegrationRetroactivity_processId_status_idx" ON "IntegrationRetroactivity"("processId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationRetroactivity_runId_processId_itemCode_subjectId_key" ON "IntegrationRetroactivity"("runId", "processId", "itemCode", "subjectId");

-- AddForeignKey
ALTER TABLE "IntegrationEvent" ADD CONSTRAINT "IntegrationEvent_lastRunId_fkey" FOREIGN KEY ("lastRunId") REFERENCES "IntegrationRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationRetroactivity" ADD CONSTRAINT "IntegrationRetroactivity_runId_fkey" FOREIGN KEY ("runId") REFERENCES "IntegrationRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationRetroactivity" ADD CONSTRAINT "IntegrationRetroactivity_processId_fkey" FOREIGN KEY ("processId") REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ============================================================================
-- B5 — Clases de Datos: instancias simultáneas (productos APV).
-- La exclusión sin traslapes pasa a considerar la instancia; no cambia datos.
-- ============================================================================
ALTER TABLE "PayrollDataRecord" DROP CONSTRAINT "PayrollDataRecord_no_overlap";
ALTER TABLE "PayrollDataRecord" ADD CONSTRAINT "PayrollDataRecord_no_overlap"
  EXCLUDE USING gist (
    "dataItemId" WITH =,
    (COALESCE("contractId", "employeeId", "legalEntityId")) WITH =,
    (COALESCE("instanceKey", '')) WITH =,
    daterange("validFrom"::date, "validTo"::date, '[]') WITH &&
  ) WHERE ("supersededAt" IS NULL);

-- Guardia de antecedentes: exige instanceKey solo en elementos multiInstance.
CREATE OR REPLACE FUNCTION payroll_data_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item "PayrollDataItem"%ROWTYPE;
  replaced "PayrollDataRecord"%ROWTYPE;
  contract_employee text;
  purge text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Solo se eliminan los antecedentes derivados de un contrato, colaborador o
    -- empleador que se está eliminando (sin liquidaciones), dentro de esa misma
    -- transacción. Cualquier otra eliminación queda prohibida: la historia se conserva.
    purge := current_setting('gpr.payroll_data_purge', true);
    IF purge IS NOT NULL AND purge <> '' AND purge IN (OLD."contractId", OLD."employeeId", OLD."legalEntityId") THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: los antecedentes de nómina no se eliminan; una corrección se registra como un nuevo registro que reemplaza al anterior';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Única modificación permitida: marcar una vez el registro como superado.
    IF OLD."supersededAt" IS NOT NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: un antecedente superado es historia y no puede modificarse';
    END IF;
    IF NEW."supersededAt" IS NULL
       OR (to_jsonb(NEW) - 'supersededAt' - 'supersedeReason') IS DISTINCT FROM (to_jsonb(OLD) - 'supersededAt' - 'supersedeReason') THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: un antecedente de nómina no se modifica; solo puede marcarse como superado';
    END IF;
    NEW."supersededAt" := (now() AT TIME ZONE 'UTC');
    IF NEW."supersededAt" < OLD."recordedAt" THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el antecedente fue registrado por una transacción concurrente posterior; reintente la operación';
    END IF;
    RETURN NEW;
  END IF;

  -- INSERT: el instante de registro lo fija la base (tiempo de la transacción, UTC).
  NEW."recordedAt" := (now() AT TIME ZONE 'UTC');
  IF NEW."supersededAt" IS NOT NULL THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: un antecedente nace vigente (sin marca de superado)';
  END IF;

  SELECT * INTO item FROM "PayrollDataItem" WHERE "id" = NEW."dataItemId";
  IF item."id" IS NULL THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento de datos no existe';
  END IF;
  IF item."storage" <> 'COMMON' THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % se almacena en su tabla especializada (%), no en la estructura común', item."code", item."referenceEntity";
  END IF;
  IF NOT item."isActive" THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % no está activo', item."code";
  END IF;
  IF NEW."validFrom"::date < item."effectiveFrom"::date
     OR (item."effectiveTo" IS NOT NULL AND (NEW."validTo" IS NULL OR NEW."validTo"::date > item."effectiveTo"::date)) THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: la vigencia del antecedente excede la vigencia del elemento %', item."code";
  END IF;

  -- Instancias (B5): solo los elementos multiInstance llevan instanceKey, y siempre.
  IF item."multiInstance" <> (NEW."instanceKey" IS NOT NULL) THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % % instancia', item."code", CASE WHEN item."multiInstance" THEN 'requiere' ELSE 'no admite' END;
  END IF;

  -- Alcance: el sujeto del registro corresponde al alcance del elemento.
  IF item."scope" = 'CONTRACT' THEN
    IF NEW."contractId" IS NULL OR NEW."employeeId" IS NULL OR NEW."legalEntityId" IS NOT NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % es contractual: requiere contrato y colaborador', item."code";
    END IF;
    SELECT c."employeeId" INTO contract_employee FROM "Contract" c WHERE c."id" = NEW."contractId";
    IF contract_employee IS DISTINCT FROM NEW."employeeId" THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el contrato no pertenece al colaborador indicado';
    END IF;
  ELSIF item."scope" = 'EMPLOYEE' THEN
    IF NEW."employeeId" IS NULL OR NEW."contractId" IS NOT NULL OR NEW."legalEntityId" IS NOT NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % es del colaborador: requiere solo el colaborador', item."code";
    END IF;
  ELSE
    IF NEW."legalEntityId" IS NULL OR NEW."employeeId" IS NOT NULL OR NEW."contractId" IS NOT NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % es del empleador: requiere solo el empleador', item."code";
    END IF;
  END IF;

  -- Tipo y reglas de validación del elemento.
  IF item."valueType" IN ('DECIMAL', 'INTEGER') THEN
    IF NEW."numericValue" IS NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere un valor numérico', item."code";
    END IF;
    IF item."valueType" = 'INTEGER' AND NEW."numericValue" <> trunc(NEW."numericValue") THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere un valor entero', item."code";
    END IF;
    IF (item."minValue" IS NOT NULL AND NEW."numericValue" < item."minValue")
       OR (item."maxValue" IS NOT NULL AND NEW."numericValue" > item."maxValue") THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el valor de % está fuera del rango permitido', item."code";
    END IF;
  ELSIF item."valueType" = 'TEXT' THEN
    IF NEW."textValue" IS NULL OR btrim(NEW."textValue") = '' THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere un texto', item."code";
    END IF;
    IF item."maxLength" IS NOT NULL AND length(NEW."textValue") > item."maxLength" THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el valor de % excede el largo máximo', item."code";
    END IF;
    IF cardinality(item."allowedValues") > 0 AND NOT (NEW."textValue" = ANY (item."allowedValues")) THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el valor de % no está entre los permitidos', item."code";
    END IF;
  ELSIF item."valueType" = 'DATE' THEN
    IF NEW."dateValue" IS NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere una fecha', item."code";
    END IF;
  ELSIF item."valueType" = 'BOOLEAN' THEN
    IF NEW."boolValue" IS NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere un valor lógico', item."code";
    END IF;
  ELSIF item."valueType" = 'REFERENCE' THEN
    IF NEW."refId" IS NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere una referencia', item."code";
    END IF;
  END IF;

  -- Reemplazo: refiere a un registro ya superado del mismo elemento y sujeto.
  IF NEW."replacesId" IS NOT NULL THEN
    SELECT * INTO replaced FROM "PayrollDataRecord" WHERE "id" = NEW."replacesId";
    IF replaced."id" IS NULL OR replaced."supersededAt" IS NULL
       OR replaced."dataItemId" <> NEW."dataItemId"
       OR replaced."instanceKey" IS DISTINCT FROM NEW."instanceKey"
       OR COALESCE(replaced."contractId", replaced."employeeId", replaced."legalEntityId")
          IS DISTINCT FROM COALESCE(NEW."contractId", NEW."employeeId", NEW."legalEntityId") THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el registro reemplazado debe estar superado y ser del mismo elemento y sujeto';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- El catálogo conserva también la marca multiInstance si ya tiene antecedentes.
CREATE OR REPLACE FUNCTION payroll_data_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: los elementos del catálogo de datos no se eliminan; se desactivan';
  END IF;
  IF (NEW."code", NEW."classId", NEW."valueType", NEW."scope", NEW."storage", NEW."multiInstance")
     IS DISTINCT FROM (OLD."code", OLD."classId", OLD."valueType", OLD."scope", OLD."storage", OLD."multiInstance")
     AND EXISTS (SELECT 1 FROM "PayrollDataRecord" r WHERE r."dataItemId" = OLD."id") THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % tiene antecedentes registrados: su código, clase, tipo, alcance, almacenamiento e instancias no pueden cambiar', OLD."code";
  END IF;
  RETURN NEW;
END $$;

-- APV pasa a la estructura común (una instancia por producto) para que sus cambios
-- también respeten las puertas de integración. El elemento especializado se desactiva.
UPDATE "PayrollDataItem"
   SET "isActive" = false,
       "description" = 'Reemplazado en B5 por los elementos APV.* de la estructura común (integración con puertas)',
       "updatedAt" = CURRENT_TIMESTAMP
 WHERE "code" = 'APV.AHORRO';

INSERT INTO "PayrollDataItem"
  ("id", "code", "classId", "name", "description", "valueType", "scope", "storage", "nature", "referenceEntity", "required", "minValue", "maxValue", "maxLength", "allowedValues", "multiInstance", "effectiveFrom", "updatedAt")
VALUES
  ('pdi_apv_producto', 'APV.PRODUCTO', 'pdc_apv', 'Tipo de producto de ahorro voluntario', 'Producto activo con descuento por planilla', 'TEXT', 'EMPLOYEE', 'COMMON', 'AHORRO_VOLUNTARIO', 'EmployeePensionSaving', false, NULL, NULL, 30, '{APV,CAV,COTIZACION_VOLUNTARIA,DEPOSITO_CONVENIDO}', true, '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_apv_institucion', 'APV.INSTITUCION', 'pdc_apv', 'Institución del producto', NULL, 'REFERENCE', 'EMPLOYEE', 'COMMON', 'AHORRO_VOLUNTARIO', 'AfpEntity', false, NULL, NULL, NULL, '{}', true, '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_apv_regimen', 'APV.REGIMEN_TRIBUTARIO', 'pdc_apv', 'Régimen tributario del producto', NULL, 'TEXT', 'EMPLOYEE', 'COMMON', 'AHORRO_VOLUNTARIO', NULL, false, NULL, NULL, 1, '{A,B}', true, '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_apv_modalidad', 'APV.MODALIDAD', 'pdc_apv', 'Modalidad de aporte', NULL, 'TEXT', 'EMPLOYEE', 'COMMON', 'AHORRO_VOLUNTARIO', NULL, false, NULL, NULL, 20, '{MONTO,PORCENTAJE}', true, '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_apv_monto', 'APV.MONTO', 'pdc_apv', 'Monto pactado del aporte', NULL, 'DECIMAL', 'EMPLOYEE', 'COMMON', 'AHORRO_VOLUNTARIO', NULL, false, 0, NULL, NULL, '{}', true, '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_apv_porcentaje', 'APV.PORCENTAJE', 'pdc_apv', 'Porcentaje pactado del aporte', NULL, 'DECIMAL', 'EMPLOYEE', 'COMMON', 'AHORRO_VOLUNTARIO', NULL, false, 0, 100, NULL, '{}', true, '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_apv_moneda', 'APV.MONEDA', 'pdc_apv', 'Moneda del aporte', NULL, 'TEXT', 'EMPLOYEE', 'COMMON', 'AHORRO_VOLUNTARIO', NULL, false, NULL, NULL, 10, '{}', true, '1900-01-01', CURRENT_TIMESTAMP);

-- ============================================================================
-- B5 — Integración persistente (Transactional Outbox, D7): reglas en PostgreSQL.
-- ============================================================================
ALTER TABLE "IntegrationEvent" ADD CONSTRAINT "IntegrationEvent_attempts_check" CHECK ("attempts" >= 0);
ALTER TABLE "IntegrationEvent" ADD CONSTRAINT "IntegrationEvent_retry_check"
  CHECK ("status" NOT IN ('RETRY', 'HELD') OR "nextAttemptAt" IS NOT NULL);
ALTER TABLE "IntegrationEvent" ADD CONSTRAINT "IntegrationEvent_effective_check"
  CHECK ("effectiveTo" IS NULL OR "effectiveFrom" IS NULL OR "effectiveTo"::date >= "effectiveFrom"::date);
ALTER TABLE "IntegrationEvent" ADD CONSTRAINT "IntegrationEvent_processed_check"
  CHECK ("status" NOT IN ('INTEGRATED', 'OBSERVED', 'NOT_APPLICABLE') OR "processedAt" IS NOT NULL);

CREATE UNIQUE INDEX "IntegrationException_open_key"
  ON "IntegrationException" ("kind", "itemCode", "subjectId") WHERE "status" = 'OPEN';

-- El evento es inmutable en su identidad y origen; sus estados finales no cambian;
-- nunca se elimina (la novedad no se pierde).
CREATE OR REPLACE FUNCTION integration_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'INTEGRATION_GUARD: los eventos de integración no se eliminan';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW."occurredAt" := (now() AT TIME ZONE 'UTC');
    IF NEW."status" <> 'PENDING' OR NEW."attempts" <> 0 OR NEW."lastRunId" IS NOT NULL THEN
      RAISE EXCEPTION 'INTEGRATION_GUARD: un evento de integración nace PENDING, sin intentos ni ejecución';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW."sequence", NEW."aggregateType", NEW."aggregateId", NEW."sourceType", NEW."sourceTable", NEW."sourceId",
      NEW."operation", NEW."effectiveFrom", NEW."effectiveTo", NEW."idempotencyKey", NEW."occurredAt", NEW."recordedBy")
     IS DISTINCT FROM
     (OLD."sequence", OLD."aggregateType", OLD."aggregateId", OLD."sourceType", OLD."sourceTable", OLD."sourceId",
      OLD."operation", OLD."effectiveFrom", OLD."effectiveTo", OLD."idempotencyKey", OLD."occurredAt", OLD."recordedBy")
     OR NEW."payload"::text IS DISTINCT FROM OLD."payload"::text THEN
    RAISE EXCEPTION 'INTEGRATION_GUARD: el origen, las fechas efectivas y la identidad de un evento de integración no se modifican';
  END IF;
  IF OLD."status" IN ('INTEGRATED', 'OBSERVED', 'NOT_APPLICABLE') THEN
    RAISE EXCEPTION 'INTEGRATION_GUARD: un evento ya resuelto (%) es definitivo', OLD."status";
  END IF;
  IF NEW."attempts" < OLD."attempts" THEN
    RAISE EXCEPTION 'INTEGRATION_GUARD: el contador de intentos no disminuye';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "IntegrationEvent_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "IntegrationEvent"
  FOR EACH ROW EXECUTE FUNCTION integration_event_guard();

CREATE OR REPLACE FUNCTION integration_append_only_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'INTEGRATION_GUARD: la bitácora de integración (%) solo se agrega', TG_TABLE_NAME;
END $$;

CREATE TRIGGER "IntegrationRun_guard"
  BEFORE UPDATE OR DELETE ON "IntegrationRun"
  FOR EACH ROW EXECUTE FUNCTION integration_append_only_guard();

-- Retroactividades: no se eliminan; solo su estado cambia (lo usará B7).
CREATE OR REPLACE FUNCTION integration_retroactivity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'INTEGRATION_GUARD: las novedades retroactivas identificadas no se eliminan';
  END IF;
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'INTEGRATION_GUARD: de una novedad retroactiva solo cambia su estado';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "IntegrationRetroactivity_guard"
  BEFORE UPDATE OR DELETE ON "IntegrationRetroactivity"
  FOR EACH ROW EXECUTE FUNCTION integration_retroactivity_guard();

CREATE OR REPLACE FUNCTION integration_exception_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'INTEGRATION_GUARD: las incidencias de integración no se eliminan; se resuelven';
  END IF;
  IF (NEW."kind", NEW."itemCode", NEW."subjectId", NEW."firstSeenAt", NEW."firstRunId")
     IS DISTINCT FROM (OLD."kind", OLD."itemCode", OLD."subjectId", OLD."firstSeenAt", OLD."firstRunId") THEN
    RAISE EXCEPTION 'INTEGRATION_GUARD: la identidad de una incidencia no se modifica';
  END IF;
  IF OLD."status" = 'RESOLVED' THEN
    RAISE EXCEPTION 'INTEGRATION_GUARD: una incidencia resuelta no se reabre; se registra una nueva';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "IntegrationException_guard"
  BEFORE UPDATE OR DELETE ON "IntegrationException"
  FOR EACH ROW EXECUTE FUNCTION integration_exception_guard();
