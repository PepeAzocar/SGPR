# Licencias Médicas — Cierre técnico (2026-10-24)

Estado: **CERRADO**. Módulo operativo en la base `gpr` (64 migraciones aplicadas). Rama `fase13-base`, sin push.

## Hitos y commits

| Hito | Commit | Migración |
|---|---|---|
| LM-1 Registro, documentos privados, auditoría | 9b9cc2f | 20261027090000_lm1_medical_leaves |
| LM-2 / LM-2b Entidad pagadora automática, naturaleza del empleador, vínculo con Ausencias | 4666b95, 40f6d85 | 20261028090000, 20261028120000 |
| LM-3 / LM-3c Valorización DFL 44, control económico, aportes y políticas | 0a0cc9b, ba0dc36, d79073e | 20261029090000, 20261029120000 |
| LM-4 Tablas IUSC ene–ago 2026 | 7e900ae | — |
| LM-5 Integración con Nómina (LIC.MEDICA*, CT-01L, recibo) | 12425e2 | 20261031090000_lm5_medical_leave_payroll |
| LM-5A Neta pactada con tope, derecho a reembolso, convenio de anticipo, indicadores A/B/C | e95f21f | 20261101090000_lm5a_reimbursement_right |
| LM-5B Reintegros Institucionales (conciliación, cuenta corriente, cubo, Excel) | 3da6884 | 20261102090000_lm5b_institutional_reimbursements |
| LM-6 Carencia legal, valor referencial y aporte empresarial; versión solo si cambian los resultados | 5983ae5 | — |
| LM-7 Brecha remuneracional, cobertura del complemento, validación del tratamiento | b462168 | 20261103090000_lm7_remuneration_gap |

## Conceptos que el módulo distingue

1. Carencia legal del subsidio (DFL 44, art. 14) y días subsidiables.
2. Subsidio institucional estimado (ruleset LM-VALOR-2026.3; ESTIMADA mientras no haya liquidaciones definitivas).
3. Valor referencial de la carencia (informativo) y aporte potencial condicionado a obligación.
4. Brecha remuneracional (tope y otras diferencias) y la parte cubierta por obligación o por mantención de remuneraciones.
5. Aporte empresarial devengado (Nómina calculada) y pagado (liquidación definitiva o comprobante); saldo pendiente de pago.
6. Proyectado por recuperar (solo con derecho legal o convenio), recuperado (reintegros) y saldo pendiente de cobro.

## Evidencias

`GPR_RESPALDOS_B0_20261020/lm6_evidencias` (matriz de 15 escenarios) y `lm7_evidencias` (matriz de 12 escenarios + 90977).
Respaldos previos a migrar: `gpr_pre_lm5_20261023_224128_pg18.backup`, `gpr_pre_lm7_20261024_122550_pg18.backup` (con SHA-256).
Banco de regresiones: 42 suites verdes al cierre.

## Pendientes operativos (parámetros y datos; no bloquean otros módulos)

| Pendiente | Efecto mientras falte |
|---|---|
| Validar el tratamiento previsional y tributario de `LICENCIA_MEDICA_COMPLEMENTO_TOPE` (POST /payroll-concepts/:id/treatment-validation, con respaldo SII/SUSESO) | Una liquidación con complemento queda bloqueada (no se paga sin validación) |
| Confirmar el tratamiento de `LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO` (por defecto no imponible) | Se aplica con las marcas por defecto; revisar antes de usar convenios de anticipo |
| Registrar políticas reales: carencia, complemento (base y %), convenios de anticipo con entidades pagadoras | Sin política: aporte $0 y subsidio solo referencial (no recuperable) |
| Cargar `AFP_COMISION_PCT` de septiembre 2026 | Septiembre no se calcula ni se cierra |
| Índices oficiales IPC (INE) | Límite maternal no aplicado (valorización ESTIMADA) |
| Cerrar Nómina para tener liquidaciones definitivas | Valorizaciones con base en el contrato (ESTIMADA) |
| Revalorizar 90977 cuando se requiera la brecha en `gpr` (generará v4; v1–v3 se conservan) | La versión vigente v3 no muestra la brecha |
| Naturaleza del empleador y afiliaciones (CCAF, Ley 16.744) de Imaginadem SpA | La entidad pagadora queda pendiente de resolución |
| Motores de Nómina de Estatuto Docente y APS | Sus licencias se valorizan, pero no se liquidan en GPR |
| Contratos 777 y 8749 con 44 h (sobre el límite Ley 21.561) | Aviso de jornada |
