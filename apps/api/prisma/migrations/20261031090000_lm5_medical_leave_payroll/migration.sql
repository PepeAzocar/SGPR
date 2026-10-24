-- LM-5: integración de Licencias Médicas con Nómina. La clase LIC (Licencias médicas) se amplía
-- con elementos alimentados por el módulo de Licencias Médicas (una instancia por licencia y
-- contrato); el motor del Código del Trabajo los usa para el ajuste de remuneración, la carencia
-- pagada por el empleador, el complemento de tope pactado y el subsidio referencial (informativo).
-- Aditiva: no modifica liquidaciones existentes.

ALTER TYPE "PayrollDataOrigin" ADD VALUE IF NOT EXISTS 'MEDICAL_LEAVE';

-- Línea informativa del recibo (no integra haberes, descuentos ni líquido).
ALTER TABLE "PayrollResultDetail" ADD COLUMN "informative" BOOLEAN NOT NULL DEFAULT false;
-- Los códigos de los conceptos de licencia superan 30 caracteres (PayrollConcept.code no tiene límite).
ALTER TABLE "PayrollResultDetail" ALTER COLUMN "conceptCode" TYPE VARCHAR(50);

UPDATE "PayrollDataClass" SET nature = 'Licencias médicas: ausencias aprobadas (LIC.LICENCIA_MEDICA) y licencias del módulo de Licencias Médicas con su valorización (LIC.MEDICA*)' WHERE code = 'LIC';

INSERT INTO "PayrollDataItem" ("id", "code", "classId", "name", "description", "valueType", "scope", "storage", "nature", "minValue", "maxLength", "allowedValues", "multiInstance", "effectiveFrom", "updatedAt") VALUES
  ('pdi-lic-med', 'LIC.MEDICA', 'pdc-lic', 'Licencia médica (módulo)', 'Días totales de la licencia; vigencia = reposo. Licencias no anuladas ni rechazadas, una instancia por licencia', 'INTEGER', 'CONTRACT', 'COMMON', 'AUSENCIA', 1, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-lic-med-car', 'LIC.MEDICA_CARENCIA_DIAS', 'pdc-lic', 'Días de carencia de la licencia', 'Días no subsidiados al inicio del reposo según la valorización vigente (DFL 44, art. 14)', 'INTEGER', 'CONTRACT', 'COMMON', 'AUSENCIA', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-lic-med-carob', 'LIC.MEDICA_CARENCIA_EMPLEADOR', 'pdc-lic', 'Carencia pagada por el empleador', 'Verdadero si existe obligación legal o pactada de pagar los días de carencia', 'BOOLEAN', 'CONTRACT', 'COMMON', 'AUSENCIA', NULL, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-lic-med-comp', 'LIC.MEDICA_COMPLEMENTO_DIARIO', 'pdc-lic', 'Complemento diario por tope', 'Diferencia diaria por tope legal que el empleador complementa por obligación pactada (0 si no hay obligación)', 'DECIMAL', 'CONTRACT', 'COMMON', 'AUSENCIA', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-lic-med-sub', 'LIC.MEDICA_SUBSIDIO_DIARIO', 'pdc-lic', 'Subsidio diario referencial', 'Subsidio diario de la valorización vigente (lo paga la entidad pagadora; informativo en la liquidación)', 'DECIMAL', 'CONTRACT', 'COMMON', 'AUSENCIA', 0, NULL, '{}', true, '1900-01-01', now()),
  ('pdi-lic-med-resp', 'LIC.MEDICA_RESPONSABLE', 'pdc-lic', 'Responsable de remuneraciones durante el reposo', 'SUBSIDIO (el subsidio reemplaza la remuneración) o EMPLEADOR (continuidad remuneracional)', 'TEXT', 'CONTRACT', 'COMMON', 'AUSENCIA', NULL, 20, '{SUBSIDIO,EMPLEADOR,OTRO}', true, '1900-01-01', now()),
  ('pdi-lic-med-val', 'LIC.MEDICA_VALORIZACION', 'pdc-lic', 'Estado de valorización', 'LEGAL, ESTIMADA o SIN_VALORIZAR, con la versión vigente', 'TEXT', 'CONTRACT', 'COMMON', 'AUSENCIA', NULL, 40, '{}', true, '1900-01-01', now())
ON CONFLICT (code) DO NOTHING;

-- Conceptos de remuneración de licencias médicas (los calcula el motor; trazables a la licencia).
INSERT INTO "PayrollConcept" (id, code, name, type, category, "isSystem", description, periodicity, "benefitOrigin", "pensionTaxable", "healthTaxable", "afcTaxable", "incomeTaxable", "calculationMode", "updatedAt") VALUES
  ('pc-lm-dias', 'LICENCIA_MEDICA_DIAS', 'Días de licencia médica', 'EARNING', 'NON_TAXABLE', true, 'Informativo: días de licencia del período (no integra haberes ni líquido)', 'MENSUAL', 'LEGAL', false, false, false, false, 'FORMULA', now()),
  ('pc-lm-ajuste', 'LICENCIA_MEDICA_AJUSTE', 'Ajuste de remuneración por licencia médica', 'EARNING', 'TAXABLE', true, 'Descuento de los días de licencia en que el subsidio reemplaza la remuneración (Código del Trabajo); reduce las bases imponible y tributable', 'MENSUAL', 'LEGAL', true, true, true, true, 'FORMULA', now()),
  ('pc-lm-carencia', 'LICENCIA_MEDICA_CARENCIA', 'Remuneración de días de carencia (empleador)', 'EARNING', 'TAXABLE', true, 'Pago de los días de carencia por obligación legal o pactada: remuneración imponible y tributable', 'MENSUAL', 'CONTRACTUAL', true, true, true, true, 'FORMULA', now()),
  ('pc-lm-aporte', 'LICENCIA_MEDICA_APORTE_EMPLEADOR', 'Aporte empresarial por licencia médica', 'EARNING', 'NON_TAXABLE', true, 'Informativo: total pagado por el empleador en el período por carencia y complemento (ya incluido en sus conceptos)', 'MENSUAL', 'CONTRACTUAL', false, false, false, false, 'FORMULA', now()),
  ('pc-lm-comp', 'LICENCIA_MEDICA_COMPLEMENTO_TOPE', 'Complemento de subsidio por tope legal', 'EARNING', 'NON_TAXABLE', false, 'Complemento pactado de la diferencia por tope legal. Tratamiento previsional y tributario configurable: SUSESO (1994) no exige cotizar la diferencia no cubierta por el subsidio; el tributario corresponde al SII (validar)', 'EVENTUAL', 'CONTRACTUAL', false, false, false, true, 'FORMULA', now()),
  ('pc-lm-subsidio', 'LICENCIA_MEDICA_SUBSIDIO_REFERENCIAL', 'Subsidio por incapacidad laboral (referencial)', 'EARNING', 'NON_TAXABLE', true, 'Informativo: subsidio que paga la entidad pagadora (COMPIN, CCAF, Isapre o mutualidad); no lo paga el empleador', 'MENSUAL', 'LEGAL', false, false, false, false, 'FORMULA', now())
ON CONFLICT (code) DO NOTHING;
