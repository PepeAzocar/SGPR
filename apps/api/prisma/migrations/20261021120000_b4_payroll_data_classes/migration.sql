-- B4 — Clases de Datos de Nómina (D6). Migración aditiva: no modifica ni elimina datos existentes.
-- CreateEnum
CREATE TYPE "PayrollDataValueType" AS ENUM ('DECIMAL', 'INTEGER', 'TEXT', 'DATE', 'BOOLEAN', 'REFERENCE');

-- CreateEnum
CREATE TYPE "PayrollDataScope" AS ENUM ('CONTRACT', 'EMPLOYEE', 'LEGAL_ENTITY');

-- CreateEnum
CREATE TYPE "PayrollDataStorage" AS ENUM ('COMMON', 'SPECIALIZED');

-- CreateEnum
CREATE TYPE "PayrollDataOrigin" AS ENUM ('CONTRACT', 'CONTRACT_ANNEX', 'EMPLOYEE_EVENT', 'AFP_AFFILIATION', 'HEALTH_AFFILIATION', 'BANK_ACCOUNT', 'EMPLOYEE', 'LEGAL_ENTITY', 'MANUAL');

-- AlterTable
ALTER TABLE "EmployeeEvent" ADD COLUMN     "contractId" TEXT;

-- CreateTable
CREATE TABLE "PayrollDataClass" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(10) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "nature" VARCHAR(300) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollDataClass_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollDataItem" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "classId" TEXT NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" VARCHAR(500),
    "valueType" "PayrollDataValueType" NOT NULL,
    "scope" "PayrollDataScope" NOT NULL,
    "storage" "PayrollDataStorage" NOT NULL,
    "nature" VARCHAR(40) NOT NULL,
    "referenceEntity" VARCHAR(60),
    "required" BOOLEAN NOT NULL DEFAULT false,
    "minValue" DECIMAL(18,6),
    "maxValue" DECIMAL(18,6),
    "maxLength" INTEGER,
    "allowedValues" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollDataItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollDataRecord" (
    "id" TEXT NOT NULL,
    "dataItemId" TEXT NOT NULL,
    "employeeId" TEXT,
    "contractId" TEXT,
    "legalEntityId" TEXT,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "numericValue" DECIMAL(18,6),
    "textValue" VARCHAR(300),
    "dateValue" TIMESTAMP(3),
    "boolValue" BOOLEAN,
    "refId" VARCHAR(191),
    "origin" "PayrollDataOrigin" NOT NULL,
    "sourceTable" VARCHAR(60),
    "sourceId" VARCHAR(191),
    "sourceEventType" VARCHAR(40),
    "sourceEventId" VARCHAR(191),
    "sourceKey" VARCHAR(300) NOT NULL,
    "loadBatch" VARCHAR(80),
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedBy" VARCHAR(150),
    "supersededAt" TIMESTAMP(3),
    "supersedeReason" VARCHAR(300),
    "replacesId" TEXT,

    CONSTRAINT "PayrollDataRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PayrollDataClass_code_key" ON "PayrollDataClass"("code");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollDataItem_code_key" ON "PayrollDataItem"("code");

-- CreateIndex
CREATE INDEX "PayrollDataRecord_dataItemId_employeeId_contractId_idx" ON "PayrollDataRecord"("dataItemId", "employeeId", "contractId");

-- CreateIndex
CREATE INDEX "PayrollDataRecord_sourceKey_idx" ON "PayrollDataRecord"("sourceKey");

-- CreateIndex
CREATE INDEX "PayrollDataRecord_employeeId_recordedAt_idx" ON "PayrollDataRecord"("employeeId", "recordedAt");

-- CreateIndex
CREATE INDEX "PayrollDataRecord_contractId_idx" ON "PayrollDataRecord"("contractId");

-- CreateIndex
CREATE INDEX "PayrollDataRecord_legalEntityId_idx" ON "PayrollDataRecord"("legalEntityId");

-- CreateIndex
CREATE INDEX "PayrollDataRecord_replacesId_idx" ON "PayrollDataRecord"("replacesId");

-- CreateIndex
CREATE INDEX "EmployeeEvent_contractId_idx" ON "EmployeeEvent"("contractId");

-- AddForeignKey
ALTER TABLE "EmployeeEvent" ADD CONSTRAINT "EmployeeEvent_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollDataItem" ADD CONSTRAINT "PayrollDataItem_classId_fkey" FOREIGN KEY ("classId") REFERENCES "PayrollDataClass"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollDataRecord" ADD CONSTRAINT "PayrollDataRecord_dataItemId_fkey" FOREIGN KEY ("dataItemId") REFERENCES "PayrollDataItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollDataRecord" ADD CONSTRAINT "PayrollDataRecord_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollDataRecord" ADD CONSTRAINT "PayrollDataRecord_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollDataRecord" ADD CONSTRAINT "PayrollDataRecord_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollDataRecord" ADD CONSTRAINT "PayrollDataRecord_replacesId_fkey" FOREIGN KEY ("replacesId") REFERENCES "PayrollDataRecord"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;


-- ============================================================================
-- B4 — Clases de Datos de Nómina: reglas de integridad en PostgreSQL.
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "PayrollDataItem" ADD CONSTRAINT "PayrollDataItem_validity_check"
  CHECK ("effectiveTo" IS NULL OR "effectiveTo"::date >= "effectiveFrom"::date);

ALTER TABLE "PayrollDataItem" ADD CONSTRAINT "PayrollDataItem_range_check"
  CHECK ("minValue" IS NULL OR "maxValue" IS NULL OR "maxValue" >= "minValue");

-- Elemento común: dónde se guarda su valor. Especializado: tabla de origen declarada.
ALTER TABLE "PayrollDataItem" ADD CONSTRAINT "PayrollDataItem_storage_check"
  CHECK ("storage" = 'COMMON' OR "referenceEntity" IS NOT NULL);

ALTER TABLE "PayrollDataRecord" ADD CONSTRAINT "PayrollDataRecord_validity_check"
  CHECK ("validTo" IS NULL OR "validTo"::date >= "validFrom"::date);

ALTER TABLE "PayrollDataRecord" ADD CONSTRAINT "PayrollDataRecord_superseded_check"
  CHECK ("supersededAt" IS NULL OR "supersededAt" >= "recordedAt");

-- Un único valor por registro (la coherencia con el tipo del elemento la valida el trigger).
ALTER TABLE "PayrollDataRecord" ADD CONSTRAINT "PayrollDataRecord_single_value_check" CHECK (
  (("numericValue" IS NOT NULL)::int + ("textValue" IS NOT NULL)::int + ("dateValue" IS NOT NULL)::int
   + ("boolValue" IS NOT NULL)::int + ("refId" IS NOT NULL)::int) = 1
);

-- Sin vigencias traslapadas entre registros vigentes (no superados) del mismo
-- elemento y del mismo sujeto (contrato, colaborador o empleador).
ALTER TABLE "PayrollDataRecord" ADD CONSTRAINT "PayrollDataRecord_no_overlap"
  EXCLUDE USING gist (
    "dataItemId" WITH =,
    (COALESCE("contractId", "employeeId", "legalEntityId")) WITH =,
    daterange("validFrom"::date, "validTo"::date, '[]') WITH &&
  ) WHERE ("supersededAt" IS NULL);

-- Idempotencia de la carga: una clave lógica de origen tiene a lo más un registro vigente.
CREATE UNIQUE INDEX "PayrollDataRecord_sourceKey_current_key"
  ON "PayrollDataRecord" ("sourceKey") WHERE "supersededAt" IS NULL;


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
       OR COALESCE(replaced."contractId", replaced."employeeId", replaced."legalEntityId")
          IS DISTINCT FROM COALESCE(NEW."contractId", NEW."employeeId", NEW."legalEntityId") THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el registro reemplazado debe estar superado y ser del mismo elemento y sujeto';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PayrollDataRecord_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "PayrollDataRecord"
  FOR EACH ROW EXECUTE FUNCTION payroll_data_record_guard();

-- Un elemento con antecedentes registrados conserva su identidad, tipo, alcance y almacenamiento.
CREATE OR REPLACE FUNCTION payroll_data_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: los elementos del catálogo de datos no se eliminan; se desactivan';
  END IF;
  IF (NEW."code", NEW."classId", NEW."valueType", NEW."scope", NEW."storage")
     IS DISTINCT FROM (OLD."code", OLD."classId", OLD."valueType", OLD."scope", OLD."storage")
     AND EXISTS (SELECT 1 FROM "PayrollDataRecord" r WHERE r."dataItemId" = OLD."id") THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % tiene antecedentes registrados: su código, clase, tipo, alcance y almacenamiento no pueden cambiar', OLD."code";
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PayrollDataItem_guard"
  BEFORE UPDATE OR DELETE ON "PayrollDataItem"
  FOR EACH ROW EXECUTE FUNCTION payroll_data_item_guard();

CREATE OR REPLACE FUNCTION payroll_data_class_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: las clases de datos no se eliminan; se desactivan';
  END IF;
  IF NEW."code" IS DISTINCT FROM OLD."code" THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el código de una clase de datos no puede cambiar';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PayrollDataClass_guard"
  BEFORE UPDATE OR DELETE ON "PayrollDataClass"
  FOR EACH ROW EXECUTE FUNCTION payroll_data_class_guard();

-- ============================================================================
-- Catálogo inicial (estructura, sin valores legales).
-- ============================================================================
INSERT INTO "PayrollDataClass" ("id", "code", "name", "nature", "sortOrder", "updatedAt") VALUES
  ('pdc_ctr', 'CTR', 'Contractuales', 'Atributos del contrato con vigencia: empleador, régimen, calidad jurídica, estamento, remuneración y jornada pactadas, organización', 10, CURRENT_TIMESTAMP),
  ('pdc_hab', 'HAB', 'Haberes', 'Novedades de haberes del período (imputaciones aprobadas)', 20, CURRENT_TIMESTAMP),
  ('pdc_des', 'DES', 'Descuentos', 'Novedades de descuentos del período (imputaciones aprobadas)', 30, CURRENT_TIMESTAMP),
  ('pdc_pre', 'PRE', 'Previsionales', 'Afiliación al sistema de pensiones: AFP, fondo, trabajo pesado', 40, CURRENT_TIMESTAMP),
  ('pdc_sal', 'SAL', 'Salud', 'Afiliación de salud: institución y plan pactado', 50, CURRENT_TIMESTAMP),
  ('pdc_apv', 'APV', 'Ahorro previsional voluntario', 'Productos de ahorro previsional voluntario con descuento por planilla', 60, CURRENT_TIMESTAMP),
  ('pdc_ban', 'BAN', 'Bancarios', 'Medio y cuenta de pago de la remuneración', 70, CURRENT_TIMESTAMP),
  ('pdc_tri', 'TRI', 'Tributarios', 'Identificación tributaria del trabajador', 80, CURRENT_TIMESTAMP),
  ('pdc_emp', 'EMP', 'Empleador', 'Identificación del empleador', 90, CURRENT_TIMESTAMP);

INSERT INTO "PayrollDataItem"
  ("id", "code", "classId", "name", "description", "valueType", "scope", "storage", "nature", "referenceEntity", "required", "minValue", "maxValue", "maxLength", "allowedValues", "effectiveFrom", "updatedAt")
VALUES
  ('pdi_ctr_empleador', 'CTR.EMPLEADOR', 'pdc_ctr', 'Empleador del contrato', NULL, 'REFERENCE', 'CONTRACT', 'COMMON', 'ATRIBUTO_CONTRACTUAL', 'LegalEntity', true, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_regimen', 'CTR.REGIMEN', 'pdc_ctr', 'Régimen jurídico', 'Un cambio de régimen requiere un nuevo contrato', 'REFERENCE', 'CONTRACT', 'COMMON', 'ATRIBUTO_CONTRACTUAL', 'LaborRegime', true, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_calidad', 'CTR.CALIDAD', 'pdc_ctr', 'Calidad jurídica (tipo de contrato)', NULL, 'REFERENCE', 'CONTRACT', 'COMMON', 'ATRIBUTO_CONTRACTUAL', 'ContractType', true, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_estamento', 'CTR.ESTAMENTO', 'pdc_ctr', 'Estamento', 'D10: un contrato por estamento a la vez', 'REFERENCE', 'CONTRACT', 'COMMON', 'ATRIBUTO_CONTRACTUAL', 'StaffCategory', true, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_fecha_inicio', 'CTR.FECHA_INICIO', 'pdc_ctr', 'Fecha de inicio del contrato', NULL, 'DATE', 'CONTRACT', 'COMMON', 'ATRIBUTO_CONTRACTUAL', NULL, true, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_fecha_termino', 'CTR.FECHA_TERMINO', 'pdc_ctr', 'Fecha de término del contrato', 'Sin registro: contrato indefinido o sin término pactado', 'DATE', 'CONTRACT', 'COMMON', 'ATRIBUTO_CONTRACTUAL', NULL, false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_sueldo_base', 'CTR.SUELDO_BASE', 'pdc_ctr', 'Sueldo base pactado', 'Contrato, anexos y eventos con fecha de vigencia', 'DECIMAL', 'CONTRACT', 'COMMON', 'REMUNERACION_PACTADA', NULL, true, 0, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_jornada', 'CTR.JORNADA_SEMANAL', 'pdc_ctr', 'Jornada semanal pactada (horas)', 'Contrato, anexos y eventos con fecha de vigencia', 'INTEGER', 'CONTRACT', 'COMMON', 'JORNADA', NULL, true, 1, 168, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_posicion', 'CTR.POSICION', 'pdc_ctr', 'Posición', NULL, 'REFERENCE', 'CONTRACT', 'COMMON', 'ORGANIZACION', 'Position', true, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_centro_costo', 'CTR.CENTRO_COSTO', 'pdc_ctr', 'Centro de costo', NULL, 'REFERENCE', 'CONTRACT', 'COMMON', 'ORGANIZACION', 'CostCenter', false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_area', 'CTR.AREA', 'pdc_ctr', 'Área (departamento de la posición)', NULL, 'REFERENCE', 'CONTRACT', 'COMMON', 'ORGANIZACION', 'Department', false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_gratif', 'CTR.GRATIF_MODALIDAD', 'pdc_ctr', 'Modalidad de gratificación pactada', 'D8: dato contractual; sin carga automática ni valor supuesto', 'TEXT', 'CONTRACT', 'COMMON', 'REMUNERACION_PACTADA', NULL, false, NULL, NULL, 20, '{ART_47,ART_50}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_hab_novedad', 'HAB.NOVEDAD', 'pdc_hab', 'Novedad de haber', 'Imputación aprobada de un concepto de haber', 'DECIMAL', 'CONTRACT', 'SPECIALIZED', 'HABER', 'PayrollInput', false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_des_novedad', 'DES.NOVEDAD', 'pdc_des', 'Novedad de descuento', 'Imputación aprobada de un concepto de descuento', 'DECIMAL', 'CONTRACT', 'SPECIALIZED', 'DESCUENTO', 'PayrollInput', false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_pre_afp', 'PRE.AFP', 'pdc_pre', 'AFP de afiliación', NULL, 'REFERENCE', 'EMPLOYEE', 'COMMON', 'AFILIACION', 'AfpEntity', false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_pre_fondo', 'PRE.FONDO', 'pdc_pre', 'Fondo de pensiones', NULL, 'TEXT', 'EMPLOYEE', 'COMMON', 'AFILIACION', NULL, false, NULL, NULL, 1, '{A,B,C,D,E}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_pre_pesado', 'PRE.TRABAJO_PESADO', 'pdc_pre', 'Trabajo pesado', NULL, 'BOOLEAN', 'EMPLOYEE', 'COMMON', 'AFILIACION', NULL, false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_pre_fecha_afil', 'PRE.FECHA_AFILIACION', 'pdc_pre', 'Fecha de afiliación al sistema', NULL, 'DATE', 'EMPLOYEE', 'COMMON', 'AFILIACION', NULL, false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_sal_institucion', 'SAL.INSTITUCION', 'pdc_sal', 'Institución de salud', NULL, 'REFERENCE', 'EMPLOYEE', 'COMMON', 'AFILIACION', 'HealthInstitution', false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_sal_plan_uf', 'SAL.PLAN_UF', 'pdc_sal', 'Plan de salud pactado (UF)', NULL, 'DECIMAL', 'EMPLOYEE', 'COMMON', 'AFILIACION', NULL, false, 0, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_apv_ahorro', 'APV.AHORRO', 'pdc_apv', 'Producto de ahorro previsional voluntario', 'Tabla especializada con modalidad, régimen tributario y vigencia', 'DECIMAL', 'EMPLOYEE', 'SPECIALIZED', 'AHORRO_VOLUNTARIO', 'EmployeePensionSaving', false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ban_cuenta', 'BAN.CUENTA_PAGO', 'pdc_ban', 'Cuenta de pago principal', 'Referencia a la cuenta bancaria principal vigente', 'REFERENCE', 'EMPLOYEE', 'COMMON', 'MEDIO_PAGO', 'EmployeeBankAccount', false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_tri_rut', 'TRI.RUT', 'pdc_tri', 'RUT del trabajador', NULL, 'TEXT', 'EMPLOYEE', 'COMMON', 'IDENTIFICACION', NULL, false, NULL, NULL, 12, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_emp_rut', 'EMP.RUT', 'pdc_emp', 'RUT del empleador', NULL, 'TEXT', 'LEGAL_ENTITY', 'COMMON', 'IDENTIFICACION', NULL, false, NULL, NULL, 12, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_emp_razon', 'EMP.RAZON_SOCIAL', 'pdc_emp', 'Razón social del empleador', NULL, 'TEXT', 'LEGAL_ENTITY', 'COMMON', 'IDENTIFICACION', NULL, false, NULL, NULL, 200, '{}', '1900-01-01', CURRENT_TIMESTAMP);
