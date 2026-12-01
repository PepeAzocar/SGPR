-- POS-FIN: período del presupuesto asociado a la posición (ANUAL | MENSUAL). Columna opcional: las posiciones
-- existentes quedan «no informado» (NULL); no se infiere ningún valor.
ALTER TABLE "Position" ADD COLUMN "budgetPeriodicity" VARCHAR(10);
ALTER TABLE "Position" ADD CONSTRAINT "Position_budgetPeriodicity_check" CHECK ("budgetPeriodicity" IS NULL OR "budgetPeriodicity" IN ('ANUAL', 'MENSUAL'));
