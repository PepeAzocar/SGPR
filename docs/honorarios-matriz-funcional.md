# Honorarios, etapa 1: matriz funcional y pruebas

Fecha: 2026-11-08. Pruebas en la copia temporal `gpr_mant_ensayo`, por HTTP con los controles reales. Tasa de retención, formato bancario, personas nuevas y usuarios de prueba son ficticios.

| Requisito | Implementación | Evidencia E2E |
|---|---|---|
| Identidad única por RUN | Reutiliza `Employee`; alta por el servicio común de Personas, solo si el RUN no existe | RUN inválido 400; mismo RUN no duplica; trabajador existente sin ficha nueva |
| Exclusivo o con contrato laboral | `hon_contrato` es independiente de `Contract` | Prestador sin contrato laboral; dependiente con su contrato laboral intacto |
| Contratos sucesivos sin traslape | Restricción de exclusión en PostgreSQL | Traslape, día de borde, prórroga y SQL directo rechazados; consecutivo aceptado |
| Mantenedor de contratos | Borrador, activar, modificar con motivo, finalizar, anular, versiones | Activa otra persona; documento original obligatorio; historial inmutable; valor no baja de lo comprometido |
| Estructura sin subordinación | Empresa, establecimiento y unidad; sin posición ni contrato laboral | Contrato creado con unidad organizacional |
| Cuatro requisitos | Servicio y trigger de base de datos | Cada falta bloquea por API y por SQL directo; el banco rechaza lo no habilitado |
| Validación SII | `PROCEDIMIENTO_DOCUMENTADO` con referencia y evidencia; GPR no consulta al SII | Método registrado; quien registra la boleta no la valida |
| Recepción conforme | Responsable del contrato, fecha, decisión y evidencia; inmutable | Otro responsable 403; rechazo bloquea con causa |
| Calendario | Día y política de inhábiles por empresa; feriados de `cal_feriado` | Día 5 sábado pasa al lunes siguiente |
| Nómina separada | `hon_nomina`, con habilitados, pendientes, bloqueados, en pago y pagados | Estados y causas verificados |
| Pago extraordinario | Motivo, cuatro requisitos, dos niveles y lote bancario | Solicitante y ADMIN 403; mensual no lo incluye; saldo cero; sin segunda transferencia |
| Retención y líquido | Parámetro `RETENCION_HONORARIOS` por fecha de emisión | Cálculo, retención distinta, boleta que no cuadra y sin tasa vigente |
| Integración bancaria | Lotes `HONORARIOS` del motor existente | Lote, aprobación, archivo, rechazo, reintento y conciliación |
| Remuneración y honorarios | Orígenes distintos, misma cuenta permitida | Dos transferencias independientes a la misma cuenta |
| DJ 1879 | Datos por RUN y mes de pago efectivo | Estado `PREPARADO`; la declaración sigue sin emitirse |
| Trazabilidad y seguridad | Bitácora común, antecedentes protegidos, 11 permisos, alcance por empresa | Antecedente habilitado inalterable; sin permiso o empresa 403 |

| Suite | Resultado |
|---|---|
| E2E Honorarios por API, casos A a F, tributaria, documental y concurrencia | 129/129 |
| Recorrido desde la interfaz, formularios y botones reales | 44/44 |
| E2E pagos, masivas, extraordinarios y DJ | 122/122 |
| Regresión de regularizaciones | 105/105 |
| Regresión de mantenedores | 210/210 |
| Unitarias API | 556/556 |

## Certificación en copia temporal (2026-11-08)

**Error 404.** La API oficial en ejecución se compiló antes de HON-01 y no tiene las rutas `/api/honorarios/*`. La web de desarrollo sí carga el código nuevo. Las pantallas ahora consultan `GET /honorarios/status` y no se muestran operativas si la API o la base no tienen el módulo. Distinguen 404, 403 y falta de conexión.

**Tasas.** Cargadas en la migración con fuente SII: 15,25 % (2026), 16 % (2027) y 17 % (desde 2028).

**Defectos encontrados y corregidos.**
- Dos decisiones simultáneas de aprobación devolvían error 500; ahora una se registra y la otra recibe 409.
- La validación ante el SII no exigía fecha ni contrastar los datos; ahora registra fecha, responsable, evidencia y RUN, número, emisión y bruto constatados.
- No había revalidación antes de liberar el pago; ahora vence según el plazo de cada empresa y se comprueba al generar el lote y en la aprobación final.
- Un documento anulado no bloqueaba; ahora bloquea, también en la aprobación final, y se verifica la huella de los archivos.
- El RUN emisor se tomaba de la ficha sin contrastarlo; ahora se ingresa y debe coincidir. Una boleta anterior al período se rechaza.
- Un cambio de cuenta entre la generación y la aprobación no se detectaba; ahora impide liberar el lote.

## Validaciones pendientes antes de producción

- **Crítica:** falta el criterio tributario para boletas emitidas en un año y pagadas en otro cuando la tasa difiere; ver la sección de cambio de año.
- La validación ante el SII es manual: no hay integración y no se detecta una anulación posterior entre verificaciones.
- La carga inicial de tasas debe ratificarse con el procedimiento de parámetros legales.
- Los cinco días configurables solo habilitan la generación del lote; la autorización final exige una comprobación del mismo día.
- Falta el formato real del banco pagador y asignar los permisos `honorarios.*` y `documents.manage`.
- Una boleta sin retención del receptor queda bloqueada hasta su revisión tributaria; no tiene un flujo propio.
- Sin pagos parciales. Sin obligaciones previsionales del prestador. La DJ 1879 y el Certificado N.º 1 dependen de especificaciones oficiales. Falta prueba de carga.

## Cambio de año (2026-11-08)

GPR distingue cuatro fechas: período del servicio, emisión de la boleta, pago programado y pago efectivo. El pago efectivo, informado por el banco, define el período de retención y el año de la DJ 1879.

| Escenario | Comportamiento | ¿Requiere asesoría? |
|---|---|---|
| Servicio y boleta de diciembre, pago en diciembre | Tasa del año; sin revisión | No |
| Servicio de diciembre, boleta y pago en enero | Tasa de enero, por la emisión | Confirmar como regla general |
| Boleta de diciembre, pago en enero, tasas distintas | Se bloquea hasta revisión documentada; la boleta no cambia | **Sí, antes de operar** |
| Boleta de diciembre, pago en enero, misma tasa | Sin revisión; retención y DJ en el año de pago | Confirmar |
| Retención consignada distinta de la tasa | Se registra lo consignado y se bloquea hasta revisión o reemplazo | Según el caso |
| Boleta sin retención del receptor (PPM del emisor) | Bloqueada hasta revisión | Sí |
| Ejecución bancaria en un año distinto del programado | La fecha efectiva define retención y DJ | Confirmar |

Fuentes revisadas: el SII publica la [escala por año](https://www.sii.cl/destacados/boletas_honorarios/aumento_gradual.html) y señala la [tasa vigente en el año comercial respectivo](https://www.sii.cl/preguntas_frecuentes/declaracion_renta/001_140_3611.htm). El Oficio SII N.º 593 de 2024, conocido por una [fuente secundaria](https://www.circuloverde.cl/cual-es-el-tratamiento-de-boletas-de-honorarios-emitidas-anticipadamente-al-pago-de-la-remuneracion/), sitúa la retención y la DJ 1879 en el período de pago. No se pudo revisar su texto original ni encontrar una regla sobre la tasa en este caso.

Estado: funciona en copia temporal; **no está listo para producción** mientras siga abierta la validación crítica.

## Reorganización integral (2026-11-08)

Honorarios es un grupo de primer nivel con 11 opciones. Migración `20261207090000_honorarios_integral`, probada solo en copia.

| Requisito | Implementación | Evidencia |
|---|---|---|
| Ministro de fe | Selector desde Gestión de Personas; contrato laboral dependiente vigente, autorización formal en `hon_ministro_autorizacion` y distinto del prestador; se revalida al emitir | Sin contrato, sin autorización, vencido, revocado y autoaprobación rechazados |
| Centros de costos | `hon_imputacion` con historial; varios centros solo con regla expresa y suma 100 % | Inexistente, no vigente, suma distinta y sin regla rechazados |
| Expediente Digital | `hon_documento` vincula `gd_documento` a contrato, obligación, período y tipo; no duplica archivos | Documento ajeno o de otro contrato rechazado |
| Vista integral | Ficha del prestador y contrato con documentos, ministro, imputaciones, pagos e historial | API e interfaz |
| Pagos reales | Interruptor apagado | Lote y autorización rechazados |

Resultados: API 187/187; interfaz 59/60 automáticas y el menú confirmado por inspección directa; pagos 122/122; regularizaciones 105/105; mantenedores 210/210; unitarias 565/565.

Los contratos sin ministro deben designarlo antes de solicitar activación. Para emitir la recepción, el ministro necesita una cuenta vinculada a su ficha, el permiso `honorarios.reception` y su autorización formal.
