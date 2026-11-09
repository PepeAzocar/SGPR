# Honorarios: alcance del bloqueo de pagos

## Causa del mensaje

El texto «Pagos bancarios de Honorarios inhabilitados en esta instalación» era un aviso fijo del componente común de las pantallas de Honorarios. No impedía ninguna operación. Aparecía en todas porque se mostraba siempre que el interruptor estaba apagado.

El bloqueo real depende de la variable `HONORARIOS_PAGOS_HABILITADOS` de la API: solo vale como encendido con `true`. No está definida en la instalación, por lo que el interruptor está apagado.

## Operaciones con el interruptor apagado

| Operación | Estado |
|---|---|
| Prestadores, contratos, activación | Disponible |
| Boletas, verificación SII, revisión tributaria | Disponible |
| Informes, entregables y documentos | Disponible |
| Recepción conforme y ministros de fe | Disponible |
| Centros de costos, configuración y responsables | Disponible |
| Generar y consultar nómina de Honorarios | Disponible; no crea lotes |
| Habilitar un honorario | Disponible; deja el honorario apto, no mueve dinero |
| Solicitar y autorizar pago extraordinario | Disponible; el pago exige un lote |
| Simulación de retención y de pago mensual | Disponible; solo lectura |
| Historial, reportes e información DJ 1879 | Disponible |
| Rechazar o anular un lote, consultar un lote | Disponible |
| Registrar respuesta del banco y conciliar | Disponible, solo para un lote que ya estaba cargado al banco |
| Crear lote o reintento | **Protegido** |
| Enviar lote a aprobación | **Protegido** |
| Aprobar lote, niveles 1 y 2 | **Protegido** |
| Generar o descargar el archivo bancario | **Protegido** |
| Registrar la carga al banco | **Protegido** |

Antes de esta revisión el envío a aprobación, la aprobación de nivel 1, el reintento, la descarga y el registro de carga no estaban protegidos para un lote ya existente. No hay lotes en la base oficial, de modo que no se usó esa brecha.

Las validaciones documentales, tributarias, de permisos y de separación de funciones no dependen del interruptor.

## Aviso en pantalla

El aviso aparece solo donde se llega a un pago: inicio del módulo, nómina, pagos extraordinarios, transferencias y preparación de pagos. Las acciones protegidas se muestran desactivadas o se retiran, con su causa y un enlace a los requisitos.

## Preparación de pagos

La opción **Honorarios → Preparación y validación de pagos** (`/honorarios/preparacion-pagos`) muestra por empresa el diagnóstico, los bloqueos bancarios y las simulaciones. Cada requisito indica su estado, situación, acción necesaria y responsable. Solo muestra cantidades, nunca identidades ni datos bancarios.

| Estado | Significado |
|---|---|
| Cumplido | El sistema lo comprobó |
| Pendiente | El sistema detecta que falta |
| Por confirmar | Depende de un antecedente externo que GPR no puede comprobar |

Quedan siempre por confirmar: que el banco acepte el archivo, el criterio tributario de cambio de año, el texto original del Oficio SII N.º 593 y el procedimiento de verificación de boletas.

## Encendido

El encendido es una decisión expresa del administrador de GPR. Requiere definir `HONORARIOS_PAGOS_HABILITADOS=true` y reiniciar la API. Ninguna pantalla lo modifica.
