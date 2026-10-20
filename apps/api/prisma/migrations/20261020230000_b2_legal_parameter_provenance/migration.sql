-- GPR Fase 13 / B2 (observaciones): trazabilidad de verificación normativa y del
-- origen de las aprobaciones. Migración aditiva: no modifica valores, vigencias ni
-- fuentes de ninguna versión; solo agrega columnas y las completa para la carga de
-- implementación del 2026-10-20.

-- CreateEnum
CREATE TYPE "LegalParameterNormativeStatus" AS ENUM ('UNVERIFIED', 'VERIFIED');

-- CreateEnum
CREATE TYPE "LegalParameterApprovalOrigin" AS ENUM ('MAINTAINER', 'IMPLEMENTATION_LOAD');

-- AlterTable
ALTER TABLE "LegalParameter" ADD COLUMN     "approvalOrigin" "LegalParameterApprovalOrigin",
ADD COLUMN     "loadBatch" VARCHAR(80),
ADD COLUMN     "normativeStatus" "LegalParameterNormativeStatus" NOT NULL DEFAULT 'UNVERIFIED',
ADD COLUMN     "ratifiedAt" TIMESTAMP(3),
ADD COLUMN     "ratifiedBy" VARCHAR(150),
ADD COLUMN     "verifiedBy" VARCHAR(150);

-- Carga de implementación B2 (2026-10-20): todas las versiones registradas por la
-- carga con la cuenta admin@gpr.local. Las aprobadas quedan como aprobación de
-- carga de implementación (no como acto administrativo de un responsable) y con
-- verificación documental contra la fuente oficial registrada en cada versión.
UPDATE "LegalParameter"
SET "loadBatch" = 'FASE13-B2-2026-10-20'
WHERE "createdBy" = 'admin@gpr.local' AND "createdAt"::date = DATE '2026-10-20' AND "isExample" = false;

UPDATE "LegalParameter"
SET "approvalOrigin" = 'IMPLEMENTATION_LOAD',
    "normativeStatus" = 'VERIFIED',
    "verifiedBy" = 'Asistente de implementación (Claude), sesión admin@gpr.local — verificación documental'
WHERE "loadBatch" = 'FASE13-B2-2026-10-20' AND "status" = 'APPROVED';

-- Una aprobación debe declarar su origen y su verificación normativa.
ALTER TABLE "LegalParameter" ADD CONSTRAINT "LegalParameter_approval_traceability_check" CHECK (
  "status" <> 'APPROVED'
  OR ("approvalOrigin" IS NOT NULL AND "normativeStatus" = 'VERIFIED' AND "verifiedBy" IS NOT NULL AND "verifiedAt" IS NOT NULL)
);

ALTER TABLE "LegalParameter" ADD CONSTRAINT "LegalParameter_ratification_check" CHECK (
  ("ratifiedAt" IS NULL AND "ratifiedBy" IS NULL)
  OR ("status" = 'APPROVED' AND "ratifiedAt" IS NOT NULL AND "ratifiedBy" IS NOT NULL)
);

-- Inmutabilidad ampliada: la verificación y el origen de una versión aprobada
-- tampoco cambian; la ratificación solo puede registrarse una vez.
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
        NEW."sourceName", NEW."sourceUrl", NEW."sourceDocument", NEW."sourcePublishedAt", NEW."approvedBy", NEW."approvedAt",
        NEW."normativeStatus", NEW."verifiedBy", NEW."verifiedAt", NEW."verificationNotes", NEW."approvalOrigin", NEW."loadBatch")
       IS DISTINCT FROM
       (OLD."parameterCode", OLD."scopeKey", OLD."laborRegimeId", OLD."numericValue", OLD."textValue",
        OLD."booleanValue", OLD."effectiveFrom", OLD."unit", OLD."periodicity", OLD."isExample", OLD."version",
        OLD."sourceName", OLD."sourceUrl", OLD."sourceDocument", OLD."sourcePublishedAt", OLD."approvedBy", OLD."approvedAt",
        OLD."normativeStatus", OLD."verifiedBy", OLD."verifiedAt", OLD."verificationNotes", OLD."approvalOrigin", OLD."loadBatch") THEN
      RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: el valor, la fuente, la verificación y el inicio de una versión aprobada no pueden modificarse; registre una nueva versión';
    END IF;
    IF OLD."ratifiedAt" IS NOT NULL AND (NEW."ratifiedAt", NEW."ratifiedBy") IS DISTINCT FROM (OLD."ratifiedAt", OLD."ratifiedBy") THEN
      RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: la ratificación de una versión no puede modificarse';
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
