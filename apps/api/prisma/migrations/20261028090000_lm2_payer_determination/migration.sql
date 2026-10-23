-- LM-2: determinación automática de la entidad pagadora de licencias médicas.
-- Aditiva. Agrega la afiliación de la empresa a CCAF y al seguro de la Ley 16.744 (con vigencia),
-- y los campos de determinación y trazabilidad en MedicalLeave. No altera remuneraciones.

-- Afiliación del empleador (reutiliza los catálogos Ccaf y Mutuality existentes).
--   kind CCAF:      status AFILIADA (ccafId obligatorio) | SIN_AFILIACION (declaración expresa).
--   kind LEY_16744: status MUTUAL (mutualityId obligatorio) | ISL | ADMINISTRACION_DELEGADA.
-- La ausencia de registro significa «antecedente faltante», nunca «sin afiliación».
CREATE TABLE "LegalEntitySocialAffiliation" (
    "id" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "ccafId" TEXT,
    "mutualityId" TEXT,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LegalEntitySocialAffiliation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LESA_dates_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom"),
    CONSTRAINT "LESA_kind_status_check" CHECK (
      ("kind" = 'CCAF' AND (("status" = 'AFILIADA' AND "ccafId" IS NOT NULL) OR ("status" = 'SIN_AFILIACION' AND "ccafId" IS NULL)) AND "mutualityId" IS NULL)
      OR ("kind" = 'LEY_16744' AND (("status" = 'MUTUAL' AND "mutualityId" IS NOT NULL) OR ("status" IN ('ISL','ADMINISTRACION_DELEGADA') AND "mutualityId" IS NULL)) AND "ccafId" IS NULL))
);
ALTER TABLE "LegalEntitySocialAffiliation" ADD CONSTRAINT "LESA_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalEntitySocialAffiliation" ADD CONSTRAINT "LESA_ccafId_fkey" FOREIGN KEY ("ccafId") REFERENCES "Ccaf"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalEntitySocialAffiliation" ADD CONSTRAINT "LESA_mutualityId_fkey" FOREIGN KEY ("mutualityId") REFERENCES "Mutuality"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "LegalEntitySocialAffiliation" ADD CONSTRAINT "LESA_no_overlap"
  EXCLUDE USING gist ("legalEntityId" WITH =, "kind" WITH =, daterange("effectiveFrom", "effectiveTo", '[]') WITH &&);
CREATE FUNCTION legal_entity_social_affiliation_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Las afiliaciones del empleador no se eliminan: cierre su vigencia';
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER legal_entity_social_affiliation_guard BEFORE DELETE ON "LegalEntitySocialAffiliation" FOR EACH ROW EXECUTE FUNCTION legal_entity_social_affiliation_guard();

-- Determinación en la licencia: institución de salud, entidad tramitadora, entidad pagadora del
-- subsidio y responsable del pago de remuneraciones se mantienen separados.
ALTER TABLE "MedicalLeave" DROP CONSTRAINT "MedicalLeave_processing_check";
ALTER TABLE "MedicalLeave" DROP CONSTRAINT "MedicalLeave_payer_check";
ALTER TABLE "MedicalLeave"
  ADD COLUMN "remunerationResponsible" VARCHAR(20),
  ADD COLUMN "payerStatus" VARCHAR(22) NOT NULL DEFAULT 'REQUIERE_RESOLUCION',
  ADD COLUMN "payerRuleset" VARCHAR(30),
  ADD COLUMN "payerDetermination" JSONB,
  ADD COLUMN "payerResolvedBy" VARCHAR(150),
  ADD COLUMN "payerResolvedAt" TIMESTAMP(3),
  ADD COLUMN "payerResolutionReason" VARCHAR(500),
  ADD CONSTRAINT "MedicalLeave_processing_check" CHECK ("processingInstitutionType" IS NULL OR "processingInstitutionType" IN ('COMPIN','ISAPRE','MUTUAL','ISL','CCAF','EMPLEADOR','OTRA')),
  ADD CONSTRAINT "MedicalLeave_payer_check" CHECK ("payerType" IS NULL OR "payerType" IN ('CCAF','ISAPRE','FONASA','COMPIN','MUTUAL','ISL','EMPLEADOR','OTRA')),
  ADD CONSTRAINT "MedicalLeave_remuneration_check" CHECK ("remunerationResponsible" IS NULL OR "remunerationResponsible" IN ('SUBSIDIO','EMPLEADOR','OTRO')),
  ADD CONSTRAINT "MedicalLeave_payer_status_check" CHECK ("payerStatus" IN ('DETERMINADA','REQUIERE_RESOLUCION','RESUELTA')),
  ADD CONSTRAINT "MedicalLeave_payer_resolution_check" CHECK (("payerStatus" = 'RESUELTA') = ("payerResolvedAt" IS NOT NULL AND "payerResolutionReason" IS NOT NULL)),
  ADD CONSTRAINT "MedicalLeave_payer_complete_check" CHECK ("payerStatus" = 'REQUIERE_RESOLUCION' OR ("payerType" IS NOT NULL AND "processingInstitutionType" IS NOT NULL AND "remunerationResponsible" IS NOT NULL));
CREATE INDEX "MedicalLeave_payerType_idx" ON "MedicalLeave"("payerType");

-- Resolución de excepciones (usuario autorizado, auditada).
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_ml_payer_resolution','medical_leaves.payer_resolution','Resolver entidad pagadora de licencias','MEDICAL_LEAVES','Resolución justificada cuando faltan antecedentes o hay una excepción',CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRolePermission" ("roleId","permissionId")
SELECT r.id,p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE r.code='SYSTEM_ADMIN' AND p.code='medical_leaves.payer_resolution'
ON CONFLICT DO NOTHING;
