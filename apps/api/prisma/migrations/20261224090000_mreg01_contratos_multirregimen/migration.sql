-- MREG-01 — Contratos laborales multirrégimen, fase 1 (clasificación y preparación).
-- Solo agrega tablas de configuración; no modifica contratos, nóminas ni catálogos existentes.
-- Ninguna regla legal nueva: los requisitos de los regímenes nuevos quedan POR_DEFINIR y su
-- formalización bloqueada (hiringStatus PREPARADO) hasta la fase 2.

CREATE TABLE "ContractRegimeProfile" (
  "id"             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "laborRegimeId"  TEXT NOT NULL UNIQUE REFERENCES "LaborRegime"("id") ON DELETE RESTRICT,
  "code"           VARCHAR(10) NOT NULL UNIQUE,
  "name"           VARCHAR(150) NOT NULL,
  "description"    VARCHAR(500) NOT NULL,
  -- OPERATIVO: formalización habilitada. PREPARADO: clasificación y estructura visibles, formalización
  -- bloqueada. INACTIVO: no se ofrece. El paso a OPERATIVO se hace por migración revisada, no por la UI.
  "hiringStatus"   VARCHAR(15) NOT NULL CHECK ("hiringStatus" IN ('OPERATIVO', 'PREPARADO', 'INACTIVO')),
  "blockedMessage" VARCHAR(500),
  "sequence"       INTEGER NOT NULL DEFAULT 100,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "ContractRegimeField" (
  "id"            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "profileId"     TEXT NOT NULL REFERENCES "ContractRegimeProfile"("id") ON DELETE RESTRICT,
  "groupCode"     VARCHAR(30) NOT NULL,
  "groupLabel"    VARCHAR(100) NOT NULL,
  "fieldCode"     VARCHAR(40) NOT NULL,
  "label"         VARCHAR(150) NOT NULL,
  -- COMUN: atributo del núcleo contractual compartido. ESPECIFICO: propio del régimen.
  "origin"        VARCHAR(10) NOT NULL CHECK ("origin" IN ('COMUN', 'ESPECIFICO')),
  "requirement"   VARCHAR(12) NOT NULL CHECK ("requirement" IN ('OBLIGATORIO', 'CONDICIONAL', 'OPCIONAL', 'POR_DEFINIR')),
  -- Estructura existente donde se almacena el dato (trazabilidad para la fase 2).
  "storage"       VARCHAR(120),
  -- Catálogo del que provienen las opciones (StaffCategory, ContractType, ApsEmployeeCategory, LaborRegime:<códigos>, ...).
  "optionsSource" VARCHAR(200),
  "note"          VARCHAR(500),
  "sequence"      INTEGER NOT NULL DEFAULT 100,
  "isActive"      BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT "ContractRegimeField_profile_field_key" UNIQUE ("profileId", "fieldCode")
);

CREATE TABLE "ContractRegimeInstrument" (
  "id"        TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "profileId" TEXT NOT NULL REFERENCES "ContractRegimeProfile"("id") ON DELETE RESTRICT,
  "code"      VARCHAR(30) NOT NULL,
  "name"      VARCHAR(150) NOT NULL,
  "status"    VARCHAR(12) NOT NULL CHECK ("status" IN ('HABILITADO', 'POR_DEFINIR')),
  "sequence"  INTEGER NOT NULL DEFAULT 100,
  CONSTRAINT "ContractRegimeInstrument_profile_code_key" UNIQUE ("profileId", "code")
);

-- Regímenes que cada empleador puede contratar. Un empleador SIN filas conserva el comportamiento
-- anterior (sin restricción adicional); con filas, solo se admiten los regímenes configurados.
CREATE TABLE "LegalEntityLaborRegime" (
  "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "laborRegimeId" TEXT NOT NULL REFERENCES "LaborRegime"("id") ON DELETE RESTRICT,
  "createdBy"     VARCHAR(150),
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("legalEntityId", "laborRegimeId")
);

-- Perfiles: solo se crean si el régimen existe (instalaciones sin catálogo no fallan).
INSERT INTO "ContractRegimeProfile" ("laborRegimeId", "code", "name", "description", "hiringStatus", "blockedMessage", "sequence")
SELECT r."id", p.code, p.name, p.description, p.status, p.msg, p.seq
FROM (VALUES
  ('CODIGO_TRABAJO', 'CT',  'Código del Trabajo', 'Contrato de trabajo regido por el Código del Trabajo. Flujo de contratación vigente, sin cambios.', 'OPERATIVO', NULL, 10),
  ('LEY_19070',      'ED',  'Estatuto Docente — Ley 19.070', 'Profesionales de la educación (funciones docente, directiva y técnico-pedagógica) regidos por la Ley 19.070.', 'PREPARADO',
     'Régimen preparado para configuración contractual. La formalización estará disponible una vez incorporadas y validadas sus reglas específicas.', 20),
  ('LEY_19378',      'APS', 'Atención Primaria de Salud — Ley 19.378', 'Personal de atención primaria de salud municipal regido por la Ley 19.378 (categorías funcionarias A a F).', 'PREPARADO',
     'Régimen preparado para configuración contractual. La formalización estará disponible una vez incorporadas y validadas sus reglas específicas.', 30),
  ('LEY_19464',      'AE',  'Asistentes de la Educación — Ley 19.464 / normativa especial', 'Asistentes de la educación. La normativa aplicable (Ley 19.464, Código del Trabajo o Ley 21.109) depende de las condiciones de la relación; no pertenecen por ello al Estatuto Docente.', 'PREPARADO',
     'Régimen preparado para configuración contractual. La formalización estará disponible una vez incorporadas y validadas sus reglas específicas.', 40)
) AS p(regime, code, name, description, status, msg, seq)
JOIN "LaborRegime" r ON r."code" = p.regime;

-- Campos comunes (núcleo contractual existente) para los cuatro perfiles.
-- En CT reflejan las exigencias vigentes del flujo actual; en los regímenes nuevos solo empleador,
-- régimen y persona son obligatorios: el resto queda POR_DEFINIR hasta la fase 2.
INSERT INTO "ContractRegimeField" ("profileId", "groupCode", "groupLabel", "fieldCode", "label", "origin", "requirement", "storage", "optionsSource", "note", "sequence")
SELECT p."id", f.g, f.gl, f.code, f.label, 'COMUN',
       CASE WHEN p."code" = 'CT' OR f.always THEN f.ct ELSE 'POR_DEFINIR' END,
       f.storage, f.opts, CASE WHEN p."code" = 'CT' OR f.always THEN f.note ELSE NULL END, f.seq
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES
  ('CLASIFICACION', 'Clasificación', 'EMPLEADOR',        'Empleador',                       'OBLIGATORIO', TRUE,  'Contract.legalEntityId',  'LegalEntity', 'Dentro de las empresas asignadas al operador', 10),
  ('CLASIFICACION', 'Clasificación', 'REGIMEN',          'Régimen laboral',                 'OBLIGATORIO', TRUE,  'Contract.laborRegimeId',  'LaborRegime', 'Asociado a la relación contractual, no a la persona', 20),
  ('PERSONA',       'Identificación','PERSONA',          'Colaborador (RUN o nombre)',      'OBLIGATORIO', TRUE,  'Contract.employeeId',     'Employee',    'Identidad única: no se duplica la persona por cambio de régimen', 30),
  ('CONDICIONES',   'Condiciones',   'CATEGORIA',        'Categoría o estamento',           'OBLIGATORIO', FALSE, 'Contract.staffCategoryId','StaffCategory', 'Estamentos del régimen; contratos simultáneos solo en estamentos distintos', 40),
  ('CONDICIONES',   'Condiciones',   'MODALIDAD',        'Calidad o modalidad de vinculación','OBLIGATORIO', FALSE, 'Contract.contractTypeId', 'ContractType', 'Tipos de contrato del régimen', 50),
  ('ORGANIZACION',  'Organización',  'CARGO_POSICION',   'Cargo y posición',                'OBLIGATORIO', FALSE, 'Contract.positionId',     'Position',    'El cargo proviene de la posición', 60),
  ('ORGANIZACION',  'Organización',  'ESTABLECIMIENTO',  'Establecimiento o unidad organizacional','OPCIONAL', FALSE, 'Position.establishmentId / Position.departmentId', 'PositionCatalogItem:WORKPLACE', 'Heredado de la posición', 70),
  ('ORGANIZACION',  'Organización',  'CENTRO_COSTO',     'Centro de costo',                 'OBLIGATORIO', FALSE, 'Contract.costCenterId',   'CostCenter',  NULL, 80),
  ('CONDICIONES',   'Condiciones',   'JORNADA',          'Jornada contractual (horas semanales)','OBLIGATORIO', FALSE, 'Contract.weeklyHours', NULL, NULL, 90),
  ('VIGENCIA',      'Fechas y vigencia','FECHA_INICIO',  'Fecha de inicio',                 'OBLIGATORIO', FALSE, 'Contract.startDate',      NULL, NULL, 100),
  ('VIGENCIA',      'Fechas y vigencia','FECHA_TERMINO', 'Fecha de término',                'CONDICIONAL', FALSE, 'Contract.endDate',        NULL, 'Obligatoria si el tipo de contrato la exige', 110),
  ('VIGENCIA',      'Fechas y vigencia','MOTIVO',        'Evento y motivo',                 'OPCIONAL',    FALSE, 'Contract.eventReasonId',  'EventReason', 'Sin motivo, el Historial Laboral registra «Contratación»', 120),
  ('VIGENCIA',      'Fechas y vigencia','FECHA_EFECTIVA','Fecha Efectiva del movimiento',   'OBLIGATORIO', FALSE, 'IntegrationEvent.effectiveFrom', NULL, 'En el alta, la fecha de inicio; en modificaciones, el primer día afectado', 130),
  ('FORMALIZACION', 'Formalización', 'INSTRUMENTO',      'Instrumento de formalización',    'OBLIGATORIO', FALSE, 'Contract.matrixId',       'ContractMatrix', 'Matriz contractual activa del tipo y régimen', 140),
  ('REMUNERACION',  'Remuneración',  'REMUNERACION_BASE','Remuneración base pactada',       'OBLIGATORIO', FALSE, 'Contract.baseSalary',     NULL, NULL, 150)
) AS f(g, gl, code, label, ct, always, storage, opts, note, seq);

-- Campos específicos ya existentes en el flujo del Código del Trabajo.
INSERT INTO "ContractRegimeField" ("profileId", "groupCode", "groupLabel", "fieldCode", "label", "origin", "requirement", "storage", "optionsSource", "note", "sequence")
SELECT p."id", f.g, f.gl, f.code, f.label, 'ESPECIFICO', f.req, f.storage, NULL, f.note, f.seq
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES
  ('CONDICIONES',  'Condiciones',  'EXCLUSION_JORNADA', 'Limitación de jornada (art. 22 inc. 2°)', 'OPCIONAL', 'Contract.workdayExemption', 'Regla vigente del flujo actual', 200),
  ('REMUNERACION', 'Remuneración', 'GRATIFICACION',     'Modalidad de gratificación',              'OPCIONAL', 'Contract.gratificationMode', 'Regla vigente del flujo actual', 210),
  ('ORGANIZACION', 'Organización', 'COBERTURA',         'Cobertura (titular o reemplazo)',         'OBLIGATORIO', 'Contract.coverageType', 'Regla vigente del flujo actual', 220)
) AS f(g, gl, code, label, req, storage, note, seq)
WHERE p."code" = 'CT';

-- Grupos específicos preparados para los regímenes nuevos: todos POR_DEFINIR (fase 2).
INSERT INTO "ContractRegimeField" ("profileId", "groupCode", "groupLabel", "fieldCode", "label", "origin", "requirement", "storage", "optionsSource", "note", "sequence")
SELECT p."id", f.g, f.gl, f.code, f.label, 'ESPECIFICO', 'POR_DEFINIR', f.storage, f.opts, f.note, f.seq
FROM "ContractRegimeProfile" p
JOIN (VALUES
  ('ED',  'ESTABLECIMIENTO', 'Establecimiento educacional', 'ESTABLECIMIENTO_EDUCACIONAL', 'Establecimiento educacional (RBD)', 'TeacherContractProfile.establishmentCode', NULL, NULL, 200),
  ('ED',  'FUNCION',         'Función docente',             'FUNCION_DOCENTE',             'Función docente', 'Contract.staffCategoryId', 'StaffCategory', 'Hoy: funciones docente, directiva y técnico-pedagógica (estamentos del régimen)', 210),
  ('ED',  'JORNADA',         'Jornada y horas',             'HORAS_AULA',                  'Horas de docencia de aula', 'TeacherContractProfile.teachingHours', NULL, NULL, 220),
  ('ED',  'DOTACION',        'Dotación',                    'DOTACION',                    'Dotación docente', NULL, NULL, 'Cuando corresponda', 230),
  ('ED',  'PROFESIONAL',     'Antecedentes profesionales',  'ANTECEDENTES_PROFESIONALES',  'Título y antecedentes profesionales', NULL, NULL, NULL, 240),
  ('ED',  'PROFESIONAL',     'Antecedentes profesionales',  'TRAMO_DESARROLLO',            'Tramo de desarrollo profesional', 'TeacherContractProfile.careerStep', NULL, NULL, 250),
  ('ED',  'REMUNERACION',    'Componentes remuneracionales','COMPONENTES_ED',              'Componentes remuneracionales del régimen', NULL, NULL, NULL, 260),
  ('APS', 'ESTABLECIMIENTO', 'Establecimiento de salud',    'ESTABLECIMIENTO_SALUD',       'Establecimiento de salud', 'ApsContractProfile.facilityId', 'ApsHealthFacility', NULL, 200),
  ('APS', 'CATEGORIA',       'Categoría funcionaria',       'CATEGORIA_FUNCIONARIA',       'Categoría funcionaria (A a F)', 'ApsContractProfile.categoryId', 'ApsEmployeeCategory', 'Distinta del estamento y del cargo', 210),
  ('APS', 'CATEGORIA',       'Categoría funcionaria',       'NIVEL',                       'Nivel', 'ApsContractProfile.careerLevel', NULL, NULL, 220),
  ('APS', 'REMUNERACION',    'Antecedentes remuneracionales','ANTECEDENTES_APS',           'Antecedentes remuneracionales específicos', 'ApsContractProfile', NULL, NULL, 230),
  ('AE',  'NORMATIVA',       'Normativa aplicable',         'NORMATIVA_APLICABLE',         'Normativa aplicable', NULL, 'LaborRegime:LEY_19464,CODIGO_TRABAJO,LEY_21109', 'Según las condiciones de aplicación (fase 2)', 200),
  ('AE',  'ESTABLECIMIENTO', 'Establecimiento educacional', 'ESTABLECIMIENTO_EDUCACIONAL', 'Establecimiento educacional', NULL, NULL, NULL, 210),
  ('AE',  'FUNCION',         'Categoría y función',         'CATEGORIA_FUNCIONAL',         'Categoría funcional', NULL, NULL, NULL, 220),
  ('AE',  'FUNCION',         'Categoría y función',         'FUNCION_DESARROLLADA',        'Función desarrollada', NULL, NULL, NULL, 230),
  ('AE',  'REMUNERACION',    'Antecedentes remuneracionales','ANTECEDENTES_AE',            'Antecedentes remuneracionales', NULL, NULL, NULL, 240)
) AS f(profile, g, gl, code, label, storage, opts, note, seq) ON f.profile = p."code";

-- Instrumentos: en CT, los ya operativos; en los regímenes nuevos, tipos preparados sin habilitar.
INSERT INTO "ContractRegimeInstrument" ("profileId", "code", "name", "status", "sequence")
SELECT p."id", i.code, i.name, CASE WHEN p."code" = 'CT' THEN 'HABILITADO' ELSE 'POR_DEFINIR' END, i.seq
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES ('CONTRATO', 'Contrato de trabajo', 10), ('ANEXO', 'Anexo contractual', 20)) AS i(code, name, seq);

INSERT INTO "ContractRegimeInstrument" ("profileId", "code", "name", "status", "sequence")
SELECT p."id", i.code, i.name, 'POR_DEFINIR', i.seq
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES ('RESOLUCION', 'Resolución', 30), ('NOMBRAMIENTO', 'Nombramiento', 40), ('OTRO', 'Otro instrumento autorizado', 50)) AS i(code, name, seq)
WHERE p."code" <> 'CT';
