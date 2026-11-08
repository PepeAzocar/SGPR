# Especificación técnico-funcional de módulos pendientes

Estado: especificación. Honorarios tiene implementada su etapa 1; los otros tres módulos no están implementados.
Fecha: 2026-11-08. Base: rama `fase13-base`.

Reglas comunes a los cuatro módulos:

- Reutilizar lo existente: motor (`payroll-engine`), Clases de Datos bitemporales, nóminas de corrección, circuitos de aprobación, `aprobacion_dos_niveles`, bitácora común, identidad por RUN, alcance por empresa y el generador de archivos `common/file-layout`.
- Las normas, tasas, plazos y formatos oficiales se cargan con su fuente. Este documento no fija valores legales. Antes de construir cada módulo, un responsable debe validar la normativa vigente.
- Desarrollo y pruebas en copias temporales con datos ficticios. Ninguna migración oficial sin autorización expresa.

## 1. Centralización contable

**Alcance.** Generar asientos contables de cada nómina cerrada, corrección, pago extraordinario y lote conciliado; exportarlos al sistema contable; controlar que debe y haber cuadren. No contabiliza dentro de GPR ni reemplaza el ERP.

**Reglas de negocio.**
- Cada concepto se asigna a cuentas por empresa, régimen, estamento y centro de costo, con vigencia. Los campos `debitAccount`, `creditAccount` y `clearingAccount` de `PayrollConcept` sirven de punto de partida, pero no admiten vigencia ni dimensiones.
- La distribución por contrato y centro de costo usa los segmentos del Splitter.
- Devengo y pago se contabilizan por separado. El anticipo se registra como activo o cuenta puente hasta su imputación.
- Una corrección genera asientos solo de su diferencia. Un período contable cerrado no se reabre: el ajuste va al período abierto.
- Un asiento emitido no se edita; se revierte con otro asiento.

**Estructuras.** `cont_plan_cuenta`, `cont_regla` (concepto, dimensiones, cuentas, vigencia, versión), `cont_lote` (origen, período, estado, totales, hash), `cont_asiento`, `cont_linea`, `cont_formato` (reutiliza `file-layout`).

**Dependencias.** Plan de cuentas de cada empresa; formato del ERP; definición contable del anticipo y de los saldos por cobrar; centros de costo completos en contratos (el campo aún admite nulos en contratos antiguos).

**Interfaces.** Mantenedor de reglas con vigencia; simulación de un período; bandeja de lotes con descuadres; descarga del archivo; reversa.

**Controles.** Debe = haber por lote; conceptos sin regla bloquean la emisión; dos niveles; generador distinto de aprobador; hash del archivo; un origen se centraliza una sola vez (índice único).

**Pruebas.** Unitarias de reglas y vigencias; integración con nómina regular y multicontrato; E2E con regular, dos correcciones, anticipo, lote rechazado y reversa.

**Criterios de aceptación.** Suma de asientos igual a la nómina por concepto; ningún concepto sin cuenta; reversa deja saldo cero; archivo aceptado por el ERP en un ambiente de prueba.

## 2. Gestión integral de Honorarios

> Etapa 1 implementada; ver `honorarios-matriz-funcional.md`. Quedan pendientes la emisión oficial de DJ 1879 y Certificado N.º 1 y la segunda etapa (turnos APS, servicios tarifados, ausencias y reemplazos).

**Alcance.** Registro de prestadores, contratos a honorarios, boletas, retenciones, aprobación, pago por lote bancario, y origen de datos para la DJ 1879 y el Certificado N.º 1. Hoy GPR tiene el estamento y contratos relacionados, pero no boletas, retenciones ni pagos.

**Reglas de negocio.**
- La tasa de retención se toma de un parámetro legal con vigencia y fuente, nunca fija en código.
- El honorario no genera liquidación de remuneraciones ni cotizaciones por este flujo. Las obligaciones previsionales del prestador se tratan según la norma vigente que se valide.
- Una boleta se paga una sola vez; una boleta anulada revierte su pago o genera saldo.
- La convivencia con un contrato dependiente de la misma persona se detecta y se informa.

**Estructuras.** `hon_prestador`, `hon_contrato`, `hon_boleta` (número, emisor, bruto, retención, líquido, período, estado, hash del documento), `hon_pago`. Lotes: `banco_lote.sourceType = 'HONORARIOS'` ya está reservado y hoy rechaza la operación. Declaración: implementar el origen `1879` en `tax-declarations`, hoy bloqueado con su motivo.

**Dependencias.** Parámetro legal de retención; definir si las boletas se ingresan manualmente o se importan de una fuente autorizada; expediente digital; diseño técnico DJ 1879 por año tributario.

**Interfaces.** Ficha del prestador; ingreso e importación de boletas; bandeja de aprobación; generación de lote; consolidación anual.

**Controles.** Boleta única por emisor y número; dos niveles; validación de RUT; aprobador distinto de quien ingresa; acceso restringido por empresa.

**Pruebas.** Cálculo de retención por vigencia; boleta duplicada; anulación tras pago; lote con rechazo y reintento; DJ 1879 contra suma de boletas.

**Criterios de aceptación.** La DJ 1879 cuadra con boletas y retenciones; ningún pago doble; Certificado N.º 1 con folio y hash; 1879 deja de estar bloqueada solo cuando exista el origen real.

## 3. Reajustes masivos de remuneraciones

**Alcance.** Aplicar reajustes (IPC, convenio, ley de reajuste del sector público, política interna) sobre sueldos y haberes contractuales, con vigencia futura o retroactiva.

**Reglas de negocio.**
- Afecta el dato maestro (anexo o nueva vigencia), a diferencia de la corrección masiva, que agrega un concepto a una nómina cerrada.
- Tipos: porcentaje, monto, tabla por grado o tramo; con redondeo parametrizado.
- Un reajuste retroactivo produce retroactividades y se paga por nómina de corrección.
- Instrumentos que exigen consentimiento o anexo deben generar el documento correspondiente.
- Los reajustes acumulados por contrato se conservan para no aplicarlos dos veces.

**Estructuras.** `reajuste_lote` (criterios, instrumento, vigencia, estado, simulación), `reajuste_linea` (contrato, valor anterior, nuevo, exclusión), vínculo a `ContractAnnex` y a `IntegrationRetroactivity`.

**Dependencias.** Criterios ya construidos en correcciones masivas; anexos de contrato; gestor documental y firma; escalas de grados y bienios; parámetros legales.

**Interfaces.** Asistente de criterios, simulación con impacto en costo, bandeja de aprobación, generación masiva de anexos y seguimiento de firma.

**Controles.** Dos niveles; simulación vigente al confirmar; un contrato una sola vez por lote; tope configurable con advertencia.

**Pruebas.** Redondeos; multicontrato; retroactivo con período cerrado; doble ejecución; contratos con término en el período.

**Criterios de aceptación.** Nuevo sueldo vigente desde la fecha indicada; retroactivo calculado por diferencias; nada se aplica dos veces; anexos trazables a cada línea.

## 4. Cobertura funcional completa del Código del Trabajo

**Alcance.** Primero, levantar una matriz norma → regla → módulo → prueba que indique qué cubre GPR. Después, cerrar brechas por lotes priorizados. La cobertura se declara por materia y con evidencia, no de forma global.

**Materias a evaluar.** Contrato y anexos; jornada, descansos y horas extraordinarias; remuneraciones y gratificaciones; protección de las remuneraciones y límites de descuentos; feriados; licencias, fuero y derechos parentales; terminación, causales, indemnizaciones y finiquito; regímenes especiales; registro de asistencia; Ley 21.719 cuando trate datos laborales.

**Reglas de negocio.** Cada regla referencia artículo y vigencia. Los cambios legales se versionan. Lo que requiera interpretación jurídica queda marcado para decisión de un responsable.

**Estructuras.** `norma_articulo`, `norma_regla` (vigencia, estado de cobertura, módulo, evidencia) y los modelos propios de cada brecha, por ejemplo `finiquito`, si se confirma la brecha.

**Dependencias.** Asesoría laboral para validar interpretación; catálogo normativo actualizado; manuales del motor y `ct-rules`.

**Interfaces.** Matriz consultable con estado y evidencia; alertas ante cambios normativos.

**Controles.** Una materia solo se marca «cubierta» con prueba automatizada asociada y validación del responsable.

**Pruebas.** Casos por artículo sobre `ct-rules` y el motor; regresión al cambiar una regla versionada.

**Criterios de aceptación.** Matriz completa, con cada norma en estado cubierta, parcial, no aplica o brecha; cada brecha con lote planificado; ninguna afirmación de cobertura sin evidencia.
