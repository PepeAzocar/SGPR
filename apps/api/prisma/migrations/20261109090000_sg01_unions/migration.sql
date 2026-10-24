-- SG-01: Sindicatos, Gremios y Afiliaciones. Organizaciones con cuotas versionadas por vigencia,
-- matriz de elegibilidad por régimen, eventos de afiliación/desafiliación históricos, requisitos de
-- antigüedad para beneficios, remesas a las organizaciones y la clase de datos SIN para Nómina.

CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TYPE "PayrollDataOrigin" ADD VALUE IF NOT EXISTS 'UNION_AFFILIATION';

CREATE TABLE "UnionOrganization" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    -- SINDICATO | ASOCIACION_FUNCIONARIOS | ASOCIACION_GREMIAL
    "organizationType" VARCHAR(25) NOT NULL,
    "rut" VARCHAR(12),
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    -- Concepto de descuento propio de la organización (identifica a la beneficiaria en el recibo).
    "conceptId" TEXT NOT NULL,
    "bankId" TEXT,
    "bankAccountNumber" VARCHAR(30),
    "bankAccountHolderRut" VARCHAR(12),
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UnionOrganization_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UnionOrganization_type_check" CHECK ("organizationType" IN ('SINDICATO','ASOCIACION_FUNCIONARIOS','ASOCIACION_GREMIAL')),
    CONSTRAINT "UnionOrganization_validity_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE UNIQUE INDEX "UnionOrganization_code_key" ON "UnionOrganization"("code");
CREATE UNIQUE INDEX "UnionOrganization_conceptId_key" ON "UnionOrganization"("conceptId");
ALTER TABLE "UnionOrganization" ADD CONSTRAINT "UnionOrganization_conceptId_fkey" FOREIGN KEY ("conceptId") REFERENCES "PayrollConcept"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnionOrganization" ADD CONSTRAINT "UnionOrganization_bankId_fkey" FOREIGN KEY ("bankId") REFERENCES "Bank"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "UnionOrganizationEntity" (
    "organizationId" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    CONSTRAINT "UnionOrganizationEntity_pkey" PRIMARY KEY ("organizationId", "legalEntityId")
);
ALTER TABLE "UnionOrganizationEntity" ADD CONSTRAINT "UnionOrganizationEntity_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "UnionOrganization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UnionOrganizationEntity" ADD CONSTRAINT "UnionOrganizationEntity_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "UnionOrganizationRegime" (
    "organizationId" TEXT NOT NULL,
    "laborRegimeId" TEXT NOT NULL,
    CONSTRAINT "UnionOrganizationRegime_pkey" PRIMARY KEY ("organizationId", "laborRegimeId")
);
ALTER TABLE "UnionOrganizationRegime" ADD CONSTRAINT "UnionOrganizationRegime_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "UnionOrganization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UnionOrganizationRegime" ADD CONSTRAINT "UnionOrganizationRegime_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Cuotas aprobadas (ordinarias y extraordinarias) con vigencia; no se modifican: se cierra la vigencia y se crea otra.
CREATE TABLE "UnionFee" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    -- ORDINARIA | EXTRAORDINARIA
    "feeKind" VARCHAR(15) NOT NULL DEFAULT 'ORDINARIA',
    -- PESOS | PORCENTAJE | UF
    "feeType" VARCHAR(12) NOT NULL,
    "value" DECIMAL(14,4) NOT NULL,
    -- Base del porcentaje: IMPONIBLE (inicial) | IMPONIBLE_TOPADO | SUELDO_BASE | TOTAL_HABERES
    "percentageBase" VARCHAR(20),
    "periodicity" VARCHAR(10) NOT NULL DEFAULT 'MENSUAL',
    -- Mes con afiliación parcial: PROPORCIONAL (días comerciales) | COMPLETA | SIN_COBRO
    "partialMonthRule" VARCHAR(12) NOT NULL DEFAULT 'PROPORCIONAL',
    -- Fecha de la UF: FIN_PERIODO | INICIO_PERIODO
    "ufValuationDate" VARCHAR(15) NOT NULL DEFAULT 'FIN_PERIODO',
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "approvalReference" VARCHAR(300) NOT NULL,
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UnionFee_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UnionFee_kind_check" CHECK ("feeKind" IN ('ORDINARIA','EXTRAORDINARIA')),
    CONSTRAINT "UnionFee_type_check" CHECK ("feeType" IN ('PESOS','PORCENTAJE','UF') AND "value" > 0 AND ("feeType" <> 'PORCENTAJE' OR ("value" <= 100 AND "percentageBase" IN ('IMPONIBLE','IMPONIBLE_TOPADO','SUELDO_BASE','TOTAL_HABERES')))),
    CONSTRAINT "UnionFee_rules_check" CHECK ("periodicity" IN ('MENSUAL') AND "partialMonthRule" IN ('PROPORCIONAL','COMPLETA','SIN_COBRO') AND "ufValuationDate" IN ('FIN_PERIODO','INICIO_PERIODO')),
    CONSTRAINT "UnionFee_validity_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom"),
    -- Una cuota ordinaria vigente a la vez por organización.
    CONSTRAINT "UnionFee_no_overlap" EXCLUDE USING gist ("organizationId" WITH =, "feeKind" WITH =, daterange("effectiveFrom", coalesce("effectiveTo", '9999-12-31'::date), '[]') WITH &&) WHERE ("feeKind" = 'ORDINARIA')
);
ALTER TABLE "UnionFee" ADD CONSTRAINT "UnionFee_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "UnionOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "UnionFee_organizationId_effectiveFrom_idx" ON "UnionFee"("organizationId", "effectiveFrom");

CREATE FUNCTION union_fee_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ORG_GUARD: Una cuota aprobada no se elimina: cierre su vigencia'; END IF;
  IF (NEW."organizationId", NEW."feeKind", NEW."feeType", NEW.value, NEW."percentageBase", NEW."periodicity", NEW."partialMonthRule", NEW."ufValuationDate", NEW."effectiveFrom", NEW."approvalReference")
     IS DISTINCT FROM (OLD."organizationId", OLD."feeKind", OLD."feeType", OLD.value, OLD."percentageBase", OLD."periodicity", OLD."partialMonthRule", OLD."ufValuationDate", OLD."effectiveFrom", OLD."approvalReference")
     OR (OLD."effectiveTo" IS NOT NULL AND NEW."effectiveTo" IS DISTINCT FROM OLD."effectiveTo") THEN
    RAISE EXCEPTION 'ORG_GUARD: Una cuota aprobada no se modifica: solo se cierra su vigencia y se registra una nueva';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "UnionFee_guard" BEFORE UPDATE OR DELETE ON "UnionFee" FOR EACH ROW EXECUTE FUNCTION union_fee_guard();

-- Matriz de elegibilidad: régimen × tipo de organización × naturaleza del empleador × tipo de contrato.
CREATE TABLE "UnionEligibilityRule" (
    "id" TEXT NOT NULL,
    "laborRegimeId" TEXT NOT NULL,
    "organizationType" VARCHAR(25) NOT NULL,
    "employerNature" VARCHAR(30),
    "contractTypeId" TEXT,
    "allowed" BOOLEAN NOT NULL DEFAULT true,
    -- Política (no prohibición legal universal): una sola afiliación activa por relación laboral.
    "singleActivePolicy" BOOLEAN NOT NULL DEFAULT false,
    "legalBasis" VARCHAR(500) NOT NULL,
    "validated" BOOLEAN NOT NULL DEFAULT false,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UnionEligibilityRule_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UnionEligibilityRule_type_check" CHECK ("organizationType" IN ('SINDICATO','ASOCIACION_FUNCIONARIOS','ASOCIACION_GREMIAL'))
);
ALTER TABLE "UnionEligibilityRule" ADD CONSTRAINT "UnionEligibilityRule_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnionEligibilityRule" ADD CONSTRAINT "UnionEligibilityRule_contractTypeId_fkey" FOREIGN KEY ("contractTypeId") REFERENCES "ContractType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Eventos de afiliación (período) y desafiliación (cierra el período vigente); vigencia abierta = 9999-12-31.
CREATE TABLE "UnionAffiliation" (
    "id" TEXT NOT NULL,
    "eventType" VARCHAR(15) NOT NULL,
    "employeeId" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "laborRegimeId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "organizationType" VARCHAR(25) NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE NOT NULL DEFAULT '9999-12-31',
    -- VIGENTE | FINALIZADA | ANULADA
    "status" VARCHAR(12) NOT NULL DEFAULT 'VIGENTE',
    -- Desafiliación: afiliación que cierra. Corrección: evento que reemplaza.
    "affiliationId" TEXT,
    "correctsId" TEXT,
    "reason" VARCHAR(300) NOT NULL,
    "documentName" VARCHAR(255),
    "documentKey" VARCHAR(300),
    "documentSha256" CHAR(64),
    "notes" VARCHAR(500),
    "annulReason" VARCHAR(300),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UnionAffiliation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UnionAffiliation_event_check" CHECK ("eventType" IN ('AFILIACION','DESAFILIACION') AND "status" IN ('VIGENTE','FINALIZADA','ANULADA')),
    CONSTRAINT "UnionAffiliation_validity_check" CHECK ("effectiveTo" >= "effectiveFrom"),
    CONSTRAINT "UnionAffiliation_link_check" CHECK ("eventType" = 'AFILIACION' OR "affiliationId" IS NOT NULL),
    -- La misma organización no se repite en períodos superpuestos de un mismo contrato.
    CONSTRAINT "UnionAffiliation_no_duplicate" EXCLUDE USING gist ("contractId" WITH =, "organizationId" WITH =, daterange("effectiveFrom", "effectiveTo", '[]') WITH &&) WHERE ("eventType" = 'AFILIACION' AND "status" <> 'ANULADA'),
    -- Regla legal: no se pertenece a más de un sindicato a la vez en función de un mismo empleo.
    CONSTRAINT "UnionAffiliation_single_union" EXCLUDE USING gist ("contractId" WITH =, daterange("effectiveFrom", "effectiveTo", '[]') WITH &&) WHERE ("eventType" = 'AFILIACION' AND "status" <> 'ANULADA' AND "organizationType" = 'SINDICATO')
);
CREATE INDEX "UnionAffiliation_employeeId_idx" ON "UnionAffiliation"("employeeId");
CREATE INDEX "UnionAffiliation_organizationId_idx" ON "UnionAffiliation"("organizationId");
ALTER TABLE "UnionAffiliation" ADD CONSTRAINT "UnionAffiliation_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnionAffiliation" ADD CONSTRAINT "UnionAffiliation_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnionAffiliation" ADD CONSTRAINT "UnionAffiliation_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnionAffiliation" ADD CONSTRAINT "UnionAffiliation_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnionAffiliation" ADD CONSTRAINT "UnionAffiliation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "UnionOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnionAffiliation" ADD CONSTRAINT "UnionAffiliation_affiliationId_fkey" FOREIGN KEY ("affiliationId") REFERENCES "UnionAffiliation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnionAffiliation" ADD CONSTRAINT "UnionAffiliation_correctsId_fkey" FOREIGN KEY ("correctsId") REFERENCES "UnionAffiliation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Auditoría de eventos y de organizaciones (append-only).
CREATE TABLE "UnionAudit" (
    "id" TEXT NOT NULL,
    "entity" VARCHAR(20) NOT NULL,
    "entityId" TEXT NOT NULL,
    "action" VARCHAR(30) NOT NULL,
    "detail" JSONB,
    "performedBy" VARCHAR(150),
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UnionAudit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "UnionAudit_entity_idx" ON "UnionAudit"("entity", "entityId", "performedAt");

CREATE FUNCTION union_guard() RETURNS trigger AS $$
BEGIN
  IF TG_TABLE_NAME = 'UnionAudit' THEN RAISE EXCEPTION 'ORG_GUARD: La auditoría sindical no se modifica ni elimina'; END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ORG_GUARD: Los eventos de afiliación no se eliminan: anúlelos o corrija con un nuevo evento'; END IF;
  -- Un evento solo cambia su estado y el cierre de su vigencia (desafiliación, anulación o corrección).
  IF (NEW."eventType", NEW."employeeId", NEW."contractId", NEW."organizationId", NEW."effectiveFrom", NEW.reason) IS DISTINCT FROM (OLD."eventType", OLD."employeeId", OLD."contractId", OLD."organizationId", OLD."effectiveFrom", OLD.reason) THEN
    RAISE EXCEPTION 'ORG_GUARD: Un evento de afiliación no se modifica: registre un evento de corrección';
  END IF;
  IF OLD.status = 'ANULADA' THEN RAISE EXCEPTION 'ORG_GUARD: Un evento anulado no se modifica'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "UnionAffiliation_guard" BEFORE UPDATE OR DELETE ON "UnionAffiliation" FOR EACH ROW EXECUTE FUNCTION union_guard();
CREATE TRIGGER "UnionAudit_guard" BEFORE UPDATE OR DELETE ON "UnionAudit" FOR EACH ROW EXECUTE FUNCTION union_guard();

-- Organizaciones con afiliaciones o descuentos no se eliminan físicamente.
CREATE FUNCTION union_org_delete_guard() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "UnionAffiliation" WHERE "organizationId" = OLD.id) OR EXISTS (SELECT 1 FROM "PayrollResultDetail" WHERE "conceptId" = OLD."conceptId") THEN
    RAISE EXCEPTION 'ORG_GUARD: La organización tiene afiliaciones o descuentos históricos: desactívela';
  END IF;
  RETURN OLD;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "UnionOrganization_delete_guard" BEFORE DELETE ON "UnionOrganization" FOR EACH ROW EXECUTE FUNCTION union_org_delete_guard();

-- Requisitos de antigüedad para beneficios (meses; continua o acumulada).
CREATE TABLE "UnionBenefitRequirement" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "organizationId" TEXT,
    "organizationType" VARCHAR(25),
    "requiredMonths" INTEGER NOT NULL,
    -- CONTINUA (se reinicia tras una interrupción) | ACUMULADA (suma los períodos)
    "seniorityMode" VARCHAR(10) NOT NULL,
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "notes" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UnionBenefitRequirement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UnionBenefitRequirement_check" CHECK ("requiredMonths" > 0 AND "seniorityMode" IN ('CONTINUA','ACUMULADA'))
);
CREATE UNIQUE INDEX "UnionBenefitRequirement_code_key" ON "UnionBenefitRequirement"("code");
ALTER TABLE "UnionBenefitRequirement" ADD CONSTRAINT "UnionBenefitRequirement_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "UnionOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Remesas (montos destinados) a las organizaciones, para conciliar con los descuentos de Nómina.
CREATE TABLE "UnionRemittance" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "periodYear" INTEGER NOT NULL,
    "periodMonth" INTEGER NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "transferDate" DATE NOT NULL,
    "reference" VARCHAR(120) NOT NULL,
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UnionRemittance_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UnionRemittance_check" CHECK ("amount" > 0 AND "periodMonth" BETWEEN 1 AND 12)
);
ALTER TABLE "UnionRemittance" ADD CONSTRAINT "UnionRemittance_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "UnionOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnionRemittance" ADD CONSTRAINT "UnionRemittance_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Clase de datos SIN (una instancia por afiliación y clase de cuota; ámbito contrato).
INSERT INTO "PayrollDataClass" ("id", "code", "name", "nature", "sortOrder", "source", "updatedAt") VALUES
  ('pdc-sin', 'SIN', 'Sindicatos y gremios', 'Afiliaciones vigentes a organizaciones sindicales y gremiales con su cuota aprobada vigente', 130, 'Gestión de Personas → Sindicatos & Gremios', now())
ON CONFLICT (code) DO NOTHING;
INSERT INTO "PayrollDataItem" ("id", "code", "classId", "name", "description", "valueType", "scope", "storage", "nature", "minValue", "maxLength", "allowedValues", "multiInstance", "effectiveFrom", "updatedAt") VALUES
  ('pdi-sin-afi', 'SIN.AFILIACION', 'pdc-sin', 'Organización de afiliación', 'Código de la organización; vigencia = afiliación (instancia = afiliación y clase de cuota)', 'TEXT', 'CONTRACT', 'COMMON', 'DESCUENTO', NULL, 30, '{}', true, '1900-01-01', now()),
  ('pdi-sin-tipo', 'SIN.TIPO_ORGANIZACION', 'pdc-sin', 'Tipo de organización', 'SINDICATO, ASOCIACION_FUNCIONARIOS o ASOCIACION_GREMIAL', 'TEXT', 'CONTRACT', 'COMMON', 'DESCUENTO', NULL, 25, '{SINDICATO,ASOCIACION_FUNCIONARIOS,ASOCIACION_GREMIAL}', true, '1900-01-01', now()),
  ('pdi-sin-concepto', 'SIN.CONCEPTO', 'pdc-sin', 'Concepto de descuento', 'Código del concepto de Nómina de la organización', 'TEXT', 'CONTRACT', 'COMMON', 'DESCUENTO', NULL, 50, '{}', true, '1900-01-01', now()),
  ('pdi-sin-clase', 'SIN.CUOTA_CLASE', 'pdc-sin', 'Clase de cuota', 'ORDINARIA o EXTRAORDINARIA', 'TEXT', 'CONTRACT', 'COMMON', 'DESCUENTO', NULL, 15, '{ORDINARIA,EXTRAORDINARIA}', true, '1900-01-01', now()),
  ('pdi-sin-moneda', 'SIN.CUOTA_TIPO', 'pdc-sin', 'Tipo de cuota (moneda)', 'PESOS, PORCENTAJE o UF', 'TEXT', 'CONTRACT', 'COMMON', 'DESCUENTO', NULL, 12, '{PESOS,PORCENTAJE,UF}', true, '1900-01-01', now()),
  ('pdi-sin-valor', 'SIN.CUOTA_VALOR', 'pdc-sin', 'Valor de la cuota vigente', 'Importe, porcentaje o UF de la cuota aprobada vigente', 'DECIMAL', 'CONTRACT', 'COMMON', 'DESCUENTO', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-sin-base', 'SIN.CUOTA_BASE', 'pdc-sin', 'Base de cálculo', 'Base del porcentaje y reglas de la cuota (mes parcial, fecha de la UF)', 'TEXT', 'CONTRACT', 'COMMON', 'DESCUENTO', NULL, 60, '{}', true, '1900-01-01', now())
ON CONFLICT (code) DO NOTHING;

-- Matriz inicial de elegibilidad (pendiente de validación jurídica del cliente; no restringe por rubro).
INSERT INTO "UnionEligibilityRule" (id, "laborRegimeId", "organizationType", "employerNature", "allowed", "legalBasis", "validated", "effectiveFrom", "updatedAt")
SELECT v.id, r.id, v.t, v.n, true, v.b, false, '1900-01-01', now() FROM (VALUES
  ('uer_aps_af', 'LEY_19378', 'ASOCIACION_FUNCIONARIOS', NULL, 'Ley 19.378 y Ley 19.296: funcionarios de APS municipal se organizan en asociaciones de funcionarios'),
  ('uer_doc_af_mun', 'LEY_19070', 'ASOCIACION_FUNCIONARIOS', 'MUNICIPALIDAD', 'Ley 19.070 (sector municipal) y Ley 19.296: asociaciones de funcionarios'),
  ('uer_doc_af_corp', 'LEY_19070', 'ASOCIACION_FUNCIONARIOS', 'CORPORACION_MUNICIPAL', 'Ley 19.070 (sector municipal) y Ley 19.296: asociaciones de funcionarios'),
  ('uer_doc_af_slep', 'LEY_19070', 'ASOCIACION_FUNCIONARIOS', 'SLEP', 'Ley 19.070 y Ley 21.040 (Servicios Locales): asociaciones de funcionarios'),
  ('uer_doc_sin_ps', 'LEY_19070', 'SINDICATO', 'PARTICULAR_SUBVENCIONADO', 'Ley 19.070 (sector particular subvencionado): relación regida supletoriamente por el Código del Trabajo; sindicatos (Libro III)'),
  ('uer_ct_sin', 'CODIGO_TRABAJO', 'SINDICATO', NULL, 'Código del Trabajo, Libro III: sindicatos; art. 214: no se pertenece a más de un sindicato simultáneamente en función de un mismo empleo'),
  ('uer_ct_ag', 'CODIGO_TRABAJO', 'ASOCIACION_GREMIAL', NULL, 'DL 2.757 (asociaciones gremiales): cuando corresponda legalmente según la actividad y el vínculo')
) AS v(id, code, t, n, b) JOIN "LaborRegime" r ON r.code = v.code
ON CONFLICT DO NOTHING;
