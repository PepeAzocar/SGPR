-- CD-001: repositorio único de Clases de Datos. Migración aditiva: amplía el catálogo
-- (las 9 clases existentes no cambian), agrega los orígenes de licencias y antecedentes
-- complementarios, y la tabla de Gestión de Personas que registra estos últimos.

ALTER TYPE "PayrollDataOrigin" ADD VALUE IF NOT EXISTS 'LEAVE';
ALTER TYPE "PayrollDataOrigin" ADD VALUE IF NOT EXISTS 'SUPPLEMENTAL';

-- Descripción funcional de la fuente de cada clase (para el mantenedor).
ALTER TABLE "PayrollDataClass" ADD COLUMN "source" VARCHAR(300);

-- Antecedentes complementarios de Gestión de Personas (bienios, descuentos de terceros y
-- de la empresa, asistencia, asignación familiar, capacitación e indicadores
-- institucionales): tabla operativa de RR.HH.; Nómina los recibe solo integrados.
CREATE TABLE "HrSupplementalRecord" (
    "id" TEXT NOT NULL,
    "dataItemId" TEXT NOT NULL,
    "employeeId" TEXT,
    "contractId" TEXT,
    "legalEntityId" TEXT,
    "costCenterId" TEXT,
    "instanceKey" VARCHAR(191),
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "numericValue" DECIMAL(18,6),
    "textValue" VARCHAR(300),
    "dateValue" TIMESTAMP(3),
    "boolValue" BOOLEAN,
    "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    "document" VARCHAR(300),
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" VARCHAR(150),
    "cancelReason" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "HrSupplementalRecord_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "HrSupplementalRecord_status_check" CHECK ("status" IN ('ACTIVE', 'CANCELLED'))
);
CREATE INDEX "HrSupplementalRecord_employeeId_dataItemId_idx" ON "HrSupplementalRecord"("employeeId", "dataItemId");
CREATE INDEX "HrSupplementalRecord_legalEntityId_dataItemId_idx" ON "HrSupplementalRecord"("legalEntityId", "dataItemId");
ALTER TABLE "HrSupplementalRecord" ADD CONSTRAINT "HrSupplementalRecord_dataItemId_fkey" FOREIGN KEY ("dataItemId") REFERENCES "PayrollDataItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "HrSupplementalRecord" ADD CONSTRAINT "HrSupplementalRecord_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "HrSupplementalRecord" ADD CONSTRAINT "HrSupplementalRecord_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "HrSupplementalRecord" ADD CONSTRAINT "HrSupplementalRecord_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "HrSupplementalRecord" ADD CONSTRAINT "HrSupplementalRecord_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Fuente de las clases existentes.
UPDATE "PayrollDataClass" SET "source" = CASE "code"
  WHEN 'CTR' THEN 'Contratos, anexos y eventos del colaborador'
  WHEN 'HAB' THEN 'Imputaciones de haberes aprobadas (estructura especializada)'
  WHEN 'DES' THEN 'Imputaciones de descuentos aprobadas (estructura especializada)'
  WHEN 'PRE' THEN 'Afiliación AFP'
  WHEN 'SAL' THEN 'Afiliación de salud'
  WHEN 'APV' THEN 'Ahorro previsional voluntario'
  WHEN 'BAN' THEN 'Registro bancario'
  WHEN 'TRI' THEN 'Ficha del colaborador'
  WHEN 'EMP' THEN 'Empleadores'
END WHERE "source" IS NULL;

-- Nuevas clases (los códigos de elementos son técnicos; el mantenedor muestra los nombres).
INSERT INTO "PayrollDataClass" ("id", "code", "name", "nature", "sortOrder", "source", "updatedAt") VALUES
  ('pdc-bie', 'BIE', 'Bienios', 'Antigüedad reconocida: cantidad de bienios y fecha de reconocimiento', 100, 'Antecedentes complementarios de Gestión de Personas', now()),
  ('pdc-dte', 'DTE', 'Descuentos de terceros', 'Créditos, seguros, cuotas y convenios autorizados por el trabajador', 110, 'Antecedentes complementarios de Gestión de Personas', now()),
  ('pdc-dem', 'DEM', 'Descuentos de la empresa', 'Anticipos, préstamos y recuperaciones de la empresa', 120, 'Antecedentes complementarios de Gestión de Personas', now()),
  ('pdc-lic', 'LIC', 'Licencias médicas', 'Licencias médicas aprobadas: fechas y días', 130, 'Módulo de Licencias (ausencias de tipo licencia médica aprobadas)', now()),
  ('pdc-asi', 'ASI', 'Asistencia', 'Ausencias, atrasos y horas extraordinarias declarados por período', 140, 'Antecedentes complementarios de Gestión de Personas', now()),
  ('pdc-afa', 'AFA', 'Asignación familiar', 'Cargas familiares reconocidas y tramo', 150, 'Antecedentes complementarios de Gestión de Personas', now()),
  ('pdc-cap', 'CAP', 'Capacitación', 'Cursos: horas y aprobación por período', 160, 'Antecedentes complementarios de Gestión de Personas', now()),
  ('pdc-ind', 'IND', 'Indicadores institucionales', 'Metas, reclamos, resultados y cobertura por establecimiento o centro de costo (antecedente colectivo del empleador)', 170, 'Antecedentes complementarios de Gestión de Personas', now());

INSERT INTO "PayrollDataItem" ("id", "code", "classId", "name", "description", "valueType", "scope", "storage", "nature", "minValue", "maxLength", "allowedValues", "multiInstance", "effectiveFrom", "updatedAt") VALUES
  ('pdi-bie-bienios', 'BIE.BIENIOS', 'pdc-bie', 'Bienios reconocidos', 'Cantidad de bienios reconocidos en el contrato', 'INTEGER', 'CONTRACT', 'COMMON', 'ANTIGUEDAD', 0, NULL, '{}', false, '1900-01-01', now()),
  ('pdi-bie-fecha', 'BIE.FECHA_RECONOCIMIENTO', 'pdc-bie', 'Fecha de reconocimiento de bienios', NULL, 'DATE', 'CONTRACT', 'COMMON', 'ANTIGUEDAD', NULL, NULL, '{}', false, '1900-01-01', now()),
  ('pdi-dte-cuota', 'DTE.CUOTA', 'pdc-dte', 'Cuota mensual de descuento de terceros', 'Monto mensual autorizado por instrumento (una instancia por crédito, seguro o convenio)', 'DECIMAL', 'EMPLOYEE', 'COMMON', 'DESCUENTO', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-dte-tipo', 'DTE.TIPO', 'pdc-dte', 'Tipo de descuento de terceros', NULL, 'TEXT', 'EMPLOYEE', 'COMMON', 'DESCUENTO', NULL, 30, '{CREDITO,SEGURO,CUOTA_SOCIAL,CONVENIO}', true, '1900-01-01', now()),
  ('pdi-dte-entidad', 'DTE.ENTIDAD', 'pdc-dte', 'Entidad acreedora o convenio', NULL, 'TEXT', 'EMPLOYEE', 'COMMON', 'DESCUENTO', NULL, 150, '{}', true, '1900-01-01', now()),
  ('pdi-dem-cuota', 'DEM.CUOTA', 'pdc-dem', 'Cuota mensual de descuento de la empresa', 'Una instancia por anticipo, préstamo o recuperación', 'DECIMAL', 'EMPLOYEE', 'COMMON', 'DESCUENTO', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-dem-tipo', 'DEM.TIPO', 'pdc-dem', 'Tipo de descuento de la empresa', NULL, 'TEXT', 'EMPLOYEE', 'COMMON', 'DESCUENTO', NULL, 30, '{ANTICIPO,PRESTAMO,RECUPERACION}', true, '1900-01-01', now()),
  ('pdi-lic-medica', 'LIC.LICENCIA_MEDICA', 'pdc-lic', 'Licencia médica', 'Días de la licencia médica aprobada; vigencia = desde y hasta de la licencia (una instancia por licencia)', 'INTEGER', 'EMPLOYEE', 'COMMON', 'AUSENCIA', 1, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-asi-ausencia', 'ASI.DIAS_AUSENCIA', 'pdc-asi', 'Días de ausencia del período', 'Declaración del período (vigencia = mes)', 'INTEGER', 'CONTRACT', 'COMMON', 'ASISTENCIA', 0, NULL, '{}', false, '1900-01-01', now()),
  ('pdi-asi-atraso', 'ASI.MINUTOS_ATRASO', 'pdc-asi', 'Minutos de atraso del período', 'Declaración del período (vigencia = mes)', 'INTEGER', 'CONTRACT', 'COMMON', 'ASISTENCIA', 0, NULL, '{}', false, '1900-01-01', now()),
  ('pdi-asi-extra', 'ASI.HORAS_EXTRA', 'pdc-asi', 'Horas extraordinarias del período', 'Declaración del período (vigencia = mes)', 'DECIMAL', 'CONTRACT', 'COMMON', 'ASISTENCIA', 0, NULL, '{}', false, '1900-01-01', now()),
  ('pdi-afa-cargas', 'AFA.CARGAS', 'pdc-afa', 'Cargas familiares reconocidas', NULL, 'INTEGER', 'EMPLOYEE', 'COMMON', 'ASIGNACION_FAMILIAR', 0, NULL, '{}', false, '1900-01-01', now()),
  ('pdi-afa-tramo', 'AFA.TRAMO', 'pdc-afa', 'Tramo de asignación familiar', NULL, 'TEXT', 'EMPLOYEE', 'COMMON', 'ASIGNACION_FAMILIAR', NULL, 1, '{A,B,C,D}', false, '1900-01-01', now()),
  ('pdi-cap-horas', 'CAP.HORAS', 'pdc-cap', 'Horas de capacitación', 'Una instancia por curso (código del curso)', 'DECIMAL', 'EMPLOYEE', 'COMMON', 'CAPACITACION', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-cap-aprobado', 'CAP.APROBADO', 'pdc-cap', 'Curso aprobado', 'Una instancia por curso (código del curso)', 'BOOLEAN', 'EMPLOYEE', 'COMMON', 'CAPACITACION', NULL, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-ind-reclamos', 'IND.RECLAMOS', 'pdc-ind', 'Reclamos del período', 'Por centro de costo (instancia) y período (vigencia = mes)', 'DECIMAL', 'LEGAL_ENTITY', 'COMMON', 'INDICADOR', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-ind-meta', 'IND.META_CUMPLIMIENTO', 'pdc-ind', 'Cumplimiento de metas (%)', 'Por centro de costo (instancia) y período', 'DECIMAL', 'LEGAL_ENTITY', 'COMMON', 'INDICADOR', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-ind-cobertura', 'IND.COBERTURA', 'pdc-ind', 'Cobertura (%)', 'Por centro de costo (instancia) y período', 'DECIMAL', 'LEGAL_ENTITY', 'COMMON', 'INDICADOR', 0, NULL, '{}', true, '1900-01-01', now());

-- Concepto de nómina ↔ Clase de Datos relacionada (maestro de conceptos y catálogo separados).
ALTER TABLE "PayrollConcept" ADD COLUMN "dataClassCode" VARCHAR(10);
