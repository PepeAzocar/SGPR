-- GPR Fase 13 / B2: parametrización legal y económica sobre LegalParameter (D11).
-- Migración aditiva: no elimina filas ni columnas. Los 8 tramos de Impuesto Único
-- existentes (semilla "EJEMPLO") se conservan y quedan ligados a una cabecera
-- marcada como ejemplo, que nunca podrá aprobarse ni usarse en cálculos.

-- CreateEnum
CREATE TYPE "LegalParameterStatus" AS ENUM ('DRAFT', 'APPROVED', 'ANNULLED');

-- CreateEnum
CREATE TYPE "LegalParameterPeriodicity" AS ENUM ('DAILY', 'MONTHLY', 'RANGE');

-- AlterTable
ALTER TABLE "LegalParameter" ADD COLUMN     "annulReason" VARCHAR(500),
ADD COLUMN     "annulledAt" TIMESTAMP(3),
ADD COLUMN     "annulledBy" VARCHAR(150),
ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "approvedBy" VARCHAR(150),
ADD COLUMN     "isExample" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "lockedAt" TIMESTAMP(3),
ADD COLUMN     "lockedBy" VARCHAR(150),
ADD COLUMN     "lockedThrough" TIMESTAMP(3),
ADD COLUMN     "periodicity" "LegalParameterPeriodicity" NOT NULL DEFAULT 'RANGE',
ADD COLUMN     "scopeKey" VARCHAR(80) NOT NULL DEFAULT 'GLOBAL',
ADD COLUMN     "sourceDocument" VARCHAR(300),
ADD COLUMN     "sourceName" VARCHAR(150),
ADD COLUMN     "sourcePublishedAt" TIMESTAMP(3),
ADD COLUMN     "sourceUrl" VARCHAR(500),
ADD COLUMN     "status" "LegalParameterStatus" NOT NULL DEFAULT 'DRAFT',
ADD COLUMN     "unit" VARCHAR(20),
ADD COLUMN     "verificationNotes" VARCHAR(1000),
ADD COLUMN     "verifiedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "LegalParameter_parameterCode_scopeKey_effectiveFrom_idx" ON "LegalParameter"("parameterCode", "scopeKey", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "LegalParameter_parameterCode_scopeKey_version_key" ON "LegalParameter"("parameterCode", "scopeKey", "version");

-- ---------------------------------------------------------------------------
-- Reglas de integridad de las versiones.
-- ---------------------------------------------------------------------------
ALTER TABLE "LegalParameter" ADD CONSTRAINT "LegalParameter_effective_range_check"
  CHECK ("effectiveTo" IS NULL OR "effectiveTo"::date >= "effectiveFrom"::date);

-- DAILY: un solo día. MONTHLY: el mes calendario completo.
ALTER TABLE "LegalParameter" ADD CONSTRAINT "LegalParameter_periodicity_shape_check" CHECK (
  ("periodicity" <> 'DAILY' OR ("effectiveTo" IS NOT NULL AND "effectiveTo"::date = "effectiveFrom"::date))
  AND ("periodicity" <> 'MONTHLY' OR (
    EXTRACT(DAY FROM "effectiveFrom") = 1 AND "effectiveTo" IS NOT NULL
    AND "effectiveTo"::date = (date_trunc('month', "effectiveFrom") + INTERVAL '1 month - 1 day')::date))
);

ALTER TABLE "LegalParameter" ADD CONSTRAINT "LegalParameter_example_not_approved_check"
  CHECK (NOT ("isExample" AND "status" = 'APPROVED'));

ALTER TABLE "LegalParameter" ADD CONSTRAINT "LegalParameter_approved_requires_source_check" CHECK (
  "status" <> 'APPROVED'
  OR ("sourceName" IS NOT NULL AND ("sourceUrl" IS NOT NULL OR "sourceDocument" IS NOT NULL) AND "approvedAt" IS NOT NULL)
);

ALTER TABLE "LegalParameter" ADD CONSTRAINT "LegalParameter_lock_check" CHECK (
  ("lockedAt" IS NULL AND "lockedThrough" IS NULL)
  OR ("status" = 'APPROVED' AND "lockedAt" IS NOT NULL AND "lockedThrough" IS NOT NULL
      AND "lockedThrough"::date >= "effectiveFrom"::date
      AND ("effectiveTo" IS NULL OR "lockedThrough"::date <= "effectiveTo"::date))
);

-- Una sola versión aprobada vigente por parámetro, ámbito y régimen en cada día.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "LegalParameter" ADD CONSTRAINT "LegalParameter_no_overlap_approved"
  EXCLUDE USING gist (
    "parameterCode" WITH =,
    "scopeKey" WITH =,
    (COALESCE("laborRegimeId", '')) WITH =,
    daterange("effectiveFrom"::date, "effectiveTo"::date, '[]') WITH &&
  ) WHERE ("status" = 'APPROVED');

-- ---------------------------------------------------------------------------
-- Tabla de Impuesto Único versionada: cabecera LegalParameter IUSC_TABLA_MENSUAL.
-- ---------------------------------------------------------------------------
INSERT INTO "LegalParameter" (
  "id", "parameterCode", "parameterName", "category", "effectiveFrom", "effectiveTo", "version",
  "scopeKey", "unit", "periodicity", "status", "isExample", "sourceName", "verificationNotes",
  "createdBy", "createdAt", "updatedAt")
SELECT 'legacy-iusc-' || to_char(m.month, 'YYYYMMDD'), 'IUSC_TABLA_MENSUAL',
       'Tabla mensual del Impuesto Único de Segunda Categoría', 'IMPUESTO_UNICO',
       m.month, (m.month + INTERVAL '1 month - 1 day'),
       ROW_NUMBER() OVER (ORDER BY m.month), 'GLOBAL', 'UTM', 'MONTHLY', 'DRAFT', true,
       'Semilla de ejemplo del sistema (no oficial)',
       'Tramos cargados como EJEMPLO por la semilla inicial. No verificados: no pueden aprobarse ni usarse en cálculos.',
       'migracion-b2', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (SELECT DISTINCT date_trunc('month', "validFrom") AS month FROM "TaxBracket") m;

ALTER TABLE "TaxBracket" ADD COLUMN     "legalParameterId" TEXT;

UPDATE "TaxBracket" tb SET "legalParameterId" = 'legacy-iusc-' || to_char(date_trunc('month', tb."validFrom"), 'YYYYMMDD')
WHERE tb."legalParameterId" IS NULL;

ALTER TABLE "TaxBracket" ALTER COLUMN "legalParameterId" SET NOT NULL;

-- CreateIndex
CREATE INDEX "TaxBracket_legalParameterId_idx" ON "TaxBracket"("legalParameterId");

-- AddForeignKey
ALTER TABLE "TaxBracket" ADD CONSTRAINT "TaxBracket_legalParameterId_fkey" FOREIGN KEY ("legalParameterId") REFERENCES "LegalParameter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Inmutabilidad: una versión aprobada no cambia (salvo cerrar su término o
-- anularla si no está bloqueada); una versión anulada no cambia; nada aprobado se
-- elimina; lo bloqueado por un cálculo definitivo no se altera retroactivamente.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION legal_parameter_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' OR OLD."lockedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: una versión aprobada o anulada no puede eliminarse (anúlela o cree una nueva versión)';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."status" = 'ANNULLED' THEN
    RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: una versión anulada no puede modificarse';
  END IF;

  IF OLD."status" = 'APPROVED' THEN
    IF NEW."status" = 'DRAFT' THEN
      RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: una versión aprobada no puede volver a borrador';
    END IF;
    IF (NEW."parameterCode", NEW."scopeKey", NEW."laborRegimeId", NEW."numericValue", NEW."textValue",
        NEW."booleanValue", NEW."effectiveFrom", NEW."unit", NEW."periodicity", NEW."isExample", NEW."version",
        NEW."sourceName", NEW."sourceUrl", NEW."sourceDocument", NEW."sourcePublishedAt", NEW."approvedBy", NEW."approvedAt")
       IS DISTINCT FROM
       (OLD."parameterCode", OLD."scopeKey", OLD."laborRegimeId", OLD."numericValue", OLD."textValue",
        OLD."booleanValue", OLD."effectiveFrom", OLD."unit", OLD."periodicity", OLD."isExample", OLD."version",
        OLD."sourceName", OLD."sourceUrl", OLD."sourceDocument", OLD."sourcePublishedAt", OLD."approvedBy", OLD."approvedAt") THEN
      RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: el valor, la fuente y el inicio de una versión aprobada no pueden modificarse; registre una nueva versión';
    END IF;
    IF NEW."status" = 'ANNULLED' AND OLD."lockedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: la versión fue utilizada en un cálculo definitivo y no puede anularse';
    END IF;
    IF NEW."effectiveTo" IS DISTINCT FROM OLD."effectiveTo" THEN
      IF OLD."periodicity" <> 'RANGE' THEN
        RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: la vigencia de un parámetro diario o mensual aprobado no puede modificarse';
      END IF;
      IF OLD."lockedThrough" IS NOT NULL AND NEW."effectiveTo" IS NOT NULL AND NEW."effectiveTo"::date < OLD."lockedThrough"::date THEN
        RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: la vigencia no puede terminar antes del %, último día utilizado en un cálculo definitivo', to_char(OLD."lockedThrough", 'YYYY-MM-DD');
      END IF;
    END IF;
    IF OLD."lockedAt" IS NOT NULL AND NEW."lockedAt" IS DISTINCT FROM OLD."lockedAt" THEN
      RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: el bloqueo de una versión no puede retirarse';
    END IF;
    IF OLD."lockedThrough" IS NOT NULL AND (NEW."lockedThrough" IS NULL OR NEW."lockedThrough"::date < OLD."lockedThrough"::date) THEN
      RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: el bloqueo solo puede extenderse, nunca reducirse';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "LegalParameter_guard"
  BEFORE UPDATE OR DELETE ON "LegalParameter"
  FOR EACH ROW EXECUTE FUNCTION legal_parameter_guard();

-- Los tramos solo pueden crearse, modificarse o eliminarse mientras su tabla es borrador.
CREATE OR REPLACE FUNCTION tax_bracket_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header_status "LegalParameterStatus";
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT "status" INTO header_status FROM "LegalParameter" WHERE "id" = OLD."legalParameterId";
    IF header_status IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: los tramos de una tabla de Impuesto Único aprobada o anulada son inmutables';
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT "status" INTO header_status FROM "LegalParameter" WHERE "id" = NEW."legalParameterId";
    IF header_status IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: solo se pueden registrar tramos en una tabla de Impuesto Único en borrador';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER "TaxBracket_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "TaxBracket"
  FOR EACH ROW EXECUTE FUNCTION tax_bracket_guard();
