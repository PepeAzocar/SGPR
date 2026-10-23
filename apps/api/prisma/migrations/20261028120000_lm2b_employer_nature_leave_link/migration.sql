-- LM-2b: naturaleza jurídica del empleador (para el tratamiento remuneracional de las licencias)
-- y vinculación controlada de la licencia médica con su ausencia (Leave SICK_LEAVE → clase LIC).
-- Aditiva: no altera reglas de cálculo ni liquidaciones existentes.

-- NULL = no informada. Si la empresa tiene perfil APS, su tipo (municipalidad/corporación) se reutiliza.
ALTER TABLE "LegalEntity" ADD COLUMN "employerNature" VARCHAR(30),
  ADD CONSTRAINT "LegalEntity_employerNature_check" CHECK ("employerNature" IS NULL OR "employerNature" IN
    ('SERVICIO_PUBLICO','MUNICIPALIDAD','CORPORACION_MUNICIPAL','SLEP','PARTICULAR_SUBVENCIONADO','PRIVADO','OTRO'));

-- Una licencia médica se vincula como máximo a una ausencia y una ausencia a una sola licencia.
ALTER TABLE "MedicalLeave" ADD COLUMN "leaveId" TEXT,
  ADD COLUMN "payrollSnapshot" JSONB;
CREATE UNIQUE INDEX "MedicalLeave_leaveId_key" ON "MedicalLeave"("leaveId");
ALTER TABLE "MedicalLeave" ADD CONSTRAINT "MedicalLeave_leaveId_fkey" FOREIGN KEY ("leaveId") REFERENCES "Leave"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
