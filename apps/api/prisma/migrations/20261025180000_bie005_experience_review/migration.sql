-- BIE-005: integridad cronológica y acreditación de la experiencia. Aditiva y no destructiva.
--  * Estado RECHAZADO (decisión administrativa negativa).
--  * Documento y motivo de la aprobación en el antecedente.
--  * Bitácora append-only de revisión: registro, corrección, certificación, aprobación,
--    rechazo y anulación, con usuario, fecha, documento, decisión, motivo y estado previo.

ALTER TABLE "EmployeeExperienceRecord" DROP CONSTRAINT "EmployeeExperienceRecord_status_check";
ALTER TABLE "EmployeeExperienceRecord" ADD CONSTRAINT "EmployeeExperienceRecord_status_check" CHECK ("status" IN ('REGISTERED', 'CERTIFIED', 'APPROVED', 'REJECTED'));
ALTER TABLE "EmployeeExperienceRecord" ADD COLUMN "approvalDocumentId" TEXT;
ALTER TABLE "EmployeeExperienceRecord" ADD COLUMN "approvalReason" VARCHAR(500);
ALTER TABLE "EmployeeExperienceRecord" ADD CONSTRAINT "EmployeeExperienceRecord_approvalDocumentId_fkey" FOREIGN KEY ("approvalDocumentId") REFERENCES "EmployeeExperienceDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "EmployeeExperienceReview" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "decision" VARCHAR(20),
    "reason" VARCHAR(500),
    "documentId" TEXT,
    "previousState" JSONB,
    "newState" JSONB,
    "performedBy" VARCHAR(150),
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmployeeExperienceReview_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EmployeeExperienceReview_action_check" CHECK ("action" IN ('REGISTER', 'CORRECT', 'DOCUMENT', 'CERTIFY', 'APPROVE', 'REJECT', 'ANNUL')),
    CONSTRAINT "EmployeeExperienceReview_decision_check" CHECK ("decision" IS NULL OR "decision" IN ('APROBADO', 'RECHAZADO'))
);
CREATE INDEX "EmployeeExperienceReview_recordId_performedAt_idx" ON "EmployeeExperienceReview"("recordId", "performedAt");
ALTER TABLE "EmployeeExperienceReview" ADD CONSTRAINT "EmployeeExperienceReview_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "EmployeeExperienceRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmployeeExperienceReview" ADD CONSTRAINT "EmployeeExperienceReview_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "EmployeeExperienceDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Bitácora inmutable.
CREATE FUNCTION experience_review_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'EXPERIENCE_REVIEW_GUARD: la bitácora de revisión de experiencia es append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER experience_review_guard BEFORE UPDATE OR DELETE ON "EmployeeExperienceReview" FOR EACH ROW EXECUTE FUNCTION experience_review_guard();

-- Los documentos de respaldo no se eliminan (evidencia de la acreditación).
CREATE FUNCTION experience_document_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'EXPERIENCE_DOCUMENT_GUARD: los documentos de respaldo de experiencia no se eliminan';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER experience_document_guard BEFORE DELETE ON "EmployeeExperienceDocument" FOR EACH ROW EXECUTE FUNCTION experience_document_guard();
