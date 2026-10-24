-- POS-01: catálogos estructurales de posiciones. Se reutilizan Cargo y CostCenter (ampliados) y se
-- agrega un catálogo genérico tipado (código, descripción, estado y vigencia) para las clasificaciones,
-- bandas salariales y perfiles sectoriales versionados (atributos configurables sin alterar el núcleo).

CREATE TABLE "PositionCatalogItem" (
    "id" TEXT NOT NULL,
    "catalogType" VARCHAR(40) NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(500),
    "legalEntityId" TEXT,
    "attributes" JSONB,
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PositionCatalogItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PositionCatalogItem_type_check" CHECK ("catalogType" IN ('OCCUPATIONAL_FAMILY','POSITION_TYPE','HIERARCHY_LEVEL','RESPONSIBILITY_LEVEL','CARGO_CLASSIFICATION','PROFESSIONAL_CATEGORY','GRADE','COMPETENCY_PROFILE','PROFESSIONAL_REQUIREMENT','WORKPLACE','WORKDAY_MODALITY','ADMIN_STATUS','BUDGET_STATUS')),
    CONSTRAINT "PositionCatalogItem_validity_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE UNIQUE INDEX "PositionCatalogItem_catalogType_code_key" ON "PositionCatalogItem"("catalogType", "code");
CREATE INDEX "PositionCatalogItem_catalogType_status_idx" ON "PositionCatalogItem"("catalogType", "status");
ALTER TABLE "PositionCatalogItem" ADD CONSTRAINT "PositionCatalogItem_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Cargo ampliado (un cargo se asocia a múltiples posiciones).
ALTER TABLE "Cargo"
  ADD COLUMN "occupationalFamilyId" TEXT, ADD COLUMN "classificationId" TEXT, ADD COLUMN "responsibilityLevelId" TEXT, ADD COLUMN "professionalCategoryId" TEXT,
  ADD COLUMN "competencyProfileId" TEXT, ADD COLUMN "educationRequirements" VARCHAR(500), ADD COLUMN "competencies" VARCHAR(1000);
ALTER TABLE "Cargo" ADD CONSTRAINT "Cargo_occupationalFamilyId_fkey" FOREIGN KEY ("occupationalFamilyId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Cargo" ADD CONSTRAINT "Cargo_classificationId_fkey" FOREIGN KEY ("classificationId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Cargo" ADD CONSTRAINT "Cargo_responsibilityLevelId_fkey" FOREIGN KEY ("responsibilityLevelId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Cargo" ADD CONSTRAINT "Cargo_professionalCategoryId_fkey" FOREIGN KEY ("professionalCategoryId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Cargo" ADD CONSTRAINT "Cargo_competencyProfileId_fkey" FOREIGN KEY ("competencyProfileId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Centro de costo ampliado: código contable y unidad responsable.
ALTER TABLE "CostCenter" ADD COLUMN "accountingCode" VARCHAR(50), ADD COLUMN "responsibleUnitId" TEXT;
ALTER TABLE "CostCenter" ADD CONSTRAINT "CostCenter_responsibleUnitId_fkey" FOREIGN KEY ("responsibleUnitId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Bandas salariales: referencias (no reemplazan la remuneración pactada en el contrato).
CREATE TABLE "SalaryBand" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "legalEntityId" TEXT,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'CLP',
    "minValue" DECIMAL(14,2) NOT NULL,
    "referenceValue" DECIMAL(14,2) NOT NULL,
    "maxValue" DECIMAL(14,2) NOT NULL,
    "periodicity" VARCHAR(10) NOT NULL DEFAULT 'MENSUAL',
    "referenceWeeklyHours" DECIMAL(5,2),
    "occupationalFamilyId" TEXT,
    "gradeId" TEXT,
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SalaryBand_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SalaryBand_range_check" CHECK ("minValue" >= 0 AND "minValue" <= "referenceValue" AND "referenceValue" <= "maxValue"),
    CONSTRAINT "SalaryBand_periodicity_check" CHECK ("periodicity" IN ('MENSUAL','ANUAL','HORA')),
    CONSTRAINT "SalaryBand_hours_check" CHECK ("referenceWeeklyHours" IS NULL OR ("referenceWeeklyHours" > 0 AND "referenceWeeklyHours" <= 45)),
    CONSTRAINT "SalaryBand_validity_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE UNIQUE INDEX "SalaryBand_code_key" ON "SalaryBand"("code");
ALTER TABLE "SalaryBand" ADD CONSTRAINT "SalaryBand_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SalaryBand" ADD CONSTRAINT "SalaryBand_occupationalFamilyId_fkey" FOREIGN KEY ("occupationalFamilyId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SalaryBand" ADD CONSTRAINT "SalaryBand_gradeId_fkey" FOREIGN KEY ("gradeId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Perfiles sectoriales versionados: esquema de atributos del perfil autorizado de la posición.
CREATE TABLE "SectorProfile" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "version" INTEGER NOT NULL,
    "description" VARCHAR(500),
    "schema" JSONB NOT NULL,
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" DATE NOT NULL,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SectorProfile_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SectorProfile_code_version_key" ON "SectorProfile"("code", "version");
-- Un esquema publicado no se modifica (se crea una versión nueva).
CREATE FUNCTION sector_profile_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.schema IS DISTINCT FROM OLD.schema OR NEW.code <> OLD.code OR NEW.version <> OLD.version THEN
    RAISE EXCEPTION 'ORG_GUARD: Un perfil sectorial publicado no se modifica ni elimina: cree una nueva versión';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "SectorProfile_guard" BEFORE UPDATE OR DELETE ON "SectorProfile" FOR EACH ROW EXECUTE FUNCTION sector_profile_guard();

INSERT INTO "SectorProfile" (id, code, name, version, description, schema, "effectiveFrom") VALUES
('sp_general_v1', 'GENERAL', 'General (privado, comercio, industria y servicios)', 1, 'Sin atributos sectoriales adicionales', '{"fields":[]}', '2026-01-01'),
('sp_educacion_v1', 'EDUCACION', 'Educación', 1, 'Perfil autorizado de posiciones docentes y de establecimientos educacionales', '{"fields":[
  {"key":"nivelEnsenanza","label":"Nivel de enseñanza","type":"select","options":["PARVULARIA","BASICA","MEDIA","ADULTOS","ESPECIAL","SUPERIOR"],"required":true},
  {"key":"funcionDocente","label":"Función docente","type":"select","options":["DOCENTE_AULA","DIRECTIVA","TECNICO_PEDAGOGICA","ASISTENTE_EDUCACION"],"required":true},
  {"key":"especialidad","label":"Especialidad","type":"text"},
  {"key":"establecimiento","label":"Establecimiento","type":"catalog","catalogType":"WORKPLACE"},
  {"key":"horasAutorizadas","label":"Horas autorizadas","type":"number","min":0,"max":44},
  {"key":"horasLectivas","label":"Horas lectivas","type":"number","min":0},
  {"key":"horasNoLectivas","label":"Horas no lectivas","type":"number","min":0},
  {"key":"requisitosProfesionales","label":"Requisitos profesionales","type":"text"}],
  "rules":[{"type":"sum","fields":["horasLectivas","horasNoLectivas"],"equals":"horasAutorizadas","message":"Horas lectivas + no lectivas deben igualar las horas autorizadas"}]}', '2026-01-01'),
('sp_aps_v1', 'APS', 'Atención Primaria de Salud', 1, 'Perfil autorizado de posiciones de APS', '{"fields":[
  {"key":"categoriaFuncionaria","label":"Categoría funcionaria","type":"select","options":["A","B","C","D","E","F"],"required":true},
  {"key":"profesionEspecialidad","label":"Profesión o especialidad","type":"text"},
  {"key":"establecimiento","label":"Establecimiento","type":"catalog","catalogType":"WORKPLACE"},
  {"key":"jornadaAutorizada","label":"Jornada autorizada (horas)","type":"number","min":0,"max":44},
  {"key":"funcionAsistencial","label":"Función asistencial","type":"text"},
  {"key":"requisitosProfesionales","label":"Requisitos profesionales","type":"text"}],"rules":[]}', '2026-01-01'),
('sp_sector_publico_v1', 'SECTOR_PUBLICO', 'Sector público', 1, 'Perfil autorizado de posiciones del sector público', '{"fields":[
  {"key":"plantaContrata","label":"Planta o contrata","type":"select","options":["PLANTA","CONTRATA","NO_APLICA"]},
  {"key":"escalafon","label":"Escalafón","type":"text"},
  {"key":"grado","label":"Grado","type":"text"},
  {"key":"calidadesJuridicasPermitidas","label":"Calidades jurídicas permitidas","type":"multiselect","options":["PLANTA","CONTRATA","HONORARIOS","CODIGO_DEL_TRABAJO"]},
  {"key":"clasificacionPresupuestaria","label":"Clasificación presupuestaria","type":"text"}],"rules":[]}', '2026-01-01');

-- Valores genéricos de clasificación (no son valores legales; cada cliente los ajusta).
INSERT INTO "PositionCatalogItem" (id, "catalogType", code, name, description, "effectiveFrom", "updatedAt") VALUES
('pci_pt_est','POSITION_TYPE','ESTRUCTURAL','Estructural','Posición permanente de la dotación','2026-01-01',now()),
('pci_pt_tmp','POSITION_TYPE','TEMPORAL','Temporal','Posición con término definido','2026-01-01',now()),
('pci_pt_pry','POSITION_TYPE','PROYECTO','Proyecto','Posición asociada a un proyecto o programa','2026-01-01',now()),
('pci_wm_com','WORKDAY_MODALITY','COMPLETA','Jornada completa',NULL,'2026-01-01',now()),
('pci_wm_par','WORKDAY_MODALITY','PARCIAL','Jornada parcial',NULL,'2026-01-01',now()),
('pci_wm_tur','WORKDAY_MODALITY','TURNOS','Sistema de turnos',NULL,'2026-01-01',now()),
('pci_wm_a22','WORKDAY_MODALITY','EXCLUIDA_ART22','Excluida de limitación de jornada (art. 22 inc. 2)',NULL,'2026-01-01',now()),
('pci_as_act','ADMIN_STATUS','VIGENTE','Vigente',NULL,'2026-01-01',now()),
('pci_as_con','ADMIN_STATUS','CONGELADA','Congelada',NULL,'2026-01-01',now()),
('pci_as_sup','ADMIN_STATUS','SUPRIMIDA','Suprimida',NULL,'2026-01-01',now()),
('pci_bs_fin','BUDGET_STATUS','FINANCIADA','Financiada',NULL,'2026-01-01',now()),
('pci_bs_tra','BUDGET_STATUS','EN_TRAMITE','Financiamiento en trámite',NULL,'2026-01-01',now()),
('pci_bs_sin','BUDGET_STATUS','SIN_FINANCIAMIENTO','Sin financiamiento',NULL,'2026-01-01',now());
