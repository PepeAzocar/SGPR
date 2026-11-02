-- LM-8: Control Económico y Reembolsos de licencias médicas. Extiende (sin duplicar) el control
-- económico LM-3/LM-5B: componentes del importe (principal, cotizaciones, reajustes, intereses),
-- datos bancarios del pago, cierre de conciliación con diferencias justificadas, catálogo versionado
-- de aportes empresariales, plazos de cobro parametrizables y permisos diferenciados.

-- 1. Movimientos: componente del importe, monto informado por la entidad y tipo de aporte.
ALTER TABLE "MedicalLeaveEconomicEntry"
  ADD COLUMN "component" VARCHAR(16) NOT NULL DEFAULT 'PRINCIPAL',
  ADD COLUMN "informedAmount" DECIMAL(18,2),
  ADD COLUMN "contributionTypeCode" VARCHAR(20);
ALTER TABLE "MedicalLeaveEconomicEntry" ADD CONSTRAINT "MLE_component_check" CHECK ("component" IN ('PRINCIPAL','COTIZACIONES','REAJUSTES','INTERESES','OTRO'));
-- Los aportes empresariales y los rechazos/ajustes de un componente distinto del principal no se mezclan con él.
ALTER TABLE "MedicalLeaveEconomicEntry" ADD CONSTRAINT "MLE_component_type_check" CHECK ("component" = 'PRINCIPAL' OR "type" IN ('RECONOCIMIENTO','RECHAZO','AJUSTE','RECUPERACION','REGULARIZACION'));

-- Estados económicos adicionales (independientes del estado administrativo de la licencia).
ALTER TABLE "MedicalLeave" DROP CONSTRAINT "MedicalLeave_financial_check";
ALTER TABLE "MedicalLeave" ADD CONSTRAINT "MedicalLeave_financial_check" CHECK ("financialStatus" IN ('SIN_DERECHO','PENDIENTE_VALORIZACION','PROYECTADA','PENDIENTE_COBRO','PARCIALMENTE_RECUPERADA','TOTALMENTE_RECUPERADA','PAGADA_TRABAJADOR','OBSERVADA','INCOBRABLE','DIFERENCIA_EN_REVISION','DEVOLUCION_PENDIENTE','CERRADA'));

-- 2. Cabecera del pago: datos bancarios, contabilización y cierre de la conciliación.
ALTER TABLE "InstitutionalReimbursement"
  ADD COLUMN "accountingDate" DATE,
  ADD COLUMN "bankName" VARCHAR(120),
  ADD COLUMN "bankAccount" VARCHAR(40),
  ADD COLUMN "operationNumber" VARCHAR(60),
  ADD COLUMN "paymentMethod" VARCHAR(20),
  ADD COLUMN "supportReference" VARCHAR(120),
  ADD COLUMN "closedAt" TIMESTAMP(3),
  ADD COLUMN "closedBy" VARCHAR(150),
  ADD COLUMN "closeNote" VARCHAR(500);
ALTER TABLE "InstitutionalReimbursement" ADD CONSTRAINT "IRB_paymentMethod_check" CHECK ("paymentMethod" IS NULL OR "paymentMethod" IN ('TRANSFERENCIA','DEPOSITO','CHEQUE','VALE_VISTA','OTRO'));
-- Una operación bancaria se registra una sola vez por empresa y banco (las anuladas no cuentan).
CREATE UNIQUE INDEX "IRB_operation_key" ON "InstitutionalReimbursement" ("legalEntityId", upper("bankName"), upper("operationNumber"))
  WHERE "operationNumber" IS NOT NULL AND "annulledAt" IS NULL;

CREATE OR REPLACE FUNCTION institutional_reimbursement_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Los reintegros institucionales, sus documentos y su historia no se eliminan: anule el reintegro'; END IF;
  IF TG_TABLE_NAME = 'InstitutionalReimbursement' AND (NEW."legalEntityId", NEW."institutionType", upper(NEW."institutionName"), NEW."receiptDate", NEW."amount", upper(NEW."reference"),
       upper(NEW."bankName"), NEW."bankAccount", upper(NEW."operationNumber"), NEW."paymentMethod", NEW."accountingDate")
     IS DISTINCT FROM (OLD."legalEntityId", OLD."institutionType", upper(OLD."institutionName"), OLD."receiptDate", OLD."amount", upper(OLD."reference"),
       upper(OLD."bankName"), OLD."bankAccount", upper(OLD."operationNumber"), OLD."paymentMethod", OLD."accountingDate") THEN
    RAISE EXCEPTION 'El ingreso registrado no se modifica: anule el reintegro y registre uno nuevo';
  END IF;
  IF TG_TABLE_NAME = 'InstitutionalReimbursement' AND OLD."annulledAt" IS NOT NULL THEN RAISE EXCEPTION 'Un reintegro anulado no se modifica'; END IF;
  IF TG_TABLE_NAME = 'InstitutionalReimbursement' AND NEW."annulledAt" IS NOT NULL AND OLD."closedAt" IS NOT NULL THEN RAISE EXCEPTION 'Una conciliación cerrada no se anula: reábrala con autorización'; END IF;
  IF TG_TABLE_NAME <> 'InstitutionalReimbursement' THEN RAISE EXCEPTION 'Los documentos e historia de un reintegro no se modifican'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- Conciliación cerrada: no admite asignaciones ni reversos (se reabre con autorización).
CREATE OR REPLACE FUNCTION institutional_reimbursement_allocation_check() RETURNS trigger AS $$
DECLARE total NUMERIC; cap NUMERIC; annulled TIMESTAMP; closed TIMESTAMP;
BEGIN
  IF NEW."reimbursementId" IS NULL THEN RETURN NEW; END IF;
  SELECT amount, "annulledAt", "closedAt" INTO cap, annulled, closed FROM "InstitutionalReimbursement" WHERE id = NEW."reimbursementId" FOR UPDATE;
  IF closed IS NOT NULL THEN RAISE EXCEPTION 'La conciliación del reintegro está cerrada: reábrala para modificarla'; END IF;
  IF annulled IS NOT NULL AND NEW.amount > 0 THEN RAISE EXCEPTION 'El reintegro está anulado: no admite asignaciones'; END IF;
  IF NEW.amount > 0 AND NOT EXISTS (SELECT 1 FROM "InstitutionalReimbursementDocument" WHERE "reimbursementId" = NEW."reimbursementId") THEN
    RAISE EXCEPTION 'El reintegro no tiene comprobante: no admite asignaciones';
  END IF;
  SELECT coalesce(sum(amount), 0) INTO total FROM "MedicalLeaveEconomicEntry" WHERE "reimbursementId" = NEW."reimbursementId";
  IF total + NEW.amount > cap + 0.005 THEN RAISE EXCEPTION 'Lo asignado (%) excede el monto del reintegro (%)', total + NEW.amount, cap; END IF;
  IF total + NEW.amount < -0.005 THEN RAISE EXCEPTION 'Lo asignado al reintegro no puede quedar negativo'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- 3. Diferencias de conciliación: identificadas, justificadas y resueltas antes de cerrar.
CREATE TABLE "InstitutionalReimbursementDifference" (
    "id" TEXT NOT NULL,
    "reimbursementId" TEXT NOT NULL,
    "leaveId" TEXT,
    "kind" VARCHAR(20) NOT NULL,
    "component" VARCHAR(16) NOT NULL DEFAULT 'PRINCIPAL',
    "amount" DECIMAL(18,2) NOT NULL,
    "informedAmount" DECIMAL(18,2),
    "reason" VARCHAR(500) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'EN_REVISION',
    "resolution" VARCHAR(500),
    "resolvedBy" VARCHAR(150),
    "resolvedAt" TIMESTAMP(3),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InstitutionalReimbursementDifference_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "IRDF_kind_check" CHECK ("kind" IN ('MAYOR_PAGO','MENOR_PAGO','SIN_IDENTIFICAR','DEVOLUCION','REDONDEO','OTRO')),
    CONSTRAINT "IRDF_component_check" CHECK ("component" IN ('PRINCIPAL','COTIZACIONES','REAJUSTES','INTERESES','OTRO')),
    CONSTRAINT "IRDF_status_check" CHECK ("status" IN ('EN_REVISION','JUSTIFICADA','RECHAZADA','ANULADA')),
    CONSTRAINT "IRDF_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "IRDF_resolution_check" CHECK (("status" = 'EN_REVISION') = ("resolvedAt" IS NULL) AND ("status" = 'EN_REVISION' OR "resolution" IS NOT NULL))
);
CREATE INDEX "IRDF_reimbursement_idx" ON "InstitutionalReimbursementDifference" ("reimbursementId");
CREATE INDEX "IRDF_leave_idx" ON "InstitutionalReimbursementDifference" ("leaveId");
ALTER TABLE "InstitutionalReimbursementDifference" ADD CONSTRAINT "IRDF_reimbursementId_fkey" FOREIGN KEY ("reimbursementId") REFERENCES "InstitutionalReimbursement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InstitutionalReimbursementDifference" ADD CONSTRAINT "IRDF_leaveId_fkey" FOREIGN KEY ("leaveId") REFERENCES "MedicalLeave"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE FUNCTION institutional_reimbursement_difference_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Las diferencias de conciliación no se eliminan: se anulan con motivo'; END IF;
  IF OLD."status" <> 'EN_REVISION' THEN RAISE EXCEPTION 'Una diferencia resuelta no se modifica: registre una nueva'; END IF;
  IF (NEW."reimbursementId", NEW."leaveId", NEW."kind", NEW."component", NEW."amount", NEW."informedAmount", NEW."reason", NEW."createdBy", NEW."createdAt")
     IS DISTINCT FROM (OLD."reimbursementId", OLD."leaveId", OLD."kind", OLD."component", OLD."amount", OLD."informedAmount", OLD."reason", OLD."createdBy", OLD."createdAt") THEN
    RAISE EXCEPTION 'Los datos de una diferencia no se modifican: solo se resuelve';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "IRDF_guard" BEFORE UPDATE OR DELETE ON "InstitutionalReimbursementDifference" FOR EACH ROW EXECUTE FUNCTION institutional_reimbursement_difference_guard();

-- 4. Catálogo configurable y versionado de aportes empresariales.
CREATE TABLE "MedicalLeaveContributionType" (
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MedicalLeaveContributionType_pkey" PRIMARY KEY ("code")
);
CREATE TABLE "MedicalLeaveContributionTypeVersion" (
    "id" TEXT NOT NULL,
    "typeCode" VARCHAR(20) NOT NULL,
    "version" INTEGER NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'VIGENTE',
    "description" VARCHAR(500) NOT NULL,
    "basisType" VARCHAR(16) NOT NULL,
    "basisReference" VARCHAR(500) NOT NULL,
    "staffCategoryIds" JSONB NOT NULL DEFAULT '[]',
    "conditions" VARCHAR(1000),
    "formula" VARCHAR(1000),
    "economicCategory" VARCHAR(16) NOT NULL,
    "dimension" VARCHAR(16),
    "payrollConceptCodes" JSONB NOT NULL DEFAULT '[]',
    "recoverable" BOOLEAN NOT NULL DEFAULT false,
    "recoverableBasis" VARCHAR(500) NOT NULL,
    "payrollTreatment" VARCHAR(500),
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "validated" BOOLEAN NOT NULL DEFAULT false,
    "reason" VARCHAR(500),
    "retroactiveAuthorization" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MedicalLeaveContributionTypeVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MLCTV_status_check" CHECK ("status" IN ('VIGENTE','REEMPLAZADA','INACTIVA')),
    CONSTRAINT "MLCTV_basis_check" CHECK ("basisType" IN ('LEGAL','CONTRACTUAL','CONVENIO','ADMINISTRATIVO')),
    CONSTRAINT "MLCTV_category_check" CHECK ("economicCategory" IN ('CARENCIA','DIFERENCIA_TOPE','OTRO')),
    CONSTRAINT "MLCTV_dimension_check" CHECK ("dimension" IS NULL OR "dimension" IN ('TOPE','BRECHA')),
    CONSTRAINT "MLCTV_dates_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE UNIQUE INDEX "MLCTV_type_version_key" ON "MedicalLeaveContributionTypeVersion" ("typeCode", "version");
ALTER TABLE "MedicalLeaveContributionTypeVersion" ADD CONSTRAINT "MLCTV_typeCode_fkey" FOREIGN KEY ("typeCode") REFERENCES "MedicalLeaveContributionType"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeaveEconomicEntry" ADD CONSTRAINT "MLE_contributionType_fkey" FOREIGN KEY ("contributionTypeCode") REFERENCES "MedicalLeaveContributionType"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Las versiones son inmutables: solo se cierra su vigencia (una vez) y cambia su estado al reemplazarlas.
CREATE FUNCTION medical_leave_contribution_version_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Las versiones del catálogo de aportes no se eliminan'; END IF;
  IF (NEW."typeCode", NEW."version", NEW."description", NEW."basisType", NEW."basisReference", NEW."staffCategoryIds", NEW."conditions", NEW."formula", NEW."economicCategory", NEW."dimension",
      NEW."payrollConceptCodes", NEW."recoverable", NEW."recoverableBasis", NEW."payrollTreatment", NEW."effectiveFrom", NEW."validated", NEW."createdAt")
     IS DISTINCT FROM (OLD."typeCode", OLD."version", OLD."description", OLD."basisType", OLD."basisReference", OLD."staffCategoryIds", OLD."conditions", OLD."formula", OLD."economicCategory", OLD."dimension",
      OLD."payrollConceptCodes", OLD."recoverable", OLD."recoverableBasis", OLD."payrollTreatment", OLD."effectiveFrom", OLD."validated", OLD."createdAt") THEN
    RAISE EXCEPTION 'Una versión del catálogo de aportes no se modifica: cree una nueva versión';
  END IF;
  IF OLD."effectiveTo" IS NOT NULL AND NEW."effectiveTo" IS DISTINCT FROM OLD."effectiveTo" THEN RAISE EXCEPTION 'La vigencia cerrada de una versión no se modifica'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "MLCTV_guard" BEFORE UPDATE OR DELETE ON "MedicalLeaveContributionTypeVersion" FOR EACH ROW EXECUTE FUNCTION medical_leave_contribution_version_guard();
CREATE FUNCTION medical_leave_contribution_type_guard() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'Los tipos de aporte no se eliminan: desactívelos'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER "MLCT_guard" BEFORE DELETE ON "MedicalLeaveContributionType" FOR EACH ROW EXECUTE FUNCTION medical_leave_contribution_type_guard();

-- Propuesta inicial (versión 1, sin validar): códigos de clasificación, no categorías rígidas.
-- APE-02 y APE-03 son dimensiones del MISMO complemento de Nómina (LICENCIA_MEDICA_COMPLEMENTO_TOPE):
-- el importe se reparte entre ellas en la proporción de la brecha cubierta (LM-7), nunca se duplica.
INSERT INTO "MedicalLeaveContributionType" ("code","name","createdBy") VALUES
('APE-01','Aporte empresarial por días de carencia','migracion-lm8'),
('APE-02','Complemento por diferencia entre subsidio y remuneración','migracion-lm8'),
('APE-03','Complemento asociado a topes imponibles','migracion-lm8'),
('APE-04','Aportes derivados de convenios colectivos o contratos','migracion-lm8'),
('APE-05','Otros aportes empresariales autorizados','migracion-lm8');
INSERT INTO "MedicalLeaveContributionTypeVersion" ("id","typeCode","version","description","basisType","basisReference","conditions","formula","economicCategory","dimension","payrollConceptCodes","recoverable","recoverableBasis","payrollTreatment","effectiveFrom","createdBy") VALUES
('mlctv-ape01-v1','APE-01',1,'Remuneración de los días de carencia que la ley no subsidia (DFL 44, art. 14), pagada por decisión o pacto del empleador','ADMINISTRATIVO','Política, contrato o convenio registrado en Políticas de licencias (MedicalLeaveEmployerPolicy CARENCIA); sin obligación legal general','Obligación vigente (legal por continuidad remuneracional o pactada) al inicio de la licencia','Sueldo del segmento / 30 × días de carencia (CT-01L)','CARENCIA',NULL,'["LICENCIA_MEDICA_CARENCIA"]',false,'No es subsidio: la entidad pagadora no lo reembolsa (DFL 44, art. 14)','Concepto de Nómina LICENCIA_MEDICA_CARENCIA','1900-01-01','migracion-lm8'),
('mlctv-ape02-v1','APE-02',1,'Complemento de la brecha entre la remuneración habitual y el subsidio (parte no explicada por el tope)','CONTRACTUAL','Política COMPLEMENTO_TOPE con cobertura TOTAL (LM-7)','Obligación pactada vigente con cobertura de la brecha total','Brecha cubierta × proporción de otras diferencias (LM-7)','OTRO','BRECHA','["LICENCIA_MEDICA_COMPLEMENTO_TOPE"]',false,'Aporte de cargo del empleador; no constituye subsidio reembolsable','Concepto LICENCIA_MEDICA_COMPLEMENTO_TOPE (tratamiento validado requerido, LM-7)','1900-01-01','migracion-lm8'),
('mlctv-ape03-v1','APE-03',1,'Complemento de la diferencia producida por el tope imponible del subsidio','CONTRACTUAL','Política COMPLEMENTO_TOPE (LM-3b/LM-7)','Obligación pactada vigente','Diferencia por tope cubierta (LM-7)','DIFERENCIA_TOPE','TOPE','["LICENCIA_MEDICA_COMPLEMENTO_TOPE"]',false,'Aporte de cargo del empleador; no constituye subsidio reembolsable','Concepto LICENCIA_MEDICA_COMPLEMENTO_TOPE (tratamiento validado requerido, LM-7)','1900-01-01','migracion-lm8'),
('mlctv-ape04-v1','APE-04',1,'Aportes pactados en convenios colectivos o contratos individuales distintos de carencia y complemento','CONVENIO','Instrumento colectivo o contrato que se indique en cada registro','Según el instrumento','Según el instrumento','OTRO',NULL,'[]',false,'Según el instrumento; por defecto no reembolsable','Concepto que indique el instrumento','1900-01-01','migracion-lm8'),
('mlctv-ape05-v1','APE-05',1,'Otros aportes empresariales autorizados (liberalidad o decisión administrativa)','ADMINISTRATIVO','Autorización administrativa que se indique en cada registro','Autorización documentada','Según la autorización','OTRO',NULL,'[]',false,'Liberalidad del empleador; no reembolsable','Concepto que indique la autorización','1900-01-01','migracion-lm8');

-- 5. Plazos de cobro parametrizables por régimen de procedimiento (fecha de emisión) y entidad.
CREATE TABLE "MedicalLeaveRecoveryTerm" (
    "id" TEXT NOT NULL,
    "payerType" VARCHAR(20),
    "issuedFrom" DATE NOT NULL,
    "issuedTo" DATE,
    "dueBase" VARCHAR(16) NOT NULL,
    "monthOffset" INTEGER NOT NULL DEFAULT 0,
    "dueDay" INTEGER,
    "daysAfter" INTEGER,
    "source" VARCHAR(500) NOT NULL,
    "validated" BOOLEAN NOT NULL DEFAULT false,
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MedicalLeaveRecoveryTerm_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MLRT_base_check" CHECK ("dueBase" IN ('RECONOCIMIENTO','TERMINO_LICENCIA')),
    CONSTRAINT "MLRT_rule_check" CHECK (("dueDay" IS NOT NULL AND "dueDay" BETWEEN 1 AND 31 AND "daysAfter" IS NULL) OR ("dueDay" IS NULL AND "daysAfter" IS NOT NULL AND "daysAfter" >= 0)),
    CONSTRAINT "MLRT_dates_check" CHECK ("issuedTo" IS NULL OR "issuedTo" >= "issuedFrom")
);
CREATE FUNCTION medical_leave_recovery_term_guard() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'Los plazos de cobro no se modifican ni eliminan: registre uno nuevo con su vigencia'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER "MLRT_guard" BEFORE UPDATE OR DELETE ON "MedicalLeaveRecoveryTerm" FOR EACH ROW EXECUTE FUNCTION medical_leave_recovery_term_guard();
-- Licencias emitidas desde el 02-05-2026: pago dentro de los diez primeros días del mes siguiente a la
-- verificación de la autorización (Circular SUSESO N.º 3.906 y Dictamen O-01-S-02937-2026). Sin validar.
INSERT INTO "MedicalLeaveRecoveryTerm" ("id","payerType","issuedFrom","dueBase","monthOffset","dueDay","source","notes","createdBy") VALUES
('mlrt-c3906-2026',NULL,'2026-05-02','RECONOCIMIENTO',1,10,'Circular SUSESO N.º 3.906 (28-11-2025); Dictamen SUSESO O-01-S-02937-2026 (13-07-2026)','Aplica a empleadores públicos y privados en convenio; pendiente de validación del usuario. Licencias anteriores: procedimiento previo (cobro del empleador), plazo no parametrizado.','migracion-lm8');

-- 6. Permisos diferenciados (se agregan a los perfiles existentes; aprobación solo administrador).
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_mle_view','medical_leaves.economic.view','Consultar control económico de licencias','MEDICAL_LEAVES','Panel, proyecciones, pagos y reportes económicos',CURRENT_TIMESTAMP),
('perm_mle_register','medical_leaves.economic.register','Registrar pagos de entidades pagadoras','MEDICAL_LEAVES','Cabecera de reembolsos y comprobantes',CURRENT_TIMESTAMP),
('perm_mle_modify','medical_leaves.economic.modify','Modificar antecedentes económicos','MEDICAL_LEAVES','Reconocimientos, ajustes y diferencias (registro)',CURRENT_TIMESTAMP),
('perm_mle_reconcile','medical_leaves.economic.reconcile','Conciliar reembolsos','MEDICAL_LEAVES','Asignación a licencias y cierre de conciliación',CURRENT_TIMESTAMP),
('perm_mle_approve','medical_leaves.economic.approve','Aprobar ajustes económicos','MEDICAL_LEAVES','Resolución de diferencias, reaperturas, cierre de casos y correcciones de períodos cerrados',CURRENT_TIMESTAMP),
('perm_mle_reverse','medical_leaves.economic.reverse','Anular o revertir operaciones económicas','MEDICAL_LEAVES','Reversos auditables y anulaciones',CURRENT_TIMESTAMP),
('perm_mle_catalog','medical_leaves.economic.catalog','Administrar catálogo de aportes','MEDICAL_LEAVES','Tipos de aporte empresarial y sus versiones',CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRolePermission" ("roleId","permissionId")
SELECT r.id,p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE (r.code='MEDICAL_LEAVE_FINANCE' AND p.code IN ('medical_leaves.economic.view','medical_leaves.economic.register','medical_leaves.economic.modify','medical_leaves.economic.reconcile','medical_leaves.economic.reverse'))
   OR (r.code='MEDICAL_LEAVE_AUDITOR' AND p.code IN ('medical_leaves.economic.view'))
   OR (r.code='SYSTEM_ADMIN' AND p.code LIKE 'medical_leaves.economic.%')
ON CONFLICT DO NOTHING;
