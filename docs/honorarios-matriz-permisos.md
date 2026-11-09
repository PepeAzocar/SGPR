# Honorarios: matriz de permisos, responsables y segregación

**Estado: propuesta para aprobación.** Ningún permiso está asignado. La columna «Responsable» debe completarla GPR/RR.HH. Cada función con «Persona distinta» debe recaer en un RUN diferente.

## Funciones y permisos

| # | Función | Permisos | Puede hacer | Responsable | Rol sugerido | Tipo |
|---|---|---|---|---|---|---|
| 1 | Consulta | `honorarios.view` | Ver contratos, obligaciones y nómina | _Por definir_ | Consulta Honorarios | Lectura |
| 2 | Configuración | `honorarios.config` | Día de pago, inhábiles y plazo de verificación | _Por definir_ | Admin. Honorarios | Administrativa |
| 3 | Registro de contratos | `honorarios.contract.manage`, `documents.manage` | Registrar, modificar, finalizar y anular | _Por definir_ | Operador contratos | Operativa |
| 4 | Activación de contratos | `honorarios.contract.activate` | Activar lo registrado por otro | _Por definir_ | Aprobador contratos | Control |
| 5 | Registro de antecedentes | `honorarios.document.register`, `documents.manage` | Boletas, informes y nómina mensual | _Por definir_ | Operador Honorarios | Operativa |
| 6 | Verificación SII | `honorarios.sii.validate`, `documents.manage` | Validar y revalidar la boleta el día de la autorización | _Por definir_ | Verificador SII | Control |
| 7 | Revisión tributaria | `honorarios.tax.review`, `documents.manage` | Aceptar lo consignado con resolución documentada | _Por definir_ | Revisor tributario | Control |
| 8 | Recepción conforme / Ministro de fe | `honorarios.reception`, `documents.manage` | Solo el funcionario designado, con contrato laboral vigente y autorización formal | _Por definir, por establecimiento_ | Responsable de servicio | Control |
| 9 | Habilitación | `honorarios.enable` | Habilitar con los cuatro requisitos | _Por definir_ | Habilitador pagos | Control |
| 10 | Solicitud extraordinaria | `honorarios.extra.request` | Solicitar pago fuera de calendario | _Por definir_ | Solicitante | Operativa |
| 11 | Autorización extraordinaria N1 | `honorarios.extra.review` | Primer nivel económico | _Por definir_ | Autorizador N1 | Control |
| 12 | Autorización extraordinaria N2 | `honorarios.extra.approve` | Segundo nivel económico | _Por definir_ | Autorizador N2 | Control |
| 13 | Generación de lote | `payroll.bank.generate`, `honorarios.view` | Generar, enviar y reintentar lotes | _Por definir_ | Tesorería operador | Operativa |
| 14 | Aprobación bancaria N1 | `payroll.bank.review`, `honorarios.view` | Revisar lote | _Por definir_ | Tesorería revisor | Control |
| 15 | Aprobación bancaria N2 | `payroll.bank.approve`, `honorarios.view` | Autorizar lote definitivamente | _Por definir_ | Tesorería aprobador | Control |
| 16 | Archivo y conciliación | `payroll.bank.download`, `payroll.bank.reconcile`, `honorarios.view` | Generar archivo, registrar banco y conciliar | _Por definir_ | Tesorería conciliador | Control |
| 17 | Datos bancarios completos | `payroll.bank.sensitive` | Ver número de cuenta completo | _Por definir, mínimo posible_ | — | Sensible |
| 18 | Formatos bancarios | `payroll.bank.format.manage` y, otra persona, `payroll.bank.format.publish` | Configurar y publicar | _Por definir_ | Admin. bancos | Control |
| 19 | Tasa de retención | Parámetros legales, circuito existente | Registrar y ratificar | _Por definir_ | Admin. parámetros | Control |

Además, cada usuario necesita tener asignada su empresa (alcance por empleador) y un RUN registrado. El rol legado ADMIN no ejerce los permisos de control por sí solo.

| 20 | Autorización de ministros de fe | `honorarios.minister.manage` | Autorizar y revocar funcionarios | _Por definir_ | Admin. Honorarios | Control |

## Administración

Las funciones de recepción y activación se asignan y revocan en Honorarios → Configuración → Responsables, con los roles `HON_RECEPTION` y `HON_CONTRACT_ACTIVATION`. Usan el servicio de roles de Seguridad: requieren `security.manage`, aplican incompatibilidades y quedan en la bitácora. Ambos roles se crean sin usuarios.

## Reglas ya exigidas por el sistema

| Regla | Control |
|---|---|
| Activa quien no registró el contrato | Por persona (RUN) |
| Valida o revalida quien no registró la boleta | Por persona |
| Revisa la tributación quien no registró la boleta | Por persona |
| Recibe solo el responsable del contrato, que no puede ser el prestador | Por usuario y persona |
| Habilita quien no registró la boleta ni recibió el servicio | Por persona |
| Extraordinario: solicitante, N1 y N2 distintos | Por persona |
| Lote: generador, N1 y N2 distintos | Por persona |
| Nadie opera sobre su propio honorario | Por persona, en las operaciones de control |

## Incompatibilidades propuestas para aprobar y configurar

El sistema evalúa cada operación, pero conviene impedir además la acumulación de roles en `seg_rol_incompatible`:

| Rol A | Rol B | Motivo |
|---|---|---|
| Operador Honorarios (5) | Verificador SII (6) | Registrar y verificar |
| Operador Honorarios (5) | Revisor tributario (7) | Registrar y aceptar diferencias |
| Operador Honorarios (5) | Habilitador (9) | Registrar y habilitar |
| Responsable de servicio (8) | Habilitador (9) | Recibir y habilitar |
| Autorizador N1 (11) | Autorizador N2 (12) | Dos niveles |
| Solicitante (10) | Autorizadores (11 y 12) | Solicitar y autorizar |
| Tesorería operador (13) | Tesorería revisor o aprobador (14 y 15) | Generar y aprobar |
| Tesorería revisor (14) | Tesorería aprobador (15) | Dos niveles |
| Verificador SII (6) | Tesorería aprobador (15) | La comprobación previa debe ser independiente de la autorización |
| Habilitador (9) | Tesorería aprobador (15) | Habilitar y autorizar el pago |

## Decisiones requeridas

1. Nombrar a la persona titular de cada función, con reemplazante para las de control.
2. Definir los responsables de recepción por establecimiento.
3. Aprobar la matriz de incompatibilidades.
4. Confirmar cuántas personas operarán. Con esta matriz, el mínimo técnico son tres personas por empresa, sin reemplazantes y sin contar a los responsables de recepción si no coinciden con ellas. Se recomienda separar las áreas de Remuneraciones, Control y Tesorería.
