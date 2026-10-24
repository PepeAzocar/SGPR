-- LM-5A: derecho a reembolso por convenio de anticipo de subsidio y su concepto de Nómina.
-- El subsidio solo es recuperable por el empleador con derecho legal (continuidad remuneracional del
-- régimen) o pactado con la entidad pagadora (convenio de anticipo); en otro caso es referencial.

ALTER TABLE "MedicalLeaveEmployerPolicy" DROP CONSTRAINT "MLP_benefit_check";
ALTER TABLE "MedicalLeaveEmployerPolicy" ADD CONSTRAINT "MLP_benefit_check" CHECK ("benefit" IN ('CARENCIA','COMPLEMENTO_TOPE','ANTICIPO_SUBSIDIO'));
-- Alcance por entidad pagadora (tipo y/o nombre); nulo = cualquier entidad.
ALTER TABLE "MedicalLeaveEmployerPolicy" ADD COLUMN "payerType" VARCHAR(20), ADD COLUMN "payerName" VARCHAR(200);
ALTER TABLE "MedicalLeaveEmployerPolicy" DROP CONSTRAINT "MLP_no_overlap";
ALTER TABLE "MedicalLeaveEmployerPolicy" ADD CONSTRAINT "MLP_no_overlap"
  EXCLUDE USING gist ("legalEntityId" WITH =, (coalesce("laborRegimeId", '')) WITH =, (coalesce("employeeId", '')) WITH =, "benefit" WITH =,
    (coalesce("payerType", '')) WITH =, (coalesce(upper("payerName"), '')) WITH =, daterange("effectiveFrom", "effectiveTo", '[]') WITH &&);

INSERT INTO "PayrollDataItem" ("id", "code", "classId", "name", "description", "valueType", "scope", "storage", "nature", "minValue", "maxLength", "allowedValues", "multiInstance", "effectiveFrom", "updatedAt") VALUES
  ('pdi-lic-med-ant', 'LIC.MEDICA_ANTICIPO', 'pdc-lic', 'Subsidio anticipado por el empleador', 'Verdadero si un convenio con la entidad pagadora obliga al empleador a anticipar el subsidio (recuperable)', 'BOOLEAN', 'CONTRACT', 'COMMON', 'AUSENCIA', NULL, NULL, '{}', true, '1900-01-01', now())
ON CONFLICT (code) DO NOTHING;

-- Configurable (no es de sistema): tratamiento previsional y tributario por defecto no imponible ni tributable (validar).
INSERT INTO "PayrollConcept" (id, code, name, type, category, "isSystem", description, periodicity, "benefitOrigin", "pensionTaxable", "healthTaxable", "afcTaxable", "incomeTaxable", "calculationMode", "updatedAt") VALUES
  ('pc-lm-anticipo', 'LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO', 'Subsidio por incapacidad laboral anticipado', 'EARNING', 'NON_TAXABLE', false, 'Subsidio que el empleador anticipa por convenio con la entidad pagadora y luego recupera de ella; no es aporte empresarial. Tratamiento configurable (validar)', 'EVENTUAL', 'CONTRACTUAL', false, false, false, false, 'FORMULA', now())
ON CONFLICT (code) DO NOTHING;
