-- Motor parametrizable (2026-10-27): grupos objetivo, acumuladores versionados, acumuladores por
-- liquidación y campos de la versión de fórmula (grupo, comportamiento frente al Splitter y etapa).
-- Migración ADITIVA: no modifica ni elimina datos existentes.

-- AlterTable
ALTER TABLE "PayrollFormula" ADD COLUMN     "segmentation" VARCHAR(30),
ADD COLUMN     "stage" VARCHAR(10) NOT NULL DEFAULT 'PRE',
ADD COLUMN     "targetGroupId" TEXT;

-- CreateTable
CREATE TABLE "PayrollTargetGroup" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(500),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollTargetGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollTargetGroupVersion" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "status" "PayrollFormulaStatus" NOT NULL DEFAULT 'DRAFT',
    "include" JSONB NOT NULL,
    "exclude" JSONB,
    "dataItems" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedBy" VARCHAR(150),
    "activatedAt" TIMESTAMP(3),
    "deactivatedBy" VARCHAR(150),
    "deactivatedAt" TIMESTAMP(3),

    CONSTRAINT "PayrollTargetGroupVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollAccumulator" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(500),
    "kind" VARCHAR(20) NOT NULL,
    "category" VARCHAR(20) NOT NULL,
    "source" VARCHAR(60),
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollAccumulator_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollAccumulatorVersion" (
    "id" TEXT NOT NULL,
    "accumulatorId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "status" "PayrollFormulaStatus" NOT NULL DEFAULT 'DRAFT',
    "rounding" VARCHAR(20) NOT NULL DEFAULT 'NINGUNO',
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedBy" VARCHAR(150),
    "activatedAt" TIMESTAMP(3),

    CONSTRAINT "PayrollAccumulatorVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollAccumulatorMember" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "selector" VARCHAR(20) NOT NULL,
    "value" VARCHAR(60) NOT NULL,
    "include" BOOLEAN NOT NULL DEFAULT true,
    "sign" SMALLINT NOT NULL DEFAULT 1,
    "factor" DECIMAL(12,6) NOT NULL DEFAULT 1,
    "notes" VARCHAR(300),

    CONSTRAINT "PayrollAccumulatorMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollResultAccumulator" (
    "id" TEXT NOT NULL,
    "payrollResultId" TEXT NOT NULL,
    "accumulatorCode" VARCHAR(40) NOT NULL,
    "accumulatorVersionId" TEXT,
    "kind" VARCHAR(20) NOT NULL,
    "value" DECIMAL(18,2) NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollResultAccumulator_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PayrollTargetGroup_code_key" ON "PayrollTargetGroup"("code");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollTargetGroupVersion_groupId_version_key" ON "PayrollTargetGroupVersion"("groupId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollAccumulator_code_key" ON "PayrollAccumulator"("code");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollAccumulatorVersion_accumulatorId_version_key" ON "PayrollAccumulatorVersion"("accumulatorId", "version");

-- CreateIndex
CREATE INDEX "PayrollAccumulatorMember_versionId_idx" ON "PayrollAccumulatorMember"("versionId");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollResultAccumulator_payrollResultId_accumulatorCode_key" ON "PayrollResultAccumulator"("payrollResultId", "accumulatorCode");

-- AddForeignKey
ALTER TABLE "PayrollFormula" ADD CONSTRAINT "PayrollFormula_targetGroupId_fkey" FOREIGN KEY ("targetGroupId") REFERENCES "PayrollTargetGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollTargetGroupVersion" ADD CONSTRAINT "PayrollTargetGroupVersion_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "PayrollTargetGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAccumulatorVersion" ADD CONSTRAINT "PayrollAccumulatorVersion_accumulatorId_fkey" FOREIGN KEY ("accumulatorId") REFERENCES "PayrollAccumulator"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollAccumulatorMember" ADD CONSTRAINT "PayrollAccumulatorMember_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "PayrollAccumulatorVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollResultAccumulator" ADD CONSTRAINT "PayrollResultAccumulator_payrollResultId_fkey" FOREIGN KEY ("payrollResultId") REFERENCES "PayrollResult"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Integridad: valores admitidos y una sola versión activa por grupo y por acumulador.
ALTER TABLE "PayrollFormula" ADD CONSTRAINT "PayrollFormula_stage_check" CHECK ("stage" IN ('PRE', 'POST'));
ALTER TABLE "PayrollFormula" ADD CONSTRAINT "PayrollFormula_segmentation_check" CHECK ("segmentation" IS NULL OR "segmentation" IN ('PROPORCIONAL_SEGMENTO', 'CONDICIONAL_VIGENCIA', 'UNA_VEZ', 'OCURRENCIA', 'NO_AFECTADO'));
ALTER TABLE "PayrollAccumulator" ADD CONSTRAINT "PayrollAccumulator_kind_check" CHECK ("kind" IN ('SISTEMA', 'CONFIGURABLE'));
ALTER TABLE "PayrollAccumulator" ADD CONSTRAINT "PayrollAccumulator_category_check" CHECK ("category" IN ('HABERES', 'DESCUENTOS', 'BASE', 'TOTAL', 'APORTES', 'INFORMATIVO'));
ALTER TABLE "PayrollAccumulatorMember" ADD CONSTRAINT "PayrollAccumulatorMember_selector_check" CHECK ("selector" IN ('CONCEPTO', 'MARCA', 'TIPO', 'ACUMULADOR'));
ALTER TABLE "PayrollAccumulatorMember" ADD CONSTRAINT "PayrollAccumulatorMember_sign_check" CHECK ("sign" IN (1, -1));
CREATE UNIQUE INDEX "PayrollTargetGroupVersion_one_active" ON "PayrollTargetGroupVersion" ("groupId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "PayrollAccumulatorVersion_one_active" ON "PayrollAccumulatorVersion" ("accumulatorId") WHERE "status" = 'ACTIVE';

-- Acumuladores del sistema (proyecciones de las bases y totales legales del motor; no equivalentes
-- entre sí) y configurables base, versión 1 activa desde 2000-01-01.
INSERT INTO "PayrollAccumulator" ("id", "code", "name", "description", "kind", "category", "source", "isSystem", "createdBy", "updatedAt") VALUES
  ('acc-base-previsional', 'BASE_PREVISIONAL', 'Base previsional (imponible sin tope)', 'Haberes imponibles del período antes del tope (CT-03 IMPONIBLE)', 'SISTEMA', 'BASE', 'IMPONIBLE', true, 'migracion', now()),
  ('acc-base-afp', 'BASE_AFP', 'Base AFP (imponible topado)', 'Imponible con tope AFP/salud en UF (CT-03 IMPONIBLE_TOPADO)', 'SISTEMA', 'BASE', 'IMPONIBLE_TOPADO', true, 'migracion', now()),
  ('acc-base-salud', 'BASE_SALUD', 'Base de salud', 'Haberes afectos a salud con tope (CT-03 SALUD_BASE)', 'SISTEMA', 'BASE', 'SALUD_BASE', true, 'migracion', now()),
  ('acc-base-afc', 'BASE_AFC', 'Base seguro de cesantía', 'Suma de las bases AFC por contrato con su tope (CT-03 AFC_BASE)', 'SISTEMA', 'BASE', 'AFC_BASE', true, 'migracion', now()),
  ('acc-base-tributable', 'BASE_TRIBUTABLE', 'Base tributable', 'Tributable menos cotizaciones obligatorias y APV B (CT-08 BASE_TRIBUTABLE)', 'SISTEMA', 'BASE', 'BASE_TRIBUTABLE', true, 'migracion', now()),
  ('acc-total-haberes', 'TOTAL_HABERES', 'Total haberes', 'Totales de la liquidación (CT-09)', 'SISTEMA', 'TOTAL', 'TOTAL:totalEarnings', true, 'migracion', now()),
  ('acc-desc-legales', 'DESCUENTOS_LEGALES', 'Descuentos legales', 'AFP, comisión, salud, adicional, AFC e impuesto (CT-09)', 'SISTEMA', 'TOTAL', 'TOTAL:totalLegalDeductions', true, 'migracion', now()),
  ('acc-total-descuentos', 'TOTAL_DESCUENTOS', 'Total descuentos', 'Descuentos legales y otros (CT-09)', 'SISTEMA', 'TOTAL', 'TOTAL:totalDeductions', true, 'migracion', now()),
  ('acc-liquido', 'LIQUIDO', 'Líquido', 'Remuneración líquida (CT-09)', 'SISTEMA', 'TOTAL', 'TOTAL:netAmount', true, 'migracion', now()),
  ('acc-aportes-patronales', 'APORTES_PATRONALES', 'Aportes patronales', 'Cotizaciones y aportes de cargo del empleador (CT-09 COSTO_EMPLEADOR)', 'SISTEMA', 'APORTES', 'COSTO_EMPLEADOR', true, 'migracion', now()),
  ('acc-costo-total', 'COSTO_TOTAL_EMPLEADOR', 'Costo total empleador', 'Total haberes + aportes patronales', 'SISTEMA', 'TOTAL', 'COSTO_TOTAL', true, 'migracion', now()),
  ('acc-hab-imponibles', 'HABERES_IMPONIBLES', 'Haberes imponibles', 'Haberes con marca imponible', 'CONFIGURABLE', 'HABERES', NULL, false, 'migracion', now()),
  ('acc-hab-no-imponibles', 'HABERES_NO_IMPONIBLES', 'Haberes no imponibles', 'Haberes sin marca imponible', 'CONFIGURABLE', 'HABERES', NULL, false, 'migracion', now()),
  ('acc-desc-voluntarios', 'DESCUENTOS_VOLUNTARIOS', 'Descuentos voluntarios y otros', 'Descuentos del trabajador que no son legales', 'CONFIGURABLE', 'DESCUENTOS', NULL, false, 'migracion', now())
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "PayrollAccumulatorVersion" ("id", "accumulatorId", "version", "effectiveFrom", "status", "rounding", "notes", "createdBy", "activatedBy", "activatedAt")
SELECT 'accv-' || substr(a."id", 5) || '-1', a."id", 1, '2000-01-01', 'ACTIVE', 'NINGUNO', 'Versión inicial (migración)', 'migracion', 'migracion', now()
FROM "PayrollAccumulator" a WHERE a."createdBy" = 'migracion'
ON CONFLICT DO NOTHING;

INSERT INTO "PayrollAccumulatorMember" ("id", "versionId", "selector", "value", "include", "sign", "factor", "notes") VALUES
  ('accm-hab-imp-1', 'accv-hab-imponibles-1', 'MARCA', 'IMPONIBLE', true, 1, 1, 'Haberes con marca imponible'),
  ('accm-hab-noimp-1', 'accv-hab-no-imponibles-1', 'TIPO', 'HABER', true, 1, 1, 'Todos los haberes'),
  ('accm-hab-noimp-2', 'accv-hab-no-imponibles-1', 'MARCA', 'IMPONIBLE', false, 1, 1, 'Excepto los imponibles'),
  ('accm-desc-vol-1', 'accv-desc-voluntarios-1', 'TIPO', 'DESCUENTO', true, 1, 1, 'Descuentos del trabajador'),
  ('accm-desc-vol-2', 'accv-desc-voluntarios-1', 'MARCA', 'LEGAL', false, 1, 1, 'Excepto los descuentos legales')
ON CONFLICT DO NOTHING;
