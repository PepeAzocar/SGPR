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
| E2E Honorarios por API, casos A a F, tributaria, documental y concurrencia | 114/114 |
| Recorrido desde la interfaz, formularios y botones reales | 41/41 |
| E2E pagos, masivas, extraordinarios y DJ | 122/122 |
| Regresión de regularizaciones | 105/105 |
| Regresión de mantenedores | 210/210 |
| Unitarias API | 547/547 |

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

- **Crítica:** ninguna fuente oficial revisada define qué fecha determina la tasa si emisión y pago caen en años distintos. GPR usa la emisión, consistente con el emisor del SII, y advierte el caso. Requiere confirmación de asesoría tributaria.
- La validación ante el SII es manual: no hay integración y no se detecta una anulación posterior entre verificaciones.
- La carga inicial de tasas debe ratificarse con el procedimiento de parámetros legales.
- Los cinco días de validez de la verificación son un valor inicial configurable, a confirmar.
- Falta el formato real del banco pagador y asignar los permisos `honorarios.*` y `documents.manage`.
- La boleta prevalece si difiere en hasta un peso; no se contemplan boletas sin retención del receptor.
- Sin pagos parciales. Sin obligaciones previsionales del prestador. La DJ 1879 y el Certificado N.º 1 dependen de especificaciones oficiales. Falta prueba de carga.

Estado: funciona en copia temporal; **no está listo para producción** mientras siga abierta la validación crítica.
