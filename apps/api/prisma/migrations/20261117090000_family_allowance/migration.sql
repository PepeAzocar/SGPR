-- ASF-01: Grupo familiar y Asignación Familiar (importación, validación, pago oficial, conciliación).
-- Solo crea objetos nuevos: no modifica liquidaciones ni datos existentes.

-- CreateTable
CREATE TABLE "FamilyMember" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "run" VARCHAR(12),
    "firstNames" VARCHAR(120) NOT NULL,
    "lastNames" VARCHAR(120) NOT NULL,
    "birthDate" DATE,
    "sex" VARCHAR(1),
    "relationship" VARCHAR(30) NOT NULL,
    "chargeType" VARCHAR(12),
    "status" VARCHAR(20) NOT NULL DEFAULT 'REGISTRADO',
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "recognitionFrom" DATE,
    "recognitionTo" DATE,
    "administeringEntity" VARCHAR(120),
    "recognitionDocument" VARCHAR(200),
    "authorizedAt" DATE,
    "extinctionReason" VARCHAR(300),
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyMemberChange" (
    "id" TEXT NOT NULL,
    "familyMemberId" TEXT NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "reason" VARCHAR(500),
    "changedBy" VARCHAR(150),
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FamilyMemberChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyAllowanceTemplate" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "layout" VARCHAR(12) NOT NULL,
    "sheet" INTEGER NOT NULL DEFAULT 1,
    "headerRow" INTEGER NOT NULL DEFAULT 1,
    "columns" JSONB NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyAllowanceTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyAllowanceImportBatch" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "legalEntityId" TEXT,
    "payPeriod" VARCHAR(7) NOT NULL,
    "fileName" VARCHAR(255) NOT NULL,
    "fileSha256" VARCHAR(64) NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "storagePath" VARCHAR(500) NOT NULL,
    "layout" VARCHAR(12) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'VALIDADO',
    "summary" JSONB,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedBy" VARCHAR(150),
    "approvedAt" TIMESTAMP(3),

    CONSTRAINT "FamilyAllowanceImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyAllowanceImportRow" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "raw" JSONB NOT NULL,
    "prepared" JSONB,
    "employeeRun" VARCHAR(12),
    "employeeName" VARCHAR(200),
    "employeeId" TEXT,
    "chargeRun" VARCHAR(12),
    "chargeName" VARCHAR(200),
    "relationship" VARCHAR(30),
    "chargeType" VARCHAR(12),
    "chargesCount" INTEGER,
    "chargesSimple" INTEGER,
    "chargesDouble" INTEGER,
    "chargesMaternal" INTEGER,
    "tramo" VARCHAR(5),
    "unitAmount" DECIMAL(14,0),
    "totalAmount" DECIMAL(14,0),
    "originPeriod" VARCHAR(7),
    "payPeriod" VARCHAR(7),
    "movementType" VARCHAR(15) NOT NULL DEFAULT 'NORMAL',
    "entity" VARCHAR(120),
    "classification" VARCHAR(10) NOT NULL,
    "issues" JSONB NOT NULL,
    "dedupKey" VARCHAR(200),
    "approvalStatus" VARCHAR(10) NOT NULL DEFAULT 'PENDIENTE',
    "approvedBy" VARCHAR(150),
    "approvedAt" TIMESTAMP(3),
    "approvalReason" VARCHAR(500),
    "paymentId" TEXT,
    "updatedBy" VARCHAR(150),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyAllowanceImportRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyAllowancePayment" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "legalEntityId" TEXT,
    "payPeriod" VARCHAR(7) NOT NULL,
    "originPeriod" VARCHAR(7) NOT NULL,
    "movementType" VARCHAR(15) NOT NULL,
    "source" VARCHAR(15) NOT NULL,
    "entity" VARCHAR(120),
    "tramo" VARCHAR(5),
    "chargesCount" INTEGER,
    "chargesSimple" INTEGER NOT NULL DEFAULT 0,
    "chargesDouble" INTEGER NOT NULL DEFAULT 0,
    "chargesMaternal" INTEGER NOT NULL DEFAULT 0,
    "chargesUnknown" INTEGER NOT NULL DEFAULT 0,
    "amount" DECIMAL(14,0) NOT NULL,
    "members" JSONB,
    "sourceRowId" TEXT,
    "batchId" TEXT,
    "dedupKey" VARCHAR(200) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'APROBADO',
    "approvedBy" VARCHAR(150) NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvalReason" VARCHAR(500),
    "annulledBy" VARCHAR(150),
    "annulledAt" TIMESTAMP(3),
    "annulReason" VARCHAR(500),

    CONSTRAINT "FamilyAllowancePayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyAllowanceCase" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "kind" VARCHAR(25) NOT NULL,
    "officialAmount" DECIMAL(14,0) NOT NULL,
    "gprAmount" DECIMAL(14,0),
    "approvedAmount" DECIMAL(14,0) NOT NULL,
    "paidAmount" DECIMAL(14,0) NOT NULL,
    "difference" DECIMAL(14,0) NOT NULL,
    "probableCause" VARCHAR(500) NOT NULL,
    "members" JSONB,
    "documents" JSONB,
    "responsible" VARCHAR(150),
    "status" VARCHAR(12) NOT NULL DEFAULT 'ABIERTO',
    "resolution" VARCHAR(1000),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyAllowanceCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyAllowanceCompensation" (
    "id" TEXT NOT NULL,
    "legalEntityId" TEXT,
    "period" VARCHAR(7) NOT NULL,
    "amount" DECIMAL(14,0) NOT NULL,
    "mechanism" VARCHAR(120) NOT NULL,
    "document" VARCHAR(200),
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FamilyAllowanceCompensation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FamilyMember_employeeId_idx" ON "FamilyMember"("employeeId");

-- CreateIndex
CREATE INDEX "FamilyMember_run_idx" ON "FamilyMember"("run");

-- CreateIndex
CREATE INDEX "FamilyMemberChange_familyMemberId_changedAt_idx" ON "FamilyMemberChange"("familyMemberId", "changedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FamilyAllowanceTemplate_code_key" ON "FamilyAllowanceTemplate"("code");

-- CreateIndex
CREATE INDEX "FamilyAllowanceImportBatch_fileSha256_idx" ON "FamilyAllowanceImportBatch"("fileSha256");

-- CreateIndex
CREATE INDEX "FamilyAllowanceImportBatch_payPeriod_idx" ON "FamilyAllowanceImportBatch"("payPeriod");

-- CreateIndex
CREATE UNIQUE INDEX "FamilyAllowanceImportRow_paymentId_key" ON "FamilyAllowanceImportRow"("paymentId");

-- CreateIndex
CREATE INDEX "FamilyAllowanceImportRow_batchId_classification_idx" ON "FamilyAllowanceImportRow"("batchId", "classification");

-- CreateIndex
CREATE INDEX "FamilyAllowanceImportRow_dedupKey_idx" ON "FamilyAllowanceImportRow"("dedupKey");

-- CreateIndex
CREATE INDEX "FamilyAllowanceImportRow_employeeId_idx" ON "FamilyAllowanceImportRow"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "FamilyAllowancePayment_sourceRowId_key" ON "FamilyAllowancePayment"("sourceRowId");

-- CreateIndex
CREATE UNIQUE INDEX "FamilyAllowancePayment_dedupKey_key" ON "FamilyAllowancePayment"("dedupKey");

-- CreateIndex
CREATE INDEX "FamilyAllowancePayment_employeeId_payPeriod_idx" ON "FamilyAllowancePayment"("employeeId", "payPeriod");

-- CreateIndex
CREATE INDEX "FamilyAllowancePayment_payPeriod_status_idx" ON "FamilyAllowancePayment"("payPeriod", "status");

-- CreateIndex
CREATE UNIQUE INDEX "FamilyAllowanceCase_employeeId_period_kind_key" ON "FamilyAllowanceCase"("employeeId", "period", "kind");

-- CreateIndex
CREATE INDEX "FamilyAllowanceCompensation_period_idx" ON "FamilyAllowanceCompensation"("period");

-- AddForeignKey
ALTER TABLE "FamilyMemberChange" ADD CONSTRAINT "FamilyMemberChange_familyMemberId_fkey" FOREIGN KEY ("familyMemberId") REFERENCES "FamilyMember"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FamilyAllowanceImportBatch" ADD CONSTRAINT "FamilyAllowanceImportBatch_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "FamilyAllowanceTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FamilyAllowanceImportRow" ADD CONSTRAINT "FamilyAllowanceImportRow_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "FamilyAllowanceImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Integridad referencial con colaboradores y unicidad
-- ---------------------------------------------------------------------------
ALTER TABLE "FamilyMember" ADD CONSTRAINT "FamilyMember_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FamilyAllowancePayment" ADD CONSTRAINT "FamilyAllowancePayment_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FamilyAllowanceCase" ADD CONSTRAINT "FamilyAllowanceCase_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FamilyAllowanceImportRow" ADD CONSTRAINT "FamilyAllowanceImportRow_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "FamilyAllowancePayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Un mismo RUN no se registra dos veces en el grupo familiar de un colaborador (sin duplicidades).
CREATE UNIQUE INDEX "FamilyMember_employee_run_key" ON "FamilyMember"("employeeId", "run") WHERE "run" IS NOT NULL;
ALTER TABLE "FamilyMember" ADD CONSTRAINT "FamilyMember_status_check" CHECK ("status" IN ('REGISTRADO', 'RECONOCIDA', 'PAGO_AUTORIZADO', 'EXTINGUIDA'));
ALTER TABLE "FamilyMember" ADD CONSTRAINT "FamilyMember_chargeType_check" CHECK ("chargeType" IS NULL OR "chargeType" IN ('SIMPLE', 'DOBLE', 'MATERNAL'));
ALTER TABLE "FamilyMember" ADD CONSTRAINT "FamilyMember_validity_check" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom");
ALTER TABLE "FamilyAllowanceImportRow" ADD CONSTRAINT "FamilyAllowanceImportRow_class_check" CHECK ("classification" IN ('VALIDO', 'OBSERVADO', 'RECHAZADO'));
ALTER TABLE "FamilyAllowancePayment" ADD CONSTRAINT "FamilyAllowancePayment_amount_check" CHECK ("amount" > 0 AND ("chargesCount" IS NULL OR "chargesCount" >= 0));
ALTER TABLE "FamilyAllowancePayment" ADD CONSTRAINT "FamilyAllowancePayment_status_check" CHECK ("status" IN ('APROBADO', 'ANULADO'));

-- ---------------------------------------------------------------------------
-- Protecciones: historial append-only y pagos oficiales inmutables
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION family_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ASF_GUARD: % es de solo agregado', TG_TABLE_NAME;
END $$;
CREATE TRIGGER family_member_change_guard BEFORE UPDATE OR DELETE ON "FamilyMemberChange" FOR EACH ROW EXECUTE FUNCTION family_append_only();

CREATE OR REPLACE FUNCTION family_payment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ASF_GUARD: un pago de asignación familiar aprobado no se elimina (anúlelo)';
  END IF;
  IF NEW."employeeId" <> OLD."employeeId" OR NEW."payPeriod" <> OLD."payPeriod" OR NEW."originPeriod" <> OLD."originPeriod"
     OR NEW.amount <> OLD.amount OR NEW."chargesCount" IS DISTINCT FROM OLD."chargesCount" OR NEW."dedupKey" <> OLD."dedupKey" OR NEW."sourceRowId" IS DISTINCT FROM OLD."sourceRowId" THEN
    RAISE EXCEPTION 'ASF_GUARD: el monto, el colaborador, los períodos y el origen de un pago aprobado son inmutables';
  END IF;
  IF OLD.status = 'ANULADO' AND NEW.status <> 'ANULADO' THEN
    RAISE EXCEPTION 'ASF_GUARD: un pago anulado no se reactiva';
  END IF;
  IF NEW.status = 'ANULADO' AND OLD.status <> 'ANULADO' AND EXISTS (
    SELECT 1 FROM "PayrollResultDetail" d JOIN "PayrollResult" r ON r.id = d."payrollResultId" JOIN "PayrollProcess" p ON p.id = r."processId"
     WHERE d."sourceRecordId" = OLD.id AND d."conceptCode" = 'ASIGNACION_FAMILIAR' AND p.status = 'CLOSED') THEN
    RAISE EXCEPTION 'ASF_GUARD: el pago ya fue liquidado en una nómina cerrada; regularice mediante corrección';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER family_payment_guard BEFORE UPDATE OR DELETE ON "FamilyAllowancePayment" FOR EACH ROW EXECUTE FUNCTION family_payment_guard();

-- El archivo original y la fila importada no cambian (las correcciones van en "prepared").
CREATE OR REPLACE FUNCTION family_import_row_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ASF_GUARD: los registros importados se conservan'; END IF;
  IF NEW.raw::text <> OLD.raw::text OR NEW."batchId" <> OLD."batchId" OR NEW."rowNumber" <> OLD."rowNumber" THEN
    RAISE EXCEPTION 'ASF_GUARD: la fila original del archivo es inmutable';
  END IF;
  IF OLD."approvalStatus" = 'APROBADO' AND NEW."approvalStatus" <> 'APROBADO' THEN
    RAISE EXCEPTION 'ASF_GUARD: un registro aprobado no vuelve a pendiente (anule el pago)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER family_import_row_guard BEFORE UPDATE OR DELETE ON "FamilyAllowanceImportRow" FOR EACH ROW EXECUTE FUNCTION family_import_row_guard();

-- ---------------------------------------------------------------------------
-- Datos iniciales: concepto de haber y plantillas de importación configurables
-- ---------------------------------------------------------------------------
INSERT INTO "PayrollConcept"(id, code, name, type, category, "isSystem", "isActive", "pensionTaxable", "healthTaxable", "afcTaxable", "incomeTaxable", "updatedAt")
SELECT gen_random_uuid()::text, 'ASIGNACION_FAMILIAR', 'Asignación familiar', 'EARNING', 'NON_TAXABLE', true, true, false, false, false, false, now()
WHERE NOT EXISTS (SELECT 1 FROM "PayrollConcept" WHERE code = 'ASIGNACION_FAMILIAR');

INSERT INTO "FamilyAllowanceTemplate"(id, code, name, layout, sheet, "headerRow", columns, "isActive", "createdBy", "updatedAt") VALUES
 (gen_random_uuid()::text, 'CCAF_CONSOLIDADO', 'CCAF — monto consolidado por trabajador', 'CONSOLIDADO', 1, 1,
  '{"employeeRun":["RUT Trabajador","RUN Trabajador","RUT"],"employeeName":["Nombre Trabajador","Nombre"],"chargesCount":["N° Cargas","Cantidad Cargas","Cargas"],"chargesSimple":["Cargas Simples"],"chargesDouble":["Cargas Dobles","Cargas Invalidez"],"chargesMaternal":["Cargas Maternales"],"tramo":["Tramo"],"unitAmount":["Valor Unitario","Valor Carga"],"totalAmount":["Monto Total","Total a Pagar","Monto"],"originPeriod":["Período Origen","Periodo Origen","Período Beneficio"],"payPeriod":["Período Pago","Periodo Pago"],"movementType":["Tipo Movimiento","Movimiento"],"entity":["Entidad","Caja"]}'::jsonb,
  true, 'migracion-asf-01', now()),
 (gen_random_uuid()::text, 'CCAF_DETALLE', 'CCAF — detalle individual por carga', 'DETALLE', 1, 1,
  '{"employeeRun":["RUT Trabajador","RUN Trabajador"],"employeeName":["Nombre Trabajador"],"chargeRun":["RUT Carga","RUN Carga","RUT Causante"],"chargeName":["Nombre Carga","Nombre Causante"],"relationship":["Parentesco"],"chargeType":["Tipo Carga","Tipo"],"tramo":["Tramo"],"unitAmount":["Valor Unitario","Valor Carga"],"totalAmount":["Monto","Monto Total","Monto a Pagar"],"originPeriod":["Período Origen","Periodo Origen"],"payPeriod":["Período Pago","Periodo Pago"],"movementType":["Tipo Movimiento","Movimiento"],"entity":["Entidad","Caja"]}'::jsonb,
  true, 'migracion-asf-01', now())
ON CONFLICT (code) DO NOTHING;
