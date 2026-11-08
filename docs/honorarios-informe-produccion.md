# Honorarios: informe de preparación para producción

Fecha: 2026-11-08. Rama `fase13-base`. Base oficial `gpr`: 99 migraciones, Honorarios habilitado técnicamente con pagos inhabilitados. No se ejecutaron pagos reales ni declaraciones.

**Dictamen:** apto para una **activación controlada** cuando se cierren las condiciones de la sección 6. No apto todavía para operar pagos reales.

## 1. Referencia normativa

| Fuente | Qué aporta | Estado de revisión |
|---|---|---|
| Oficio SII N.º 593, 26-03-2024 | Boleta emitida antes del pago: la retención y la DJ 1879 siguen al período de pago | Citado por [fuente secundaria](https://www.circuloverde.cl/cual-es-el-tratamiento-de-boletas-de-honorarios-emitidas-anticipadamente-al-pago-de-la-remuneracion/). **El texto original debe adjuntarse al expediente**: no se pudo descargar desde sii.cl |
| [Calendario SII](https://www.sii.cl/destacados/boletas_honorarios/aumento_gradual.html) | 15,25 % (2026), 16 % (2027), 17 % (2028) | Revisado |
| [Pregunta frecuente SII](https://www.sii.cl/preguntas_frecuentes/declaracion_renta/001_140_3611.htm) | Tasa vigente en el año comercial respectivo | Revisado |

El oficio no resuelve por sí solo la tasa cuando emisión y pago caen en años con tasas distintas. Esos casos siguen bloqueados.

## 2. Fechas separadas

| Dato | Origen en GPR |
|---|---|
| Período de prestación | Período de la obligación |
| Fecha de emisión | Boleta registrada y constatada |
| Pago programado | Calendario de la empresa |
| Fecha de pago efectivo | Informada por el banco; obligatoria para Honorarios |
| Período de retención | Mes del pago efectivo |
| Año tributario | Año del pago efectivo + 1 |

## 3. Estado por funcionalidad

| Funcionalidad | Estado |
|---|---|
| Ficha única por RUN, prestador exclusivo y dependiente con honorarios | **Operativa** en copia |
| Contratos, versiones y rechazo de superposición | **Operativa** en copia |
| Cuatro requisitos, sin excepciones, en API, base y aprobación final | **Operativa** en copia |
| Calendario día 5, inhábiles por empresa y nómina separada | **Operativa** en copia |
| Pago extraordinario con dos niveles, sin duplicación mensual | **Operativa** en copia |
| Retención, líquido y conservación de lo consignado | **Operativa** en copia |
| Lotes, doble aprobación, archivo, reintento y conciliación | **Operativa** en copia, con formato ficticio |
| Datos de apoyo para DJ 1879 | **Operativa** en copia; no es una declaración |
| Migración y despliegue en `gpr` | **Aplicado** el 2026-11-08 |
| Pagos bancarios de Honorarios | **Inhabilitados** por `HONORARIOS_PAGOS_HABILITADOS` |
| Asignación de responsables y permisos | **Pendiente**: ver `honorarios-matriz-permisos.md` |
| Formato real del banco pagador | **Pendiente** de documentación técnica |
| Ratificación de las tasas cargadas | **Pendiente** |
| Texto original del Oficio 593 en el expediente | **Pendiente** |
| Carga masiva de la respuesta del banco | **Pendiente**: hoy se registra línea a línea en pantalla; ver sección 5 |
| Boleta de un año pagada en otro con tasa distinta | **Bloqueada** hasta resolución documentada |
| Retención consignada distinta de la tasa | **Bloqueada** hasta resolución o reemplazo |
| Boleta sin retención del receptor (PPM del emisor) | **Bloqueada** hasta resolución |
| Validación automática con el SII | **No disponible**: procedimiento manual documentado |
| Emisión de DJ 1879 y Certificado N.º 1 | **Bloqueada** hasta especificaciones oficiales |
| Pagos parciales y obligaciones previsionales del prestador | **Fuera de alcance** de esta etapa |

## 4. Motor bancario y duplicados

| Verificación | Resultado |
|---|---|
| Honorarios no crea transferencias ni archivos propios | Revisión de código: toda la creación y cambio de estado de transferencias está en `bank-payments`; `honorarios` solo le entrega orígenes |
| Doble aprobación, archivo, evidencia y conciliación | Mismo circuito de los demás lotes |
| Una transferencia viva por obligación | Índice único en base; probado con SQL directo |
| Solo se transfiere lo habilitado y por el líquido exacto | Trigger en base; probado |
| Extraordinario y mensual | Comparten la misma clave: el mensual no vuelve a pagar |
| Rechazo y reintento | Vuelve a estar disponible una sola vez; probado |
| Simultaneidad | Lotes, decisiones, habilitaciones y solicitudes: un solo resultado, sin error interno |
| Remuneración y honorarios del mismo RUN | Orígenes y lotes independientes; probado |

## 5. Certificación y carga

Copias temporales de `gpr`, datos y tasas de prueba según corresponda, código final. Evidencia en `GPR_RESPALDOS_B0_20261020/mant_evidencias`.

| Suite | Resultado | Evidencia |
|---|---|---|
| Honorarios por API | 129/129 | `hon_report.json` |
| Recorrido completo desde la interfaz | 44/44 | `hon_ui_report.json` |
| Carga | 11/11 | `hon_carga_report.json` |
| Pagos, masivas, extraordinarios y DJ | 122/122 | `pagos_report.json` |
| Regularizaciones | 105/105 | `reg_report.json` |
| Mantenedores | 210/210 | `mant_report2.json` |
| Unitarias | 556/556 | Ejecución de Vitest |

**Prueba de carga:** 2.000 prestadores ficticios, una nómina y un lote, en equipo local. Antecedentes sembrados por SQL; flujo por HTTP real.

| Operación | Tiempo |
|---|---|
| Consultar nómina | 0,8 s |
| Generar lote, tres solicitudes simultáneas | 13,2 s |
| Aprobación final con revalidación de 2.000 | 6,0 s |
| Generar archivo | 0,2 s |
| Respuesta del banco, 10 bloques de 200 | 4,5 s |
| Conciliar | 0,2 s |
| Consultar nómina pagada | 1,3 s |

Resultado: 2.000 transferencias, total exacto, un solo lote pese a la simultaneidad y sin duplicados. **Límites:** un usuario, equipo local, sin red real. La respuesta del banco se probó en bloques de 200; la pantalla actual exige marcar cada línea, lo que no es práctico para grandes volúmenes. La comprobación SII del mismo día es manual, por boleta: en esta prueba se simuló por SQL y define la capacidad operativa real.

## 6. Condiciones para la activación controlada

1. Autorización expresa para activar `HONORARIOS_PAGOS_HABILITADOS=true`.
2. Matriz de permisos aprobada, con responsables nombrados.
3. Tasas ratificadas y Oficio 593 original incorporado.
4. Resolución de asesoría tributaria para cambios de año; mientras tanto, esos casos permanecen bloqueados.
5. Formato del banco pagador cargado, publicado y probado con archivo de ensayo del banco.
6. Definir quién realiza la comprobación SII diaria y si es viable por volumen.
7. Primer ciclo piloto con pocas personas y conciliación completa antes de ampliar.

## 7. Plan de activación propuesto

Respaldo verificado; migración; comparación de datos antes y después; compilación y reinicio de la API; comprobación de las cuatro opciones; asignación de permisos; piloto. Reversión: restaurar el respaldo antes de registrar movimientos; después, anular por los flujos del sistema.

## 8. Habilitación técnica (2026-11-08)

- Respaldo: `gpr_pre_hon01_20261108_205641_pg18.backup`, con SHA-256 y verificado por restauración.
- Migración: solo `20261205090000_honorarios_etapa1`; de 98 a 99.
- Huellas idénticas en 26 grupos: nóminas, liquidaciones, contratos, personas, cuentas, documentos, pagos, previsión, parámetros previos, permisos y bitácoras.
- Nuevas filas de la migración: 12 permisos sin asignar, 5 categorías documentales y 3 tasas.
- API compilada y reiniciada; las rutas de Honorarios existen y exigen sesión.
- Validación en copia de `gpr` ya migrada, con `admin@gpr.local` y clave JWT aleatoria: cuatro opciones operativas, sin «Módulo no habilitado», aviso de pagos inhabilitados, búsqueda por RUN sin duplicar ficha. No hubo sesión real en la API oficial.
