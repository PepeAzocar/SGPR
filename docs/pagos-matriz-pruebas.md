# Matriz de pruebas: pagos, correcciones masivas y declaraciones juradas

Fecha: 2026-11-08. Todas las pruebas de integración corrieron en la copia temporal `gpr_mant_ensayo`, por HTTP con los controles de acceso reales. Formatos, factores, usuarios y conceptos de prueba son ficticios.

| Suite | Resultado |
|---|---|
| Unitarias API (61 archivos, incluye 25 nuevas) | 514/514 |
| E2E pagos, masivas, extraordinarios y DJ | 122/122 |
| Regresión de regularizaciones | 105/105 |
| Regresión de mantenedores | 210/210 |
| Compilación TypeScript API y web | Sin errores |
| Pantallas en navegador contra la copia | Lotes, detalle, formatos, masivas, extraordinarios y DJ |

| Requisito | Evidencia en E2E |
|---|---|
| Formato versionado, publicado por otra persona y con fuente técnica | Sin fuente 400; misma persona 403; publicada inmutable en BD; editar abre v2 |
| Lotes por empresa, banco, proceso y fecha | Lote duplicado rechazado; lotes independientes por nómina regular, corrección y extraordinario |
| Validación de montos, duplicados y pagos realizados | Monto igual al líquido; índice único de transferencia viva; diferencia negativa no se transfiere |
| Sin repetir diferencias de correcciones | El lote de la corrección N° 2 paga solo su diferencia; BD impide duplicar |
| Dos niveles y segregación | Generador, otra cuenta del mismo RUN, ADMIN y nivel equivocado: 403 |
| Archivo solo después de aprobar | API 409 y BD lo rechaza; hash verificable; archivo inmutable; descarga auditada |
| Estados del banco y evidencia | Carga, respuesta individual, rechazo, ejecución, devolución y conciliación con evidencia obligatoria |
| Reintentos sin duplicar | Solo lo rechazado, con aprobación completa y una sola vez |
| Protección de datos | Cuenta enmascarada sin permiso; descarga con permiso; eventos sin número de cuenta; sin empresa asignada 403 |
| Correcciones masivas | Tratamiento sin validar 400; simular no persiste; Excel prevalidado; resultado igual a simulación; regular intacta; segunda aplicación excluida |
| Extraordinarios y anticipos | Devengado, anticipado y saldo separados; haber y descuento una sola vez; sin imputar en período cerrado |
| DJ 1887 y Certificado N.º 6 | Sin factores no avanza; total igual a la suma real; dos niveles; certificados con folio y hash; desfase detectado; rectificatoria |
| DJ 1879 | Bloqueada con su dependencia; no simula datos |
| Flujo de pagos anterior | Autorización 410; BD impide pagar por los dos flujos |

## No cubierto

- Formatos reales de bancos, diseño oficial de la DJ 1887 y factores oficiales: no se cargaron porque requieren la documentación de cada institución.
- Volumen de gran organización: la copia tiene 6 colaboradores. Falta una prueba de carga.
- Certificado N.º 6: se emite como contenido estructurado con folio y hash; falta contrastarlo con el modelo oficial y producir el documento imprimible.
- Criterio de grupo definido y selección de establecimiento: implementados, sin ejecución E2E porque la copia no tiene grupos ni establecimientos.
