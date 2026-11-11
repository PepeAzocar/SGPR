# GPR · Libro de Remuneraciones y LRE para Mi DT (LRE-01)

## 1. Normativa y formato oficial revisados (9 y 10 de noviembre de 2026)

| Documento | Versión | Huella / referencia |
|---|---|---|
| Manual de Usuarios LRE (`lre_instrucciones_de_carga.pdf`), DT | **v8.0, marzo 2023** (versión más reciente de su control de versiones) | SHA-256 en el catálogo `DT-LRE-MU-8.0` |
| Suplemento Manual LRE (`articles-119843_recurso_4.pdf`), DT | Enero 2022 | SHA-256 en el catálogo |
| Página oficial del LRE (dt.gob.cl, artículo 119843) | Consultada el 2026-11-09 | Carga masiva CSV/TXT con «;», headers obligatorios, sin columnas adicionales; plazo de 15 días hábiles del mes siguiente al pago |
| Dictamen ORD. N°877/006, de 10-03-2021 | — | Crea el LRE como equivalente electrónico del art. 62 del Código del Trabajo; el libro auxiliar es obligatorio para empleadores con 5 o más trabajadores |

**Versiones posteriores.** No encontré en fuentes oficiales una versión del manual posterior a la 8.0. La DT **no ha publicado códigos LRE para los aportes del empleador de la Ley 21.735**; un proveedor (Buk) los informa transitoriamente en el código 4155, pero ese es un criterio privado. Por eso en GPR quedan PENDIENTES (sin código) y la decisión corresponde a un responsable.

**Discrepancia de plazo.** El Manual (6.1) indica el día 15 del mes siguiente al pago, mientras que la página de la DT indica 15 días hábiles. El Agente Auditor usa el día 15, que es el criterio más estricto.

**Formato aplicado en GPR** (Manual 6.2 y 7):
- Nombre del archivo `rutempleador_aaaamm`, con extensión `.csv` o `.txt`, delimitado por «;».
- Cada concepto tiene un máximo de 40 caracteres.
- Fechas `dd/mm/aaaa`.
- Montos enteros, positivos o cero.
- Decimales con coma solo en 1115, 1116 y 1132.
- Codificación ANSI (Windows-1252).
- Los campos opcionales se dejan vacíos.
- Todas las columnas del formato van en orden: 147 conceptos.

**No verificado** (exige la plantilla descargable de Mi DT, a la que no se accedió):
- El texto exacto de cada encabezado. Se configuró `{nombre}({codigo})` en el catálogo, y cambiarlo exige una nueva versión del catálogo.
- La forma del RUT del empleador en el nombre del archivo. Se usa sin puntos ni guion.

## 2. Catálogo versionado

- La tabla `lre_catalogo` (id `DT-LRE-MU-8.0`) guarda en JSON el contenido completo, con su SHA-256. Un trigger impide modificarlo. Una versión nueva del formato se carga como un catálogo distinto, mediante una migración.
- **Campos:** los 147 del Anexo N°1, con código, nombre, grupo, subgrupo, tipo, tamaño, obligatoriedad y la tabla de validación que corresponda.
- **Tablas oficiales del Anexo N°2:**
  - Causales (21)
  - Regiones (16)
  - Comunas (347)
  - Tipo de impuesto
  - Jornada (21)
  - Discapacidad
  - AFP (8)
  - IPS (111)
  - Fonasa/Isapre (16)
  - AFC
  - CCAF (5)
  - Organismo Ley 16.744 (4)
  - Tramo de asignación familiar (5)
- **Fórmulas de totales del Suplemento** (5201, 5210 a 5240, 5301, 5361, 5362, 5341, 5302, 5410, 5501, 5502, 5564 y 5565). Por ejemplo, 3164 tiene carácter solo informativo y no suma en 5301.

## 3. Aplicación por régimen y empleador (no se presume)

| Régimen (motor GPR) | Decisión por defecto | Fundamento |
|---|---|---|
| Código del Trabajo | **Incluir** | Art. 62 CT y Dictamen 877/006 |
| Estatuto Docente (Ley 19.070) | **Por definir: bloquea la exportación** | Las fuentes oficiales revisadas no lo resuelven; se rige por el Código del Trabajo de forma supletoria según su empleador (corporación municipal, SLEP o particular subvencionado). Requiere decisión jurídica |
| Asistentes de la Educación | **Por definir** | Depende del empleador y de la ley aplicable (19.464 / 21.109). Requiere decisión jurídica |
| APS (Ley 19.378) | **Por definir** | Funcionarios de entidades administradoras municipales. Requiere decisión jurídica |

La decisión se registra por empleador en la ficha LRE (`lre_empleador`), con su fundamento, y queda versionada e inalterable. Los regímenes en EXCLUIR quedan fuera del archivo y se informan en una advertencia. Los que siguen en POR_DEFINIR bloquean la exportación.

## 4. Mapeo de conceptos GPR → LRE (propuesta v1, en BORRADOR hasta su aprobación)

| Concepto GPR | Código LRE | Estado |
|---|---|---|
| SUELDO_BASE | 2101 Sueldo | Propuesto |
| 1010 (horas extras) | 2102 Sobresueldo | Propuesto |
| GRATIFICACION | 2106 Gratificación mensual | Propuesto (si es anual, 2122) |
| ASIGNACION_FAMILIAR (y la retroactiva) | 2311 | Propuesto |
| COLACION / MOVILIZACION | 2301 / 2302 | Propuesto |
| LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO | 2201 | Propuesto; validar |
| AFP + AFP_COMISION | 3141 (10% más comisión) | Propuesto (Suplemento) |
| SALUD / SALUD_ADICIONAL | 3143 / 3144 | Propuesto |
| AFC | 3151 | Propuesto |
| IMPUESTO_UNICO | 3161 | Propuesto |
| APV_A / APV_B | 3155 / 3156 | Propuesto |
| AHORRO_VOLUNTARIO | 3183 | Propuesto; validar |
| RJ_PENSION_ALIMENTOS | 3186 Pensiones de alimentos | Propuesto |
| SIN_* (cuotas sindicales) | 3171 a 3180, según el orden del RUT sindical en 1171 a 1180 | Propuesto |
| AFC_EMPLEADOR | 4151 | Propuesto |
| MUTUAL_BASICA / ADICIONAL / EXTRAORDINARIA / SANNA | 4152 | Propuesto |
| SIS_EMPLEADOR | 4155 | Propuesto |
| LICENCIA_MEDICA_DIAS / SUBSIDIO_REFERENCIAL | Informativo (alimenta 1116; no es un monto del empleador) | Propuesto |
| LICENCIA_MEDICA_AJUSTE / CARENCIA / COMPLEMENTO_TOPE / APORTE_EMPLEADOR | — | **Pendiente** |
| RJ_EMBARGO / RJ_OTRA | — | **Pendiente** (criterio jurídico) |
| APORTE_21735_CCI / CEV / CRP | — | **Pendiente**: sin código oficial de la DT |

Reglas del mapeo:
- Un concepto sin código que afecte el líquido **bloquea la exportación**.
- Un aporte del empleador sin código se informa como advertencia y no entra al archivo. Esto explica la diferencia entre 5410 y el costo del empleador en la conciliación.

## 5. Origen de los datos, sin recálculo

- **Período:** se toman los `PayrollResult` vigentes con estado FINAL de la empresa: la regular y las **correcciones cerradas**, que guardan las diferencias por concepto. Se suman por colaborador y concepto, sin duplicar.
- **Correcciones no cerradas:** quedan fuera del libro y se informan.
- **Liquidaciones bloqueadas por el motor:** son error.
- **Identificación (11xx):**
  - Se toma de las Clases de Datos al corte de cada cálculo (`dataAsOf`): RUT, inicio, término, jornada, AFP, salud, cargas y tramo.
  - Del contrato: la exención del art. 22.
  - Del expediente de finiquito aplicado: la causal.
  - De la ficha LRE del empleador: región, comuna, CCAF, mutual y tipo de impuesto.
- **Supuestos informados:**
  - 1108, 1109, 1118, 1146, 1131 y 1157 se informan como 0 y 1117 queda vacío, porque GPR no registra esos antecedentes.
  - Si no hay días registrados en la liquidación, 1115 se informa como 30, con advertencia.

## 6. Pendientes legales y técnicos

- Aprobar el mapeo: una persona con `payroll.books.approve`, que ADMIN no hereda.
- Completar la ficha LRE del empleador y su decisión por régimen.
- Verificar los encabezados y el nombre de archivo contra la plantilla de Mi DT.
- Definir los conceptos pendientes y los códigos de la Ley 21.735 cuando la DT los publique. Al publicarse, habrá que **rectificar** los meses ya declarados.
- La comuna de prestación se toma por empleador, no por establecimiento.
- Los días de vacaciones (1117) no se informan.

## LRE-02 (11-11-2026): roles, aprobación, ficha, conceptos, archivo y rectificación

**Migración** `20261216090000_lre02_roles_aprobacion` (aditiva; reversión validada en `deploy/recuperacion/revertir_20261216090000_lre02_roles_aprobacion.sql`: esquema y datos idénticos al estado previo).

1. **Roles y circuito del mapeo.** Permiso nuevo `payroll.books.review` (el ADMIN legado no lo hereda). Roles `LRE_ADMIN` (prepara, configura, exporta y registra resultados), `LRE_REVIEWER` (observa o devuelve, no aprueba) y `LRE_APPROVER`. Circuito: guardar borrador → **presentar** (queda la cuenta y el RUN de quien presenta) → revisión opcional → **aprobación** por otra persona: se compara cuenta, correo y RUN, así que una segunda cuenta de la misma persona tampoco aprueba. La base exige preparación previa y aprobador distinto (`lre_mapeo_preparado_distinto`). Bitácora inalterable `lre_mapeo_evento`. **El mapeo v1 sigue en BORRADOR**: nada se aprueba automáticamente. También se crearon los roles de la propuesta del 10-11 (retenciones N1/N2, revisor jurídico, desvinculación N1/N2, pagos extraordinarios N1/N2) y 11 incompatibilidades; ninguno queda asignado por la migración. La asignación es `deploy/seguridad/asignar_aprobadores_lre02.sql` (verifica que cada cuenta exista, esté activa y tenga RUN, que sean personas distintas y que no se violen incompatibilidades; vincula la cuenta ADMIN al RUN de su titular; deja traza en la bitácora de seguridad).
2. **Ficha del empleador.** «Antecedentes que GPR ya registra»: CCAF y organismo Ley 16.744 desde las afiliaciones de la empresa, comuna por coincidencia con la ciudad (a confirmar), regímenes con contratos vigentes. Lo que GPR no registra queda vacío (tipo de impuesto, mutualidad si no consta). Validación de que la comuna pertenezca a la región (Tabla N°4 con las regiones XIV, XV y XVI). **Prestación por establecimiento o colaborador** (`lre_prestacion`, versionada e inalterable): colaborador → establecimiento → ficha del empleador.
3. **Conceptos.** `SIN_2200` es cuota sindical (3171–3180 con el RUT en 1171–1180); con el RUT registrado `100-7` (5 caracteres) la incidencia es **RUT_SINDICAL_INVALIDO** y bloquea la exportación: el RUT no se reemplaza. Los tres `APORTE_21735_*` siguen **sin código oficial verificable** (la DT no publicó códigos para la Ley 21.735); no se agrupan en 4155 (SIS) y el sistema rechaza ese mapeo. Efecto: no se informan y el 5410 queda bajo el costo del empleador por ese monto (advertencia, no bloquea).
4. **Archivo.** Autocomprobación antes de entregar (se relee con las reglas de estructura), verificación local de cualquier archivo (`POST /payroll-books/lre/verify`: encabezados, orden, 147 columnas, CRLF, sin BOM, nombre RUT_AAAAMM, validaciones de forma y cuadratura interna 5201/5302/5501). Nada se envía a la DT. **Pendiente:** contrastar el texto de los encabezados y el nombre con la plantilla descargada de Mi DT (requiere la sesión del empleador).
5. **Regímenes.** La decisión solo se pide para los regímenes con trabajadores; un régimen sin trabajadores en la declaración no bloquea.
6. **Historial.** Resultado en Mi DT con formulario (aceptado, observado, rechazado, rectificación, error), fecha, folio o comprobante y evidencia. Una nueva exportación de un mes ya presentado es una **rectificación** con motivo obligatorio; la anterior se conserva.
7. **Libro de Honorarios**: separado; no es requisito de la exportación.

Pruebas: 37 unitarias del LRE (769 de la API completa) y E2E 100/100 en la copia temporal `gpr_lre02_e2e` (400 colaboradores ficticios).
