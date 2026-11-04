-- ASF-02: modelo normalizado de Grupo Familiar y Asignación Familiar.
-- Las tablas ASF-01 se renombran a las entidades del modelo (gp_* / af_*) y se adaptan; en la base
-- real estaban vacías (sin pérdida de información). No toca colaboradores, contratos, parámetros
-- legales ni liquidaciones. Los pagos aprobados llegan al motor por la Clase de Datos AFA existente.

-- ---------------------------------------------------------------------------
-- 1. Entidades renombradas
-- ---------------------------------------------------------------------------
ALTER TABLE "FamilyMember" RENAME TO "gp_grupo_familiar";
ALTER TABLE "FamilyMemberChange" RENAME TO "gp_grupo_familiar_historial";
ALTER TABLE "FamilyAllowanceTemplate" RENAME TO "af_plantilla_importacion";
ALTER TABLE "FamilyAllowanceImportBatch" RENAME TO "af_importacion_lote";
ALTER TABLE "FamilyAllowanceImportRow" RENAME TO "af_importacion_detalle";
ALTER TABLE "FamilyAllowancePayment" RENAME TO "af_pago_autorizado";
ALTER TABLE "FamilyAllowanceCase" RENAME TO "af_caso_revision";
ALTER TABLE "FamilyAllowanceCompensation" RENAME TO "af_compensacion";

-- ---------------------------------------------------------------------------
-- 2. gp_grupo_familiar: registro familiar independiente del derecho a pago
-- ---------------------------------------------------------------------------
ALTER TABLE "gp_grupo_familiar" DROP CONSTRAINT "FamilyMember_status_check";
ALTER TABLE "gp_grupo_familiar" DROP CONSTRAINT "FamilyMember_chargeType_check";
ALTER TABLE "gp_grupo_familiar" ALTER COLUMN "firstNames" TYPE VARCHAR(100);
ALTER TABLE "gp_grupo_familiar" RENAME COLUMN "lastNames" TO "paternalLastName";
ALTER TABLE "gp_grupo_familiar" ALTER COLUMN "paternalLastName" TYPE VARCHAR(60);
ALTER TABLE "gp_grupo_familiar" ADD COLUMN "maternalLastName" VARCHAR(60);
ALTER TABLE "gp_grupo_familiar" ALTER COLUMN "sex" TYPE VARCHAR(20);
ALTER TABLE "gp_grupo_familiar" RENAME COLUMN "relationship" TO "relationshipCode";
ALTER TABLE "gp_grupo_familiar" ALTER COLUMN "relationshipCode" TYPE VARCHAR(10);
ALTER TABLE "gp_grupo_familiar" RENAME COLUMN "validFrom" TO "bondFrom";
ALTER TABLE "gp_grupo_familiar" RENAME COLUMN "validTo" TO "bondTo";
ALTER TABLE "gp_grupo_familiar" RENAME COLUMN "status" TO "registryStatus";
ALTER TABLE "gp_grupo_familiar" ALTER COLUMN "registryStatus" SET DEFAULT 'VIGENTE';
ALTER TABLE "gp_grupo_familiar" RENAME COLUMN "notes" TO "observations";
ALTER TABLE "gp_grupo_familiar" ALTER COLUMN "observations" TYPE TEXT;
ALTER TABLE "gp_grupo_familiar" DROP COLUMN "chargeType", DROP COLUMN "recognitionFrom", DROP COLUMN "recognitionTo", DROP COLUMN "administeringEntity", DROP COLUMN "recognitionDocument", DROP COLUMN "authorizedAt";
ALTER TABLE "gp_grupo_familiar" ADD CONSTRAINT "gp_grupo_familiar_registry_check" CHECK ("registryStatus" IN ('VIGENTE', 'EXTINGUIDO'));
ALTER TABLE "gp_grupo_familiar_historial" ADD COLUMN "entity" VARCHAR(20) NOT NULL DEFAULT 'INTEGRANTE', ADD COLUMN "entityId" TEXT;

-- ---------------------------------------------------------------------------
-- 3. Catálogos versionados (clasificación legal; código SIAGF por verificar)
-- ---------------------------------------------------------------------------
CREATE TABLE "af_catalogo" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "catalogType" VARCHAR(30) NOT NULL,
  "code" VARCHAR(20) NOT NULL,
  "name" VARCHAR(200) NOT NULL,
  "siagfCode" VARCHAR(10),
  "version" INTEGER NOT NULL DEFAULT 1,
  "validFrom" DATE NOT NULL,
  "validTo" DATE,
  "validated" BOOLEAN NOT NULL DEFAULT false,
  "legalBasis" VARCHAR(300),
  "createdBy" VARCHAR(150),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "af_catalogo_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "af_catalogo_type_code_version_key" ON "af_catalogo"("catalogType", "code", "version");

INSERT INTO "af_catalogo"("catalogType", code, name, "validFrom", "legalBasis", "createdBy") VALUES
 ('PARENTESCO', 'CONYUGE', 'Cónyuge', '1900-01-01', 'DFL 150 de 1981, art. 3', 'migracion-asf-02'),
 ('PARENTESCO', 'CONV_CIVIL', 'Conviviente civil', '1900-01-01', 'Ley 20.830 (Acuerdo de Unión Civil)', 'migracion-asf-02'),
 ('PARENTESCO', 'HIJO', 'Hijo/a o adoptado/a', '1900-01-01', 'DFL 150 de 1981, art. 3', 'migracion-asf-02'),
 ('PARENTESCO', 'HIJASTRO', 'Hijastro/a', '1900-01-01', 'DFL 150 de 1981, art. 3', 'migracion-asf-02'),
 ('PARENTESCO', 'NIETO', 'Nieto/a', '1900-01-01', 'DFL 150 de 1981, art. 3', 'migracion-asf-02'),
 ('PARENTESCO', 'BISNIETO', 'Bisnieto/a', '1900-01-01', 'DFL 150 de 1981, art. 3', 'migracion-asf-02'),
 ('PARENTESCO', 'MADRE_VIU', 'Madre viuda', '1900-01-01', 'DFL 150 de 1981, art. 3', 'migracion-asf-02'),
 ('PARENTESCO', 'ASCEND', 'Ascendiente', '1900-01-01', 'DFL 150 de 1981, art. 3', 'migracion-asf-02'),
 ('PARENTESCO', 'MENOR_CARG', 'Menor a cargo (huérfano o abandonado)', '1900-01-01', 'DFL 150 de 1981, art. 3', 'migracion-asf-02'),
 ('PARENTESCO', 'OTRO', 'Otro', '1900-01-01', NULL, 'migracion-asf-02'),
 ('TIPO_CAUSANTE', 'CO', 'Cónyuge / conviviente civil', '1900-01-01', 'DFL 150 art. 3; código SIAGF por verificar', 'migracion-asf-02'),
 ('TIPO_CAUSANTE', 'HI', 'Hijo/a, adoptado/a o hijastro/a', '1900-01-01', 'DFL 150 art. 3; código SIAGF por verificar', 'migracion-asf-02'),
 ('TIPO_CAUSANTE', 'NI', 'Nieto/a o bisnieto/a', '1900-01-01', 'DFL 150 art. 3; código SIAGF por verificar', 'migracion-asf-02'),
 ('TIPO_CAUSANTE', 'MV', 'Madre viuda', '1900-01-01', 'DFL 150 art. 3; código SIAGF por verificar', 'migracion-asf-02'),
 ('TIPO_CAUSANTE', 'AS', 'Ascendiente', '1900-01-01', 'DFL 150 art. 3; código SIAGF por verificar', 'migracion-asf-02'),
 ('TIPO_CAUSANTE', 'MC', 'Menor a cargo', '1900-01-01', 'DFL 150 art. 3; código SIAGF por verificar', 'migracion-asf-02'),
 ('TIPO_CAUSANTE', 'ME', 'Mujer embarazada (maternal)', '1900-01-01', 'DFL 150 art. 4; código SIAGF por verificar', 'migracion-asf-02'),
 ('TIPO_BENEFICIO', 'ASIGNACION_FAMILIAR', 'Asignación familiar', '1900-01-01', 'DFL 150 de 1981', 'migracion-asf-02'),
 ('TIPO_BENEFICIO', 'ASIGNACION_MATERNAL', 'Asignación maternal', '1900-01-01', 'DFL 150 de 1981, art. 4', 'migracion-asf-02'),
 ('TIPO_VALORIZACION', 'SIMPLE', 'Simple', '1900-01-01', 'DFL 150 de 1981', 'migracion-asf-02'),
 ('TIPO_VALORIZACION', 'DUPLO', 'Duplo (invalidez)', '1900-01-01', 'DFL 150 de 1981 (causante inválido: monto duplicado)', 'migracion-asf-02'),
 ('TIPO_VALORIZACION', 'MATERNAL', 'Maternal', '1900-01-01', 'DFL 150 de 1981, art. 4', 'migracion-asf-02'),
 ('ESTADO_RECONOCIMIENTO', 'EN_TRAMITE', 'En trámite', '1900-01-01', NULL, 'migracion-asf-02'),
 ('ESTADO_RECONOCIMIENTO', 'VIGENTE', 'Reconocida vigente', '1900-01-01', NULL, 'migracion-asf-02'),
 ('ESTADO_RECONOCIMIENTO', 'SUSPENDIDA', 'Suspendida', '1900-01-01', NULL, 'migracion-asf-02'),
 ('ESTADO_RECONOCIMIENTO', 'EXTINGUIDA', 'Extinguida', '1900-01-01', NULL, 'migracion-asf-02'),
 ('ESTADO_RECONOCIMIENTO', 'RECHAZADA', 'Rechazada', '1900-01-01', NULL, 'migracion-asf-02');

-- ---------------------------------------------------------------------------
-- 4. Documentos de respaldo (almacenamiento privado, huella SHA-256)
-- ---------------------------------------------------------------------------
CREATE TABLE "gp_carga_documento" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "employeeId" TEXT NOT NULL,
  "familyMemberId" TEXT,
  "documentType" VARCHAR(30) NOT NULL,
  "originalName" VARCHAR(255) NOT NULL,
  "mimeType" VARCHAR(60) NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "storageKey" VARCHAR(300) NOT NULL,
  "sensitive" BOOLEAN NOT NULL DEFAULT false,
  "uploadedBy" VARCHAR(150),
  "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "gp_carga_documento_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "gp_carga_documento_employee_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "gp_carga_documento_member_fkey" FOREIGN KEY ("familyMemberId") REFERENCES "gp_grupo_familiar"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "gp_carga_documento_storageKey_key" ON "gp_carga_documento"("storageKey");
CREATE INDEX "gp_carga_documento_member_idx" ON "gp_carga_documento"("familyMemberId");

-- ---------------------------------------------------------------------------
-- 5. gp_carga_reconocimiento: reconocimiento legal y autorización de pago (separado del registro)
-- ---------------------------------------------------------------------------
CREATE TABLE "gp_carga_reconocimiento" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "familyMemberId" TEXT NOT NULL,
  "administeringEntityType" VARCHAR(10) NOT NULL,
  "ccafId" TEXT,
  "administeringEntityName" VARCHAR(150),
  "causanteTypeCode" VARCHAR(2) NOT NULL,
  "benefitType" VARCHAR(20) NOT NULL DEFAULT 'ASIGNACION_FAMILIAR',
  "valuationType" VARCHAR(15) NOT NULL DEFAULT 'SIMPLE',
  "resolutionFolio" VARCHAR(60),
  "resolutionDate" DATE,
  "rightFrom" DATE NOT NULL,
  "rightTo" DATE,
  "status" VARCHAR(20) NOT NULL DEFAULT 'EN_TRAMITE',
  "paymentAuthorized" BOOLEAN NOT NULL DEFAULT false,
  "paymentFrom" DATE,
  "documentId" TEXT,
  "notes" TEXT,
  "createdBy" VARCHAR(150),
  "updatedBy" VARCHAR(150),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "gp_carga_reconocimiento_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "gp_carga_reconocimiento_member_fkey" FOREIGN KEY ("familyMemberId") REFERENCES "gp_grupo_familiar"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "gp_carga_reconocimiento_ccaf_fkey" FOREIGN KEY ("ccafId") REFERENCES "Ccaf"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "gp_carga_reconocimiento_doc_fkey" FOREIGN KEY ("documentId") REFERENCES "gp_carga_documento"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "gp_carga_reconocimiento_entity_check" CHECK ("administeringEntityType" IN ('CCAF', 'IPS', 'OTRA') AND ("administeringEntityType" <> 'CCAF' OR "ccafId" IS NOT NULL)),
  CONSTRAINT "gp_carga_reconocimiento_status_check" CHECK ("status" IN ('EN_TRAMITE', 'VIGENTE', 'SUSPENDIDA', 'EXTINGUIDA', 'RECHAZADA')),
  CONSTRAINT "gp_carga_reconocimiento_valuation_check" CHECK ("valuationType" IN ('SIMPLE', 'DUPLO', 'MATERNAL')),
  CONSTRAINT "gp_carga_reconocimiento_dates_check" CHECK (("rightTo" IS NULL OR "rightTo" >= "rightFrom") AND (NOT "paymentAuthorized" OR "paymentFrom" IS NOT NULL))
);
CREATE INDEX "gp_carga_reconocimiento_member_idx" ON "gp_carga_reconocimiento"("familyMemberId");
-- Un mismo causante no tiene dos reconocimientos vigentes del mismo beneficio que se traslapen.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "gp_carga_reconocimiento" ADD CONSTRAINT "gp_carga_reconocimiento_no_overlap"
  EXCLUDE USING gist ("familyMemberId" WITH =, "benefitType" WITH =, daterange("rightFrom", "rightTo", '[]') WITH &&) WHERE ("status" IN ('VIGENTE', 'EN_TRAMITE', 'SUSPENDIDA'));

-- ---------------------------------------------------------------------------
-- 6. gp_carga_condicion: acreditaciones (estudiante, invalidez, vivir a expensas) y tramo
-- ---------------------------------------------------------------------------
CREATE TABLE "gp_carga_condicion" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "employeeId" TEXT NOT NULL,
  "familyMemberId" TEXT,
  "kind" VARCHAR(20) NOT NULL,
  "validFrom" DATE NOT NULL,
  "validTo" DATE,
  "tramo" VARCHAR(1),
  "averageIncome" NUMERIC(15,0),
  "source" VARCHAR(200),
  "documentId" TEXT,
  "sensitive" BOOLEAN NOT NULL DEFAULT false,
  "status" VARCHAR(12) NOT NULL DEFAULT 'VIGENTE',
  "notes" TEXT,
  "createdBy" VARCHAR(150),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "gp_carga_condicion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "gp_carga_condicion_employee_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "gp_carga_condicion_member_fkey" FOREIGN KEY ("familyMemberId") REFERENCES "gp_grupo_familiar"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "gp_carga_condicion_doc_fkey" FOREIGN KEY ("documentId") REFERENCES "gp_carga_documento"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "gp_carga_condicion_kind_check" CHECK ("kind" IN ('ESTUDIANTE', 'INVALIDEZ', 'VIVIR_A_EXPENSAS', 'TRAMO')),
  CONSTRAINT "gp_carga_condicion_tramo_check" CHECK (("kind" = 'TRAMO') = ("tramo" IS NOT NULL) AND ("tramo" IS NULL OR "tramo" IN ('A', 'B', 'C', 'D'))),
  CONSTRAINT "gp_carga_condicion_member_check" CHECK ("kind" = 'TRAMO' OR "familyMemberId" IS NOT NULL),
  CONSTRAINT "gp_carga_condicion_dates_check" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom"),
  CONSTRAINT "gp_carga_condicion_status_check" CHECK ("status" IN ('VIGENTE', 'ANULADA'))
);
CREATE INDEX "gp_carga_condicion_employee_idx" ON "gp_carga_condicion"("employeeId", "kind");

-- ---------------------------------------------------------------------------
-- 7. Importación: lote y detalle normalizados
-- ---------------------------------------------------------------------------
ALTER TABLE "af_importacion_lote" ADD COLUMN "ccafId" TEXT, ADD COLUMN "entityName" VARCHAR(150), ADD COLUMN "employerRut" VARCHAR(12), ADD COLUMN "observations" TEXT;
ALTER TABLE "af_importacion_lote" ADD CONSTRAINT "af_importacion_lote_ccaf_fkey" FOREIGN KEY ("ccafId") REFERENCES "Ccaf"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "af_importacion_detalle" ALTER COLUMN "unitAmount" TYPE NUMERIC(15,0), ALTER COLUMN "totalAmount" TYPE NUMERIC(15,0);
ALTER TABLE "af_importacion_detalle"
  ADD COLUMN "chargesWithoutPay" INTEGER, ADD COLUMN "monthAmount" NUMERIC(15,0), ADD COLUMN "retroAmount" NUMERIC(15,0), ADD COLUMN "folio" VARCHAR(60),
  ADD COLUMN "employerRut" VARCHAR(12), ADD COLUMN "chargeBirthDate" DATE, ADD COLUMN "causanteTypeCode" VARCHAR(2), ADD COLUMN "valuationType" VARCHAR(15),
  ADD COLUMN "chargeValidFrom" DATE, ADD COLUMN "chargeValidTo" DATE, ADD COLUMN "payer" VARCHAR(10);

-- ---------------------------------------------------------------------------
-- 8. af_pago_autorizado: mes y retroactivo por separado; pagador (empleador o entidad)
-- ---------------------------------------------------------------------------
ALTER TABLE "af_pago_autorizado" ALTER COLUMN "amount" TYPE NUMERIC(15,0);
ALTER TABLE "af_pago_autorizado"
  ADD COLUMN "monthAmount" NUMERIC(15,0) NOT NULL DEFAULT 0, ADD COLUMN "retroAmount" NUMERIC(15,0) NOT NULL DEFAULT 0, ADD COLUMN "folio" VARCHAR(60),
  ADD COLUMN "payer" VARCHAR(10) NOT NULL DEFAULT 'EMPLEADOR', ADD COLUMN "chargesWithoutPay" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "classification" JSONB;
ALTER TABLE "af_pago_autorizado" ADD CONSTRAINT "af_pago_autorizado_split_check" CHECK ("monthAmount" >= 0 AND "retroAmount" >= 0 AND "monthAmount" + "retroAmount" = "amount");
ALTER TABLE "af_pago_autorizado" ADD CONSTRAINT "af_pago_autorizado_payer_check" CHECK ("payer" IN ('EMPLEADOR', 'ENTIDAD'));

CREATE OR REPLACE FUNCTION family_payment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ASF_GUARD: un pago de asignación familiar aprobado no se elimina (anúlelo)';
  END IF;
  IF NEW."employeeId" <> OLD."employeeId" OR NEW."payPeriod" <> OLD."payPeriod" OR NEW."originPeriod" <> OLD."originPeriod"
     OR NEW.amount <> OLD.amount OR NEW."monthAmount" <> OLD."monthAmount" OR NEW."retroAmount" <> OLD."retroAmount" OR NEW.payer <> OLD.payer
     OR NEW."chargesCount" IS DISTINCT FROM OLD."chargesCount" OR NEW."dedupKey" <> OLD."dedupKey" OR NEW."sourceRowId" IS DISTINCT FROM OLD."sourceRowId" THEN
    RAISE EXCEPTION 'ASF_GUARD: el monto, el pagador, el colaborador, los períodos y el origen de un pago aprobado son inmutables';
  END IF;
  IF OLD.status = 'ANULADO' AND NEW.status <> 'ANULADO' THEN
    RAISE EXCEPTION 'ASF_GUARD: un pago anulado no se reactiva';
  END IF;
  IF NEW.status = 'ANULADO' AND OLD.status <> 'ANULADO' AND EXISTS (
    SELECT 1 FROM "PayrollResultDetail" d JOIN "PayrollResult" r ON r.id = d."payrollResultId" JOIN "PayrollProcess" p ON p.id = r."processId"
     WHERE d."sourceRecordId" = OLD.id AND d."conceptCode" IN ('ASIGNACION_FAMILIAR', 'ASIGNACION_FAMILIAR_RETROACTIVA') AND p.status = 'CLOSED') THEN
    RAISE EXCEPTION 'ASF_GUARD: el pago ya fue liquidado en una nómina cerrada; regularice mediante corrección';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- 9. af_pago_retroactivo_detalle: cada retroactivo con su período de origen (o sin desglose)
-- ---------------------------------------------------------------------------
CREATE TABLE "af_pago_retroactivo_detalle" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "employeeId" TEXT NOT NULL,
  "familyMemberId" TEXT,
  "originPeriod" VARCHAR(7),
  "payPeriod" VARCHAR(7) NOT NULL,
  "authorizedAmount" NUMERIC(15,0) NOT NULL,
  "authorizationFolio" VARCHAR(60),
  "hasBreakdown" BOOLEAN NOT NULL DEFAULT true,
  "paymentStatus" VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE',
  "payer" VARCHAR(10) NOT NULL DEFAULT 'EMPLEADOR',
  "batchId" TEXT,
  "paymentId" TEXT NOT NULL,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "af_pago_retroactivo_detalle_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "af_retro_employee_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "af_retro_member_fkey" FOREIGN KEY ("familyMemberId") REFERENCES "gp_grupo_familiar"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "af_retro_batch_fkey" FOREIGN KEY ("batchId") REFERENCES "af_importacion_lote"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "af_retro_payment_fkey" FOREIGN KEY ("paymentId") REFERENCES "af_pago_autorizado"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "af_retro_amount_check" CHECK ("authorizedAmount" > 0),
  CONSTRAINT "af_retro_breakdown_check" CHECK ("hasBreakdown" = ("originPeriod" IS NOT NULL)),
  CONSTRAINT "af_retro_status_check" CHECK ("paymentStatus" IN ('PENDIENTE', 'PAGO_ENTIDAD', 'ANULADO'))
);
CREATE INDEX "af_retro_employee_origin_idx" ON "af_pago_retroactivo_detalle"("employeeId", "originPeriod");
CREATE INDEX "af_retro_payment_idx" ON "af_pago_retroactivo_detalle"("paymentId");

-- ---------------------------------------------------------------------------
-- 10. af_conciliacion: fotografía por colaborador y período (oficial / GPR / aprobado / pagado)
-- ---------------------------------------------------------------------------
CREATE TABLE "af_conciliacion" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "employeeId" TEXT NOT NULL,
  "period" VARCHAR(7) NOT NULL,
  "informedAmount" NUMERIC(15,0),
  "gprAmount" NUMERIC(15,0),
  "gprStatus" VARCHAR(25) NOT NULL,
  "approvedAmount" NUMERIC(15,0) NOT NULL,
  "paidAmount" NUMERIC(15,0) NOT NULL,
  "inPayrollAmount" NUMERIC(15,0) NOT NULL,
  "entityPaidAmount" NUMERIC(15,0) NOT NULL DEFAULT 0,
  "detail" JSONB,
  "computedBy" VARCHAR(150),
  "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "af_conciliacion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "af_conciliacion_employee_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "af_conciliacion_employee_period_key" ON "af_conciliacion"("employeeId", "period");

-- ---------------------------------------------------------------------------
-- 11. Clase de Datos AFA (existente): pagos aprobados por la vía de integración
-- ---------------------------------------------------------------------------
ALTER TYPE "PayrollDataOrigin" ADD VALUE IF NOT EXISTS 'FAMILY_ALLOWANCE';
INSERT INTO "PayrollDataItem" ("id", "code", "classId", "name", "description", "valueType", "scope", "storage", "nature", "minValue", "maxLength", "allowedValues", "multiInstance", "effectiveFrom", "updatedAt") VALUES
  ('pdi-afa-pmes', 'AFA.PAGO_MES', 'pdc-afa', 'Asignación familiar del mes (oficial aprobada)', 'Monto mensual aprobado para pago en el período (instancia = pago autorizado)', 'DECIMAL', 'EMPLOYEE', 'COMMON', 'ASIGNACION_FAMILIAR', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-afa-pretro', 'AFA.PAGO_RETRO', 'pdc-afa', 'Asignación familiar retroactiva (oficial aprobada)', 'Monto retroactivo aprobado para pago en el período', 'DECIMAL', 'EMPLOYEE', 'COMMON', 'ASIGNACION_FAMILIAR', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-afa-pcargas', 'AFA.PAGO_CARGAS', 'pdc-afa', 'Cargas que generan pago', 'Cantidad informada por la entidad (sin valor = no informada)', 'INTEGER', 'EMPLOYEE', 'COMMON', 'ASIGNACION_FAMILIAR', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-afa-ptipos', 'AFA.PAGO_TIPOS', 'pdc-afa', 'Cargas pagadas por tipo', 'simples|dobles|maternales|sin tipo informado', 'TEXT', 'EMPLOYEE', 'COMMON', 'ASIGNACION_FAMILIAR', NULL, 60, '{}', true, '1900-01-01', now()),
  ('pdi-afa-pclas', 'AFA.PAGO_CLASIFICACION', 'pdc-afa', 'Clasificación de las cargas pagadas', 'Tipo de causante y cantidad (solo si la entidad lo informa)', 'TEXT', 'EMPLOYEE', 'COMMON', 'ASIGNACION_FAMILIAR', NULL, 200, '{}', true, '1900-01-01', now()),
  ('pdi-afa-porig', 'AFA.PAGO_ORIGEN', 'pdc-afa', 'Origen del pago', 'período de origen|movimiento|fuente|entidad|folio|lote', 'TEXT', 'EMPLOYEE', 'COMMON', 'ASIGNACION_FAMILIAR', NULL, 300, '{}', true, '1900-01-01', now())
ON CONFLICT (code) DO NOTHING;

-- Concepto separado para los retroactivos (mismo tratamiento: no imponible ni tributable).
INSERT INTO "PayrollConcept"(id, code, name, type, category, "isSystem", "isActive", "pensionTaxable", "healthTaxable", "afcTaxable", "incomeTaxable", "updatedAt")
SELECT gen_random_uuid()::text, 'ASIGNACION_FAMILIAR_RETROACTIVA', 'Asignación familiar retroactiva', 'EARNING', 'NON_TAXABLE', true, true, false, false, false, false, now()
WHERE NOT EXISTS (SELECT 1 FROM "PayrollConcept" WHERE code = 'ASIGNACION_FAMILIAR_RETROACTIVA');

-- ---------------------------------------------------------------------------
-- 12. Permisos: antecedentes sensibles y aprobación de pagos
-- ---------------------------------------------------------------------------
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
 ('perm_af_sensitive', 'family_allowance.sensitive', 'Ver antecedentes sensibles de cargas familiares', 'FAMILY_ALLOWANCE', 'Acreditación de invalidez y documentos de respaldo (cada consulta queda en el historial)', CURRENT_TIMESTAMP),
 ('perm_af_approve', 'family_allowance.approve', 'Aprobar pagos de asignación familiar', 'FAMILY_ALLOWANCE', 'Aprobación masiva, excepciones, pagador de excolaboradores y determinación directa', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE r.code = 'SYSTEM_ADMIN' AND p.code IN ('family_allowance.sensitive', 'family_allowance.approve')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- 13. Plantillas iniciales con el modelo normalizado (columnas configurables)
-- ---------------------------------------------------------------------------
UPDATE "af_plantilla_importacion" SET columns =
 '{"employeeRun":["RUT Trabajador","RUN Trabajador","RUT Colaborador","RUT"],"employeeName":["Nombre Trabajador","Nombre Colaborador","Nombre"],"employerRut":["RUT Empleador"],"payPeriod":["Período Pago","Periodo Pago"],"originPeriod":["Período Origen","Periodo Origen","Período Beneficio"],"tramo":["Tramo","Código Tramo"],"chargesCount":["N° Cargas","Cantidad Cargas","Cargas"],"chargesSimple":["Cargas Simples"],"chargesDouble":["Cargas Duplas","Cargas Duplo","Cargas Dobles","Cargas Invalidez"],"chargesMaternal":["Cargas Maternales"],"chargesWithoutPay":["Cargas Sin Pago"],"unitAmount":["Valor Unitario","Valor Carga"],"monthAmount":["Monto Mes","Asignación Mes","Monto Asignación Mes"],"retroAmount":["Monto Retroactivo","Retroactivo"],"totalAmount":["Monto Total","Total a Pagar","Monto"],"folio":["Folio","Folio Caja"],"movementType":["Tipo Movimiento","Movimiento"],"entity":["Entidad","Caja"]}'::jsonb
 WHERE code = 'CCAF_CONSOLIDADO';
UPDATE "af_plantilla_importacion" SET columns =
 '{"employeeRun":["RUT Trabajador","RUN Trabajador","RUT Colaborador"],"employeeName":["Nombre Trabajador","Nombre Colaborador"],"employerRut":["RUT Empleador"],"chargeRun":["RUT Causante","RUT Carga","RUN Carga"],"chargeName":["Nombre Causante","Nombre Carga"],"causanteTypeCode":["Tipo Causante","Código Tipo Causante"],"chargeBirthDate":["Fecha Nacimiento","Fecha Nacimiento Causante"],"relationship":["Parentesco"],"valuationType":["Tipo Valorización","Tipo Valorizacion","Tipo Carga"],"tramo":["Tramo","Código Tramo"],"unitAmount":["Valor Unitario","Valor Carga"],"totalAmount":["Monto Causante","Monto","Monto Total"],"retroAmount":["Monto Retroactivo"],"chargeValidFrom":["Vigencia Desde"],"chargeValidTo":["Vigencia Hasta"],"originPeriod":["Período Origen","Periodo Origen"],"payPeriod":["Período Pago","Periodo Pago"],"folio":["Folio","Folio Caja"],"movementType":["Tipo Movimiento","Movimiento"],"entity":["Entidad","Caja"]}'::jsonb
 WHERE code = 'CCAF_DETALLE';
