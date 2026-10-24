-- LM-5B: Reintegros Institucionales. Un ingreso de una entidad pagadora (cabecera) se distribuye
-- en asignaciones a licencias (movimientos RECUPERACION con reimbursementId). No se guardan
-- totales: lo asignado, el saldo por conciliar y los indicadores se derivan de los movimientos.

CREATE TABLE "InstitutionalReimbursement" (
    "id" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "institutionType" VARCHAR(20) NOT NULL,
    "institutionName" VARCHAR(200) NOT NULL,
    "receiptDate" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "reference" VARCHAR(120) NOT NULL,
    "notes" VARCHAR(500),
    "annulledAt" TIMESTAMP(3),
    "annulReason" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InstitutionalReimbursement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "IRB_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "IRB_institutionType_check" CHECK ("institutionType" IN ('CCAF','ISAPRE','FONASA','COMPIN','MUTUAL','ISL','OTRA'))
);
CREATE UNIQUE INDEX "IRB_reference_key" ON "InstitutionalReimbursement" ("legalEntityId", "institutionName", "reference");
CREATE INDEX "IRB_legalEntity_receipt_idx" ON "InstitutionalReimbursement" ("legalEntityId", "receiptDate");
ALTER TABLE "InstitutionalReimbursement" ADD CONSTRAINT "IRB_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "InstitutionalReimbursementDocument" (
    "id" TEXT NOT NULL,
    "reimbursementId" TEXT NOT NULL,
    "documentType" VARCHAR(30) NOT NULL,
    "originalName" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(60) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "storageKey" VARCHAR(300) NOT NULL,
    "notes" VARCHAR(500),
    "uploadedBy" VARCHAR(150),
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InstitutionalReimbursementDocument_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "IRD_storageKey_key" ON "InstitutionalReimbursementDocument" ("storageKey");
CREATE INDEX "IRD_reimbursementId_idx" ON "InstitutionalReimbursementDocument" ("reimbursementId");
ALTER TABLE "InstitutionalReimbursementDocument" ADD CONSTRAINT "IRD_reimbursementId_fkey" FOREIGN KEY ("reimbursementId") REFERENCES "InstitutionalReimbursement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Historia completa de la cabecera (registro, documentos, asignaciones, reversos, anulación).
CREATE TABLE "InstitutionalReimbursementEvent" (
    "id" TEXT NOT NULL,
    "reimbursementId" TEXT NOT NULL,
    "action" VARCHAR(30) NOT NULL,
    "detail" JSONB,
    "performedBy" VARCHAR(150),
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InstitutionalReimbursementEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "IRE_reimbursement_idx" ON "InstitutionalReimbursementEvent" ("reimbursementId", "performedAt");
ALTER TABLE "InstitutionalReimbursementEvent" ADD CONSTRAINT "IRE_reimbursementId_fkey" FOREIGN KEY ("reimbursementId") REFERENCES "InstitutionalReimbursement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Asignación: movimiento RECUPERACION (o su reverso) vinculado a la cabecera.
ALTER TABLE "MedicalLeaveEconomicEntry" ADD COLUMN "reimbursementId" TEXT;
CREATE INDEX "MLE_reimbursementId_idx" ON "MedicalLeaveEconomicEntry" ("reimbursementId");
ALTER TABLE "MedicalLeaveEconomicEntry" ADD CONSTRAINT "MLE_reimbursementId_fkey" FOREIGN KEY ("reimbursementId") REFERENCES "InstitutionalReimbursement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeaveEconomicEntry" ADD CONSTRAINT "MLE_reimbursement_type_check" CHECK ("reimbursementId" IS NULL OR "type" = 'RECUPERACION');
-- Una asignación toma institución y referencia del reintegro y su comprobante es el de la cabecera.
ALTER TABLE "MedicalLeaveEconomicEntry" DROP CONSTRAINT "MLE_recovery_check";
ALTER TABLE "MedicalLeaveEconomicEntry" ADD CONSTRAINT "MLE_recovery_check" CHECK ("type" <> 'RECUPERACION' OR "reversesId" IS NOT NULL
  OR ("institutionName" IS NOT NULL AND "reference" IS NOT NULL AND ("documentId" IS NOT NULL OR "reimbursementId" IS NOT NULL)));

-- Integridad: la cabecera, sus documentos y su historia no se eliminan; el ingreso (empresa, entidad,
-- fecha, monto, referencia) no cambia una vez registrado (se anula y se registra otro).
CREATE FUNCTION institutional_reimbursement_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Los reintegros institucionales, sus documentos y su historia no se eliminan: anule el reintegro'; END IF;
  IF TG_TABLE_NAME = 'InstitutionalReimbursement' AND (NEW."legalEntityId", NEW."institutionType", upper(NEW."institutionName"), NEW."receiptDate", NEW."amount", upper(NEW."reference"))
     IS DISTINCT FROM (OLD."legalEntityId", OLD."institutionType", upper(OLD."institutionName"), OLD."receiptDate", OLD."amount", upper(OLD."reference")) THEN
    RAISE EXCEPTION 'El ingreso registrado no se modifica: anule el reintegro y registre uno nuevo';
  END IF;
  IF TG_TABLE_NAME = 'InstitutionalReimbursement' AND OLD."annulledAt" IS NOT NULL THEN RAISE EXCEPTION 'Un reintegro anulado no se modifica'; END IF;
  IF TG_TABLE_NAME <> 'InstitutionalReimbursement' THEN RAISE EXCEPTION 'Los documentos e historia de un reintegro no se modifican'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "IRB_guard" BEFORE UPDATE OR DELETE ON "InstitutionalReimbursement" FOR EACH ROW EXECUTE FUNCTION institutional_reimbursement_guard();
CREATE TRIGGER "IRD_guard" BEFORE UPDATE OR DELETE ON "InstitutionalReimbursementDocument" FOR EACH ROW EXECUTE FUNCTION institutional_reimbursement_guard();
CREATE TRIGGER "IRE_guard" BEFORE UPDATE OR DELETE ON "InstitutionalReimbursementEvent" FOR EACH ROW EXECUTE FUNCTION institutional_reimbursement_guard();

-- Conciliación exacta: lo asignado (neto de reversos) nunca supera el ingreso de la cabecera.
CREATE FUNCTION institutional_reimbursement_allocation_check() RETURNS trigger AS $$
DECLARE total NUMERIC; cap NUMERIC; annulled TIMESTAMP;
BEGIN
  IF NEW."reimbursementId" IS NULL THEN RETURN NEW; END IF;
  SELECT amount, "annulledAt" INTO cap, annulled FROM "InstitutionalReimbursement" WHERE id = NEW."reimbursementId" FOR UPDATE;
  IF annulled IS NOT NULL AND NEW.amount > 0 THEN RAISE EXCEPTION 'El reintegro está anulado: no admite asignaciones'; END IF;
  IF NEW.amount > 0 AND NOT EXISTS (SELECT 1 FROM "InstitutionalReimbursementDocument" WHERE "reimbursementId" = NEW."reimbursementId") THEN
    RAISE EXCEPTION 'El reintegro no tiene comprobante: no admite asignaciones';
  END IF;
  SELECT coalesce(sum(amount), 0) INTO total FROM "MedicalLeaveEconomicEntry" WHERE "reimbursementId" = NEW."reimbursementId";
  IF total + NEW.amount > cap + 0.005 THEN RAISE EXCEPTION 'Lo asignado (%) excede el monto del reintegro (%)', total + NEW.amount, cap; END IF;
  IF total + NEW.amount < -0.005 THEN RAISE EXCEPTION 'Lo asignado al reintegro no puede quedar negativo'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "MLE_reimbursement_allocation" BEFORE INSERT ON "MedicalLeaveEconomicEntry" FOR EACH ROW EXECUTE FUNCTION institutional_reimbursement_allocation_check();
