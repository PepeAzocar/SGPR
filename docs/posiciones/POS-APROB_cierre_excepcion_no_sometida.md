# POS-APROB: cierre de la excepción «No sometida» para contratar

**Fecha:** 2026-12-04
**Estado:** preparado y **desactivado**. El sistema funciona igual que hoy hasta que se active.

## 1. Regla

Para celebrar un contrato, la posición debe tener una versión **APROBADA** y vigente a la fecha de inicio del contrato. Esa versión debe haber pasado por documento de origen, revisión, aprobación y firma.

Desde DOC-02 había una excepción transitoria: las versiones históricas en estado **NO_SOMETIDA** seguían sirviendo para contratar, con una advertencia. Este cambio permite cerrar esa excepción.

## 2. Alcance

| Situación | Excepción abierta (hoy) | Excepción cerrada |
|---|---|---|
| Contrato nuevo en una posición con versión APROBADA vigente | Permitido | Permitido |
| Contrato nuevo en una posición con solo versiones NO_SOMETIDA | Permitido, con advertencia | **Bloqueado** |
| Cambio de posición de un contrato hacia una posición sin versión aprobada | Permitido, con advertencia | **Bloqueado** |
| Edición de un contrato vigente que no cambia de posición (fechas, jornada, etc.) | Permitido | Permitido |
| Contratos ya celebrados | Sin cambios | Sin cambios |

Mensaje de bloqueo: *«La posición X solo tiene la versión histórica N, no sometida a aprobación: regularícela (documento de origen, revisión, aprobación y firma) antes de usarla en un contrato»*.

## 3. Cambios técnicos

Sin migración ni cambios en la base de datos.

- `apps/api/src/positions/position-rules.ts`:
  - `operativeVersion(…, { allowLegacy })` informa en `legacyBlocked` la versión que bloquea.
  - `legacyPositionVersionsAllowed()` lee el interruptor.
- `apps/api/src/positions/positions.service.ts`: `hiringCheck` aplica el interruptor y entrega el mensaje propio.
- `apps/api/src/positions/position-rules.spec.ts`: 4 pruebas nuevas. La suite de la API queda en 1017/1017.
- `apps/api/.env.example`: variable documentada, comentada.

## 4. Situación en `gpr` al 2026-12-04 (consulta de solo lectura)

Solo DEMO-POS-SG-001 tiene una versión aprobada (v17). Las otras 15 posiciones quedarían bloqueadas para contratos nuevos:

- **Con contratos activos** (siguen operando, pero no admiten contratos nuevos hasta regularizarse):
  - POS-002: 1 contrato
  - POS-003: 2 contratos
  - TEST-POS-001: 1 contrato
- **Sin contratos:**
  - POS-001
  - DEMO-DIRSAL
  - DEMO-POS-EDU-JEFE-UTP
  - las 9 posiciones DEMO-POS-COL-(MET|PAT|VAL)-(COORD|DIR|SUB)

## 5. Activación

Hacerla cuando las posiciones que se seguirán usando estén regularizadas.

1. Verificar el estado con la consulta del punto 7 (todas las posiciones en uso deben aparecer como `OK`).
2. Compilar la API con este cambio (`nest build`) y respaldar antes el `dist` vigente, como en los despliegues anteriores.
3. Agregar esta línea en `apps/api/.env`:
   `POSITION_REQUIRE_APPROVED=on`
4. Reiniciar la API.
5. Probar en la interfaz:
   - Un contrato nuevo en una posición sin aprobar debe mostrar el mensaje de bloqueo.
   - Uno en DEMO-POS-SG-001 debe pasar la validación de posición.

## 6. Reversión

Sin pérdida de datos: quitar la línea o poner `POSITION_REQUIRE_APPROVED=off`, y reiniciar la API.

## 7. Consulta de verificación

Ejecutarla desde `apps/api`:

```
node q-tmp.cjs "SELECT CASE WHEN bool_or(v.\"approvalStatus\"='APROBADA') THEN 'OK' ELSE 'BLOQ' END, p.code, (SELECT count(*) FROM \"Contract\" c WHERE c.\"positionId\"=p.id AND c.\"isActive\") AS activos FROM \"Position\" p LEFT JOIN \"PositionVersion\" v ON v.\"positionId\"=p.id GROUP BY p.id, p.code ORDER BY 1, p.code"
```

## 8. Pendiente de decisión

- **Salida controlada para urgencias.** Por ejemplo, una autorización excepcional con doble firma y registro en la bitácora. No está implementada: con el interruptor encendido, no hay forma de saltarse la regla.
- **Validación legal.** El requisito es un control interno de dotación y presupuesto. Que la ley lo exija es una interpretación pendiente de validar.
