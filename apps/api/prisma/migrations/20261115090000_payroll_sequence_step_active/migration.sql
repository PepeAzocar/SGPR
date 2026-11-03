-- SEQ-002: activación y desactivación de procedimientos configurables dentro de una versión del plan.
-- Un paso configurable inactivo se conserva en el plan (historia y posición), no se ejecuta y sus
-- fórmulas no se calculan: el motor lo deja informado en la traza. Los algoritmos legales y de núcleo
-- no se desactivan. Aditiva: los pasos existentes quedan activos (sin cambio de resultados).
ALTER TABLE "PayrollSequenceStep" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "PayrollSequenceStep" ADD CONSTRAINT "PSS_active_check" CHECK ("active" OR "kind" = 'CONFIGURABLE');
