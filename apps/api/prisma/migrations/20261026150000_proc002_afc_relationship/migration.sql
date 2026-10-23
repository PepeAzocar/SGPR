-- PROC-002 (casos de borde AFC): relación laboral del contrato en la Clase CTR. Aditiva.
-- El límite de 11 años del Seguro de cesantía se evalúa por relación laboral: inicio de la
-- relación (contratos contiguos del mismo empleador con renovación o conversión acreditada)
-- y su continuidad (NUEVA / CONTINUA / NO_ACREDITADA). Se integran desde Contratos.
INSERT INTO "PayrollDataItem"
  ("id", "code", "classId", "name", "description", "valueType", "scope", "storage", "nature", "referenceEntity", "required", "minValue", "maxValue", "maxLength", "allowedValues", "effectiveFrom", "updatedAt")
VALUES
  ('pdi_ctr_inicio_relacion', 'CTR.INICIO_RELACION', 'pdc_ctr', 'Inicio de la relación laboral',
   'Inicio de la relación laboral con el empleador: primer contrato de la secuencia contigua con renovación o conversión acreditada (no es antigüedad reconocida ni cotizaciones enteradas)',
   'DATE', 'CONTRACT', 'COMMON', 'ATRIBUTO_CONTRACTUAL', NULL, false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_continuidad', 'CTR.CONTINUIDAD', 'pdc_ctr', 'Continuidad de la relación laboral',
   'NUEVA: el contrato inicia una relación; CONTINUA: renovación o conversión de un contrato contiguo del mismo empleador; NO_ACREDITADA: antecedentes insuficientes o contradictorios',
   'TEXT', 'CONTRACT', 'COMMON', 'ATRIBUTO_CONTRACTUAL', NULL, false, NULL, NULL, 20, '{NUEVA,CONTINUA,NO_ACREDITADA}', '1900-01-01', CURRENT_TIMESTAMP);
