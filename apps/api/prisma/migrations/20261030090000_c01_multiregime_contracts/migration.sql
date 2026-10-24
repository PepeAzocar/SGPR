-- GPR-C01: contratos multirrégimen (Código del Trabajo, Estatuto Docente Ley 19.070, Atención
-- Primaria de Salud Ley 19.378 y honorarios) sobre el núcleo contractual común (Contract).
-- Aditiva: no modifica contratos ni liquidaciones existentes.

-- Catálogo del Estatuto Docente: tipos de nombramiento/contrato y funciones profesionales.
-- Sector municipal/SLEP: titular o contrata; particular subvencionado (Título IV): contrato indefinido o a plazo fijo.
INSERT INTO "ContractType" (id, code, name, "laborRegimeId", "requiresEndDate", "allowsExtension", "allowsIndefiniteConversion", "payrollRelevant", "isActive", "updatedAt")
SELECT 'ct-19070-' || lower(v.code), v.code, v.name, lr.id, v.req, v.ext, false, true, true, now()
FROM "LaborRegime" lr, (VALUES ('TITULAR', 'Titular', false, false), ('CONTRATA', 'Contrata', true, true), ('INDEFINIDO', 'Contrato indefinido (particular subvencionado)', false, false), ('PLAZO_FIJO', 'Contrato a plazo fijo (particular subvencionado)', true, true)) AS v(code, name, req, ext)
WHERE lr.code = 'LEY_19070'
ON CONFLICT ("laborRegimeId", code) DO NOTHING;

INSERT INTO "StaffCategory" (id, code, name, description, "laborRegimeId", "isActive", "updatedAt")
SELECT 'staff-19070-' || lower(v.code), v.code, v.name, v.description, lr.id, true, now()
FROM "LaborRegime" lr, (VALUES
  ('DOCENTE', 'Función docente', 'Docencia de aula (Ley 19.070, funciones profesionales)'),
  ('DIRECTIVO', 'Función docente-directiva', 'Dirección, administración, supervisión y coordinación'),
  ('TECNICO_PEDAGOGICO', 'Función técnico-pedagógica', 'Orientación, evaluación, curriculum y supervisión pedagógica')) AS v(code, name, description)
WHERE lr.code = 'LEY_19070'
ON CONFLICT ("laborRegimeId", code) DO NOTHING;

-- APS: la categoría funcionaria (A–F) vive en el perfil APS del contrato; el estamento es único.
INSERT INTO "StaffCategory" (id, code, name, description, "laborRegimeId", "isActive", "updatedAt")
SELECT 'staff-19378-general', 'GENERAL', 'General', 'La categoría funcionaria (A–F) se registra en el perfil APS del contrato', lr.id, true, now()
FROM "LaborRegime" lr WHERE lr.code = 'LEY_19378'
ON CONFLICT ("laborRegimeId", code) DO NOTHING;

-- Código del Trabajo: trabajador excluido de la limitación de jornada (art. 22 inciso 2°).
ALTER TABLE "Contract" ADD COLUMN "workdayExemption" VARCHAR(20),
  ADD CONSTRAINT "Contract_workdayExemption_check" CHECK ("workdayExemption" IS NULL OR "workdayExemption" = 'ART_22_INC_2');

-- Estatuto Docente: atributos propios del contrato, versionados (no se editan ni se eliminan).
CREATE TABLE "TeacherContractProfile" (
    "id" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    -- ACTIVE | SUPERSEDED
    "status" VARCHAR(12) NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    -- Horas cronológicas semanales de docencia de aula (excluidos recreos).
    "teachingHours" DECIMAL(5,2) NOT NULL,
    -- Rol Base de Datos del establecimiento (Mineduc) y su nombre.
    "establishmentCode" VARCHAR(20),
    "establishmentName" VARCHAR(200),
    -- Tramo del Sistema de Desarrollo Profesional Docente (Ley 20.903).
    "careerStep" VARCHAR(20),
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TeacherContractProfile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TCP_status_check" CHECK ("status" IN ('ACTIVE','SUPERSEDED')),
    CONSTRAINT "TCP_hours_check" CHECK ("teachingHours" >= 0),
    CONSTRAINT "TCP_step_check" CHECK ("careerStep" IS NULL OR "careerStep" IN ('ACCESO','INICIAL','TEMPRANO','AVANZADO','EXPERTO_I','EXPERTO_II')),
    CONSTRAINT "TCP_dates_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE UNIQUE INDEX "TeacherContractProfile_contractId_version_key" ON "TeacherContractProfile"("contractId", "version");
CREATE UNIQUE INDEX "TeacherContractProfile_active_key" ON "TeacherContractProfile"("contractId") WHERE "status" = 'ACTIVE';
ALTER TABLE "TeacherContractProfile" ADD CONSTRAINT "TeacherContractProfile_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE FUNCTION teacher_contract_profile_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Los perfiles docentes no se eliminan'; END IF;
  IF OLD."status" <> 'ACTIVE' OR NEW."status" <> 'SUPERSEDED'
     OR (to_jsonb(NEW) - 'status' - 'effectiveTo') <> (to_jsonb(OLD) - 'status' - 'effectiveTo') THEN
    RAISE EXCEPTION 'Un perfil docente no se modifica: registre una nueva versión';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER teacher_contract_profile_guard BEFORE UPDATE OR DELETE ON "TeacherContractProfile" FOR EACH ROW EXECUTE FUNCTION teacher_contract_profile_guard();
