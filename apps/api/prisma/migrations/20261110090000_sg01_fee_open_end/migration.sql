-- SG-01 (corrección): una cuota registrada con vigencia hasta 31-12-9999 equivale a vigencia abierta,
-- por lo que su vigencia puede cerrarse (una sola vez) al registrar la cuota siguiente. El resto sigue inmutable.
CREATE OR REPLACE FUNCTION union_fee_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ORG_GUARD: Una cuota aprobada no se elimina: cierre su vigencia'; END IF;
  IF (NEW."organizationId", NEW."feeKind", NEW."feeType", NEW.value, NEW."percentageBase", NEW."periodicity", NEW."partialMonthRule", NEW."ufValuationDate", NEW."effectiveFrom", NEW."approvalReference")
     IS DISTINCT FROM (OLD."organizationId", OLD."feeKind", OLD."feeType", OLD.value, OLD."percentageBase", OLD."periodicity", OLD."partialMonthRule", OLD."ufValuationDate", OLD."effectiveFrom", OLD."approvalReference")
     OR (OLD."effectiveTo" IS NOT NULL AND OLD."effectiveTo" < '9999-12-31'::date AND NEW."effectiveTo" IS DISTINCT FROM OLD."effectiveTo") THEN
    RAISE EXCEPTION 'ORG_GUARD: Una cuota aprobada no se modifica: solo se cierra su vigencia y se registra una nueva';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
