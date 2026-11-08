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
| E2E Honorarios, casos A a F | 89/89 |
| E2E pagos, masivas, extraordinarios y DJ | 122/122 |
| Regresión de regularizaciones | 105/105 |
| Regresión de mantenedores | 210/210 |
| Unitarias API | 537/537 |
| Pantallas en navegador contra la copia | Contratos, obligación, nómina, extraordinarios y configuración |

## Limitaciones

- No hay integración con el SII: la validación es un registro documentado. Tampoco se detecta una boleta anulada después ante el SII.
- La tasa de retención no está cargada. Debe registrarse en Parámetros legales con su fuente. Falta validar si la vigencia corresponde a la fecha de emisión, que es el criterio implementado.
- La boleta prevalece si difiere en hasta un peso de la retención calculada; una diferencia mayor bloquea. Las boletas sin retención del receptor no están contempladas.
- Cada obligación se paga completa: no hay pagos parciales.
- Las obligaciones previsionales propias del prestador no están modeladas.
- La DJ 1879 y el Certificado N.º 1 dependen de las especificaciones oficiales.
- El traslape se controla por persona entre todas las empresas.
- La copia tiene pocos registros; falta una prueba de carga.
