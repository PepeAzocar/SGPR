# GPR · Biblioteca de formatos de cálculo de haberes (Código del Trabajo) · CT-HAB-01

La biblioteca tiene **un concepto modelo por cada formato de cálculo (F01 a F10)**. Los modelos sirven para **consultar y practicar**: no entran a la nómina. Para crear un concepto propio, el operador **duplica** el modelo, ajusta nombre, parámetros y vigencia, lo **simula con datos ficticios** y solo entonces lo envía a aprobación.

## 1. Dónde está y cómo se usa

| Qué | Dónde en GPR |
|---|---|
| Ver los 10 modelos | **Nómina → Maestro de conceptos de nómina → botón «Biblioteca de formatos (F01–F10)»** |
| Ver la fórmula, las condiciones, el monto base y la cobertura de un modelo | Botón **Ver** del modelo → tabla **Versiones** |
| Copiar un modelo | En el modelo abierto: **«Duplicar concepto»** |
| Practicar sin datos reales | En la versión: **«Simulador ficticio»** (abre **Nómina → Simulador de cálculo** con la versión ya marcada) |
| Parámetros (p. ej. el % de comisión) y tablas de tramos | **Utilidades → Def. Proc. Cálculo → pestañas *Parámetros* y *Tablas*** |
| Registrar novedades reales de un concepto propio ya activo | **Nómina → Ingreso de Haberes** |

**Reglas de los modelos.** Las aplica GPR, y también la base de datos aunque se intente forzarlas:
- Un modelo **no se envía a aprobación ni se activa**. Como máximo pasa a «En prueba», para practicar.
- Un modelo **no recibe novedades reales**: se practica en el simulador, con novedades en memoria.
- Su **código y su clasificación legal están protegidos** (imponible, tributable, formato) y el modelo **no se elimina**. Su descripción sí se puede mejorar.

### Cómo crear un concepto nuevo a partir de un modelo (los 8 pasos)

1. **Ubicar el modelo.** *Maestro de conceptos* → **Biblioteca de formatos** → **Ver** en el formato que corresponde (ver las fichas del §3).
2. **Duplicar.** Clic en **Duplicar concepto** y completar:
   - **Código nuevo:** MAYÚSCULAS, números y `_`; por ejemplo, `BONO_CAJAS_ARMADAS`. El prefijo `MOD_` está reservado.
   - **Nombre:** no puede repetir uno existente, aunque cambien mayúsculas o tildes.
   - **Nuevo monto base:** si el formato lo usa (pesos, %, UF…). Si se deja vacío, se copia el del modelo.
   - **Vigente desde y hasta.**

   Luego **Crear copia en borrador**.
3. **GPR crea el concepto nuevo.**
   - Copia: la clasificación (protegida), la fórmula, las condiciones y la cobertura, con su **versión 1 en Borrador**.
   - **No copia:** novedades, resultados, pagos, simulaciones ni historiales.
   - La duplicación queda en la bitácora de auditoría.
4. **Ajustar, si hace falta.** En la versión 1 (**Editar**) se cambian las condiciones, la cobertura (empleador, estamento, área, cargo, centro de costo) o el parámetro. Para F06 y F07, cree **su propio parámetro o tabla** (ver sus fichas): no reutilice los del modelo.
5. **Simular.** Clic en **Simulador ficticio** → completar un colaborador inventado:
   - período, empleador, Código del Trabajo, tipo de contrato, AFP, salud y gratificación;
   - la **novedad** del concepto si es «por ocurrencia», y la **asistencia** si es F03.

   Luego **Ejecutar simulación**, y comparar con el «Resultado esperado» de la ficha.
6. **A prueba.** De vuelta en el Maestro: **A prueba**. Repetir la simulación con otros casos (bordes, tramos, topes).
7. **Aprobar.** **Enviar a aprobación** → **otra persona** con el permiso **Aprueba** (segregación de funciones).
8. **Activar.** **Activar**. Desde su vigencia, el concepto entra al cálculo. Las novedades reales se registran en *Ingreso de Haberes*.

## 2. Ideas clave antes de empezar (progresión sugerida)

- **Monto base (`MONTO_BASE`).** Es el valor que el operador ajusta sin tocar la fórmula. Puede ser un monto fijo ($), un % del sueldo base, o UF, UTM o ingresos mínimos (con el valor vigente del período).
- **«Por ocurrencia».** El concepto se paga **una vez por cada novedad aprobada** del período. La fórmula lee lo que trae la novedad:
  - `CANTIDAD` (unidades, días, meses);
  - `MONTO_IMPUTADO` (monto informado);
  - `VALOR_UNITARIO`.
- **Proporcional.** El monto se reduce según los días **con contrato** en el mes (ingreso o término a mitad de mes). En el motor actual, **una licencia médica no reduce** estos conceptos; ver la decisión pendiente en el §5.
- **Condiciones.** Una expresión que debe **cumplirse** para pagar. Si falta el dato que la condición necesita, el resultado es **NO VERIFICABLE** y la liquidación se bloquea: GPR nunca supone un 0.
- **Clasificación.** Remuneración (art. 41 CT) significa imponible y tributable. Una devolución de gastos (art. 41 inc. 2) no es imponible ni tributable. La clasificación alimenta sola los **acumuladores** (bases previsional, de salud, AFC y tributable) y la **gratificación del art. 50**.

**Orden recomendado para aprender:**
1. F01 y F05: el monto base, fijo o porcentual.
2. F03: las condiciones.
3. F02 y F04: las novedades por ocurrencia.
4. F08 y F09: los topes con `MIN`.
5. F06: los parámetros.
6. F07: las tablas.
7. F10: las diferencias con `MAX`.

**Caso de ejemplo de las fichas:**
- **Datos del colaborador ficticio:** sueldo $900.000, mes completo, período noviembre 2026, Código del Trabajo, gratificación del art. 50.
- **Comprobación:** el resultado esperado se verificó en la batería CT-HAB-01, con el mismo motor de nómina.

## 3. Fichas por formato

### F01 · Monto fijo mensual — *Asignación de responsabilidad* (`MOD_F01_ASIG_RESPONSABILIDAD`)
- **Qué resuelve:** un monto pactado igual cada mes.
- **Nemotecnia:** *«Fijo y fiel: llega igual cada mes; solo se achica si el contrato no cubre el mes completo.»*
- **Fórmula:** `MONTO_BASE`, con monto base fijo de $50.000 y proporcional.
- **Datos del operador:** el monto. No requiere novedades.
- **Ejemplo:** mes completo → **$50.000**. Ingreso el 11-11 (20 días con contrato) → $50.000 × 20/30 = **$33.333**.
- **Clasificación:** remuneración, imponible y tributable; mensual (integra la base de subsidios). LRE propuesto **2111** (pendiente).
- **Otros conceptos con este formato:** asignación de cargo, de zona pactada, de turno fijo, de antigüedad pactada en monto fijo.
- **Réplica:** duplicar → nuevo monto base. Para que dependa de un estamento o cargo, en la versión 1 → *Cobertura*.

### F02 · Monto fijo por evento — *Aguinaldo de Navidad* (`MOD_F02_AGUINALDO_NAVIDAD`)
- **Qué resuelve:** un pago fijo cada vez que ocurre un hecho (fiestas, nacimiento, matrimonio…).
- **Nemotecnia:** *«Un evento, un pago.»*
- **Fórmula:** `MONTO_BASE` (fijo $60.000), por ocurrencia: una línea por cada novedad «Sí».
- **Datos del operador:** en *Ingreso de Haberes*, la novedad «Sí» con la fecha del evento.
- **Ejemplo:** un evento → **$60.000**. Dos eventos → dos líneas, **$120.000**. Sin novedad → no se paga.
- **Clasificación:** remuneración ocasional, imponible y tributable; **eventual** (no integra la base de subsidios). LRE propuesto **2110** (pendiente).
- **Otros conceptos con este formato:** aguinaldo de Fiestas Patrias, bono por nacimiento, bono por matrimonio, bono de término de conflicto.
- **Réplica:** duplicar → nuevo monto → simular con una novedad (concepto de la copia, fecha del período).

### F03 · Monto fijo condicionado — *Bono de asistencia* (`MOD_F03_BONO_ASISTENCIA`)
- **Qué resuelve:** un bono que se paga completo solo si se cumple una condición.
- **Nemotecnia:** *«Cumple y cobra; falla y cero.»*
- **Fórmula:** `MONTO_BASE` ($30.000), con dos condiciones: `DIAS_AUSENCIA(PERIODO) = 0` y `MINUTOS_ATRASO(PERIODO) = 0`. Sin proporcionalidad: todo o nada.
- **Datos del operador:** el monto y la **declaración de asistencia** del período (Clase de Datos ASI).
- **Ejemplo:**
  - sin ausencias ni atrasos → **$30.000**;
  - 1 día de ausencia o 15 minutos de atraso → **$0**;
  - **sin declaración de asistencia → NO VERIFICABLE: la liquidación se bloquea.**
- **Clasificación:** remuneración, imponible y tributable. LRE propuesto **2113** (pendiente).
- **Otros conceptos con este formato:** bono de puntualidad (solo atrasos), bono por meta cumplida (condición sobre otro indicador), bono de capacitación aprobada (`CURSO_APROBADO('CODIGO', PERIODO)`).
- **Réplica:** duplicar → en la versión 1, *Condiciones* (agregar o quitar). En el simulador, completar «Asistencia del período».

### F04 · Cantidad × tarifa — *Bono por unidad producida* (`MOD_F04_BONO_UNIDAD_PRODUCIDA`)
- **Qué resuelve:** un pago por pieza, caja o unidad.
- **Nemotecnia:** *«Pieza por precio.»*
- **Fórmula:** `CANTIDAD * MONTO_BASE` (tarifa $1.500 por unidad), por ocurrencia.
- **Datos del operador:** la novedad con la **cantidad** de unidades.
- **Ejemplo:** 120 unidades → **$180.000**. Copia con tarifa $1.800 y 120 cajas → **$216.000** (verificado en la interfaz).
- **Clasificación:** remuneración variable (trato, art. 42), imponible y tributable. LRE propuesto **2112** (pendiente). ⚠ Revisar **semana corrida** (§4).
- **Otros conceptos con este formato:** bono por kilo cosechado, por metro instalado, por visita realizada, por ficha atendida.
- **Réplica:** duplicar → **nuevo monto base = tarifa** → simular con la novedad «Cantidad».

### F05 · Base × porcentaje — *Asignación de responsabilidad porcentual* (`MOD_F05_ASIG_RESPONSABILIDAD_PCT`)
- **Qué resuelve:** un monto que es un % del sueldo base y crece con él.
- **Nemotecnia:** *«Si sube el sueldo, sube el bono.»*
- **Fórmula:** `MONTO_BASE`, con reajustabilidad «Porcentaje del sueldo base» de 10 %. Proporcional.
- **Datos del operador:** el porcentaje.
- **Ejemplo:** 10 % de $900.000 → **$90.000**. Ingreso el 11-11 → **$60.000**.
- **Clasificación:** remuneración, imponible y tributable; mensual. LRE propuesto **2111** (pendiente).
- **Otros conceptos con este formato:** asignación de jefatura (15 %), asignación de dirección, bono por idioma (5 %).
- **Réplica:** duplicar → **nuevo monto base = porcentaje** (por ejemplo, 15).

### F06 · Monto comercial × comisión — *Comisión por ventas* (`MOD_F06_COMISION_VENTAS`)
- **Qué resuelve:** un % sobre las ventas, la cobranza o un monto comercial informado.
- **Nemotecnia:** *«Vende y gana: venta por porcentaje.»*
- **Fórmula:** `MONTO_IMPUTADO * MOD_F06_COMISION_PCT / 100`, por ocurrencia. El % es un **parámetro con vigencia** (3 % en el modelo).
- **Datos del operador:** la novedad con el **monto** vendido.
- **Ejemplo:** ventas por $5.000.000 → **$150.000**.
- **Clasificación:** comisión (art. 42 letra c), imponible y tributable. LRE propuesto **2103** (pendiente). ⚠ Revisar **semana corrida** (§4).
- **Otros conceptos con este formato:** comisión de cobranza, comisión por colocación, participación por ventas de sucursal.
- **Réplica:**
  1. *Def. Proc. Cálculo → Parámetros* → crear **su** parámetro (por ejemplo, `COMISION_SALA_PCT`) con su valor y vigencia.
  2. Duplicar el modelo.
  3. En la versión 1 de la copia, cambiar `MOD_F06_COMISION_PCT` por su parámetro en la fórmula.

  **No modifique el parámetro del modelo.**

### F07 · Escala de tramos — *Bono de productividad* (`MOD_F07_BONO_PRODUCTIVIDAD`)
- **Qué resuelve:** el monto depende del tramo en que cae un indicador.
- **Nemotecnia:** *«Escalera: ¿en qué peldaño quedó?»*
- **Fórmula:** `LOOKUP(MOD_F07_TRAMOS_PRODUCTIVIDAD, CANTIDAD)`, por ocurrencia. Tabla: 0–99 → $0; 100–149 → $30.000; 150–199 → $60.000; 200 o más → $100.000.
- **Datos del operador:** la novedad con la **cantidad** (el indicador).
- **Ejemplo:** 99 → **$0**; 100 → **$30.000**; 160 → **$60.000**; 250 → **$100.000**.
- **Clasificación:** remuneración variable, imponible y tributable. LRE propuesto **2113** (pendiente). ⚠ Semana corrida (§4).
- **Otros conceptos con este formato:** bono por cumplimiento de metas por tramo, bono por evaluación de desempeño (nota → monto), bono de calidad.
- **Réplica:**
  1. *Def. Proc. Cálculo → Tablas* → crear **su** tabla con tramos **contiguos**: el último sin tope, sin huecos (un valor sin tramo bloquea el cálculo).
  2. Duplicar el modelo.
  3. En la versión 1, cambiar el nombre de la tabla en la fórmula.

### F08 · Días reconocidos × valor diario — *Bono diario de faena* (`MOD_F08_BONO_DIARIO_FAENA`)
- **Qué resuelve:** un pago por cada día en una condición especial (faena, terreno, turno).
- **Nemotecnia:** *«Días en faena por tarifa diaria, con techo de 30.»*
- **Fórmula:** `MIN(CANTIDAD, DIAS_MES) * MONTO_BASE` ($8.000 diarios; como máximo 30 días), por ocurrencia.
- **Datos del operador:** la novedad con los **días**.
- **Ejemplo:** 22 días → **$176.000**; 35 días informados → se reconocen 30 → **$240.000**.
- **Clasificación:** remuneración variable, imponible y tributable. LRE propuesto **2113** (pendiente). ⚠ Semana corrida (§4).
- **Otros conceptos con este formato:** bono de terreno, bono de turno nocturno por día, bono por día de guardia.
- **Réplica:** duplicar → **nuevo monto base = valor diario**.

### F09 · Reembolso documentado con tope — *Reembolso de gastos laborales* (`MOD_F09_REEMBOLSO_GASTOS`)
- **Qué resuelve:** devolver un gasto hecho por causa del trabajo, acreditado y con un límite.
- **Nemotecnia:** *«Gasta, demuestra y se te devuelve… hasta el tope.»*
- **Fórmula:** `MIN(MONTO_IMPUTADO, MONTO_BASE)`, con monto base de **3 UF** (el valor de la UF del período). Por ocurrencia.
- **Datos del operador:** la novedad con el **monto** y el **N° de boleta o factura**. **Sin documento, GPR no la acepta ni la aprueba.**
- **Ejemplo:** $45.000 → **$45.000**; $500.000 → **3 UF** (con la UF del 30-11-2026: **$123.886**).
- **Clasificación:** **no remuneracional** (art. 41 inc. 2: devolución de gastos), **no imponible ni tributable** mientras sea razonable y esté acreditado. Figura en «Haberes no imponibles» del recibo. LRE propuesto **2306** (pendiente).
- **Otros conceptos con este formato:** reembolso de pasajes, de alimentación en comisión de servicio, de materiales comprados para el trabajo.
- **Réplica:** duplicar → **nuevo tope en UF**. La copia **hereda la exigencia de documento**.

### F10 · Diferencia entre valor correcto y pagado — *Diferencia retroactiva de sueldo* (`MOD_F10_DIFERENCIA_RETRO_SUELDO`)
- **Qué resuelve:** pagar lo que faltó cuando se pagó de menos.
- **Nemotecnia:** *«Lo que debió ser menos lo que fue; nunca negativo.»*
- **Fórmula:** `MAX(0, CANTIDAD * VALOR_UNITARIO - MONTO_IMPUTADO)`, por ocurrencia:
  - `CANTIDAD` = meses;
  - `VALOR_UNITARIO` = valor mensual correcto;
  - `MONTO_IMPUTADO` = total ya pagado en esos meses.
- **Datos del operador:** la novedad con los tres valores.
- **Ejemplo:** 3 × $900.000 − $2.550.000 → **$150.000**. Si lo pagado cubre lo correcto → **$0**.
- **Clasificación:** remuneración, imponible y tributable, **POR VALIDAR** (ver §5). LRE pendiente.
- **Otros conceptos con este formato:** diferencia de asignación, diferencia de reajuste pactado, diferencia de bono mal liquidado.
- **Réplica:** duplicar. **Para meses ya cerrados, prefiera la nómina de corrección** (§5).

## 4. Modelos legales existentes revisados (no se duplicaron ni se reemplazaron)

| Modelo legal | Estado en GPR | Observación |
|---|---|---|
| **Horas extraordinarias** | Existe: el concepto `1010` (novedad por cantidad) y las **reglas de valorización** (divisor mensual y recargo; se administran por la API `/overtime-valuation`, sin pantalla propia). La novedad aprobada llega valorizada | No se tocó |
| **Gratificación art. 50** | Existe: algoritmo legal **CT-02** (25 % de las remuneraciones devengadas, con tope de 4,75 IMM / 12; requiere la modalidad «Art. 50» en el contrato) | Verificado: **un haber imponible nuevo aumenta su base** (F01 de $50.000 → +$12.500 de gratificación, bajo el tope). No se tocó |
| **Semana corrida (art. 45)** | **No implementada** en GPR | Con remuneración **variable diaria** (F04, F06, F07, F08) puede generar el derecho a semana corrida. **Brecha a resolver** antes de usar esos formatos en producción |

## 5. Decisiones pendientes (no resueltas por GPR ni por esta etapa)

1. **Licencias médicas y conceptos fijos.** El sueldo base se ajusta por licencia (`LICENCIA_MEDICA_AJUSTE`), pero los conceptos configurables proporcionales (F01, F05) **no se reducen por licencia**: solo por días con contrato. Hay que definir si los bonos fijos deben ajustarse en los días de licencia.
2. **F10 (retroactivos).** La cotización y el impuesto corresponden al mes **devengado** (LIR art. 46: reliquidación). Para meses ya cerrados, GPR tiene la **nómina de corrección**. El F10 en el mes actual es una simplificación, solo válida si se valida jurídicamente.
3. **Mapeo LRE.** Los códigos de cada ficha son **propuestas**. Cada concepto propio debe agregarse al mapeo LRE (*Nómina → Libros → Configuración LRE*) y aprobarse.
4. **Semana corrida** para los formatos de remuneración variable (§4).

## 6. Garantías técnicas (verificadas con datos ficticios)

Batería CT-HAB-01: **67/67** en una base temporal, con el mismo motor de nómina. Además: API 757/757, web 15/15 y regresión de arquitectura 78/78. Lo verificado:
- **Validación:** los 10 modelos superan la validación de GPR y calculan exactamente lo esperado (casos borde, tramos, topes, proporcionalidad).
- **Clasificación:** marcas imponible y tributable, acumuladores (`HABERES_IMPONIBLES`, `HABERES_NO_IMPONIBLES`, `BASE_TRIBUTABLE`), gratificación del art. 50 y recibo cuadrado (F09 en «No imponibles»).
- **Otros regímenes:** el Estatuto Docente no aplica ningún modelo del Código del Trabajo.
- **Duplicación:**
  - código y nombre únicos, prefijo reservado, vigencia coherente;
  - no copia conceptos legales, novedades, simulaciones ni resultados;
  - auditoría registrada;
  - la copia calcula igual que su modelo, y se prueba, aprueba y activa con el flujo normal.
- **Candados:** los modelos no se aprueban, no se activan, no cambian su clasificación, no se eliminan y no reciben novedades reales (en el servicio y en la base). El documento es obligatorio en F09.

**Cambio técnico menor en el motor, solo para simulación.** En una simulación, las versiones simuladas «por ocurrencia» ahora también se valorizan con su fórmula. Antes, simular un borrador «por ocurrencia» tomaba el monto bruto de la novedad. El cálculo real de nómina no cambia.
