# Fase 14 — Caso funcional: Asignación por Calidad de Atención

Caso **ficticio** para demostrar que el administrador de GPR crea, configura, simula, aprueba
y liquida un concepto nuevo sin modificar el código fuente. Se probó en una **base temporal**
(copia de `gpr`). **No está activado en la nómina real.**

## 1. Definición del concepto (Maestro de conceptos de nómina)

| Campo | Valor |
|---|---|
| Código / denominación | `ASIG_CALIDAD_ATENCION` — Asignación por Calidad de Atención |
| Naturaleza / clasificación | Haber imponible y tributable |
| Periodicidad / régimen | Mensual / Código del Trabajo |
| Clase de Datos relacionada | IND (Indicadores institucionales) |
| Origen del beneficio | Política institucional — instrumento: resolución ficticia N° 0001 |
| Responsable | Jefatura de Atención de Público (ficticia) |
| Monto proyectado / presupuesto | $4.500.000 anual / $6.000.000 |
| Financiamiento / centro de costo presupuestario | Programa de Calidad de Atención (ficticio) / CC-ATENCION |

## 2. Versión 1 (cobertura, reajustabilidad, condiciones y fórmula)

- **Cobertura:** régimen Código del Trabajo y centro de costo CC-ATENCION.
- **Reajustabilidad:** monto fijo de $250.000. La fórmula lo usa como `MONTO_BASE`.
- **Divisor configurable:** el parámetro del operador `DIVISOR_CALIDAD`, igual a 30 según el acuerdo ficticio.
- **Días computables (configurables en la fórmula):** días con contrato en el período menos los días de licencia.

Todas las condiciones deben cumplirse. Cada una consulta solo Clases de Datos:

| Código | Condición | Expresión |
|---|---|---|
| REGIMEN_CT | Régimen Código del Trabajo | `REGIMEN_JURIDICO(FIN_PERIODO) = 'CODIGO_TRABAJO'` |
| CONTRATO_VIGENTE | Contrato vigente | `CONTRATO_VIGENTE(FIN_PERIODO) = 1` |
| CC_ATENCION | Centro de costo beneficiado | `PERTENECE_CC('CC-ATENCION', FIN_PERIODO) = 1` |
| SIN_LICENCIA | Sin licencia médica en el período anterior | `TIENE_LICENCIA(PERIODO_ANTERIOR) = 0` |
| SIN_ATRASOS | Sin atrasos en el período | `MINUTOS_ATRASO(PERIODO) = 0` |
| RECLAMOS_50 | Reclamos del establecimiento −50 % o más respecto del mes anterior | `REDUCCION_RECLAMOS('CC-ATENCION', PERIODO) >= 50` |

Fórmula: `MONTO_BASE * (DIAS_CONTRATO(PERIODO) - DIAS_LICENCIA(PERIODO)) / DIVISOR_CALIDAD`, con redondeo al peso.

## 3. Datos ficticios (integrados por el Servicio de Integración)

Los reclamos de CC-ATENCION fueron 40 en septiembre y 18 en octubre de 2026, una reducción de 55 %. Cada colaborador tiene un sueldo de $900.000.

| Colaborador | Situación |
|---|---|
| E1 | Cumple todas las condiciones |
| E2 | Ingresó el 16-10-2026 |
| E3 | Tuvo una licencia médica del 14 al 18-09-2026 |
| E4 | Tiene 35 minutos de atraso en octubre |
| E5 | No tiene declaración de asistencia de octubre |
| E6 | Pertenece al centro de costo CC-ADMIN |

## 4. Simulación (versión en prueba, mismo motor que la nómina, sin escribir liquidaciones)

| Colaborador | Resultado | Monto | Motivo |
|---|---|---|---|
| E1 | ELEGIBLE | $250.000 | 250.000 × 30 / 30 |
| E2 | ELEGIBLE | $125.000 | 250.000 × 15 / 30 (proporcional) |
| E3 | NO ELEGIBLE | — | No cumple: sin licencia médica en el período anterior |
| E4 | NO ELEGIBLE | — | No cumple: sin atrasos en el período |
| E5 | NO VERIFICABLE | — | No hay declaración de asistencia de 2026-10 |
| E6 | NO ELEGIBLE | — | Fuera de la cobertura (centro de costo) |

El resultado de la simulación fue:
- **Beneficiarios:** 2.
- **Costo:** $375.000 en el período, que proyecta $4.500.000 al año y queda dentro del presupuesto de $6.000.000.
- **Distribución:** todo el costo corresponde a CC-ATENCION y al Programa de Calidad de Atención.

Cada simulación queda registrada. Una segunda simulación, con reclamos de octubre corregidos a 25 (reducción de 37,5 %), dejó 0 beneficiarios. Sus diferencias respecto de la anterior fueron una variación de −$375.000 y que E1 y E2 pasaron de ELEGIBLE a NO ELEGIBLE.

## 5. Aprobación, liquidación de prueba y auditoría

- **Flujo:** borrador → prueba → simulación → aprobación (queda registrado el usuario) → activación.
- **Liquidación de prueba:**
  - E1 recibe $250.000 y E2 $125.000 como haber imponible. La AFP de E1 se calcula sobre $1.150.000 (sueldo más asignación).
  - Los excluidos no reciben la asignación.
  - La liquidación de E5 queda bloqueada para cierre y pago por el antecedente faltante. No es una liquidación definitiva incompleta.
- **«Detalle del cálculo» (auditoría):** para cada colaborador muestra la cobertura y las 6 condiciones con su resultado y los antecedentes consultados. También muestra las variables, el monto base, la operación y el redondeo, y la conciliación sin diferencias.

## Reproducción

Prueba de integración: `prueba_calidad.mjs` (16/16), ejecutada sobre una base temporal restaurada desde un respaldo de `gpr`. Usa solo datos ficticios y valores no normativos: el monto, el divisor y el indicador son del ejemplo, no valores legales.
