-- POS-03: integración de posiciones con Contratos. Cada contrato conserva la versión de la posición vigente
-- al formalizarse (los cambios posteriores de la posición no alteran contratos ni documentos) y declara su
-- cobertura: TITULAR (ocupa la dotación autorizada) o REEMPLAZO (cubre horas de otro contrato de la misma
-- posición —titular o reemplazante, encadenable— sin incrementar la dotación).

ALTER TABLE "Contract"
  ADD COLUMN "positionVersionId" TEXT,
  ADD COLUMN "coverageType" VARCHAR(10) NOT NULL DEFAULT 'TITULAR',
  ADD COLUMN "replacesContractId" TEXT,
  ADD COLUMN "coveredWeeklyHours" DECIMAL(5,2),
  ADD COLUMN "coverageReason" VARCHAR(300);
ALTER TABLE "Contract" ADD CONSTRAINT "Contract_coverage_check" CHECK (
  ("coverageType" = 'TITULAR' AND "replacesContractId" IS NULL AND "coveredWeeklyHours" IS NULL)
  OR ("coverageType" = 'REEMPLAZO' AND "replacesContractId" IS NOT NULL AND "coveredWeeklyHours" > 0));
ALTER TABLE "Contract" ADD CONSTRAINT "Contract_positionVersionId_fkey" FOREIGN KEY ("positionVersionId") REFERENCES "PositionVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Contract" ADD CONSTRAINT "Contract_replacesContractId_fkey" FOREIGN KEY ("replacesContractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Contract_replacesContractId_idx" ON "Contract"("replacesContractId");

-- Un reemplazo cubre un contrato de la misma posición y no a sí mismo.
CREATE FUNCTION contract_coverage_validate() RETURNS trigger AS $$
DECLARE pos TEXT;
BEGIN
  IF NEW."replacesContractId" IS NOT NULL THEN
    IF NEW."replacesContractId" = NEW.id THEN RAISE EXCEPTION 'ORG_GUARD: Un contrato no se reemplaza a sí mismo'; END IF;
    SELECT "positionId" INTO pos FROM "Contract" WHERE id = NEW."replacesContractId";
    IF pos IS DISTINCT FROM NEW."positionId" THEN RAISE EXCEPTION 'ORG_GUARD: El reemplazo debe ser de la misma posición que el contrato cubierto'; END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "Contract_coverage_validate" BEFORE INSERT OR UPDATE ON "Contract" FOR EACH ROW EXECUTE FUNCTION contract_coverage_validate();

-- Tokens documentales de la posición (se resuelven con la versión de la posición utilizada en el contrato).
INSERT INTO "DocumentTokenDefinition" (id, code, namespace, name, "dataType", "sourceEntity", "updatedAt") VALUES
('dtk_pos_code', 'position.code', 'position', 'Código de la posición', 'STRING', 'POSITION', now()),
('dtk_pos_version', 'position.version', 'position', 'Versión de la posición al formalizar', 'DECIMAL', 'POSITION', now()),
('dtk_pos_unit', 'position.unitName', 'position', 'Unidad organizacional', 'STRING', 'POSITION', now()),
('dtk_pos_unitpath', 'position.unitPath', 'position', 'Dependencia organizacional (N1 › N2 › N3)', 'STRING', 'POSITION', now()),
('dtk_pos_estab', 'position.establishment', 'position', 'Establecimiento', 'STRING', 'POSITION', now()),
('dtk_pos_workplace', 'position.workplace', 'position', 'Lugar de prestación de servicios', 'STRING', 'POSITION', now()),
('dtk_pos_band', 'position.salaryBand', 'position', 'Banda salarial de referencia', 'STRING', 'POSITION', now()),
('dtk_ctr_coverage', 'contract.coverageType', 'contract', 'Cobertura (titular o reemplazo)', 'STRING', 'CONTRACT', now())
ON CONFLICT (code) DO NOTHING;
