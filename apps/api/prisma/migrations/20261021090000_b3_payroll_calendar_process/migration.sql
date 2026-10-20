-- GPR Fase 13 / B3: calendario de nómina, procesos (empleador + período + régimen),
-- bitácora de estados y protección de resultados. Migración aditiva.

-- CreateEnum
CREATE TYPE "PayrollProcessType" AS ENUM ('REGULAR', 'CORRECTION');

-- CreateEnum
CREATE TYPE "PayrollProcessStatus" AS ENUM ('PLANNED', 'INTEGRATION_OPEN', 'CALCULATION_OPEN', 'CALCULATED', 'DRAFT', 'APPROVED', 'CLOSED', 'CANCELLED');

-- AlterTable
ALTER TABLE "PayrollPeriod" ADD COLUMN     "code" VARCHAR(7),
ADD COLUMN     "referenceDate" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PayrollResult" ADD COLUMN     "processId" TEXT;

-- CreateTable
CREATE TABLE "PayrollCalendar" (
    "id" TEXT NOT NULL,
    "payrollPeriodId" TEXT NOT NULL,
    "legalEntityId" TEXT,
    "laborRegimeId" TEXT,
    "integrationFrom" TIMESTAMP(3) NOT NULL,
    "integrationTo" TIMESTAMP(3) NOT NULL,
    "regularFrom" TIMESTAMP(3) NOT NULL,
    "regularTo" TIMESTAMP(3) NOT NULL,
    "correctionFrom" TIMESTAMP(3) NOT NULL,
    "correctionTo" TIMESTAMP(3) NOT NULL,
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollCalendar_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollProcess" (
    "id" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "payrollPeriodId" TEXT NOT NULL,
    "laborRegimeId" TEXT NOT NULL,
    "type" "PayrollProcessType" NOT NULL,
    "correctionNumber" INTEGER,
    "regularProcessId" TEXT,
    "status" "PayrollProcessStatus" NOT NULL,
    "description" VARCHAR(300),
    "activeRunId" VARCHAR(191),
    "paymentLockedAt" TIMESTAMP(3),
    "paymentLockedBy" VARCHAR(150),
    "closedAt" TIMESTAMP(3),
    "closedBy" VARCHAR(150),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollProcess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollProcessEvent" (
    "id" TEXT NOT NULL,
    "processId" TEXT NOT NULL,
    "fromStatus" "PayrollProcessStatus",
    "toStatus" "PayrollProcessStatus" NOT NULL,
    "reason" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollProcessEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PayrollCalendar_payrollPeriodId_idx" ON "PayrollCalendar"("payrollPeriodId");

-- CreateIndex
CREATE INDEX "PayrollProcess_payrollPeriodId_legalEntityId_laborRegimeId_idx" ON "PayrollProcess"("payrollPeriodId", "legalEntityId", "laborRegimeId");

-- CreateIndex
CREATE INDEX "PayrollProcessEvent_processId_createdAt_idx" ON "PayrollProcessEvent"("processId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollPeriod_code_key" ON "PayrollPeriod"("code");

-- AddForeignKey
ALTER TABLE "PayrollCalendar" ADD CONSTRAINT "PayrollCalendar_payrollPeriodId_fkey" FOREIGN KEY ("payrollPeriodId") REFERENCES "PayrollPeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollCalendar" ADD CONSTRAINT "PayrollCalendar_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollCalendar" ADD CONSTRAINT "PayrollCalendar_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollProcess" ADD CONSTRAINT "PayrollProcess_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollProcess" ADD CONSTRAINT "PayrollProcess_payrollPeriodId_fkey" FOREIGN KEY ("payrollPeriodId") REFERENCES "PayrollPeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollProcess" ADD CONSTRAINT "PayrollProcess_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollProcess" ADD CONSTRAINT "PayrollProcess_regularProcessId_fkey" FOREIGN KEY ("regularProcessId") REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollProcessEvent" ADD CONSTRAINT "PayrollProcessEvent_processId_fkey" FOREIGN KEY ("processId") REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollResult" ADD CONSTRAINT "PayrollResult_processId_fkey" FOREIGN KEY ("processId") REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- B3 — Reglas de integridad en PostgreSQL (complementan PayrollGateService).
-- ---------------------------------------------------------------------------

-- Período: identificador AAAA-MM y fecha de referencia (último día del mes),
-- asignados siempre por la base de datos.
ALTER TABLE "PayrollPeriod" ADD CONSTRAINT "PayrollPeriod_month_check" CHECK ("month" BETWEEN 1 AND 12);

CREATE OR REPLACE FUNCTION payroll_period_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."code" := lpad(NEW."year"::text, 4, '0') || '-' || lpad(NEW."month"::text, 2, '0');
  NEW."referenceDate" := (make_date(NEW."year", NEW."month", 1) + INTERVAL '1 month - 1 day')::timestamp;
  RETURN NEW;
END $$;

CREATE TRIGGER "PayrollPeriod_identity"
  BEFORE INSERT OR UPDATE OF "month", "year", "code", "referenceDate" ON "PayrollPeriod"
  FOR EACH ROW EXECUTE FUNCTION payroll_period_identity();

UPDATE "PayrollPeriod" SET "month" = "month";

-- Un período con procesos no cambia de mes ni de año.
CREATE OR REPLACE FUNCTION payroll_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."month", NEW."year") IS DISTINCT FROM (OLD."month", OLD."year")
     AND EXISTS (SELECT 1 FROM "PayrollProcess" p WHERE p."payrollPeriodId" = OLD."id") THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: el período tiene procesos de nómina; no puede cambiar de mes o año';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PayrollPeriod_guard"
  BEFORE UPDATE ON "PayrollPeriod"
  FOR EACH ROW EXECUTE FUNCTION payroll_period_guard();

-- Calendario: ventanas válidas y una sola programación por período y ámbito.
ALTER TABLE "PayrollCalendar" ADD CONSTRAINT "PayrollCalendar_windows_check" CHECK (
  "integrationTo"::date >= "integrationFrom"::date
  AND "regularTo"::date >= "regularFrom"::date
  AND "correctionTo"::date >= "correctionFrom"::date
  AND "correctionFrom"::date >= "regularFrom"::date
);

CREATE UNIQUE INDEX "PayrollCalendar_scope_key"
  ON "PayrollCalendar" ("payrollPeriodId", (COALESCE("legalEntityId", '')), (COALESCE("laborRegimeId", '')));

-- Proceso: una única REGULAR por empleador + período + régimen; correcciones numeradas.
CREATE UNIQUE INDEX "PayrollProcess_one_regular_key"
  ON "PayrollProcess" ("legalEntityId", "payrollPeriodId", "laborRegimeId") WHERE "type" = 'REGULAR';

CREATE UNIQUE INDEX "PayrollProcess_correction_number_key"
  ON "PayrollProcess" ("legalEntityId", "payrollPeriodId", "laborRegimeId", "correctionNumber") WHERE "type" = 'CORRECTION';

ALTER TABLE "PayrollProcess" ADD CONSTRAINT "PayrollProcess_type_shape_check" CHECK (
  ("type" = 'REGULAR' AND "correctionNumber" IS NULL AND "regularProcessId" IS NULL
     AND "status" IN ('PLANNED', 'INTEGRATION_OPEN', 'CALCULATION_OPEN', 'CALCULATED', 'CLOSED'))
  OR ("type" = 'CORRECTION' AND "correctionNumber" >= 1 AND "regularProcessId" IS NOT NULL
     AND "status" IN ('DRAFT', 'CALCULATED', 'APPROVED', 'CLOSED', 'CANCELLED'))
);

ALTER TABLE "PayrollProcess" ADD CONSTRAINT "PayrollProcess_closed_check" CHECK (
  ("status" = 'CLOSED') = ("closedAt" IS NOT NULL AND "closedBy" IS NOT NULL)
);

ALTER TABLE "PayrollProcess" ADD CONSTRAINT "PayrollProcess_payment_lock_check" CHECK (
  "paymentLockedAt" IS NULL
  OR ("paymentLockedBy" IS NOT NULL AND "status" IN ('CALCULATED', 'APPROVED', 'CLOSED'))
);

CREATE OR REPLACE FUNCTION payroll_process_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  regular "PayrollProcess"%ROWTYPE;
  allowed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."type" = 'REGULAR' AND NEW."status" <> 'PLANNED' THEN
      RAISE EXCEPTION 'PAYROLL_GUARD: un proceso regular nace en estado PLANNED';
    END IF;
    IF NEW."type" = 'CORRECTION' THEN
      IF NEW."status" <> 'DRAFT' THEN
        RAISE EXCEPTION 'PAYROLL_GUARD: un proceso de corrección nace en estado DRAFT';
      END IF;
      SELECT * INTO regular FROM "PayrollProcess" WHERE "id" = NEW."regularProcessId";
      IF regular."id" IS NULL OR regular."type" <> 'REGULAR' THEN
        RAISE EXCEPTION 'PAYROLL_GUARD: la corrección debe referir a un proceso regular';
      END IF;
      IF (regular."legalEntityId", regular."payrollPeriodId", regular."laborRegimeId")
         IS DISTINCT FROM (NEW."legalEntityId", NEW."payrollPeriodId", NEW."laborRegimeId") THEN
        RAISE EXCEPTION 'PAYROLL_GUARD: la corrección debe tener el mismo empleador, período y régimen que su proceso regular';
      END IF;
      IF regular."status" <> 'CLOSED' THEN
        RAISE EXCEPTION 'PAYROLL_GUARD: solo se crean correcciones sobre una nómina regular cerrada definitivamente';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD."status" NOT IN ('PLANNED', 'DRAFT', 'CANCELLED') THEN
      RAISE EXCEPTION 'PAYROLL_GUARD: solo puede eliminarse un proceso que no ha iniciado (PLANNED, DRAFT o CANCELLED)';
    END IF;
    RETURN OLD;
  END IF;

  -- UPDATE: la identidad del proceso nunca cambia.
  IF (NEW."legalEntityId", NEW."payrollPeriodId", NEW."laborRegimeId", NEW."type", NEW."correctionNumber", NEW."regularProcessId")
     IS DISTINCT FROM (OLD."legalEntityId", OLD."payrollPeriodId", OLD."laborRegimeId", OLD."type", OLD."correctionNumber", OLD."regularProcessId") THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: el empleador, período, régimen y tipo de un proceso no pueden modificarse';
  END IF;
  IF OLD."paymentLockedAt" IS NOT NULL AND NEW."paymentLockedAt" IS DISTINCT FROM OLD."paymentLockedAt" THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: el bloqueo por pagos autorizados no puede retirarse';
  END IF;
  IF OLD."status" IN ('CLOSED', 'CANCELLED') THEN
    IF NEW."status" <> OLD."status" OR (NEW."closedAt", NEW."closedBy", NEW."activeRunId")
       IS DISTINCT FROM (OLD."closedAt", OLD."closedBy", OLD."activeRunId") THEN
      RAISE EXCEPTION 'PAYROLL_GUARD: un proceso cerrado o anulado es definitivo y no puede reabrirse ni modificarse';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."status" <> OLD."status" THEN
    allowed := (OLD."type", OLD."status", NEW."status") IN (
      ('REGULAR', 'PLANNED', 'INTEGRATION_OPEN'),
      ('REGULAR', 'INTEGRATION_OPEN', 'CALCULATION_OPEN'),
      ('REGULAR', 'CALCULATION_OPEN', 'CALCULATED'),
      ('REGULAR', 'CALCULATED', 'CLOSED'),
      ('CORRECTION', 'DRAFT', 'CALCULATED'),
      ('CORRECTION', 'CALCULATED', 'APPROVED'),
      ('CORRECTION', 'APPROVED', 'CLOSED'),
      ('CORRECTION', 'DRAFT', 'CANCELLED'),
      ('CORRECTION', 'CALCULATED', 'CANCELLED'));
    IF NOT allowed THEN
      RAISE EXCEPTION 'PAYROLL_GUARD: transición no permitida para un proceso %: % → %', OLD."type", OLD."status", NEW."status";
    END IF;
    IF NEW."status" = 'CLOSED' AND NEW."activeRunId" IS NOT NULL THEN
      RAISE EXCEPTION 'PAYROLL_GUARD: no se puede cerrar un proceso con una ejecución de cálculo en curso';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PayrollProcess_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "PayrollProcess"
  FOR EACH ROW EXECUTE FUNCTION payroll_process_guard();

-- La bitácora de transiciones solo se agrega.
CREATE OR REPLACE FUNCTION payroll_process_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'PAYROLL_GUARD: la bitácora de procesos no puede modificarse ni eliminarse';
END $$;

CREATE TRIGGER "PayrollProcessEvent_guard"
  BEFORE UPDATE OR DELETE ON "PayrollProcessEvent"
  FOR EACH ROW EXECUTE FUNCTION payroll_process_event_guard();

-- Resultados: un proceso cerrado o con pagos autorizados no admite crear, modificar ni
-- eliminar resultados (ni sus detalles), aunque su ventana siga abierta.
CREATE OR REPLACE FUNCTION payroll_result_process_protected(p_process_id text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM "PayrollProcess" p
    WHERE p."id" = p_process_id AND (p."status" IN ('CLOSED', 'CANCELLED') OR p."paymentLockedAt" IS NOT NULL)
  );
$$;

CREATE OR REPLACE FUNCTION payroll_result_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Única excepción: el cierre definitivo marca la liquidación como FINAL (CALCULATED →
  -- FINAL, sin ningún otro cambio) mientras el proceso aún no está cerrado, aunque ya
  -- tenga pagos autorizados.
  IF TG_OP = 'UPDATE' AND OLD."processId" IS NOT NULL AND OLD."status" = 'CALCULATED' AND NEW."status" = 'FINAL'
     AND (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status')
     AND NOT EXISTS (SELECT 1 FROM "PayrollProcess" p WHERE p."id" = OLD."processId" AND p."status" IN ('CLOSED', 'CANCELLED')) THEN
    RETURN NEW;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD."processId" IS NOT NULL AND payroll_result_process_protected(OLD."processId") THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: la liquidación pertenece a un proceso cerrado o con pagos autorizados y no puede modificarse ni eliminarse';
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW."processId" IS NOT NULL AND payroll_result_process_protected(NEW."processId") THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: no se pueden registrar liquidaciones en un proceso cerrado o con pagos autorizados';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PayrollResult_process_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "PayrollResult"
  FOR EACH ROW EXECUTE FUNCTION payroll_result_guard();

CREATE OR REPLACE FUNCTION payroll_result_child_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid text;
BEGIN
  SELECT r."processId" INTO pid FROM "PayrollResult" r
  WHERE r."id" = CASE WHEN TG_OP = 'DELETE' THEN OLD."payrollResultId" ELSE NEW."payrollResultId" END;
  IF pid IS NOT NULL AND payroll_result_process_protected(pid) THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: el detalle pertenece a una liquidación de un proceso cerrado o con pagos autorizados';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PayrollResultDetail_process_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "PayrollResultDetail"
  FOR EACH ROW EXECUTE FUNCTION payroll_result_child_guard();

CREATE TRIGGER "PayrollResultEmployment_process_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "PayrollResultEmployment"
  FOR EACH ROW EXECUTE FUNCTION payroll_result_child_guard();
