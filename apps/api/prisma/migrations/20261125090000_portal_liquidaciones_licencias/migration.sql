-- GPR — Portal del Colaborador, ampliación: liquidaciones y licencias médicas (consulta), normas confirmadas.
-- NO destructiva: crea una tabla y agrega versiones nuevas de normas (las versiones anteriores se conservan).

-- ══ 1. Avisos de RR.HH. al trabajador sobre su licencia médica ════════════════════════════════
-- Las observaciones internas del módulo de Licencias Médicas pueden contener antecedentes clínicos o
-- económicos y NO se publican. RR.HH. registra aquí, de forma explícita, lo que corresponde comunicar.
CREATE TABLE "lm_aviso_colaborador" (
  "id"        TEXT PRIMARY KEY,
  "leaveId"   TEXT NOT NULL REFERENCES "MedicalLeave"("id") ON DELETE RESTRICT,
  "message"   VARCHAR(500) NOT NULL CHECK (length(trim("message")) >= 5),
  "createdBy" VARCHAR(150) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "lm_aviso_colaborador_leave_idx" ON "lm_aviso_colaborador" ("leaveId", "createdAt");
CREATE TRIGGER lm_aviso_colaborador_inmutable BEFORE UPDATE OR DELETE ON "lm_aviso_colaborador" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- ══ 2. Normas confirmadas con fuente (nuevas versiones VIGENTES) ═══════════════════════════════
INSERT INTO "nl_norma" ("id", "code", "version", "name", "numericValue", "unit", "article", "sourceName", "sourceUrl", "effectiveFrom", "status", "notes", "createdBy") VALUES
('nl_dc_factor_2', 'DC_FACTOR_DESCANSO', 2, 'Descanso compensatorio: horas de descanso por hora extraordinaria', 1.5, 'horas', 'Art. 32 inc. 4 (Ley 21.561)', 'Código del Trabajo; Dirección del Trabajo, Ord. 199/5 (2024)', 'https://dt.gob.cl/legislacion/1624/w3-article-125738.html', '2024-04-26', 'VIGENTE', 'Por cada hora extraordinaria corresponde una hora y media de feriado. Requiere pacto escrito.', 'migracion'),
('nl_dc_max_2', 'DC_MAX_DIAS_ANUALIDAD', 2, 'Descanso compensatorio: máximo de días hábiles al año', 5, 'dias_habiles', 'Art. 32 inc. 4 (Ley 21.561)', 'Código del Trabajo; Dirección del Trabajo, Ord. 199/5 (2024)', 'https://dt.gob.cl/legislacion/1624/w3-article-125738.html', '2024-04-26', 'VIGENTE', 'La ley dice «hasta cinco días hábiles al año». GPR lo aplica por anualidad contractual (criterio del requerimiento): confirmar con asesoría si debe ser año calendario.', 'migracion'),
('nl_dc_plazo_2', 'DC_PLAZO_USO_MESES', 2, 'Descanso compensatorio: plazo de utilización', 6, 'meses', 'Art. 32 inc. 4 (Ley 21.561)', 'Código del Trabajo; Dirección del Trabajo, Ord. 199/5 (2024)', 'https://dt.gob.cl/legislacion/1624/w3-article-125738.html', '2024-04-26', 'VIGENTE', 'Los días deben utilizarse dentro de los seis meses siguientes. GPR no extingue horas vencidas: las informa como pendientes de pago.', 'migracion'),
('nl_dc_aviso_2', 'DC_ANTICIPACION_DIAS', 2, 'Descanso compensatorio: anticipación mínima de la solicitud', 2, 'dias', 'Ord. 199/5 DT; Reglamento 969 de 1933, arts. 42 y 43', 'Dirección del Trabajo, Ord. 199/5 (2024)', 'https://dt.gob.cl/legislacion/1624/w3-article-125738.html', '2024-04-26', 'VIGENTE', 'La DT fija 48 horas de anticipación; GPR la exige como dos días corridos. Los días se usan completos (no en medios días ni horas).', 'migracion'),
('nl_vac_susp_lm_1', 'VAC_SUSPENSION_LICENCIA', 1, 'El feriado se suspende por licencia médica sobrevenida', 1, 'booleano', 'Arts. 67 y ss.; doctrina DT', 'Dirección del Trabajo, Dictamen 6256/279 (09-10-1995)', 'https://dt.gob.cl/legislacion/1624/w3-article-75835.html', '1995-10-09', 'VIGENTE', 'Los días hábiles de feriado que coinciden con una licencia médica no se consideran disfrutados y vuelven al saldo. No aplica a profesionales de la educación regidos por el Estatuto Docente (régimen no calculado por este motor).', 'migracion');
