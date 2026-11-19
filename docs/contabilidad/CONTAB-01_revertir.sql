-- CONTAB-01 — Reversión de la migración 20261230090000_contab01_cuentas_transito.
-- Elimina SOLO lo que creó la migración (tablas, funciones, disparadores y permisos contables) y su registro
-- en _prisma_migrations. No toca conceptos, fórmulas, resultados, procesos ni nóminas.
-- ATENCIÓN: borra también las cuentas, asociaciones, mapeos y preasientos registrados después. Respalde antes.
-- Uso: psql -v ON_ERROR_STOP=1 -d <base> -f CONTAB-01_revertir.sql
BEGIN;
DROP TABLE IF EXISTS "PayrollJournalDraftLine";
DROP TABLE IF EXISTS "PayrollJournalDraft";
DROP TABLE IF EXISTS "PayrollConceptAccountRule";
DROP TABLE IF EXISTS "TransitAccountMapping";
DROP TABLE IF EXISTS "FinancialAccount";
DROP TABLE IF EXISTS "TransitAccount";
DROP FUNCTION IF EXISTS contab_journal_guard();
DROP FUNCTION IF EXISTS contab_journal_line_guard();
DROP FUNCTION IF EXISTS contab_concept_rule_guard();
DROP FUNCTION IF EXISTS contab_mapping_guard();
DROP FUNCTION IF EXISTS contab_financial_account_guard();
DROP FUNCTION IF EXISTS contab_transit_account_guard();
DELETE FROM "AccessRolePermission" WHERE "permissionId" IN (SELECT id FROM "AccessPermission" WHERE code IN ('accounting.view', 'accounting.transit.manage', 'accounting.mapping.manage', 'accounting.journal.prepare', 'accounting.journal.validate'));
DELETE FROM "AccessPermission" WHERE code IN ('accounting.view', 'accounting.transit.manage', 'accounting.mapping.manage', 'accounting.journal.prepare', 'accounting.journal.validate');
DELETE FROM _prisma_migrations WHERE migration_name = '20261230090000_contab01_cuentas_transito';
COMMIT;
