# GPR — Matriz de cobertura de mantenedores (2026-11-08)

**Nivel de verificación**
- **E2E+UI**: probado por HTTP real y desde la pantalla, sobre copia temporal de `gpr`.
- **E2E**: ciclo crear / consultar / editar / desactivar / eliminar / historial por HTTP real, en copia temporal.
- **Estático**: revisión de código (controlador + uso en la web); sin ciclo funcional en esta auditoría.

C crear · L listar · B buscar/filtrar · D detalle · E editar · X eliminar · S desactivar/suspender/reactivar · V vigencias · H historial. `—` no aplica por su naturaleza; `✗` falta.

## Previsional y remuneracional por persona

| Mantenedor | C | L | B | D | E | X | S | V | H | Nivel | Regla de baja |
|---|---|---|---|---|---|---|---|---|---|---|---|
| APV / APVC / Cuenta 2 / cotización voluntaria / depósito convenido | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | E2E+UI | Física si nunca se usó; anulación si solo cálculo abierto; bloqueada si cerrada o aprobada |
| Salud (Fonasa/Isapre) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — (obligatoria: se cierra por término o cambio) | ✓ | ✓ | E2E+UI | Física sin liquidaciones; anulación si abiertas; bloqueada si cerradas o aprobadas |
| AFP (afiliación) | ✓ | ✓ | ✗ | ✗ | ✓ | anulación | — | ✓ | ✓ | Estático (E2E previo 40/40; sin cambios) | Solo anulación lógica |
| Cuentas bancarias | ✓ | ✓ | Estático | Estático | ✓ | protegida si se usó en pagos | ✓ | ✓ | ✓ | Estático | Existente |
| Direcciones / Teléfonos | ✓ | ✓ | Estático | Estático | ✓ | ✓ / anulación | ✓ | ✓ | Estático | Estático | Existente |
| Grupo familiar y asignación | ✓ | ✓ | ✓ | ✓ | ✓ | extinción | ✓ | ✓ | ✓ | Estático | Existente |
| Antecedentes complementarios | ✓ | ✓ | Estático | Estático | anulación y recarga | anulación | — | ✓ | Estático | Estático | Existente |
| Imputaciones de haberes/descuentos | ✓ | ✓ | Estático | Estático | ✓ | ✓ | anulación | período | Estático | Estático | Existente |
| Contratos y anexos, eventos, licencias, vacaciones | ✓ | ✓ | Estático | ✓ | ✓ | según proceso | anulación | ✓ | ✓ | Estático | Flujos propios, con guardas de nómina |

## Catálogos (mantenedor genérico: buscar, ver, reactivar, historial con usuario y motivo)

| Catálogos | C/L/B/D/E/X | S | V | H | Nivel |
|---|---|---|---|---|---|
| AFP, instituciones de salud | ✓ | ✓ | ✓ con CHECK en base | ✓ | E2E (AFP también UI) |
| Mutualidad, CCAF, bancos, tipos de cuenta, medios de pago, régimen jurídico, tipos de contrato, estamentos, tipos y motivos de evento | ✓ | ✓ | según catálogo | ✓ | E2E |
| Países, regiones, comunas, nacionalidades, unidades de negocio, divisiones | ✓ | ✓ | según catálogo | ✓ | E2E |
| Catálogos APS y educación con datos en la copia: categorías, instituciones laborales, tipos y niveles de capacitación (técnico y evaluación), tipos de institución y de educación | ✓ | ✓ | según catálogo | ✓ | E2E |
| Catálogos APS y educación sin ciclo: tipos de establecimiento, servicios de salud, profesiones, reglas de duración e instituciones educativas (sin filas en la copia); establecimientos y actividades (no incluidos en la prueba) | ✓ | ✓ | según catálogo | ✓ | Estático |
| Cargos, centros de costo, bandas, profesiones, catálogos de posición | ✓ | ✓ | ✓ | ✓ (historial propio) | Estático |
| Parámetros legales, cuotas sindicales, tablas, fórmulas, secuencias, grupos, acumuladores | ✓ | ✓ | versionados | ✓ | Estático (flujo de aprobación propio) |

## Pendientes conocidos

| Mantenedor | Brecha |
|---|---|
| Reglas de valoración de horas extra (`overtime-valuation-rules`) | Tiene API pero ninguna pantalla |
| AFP (afiliación) | Sin filtro por estado ni botón «Ver» (solo tabla) |
| Catálogos | El motivo es obligatorio en la pantalla; la API lo registra si llega pero no lo exige |
| Pantallas propias fuera del mantenedor genérico | Búsqueda y fechas revisadas solo por código; 22 archivos usan `toLocaleDateString` y algunos pueden restar un día en fechas civiles |
