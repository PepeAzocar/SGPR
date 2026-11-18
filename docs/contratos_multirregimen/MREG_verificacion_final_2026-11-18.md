# Verificación final MREG-01 a MREG-05, Honorarios y MREG-06 (dotación)

Fecha: 2026-11-18 · Rama `fase13-base` · Base oficial `gpr`: **122 migraciones**.

MREG-06 (dotación) queda implementado, probado y confirmado en Git, pero **sin aplicar ni desplegar**: es una migración nueva y requiere autorización expresa.

## 1. Las cinco alternativas de contratación

| Alternativa | Estado |
|---|---|
| Código del Trabajo | **Operativa**: asistente → formulario vigente → formalización, documentos y nómina |
| Estatuto Docente — Ley 19.070 | **Preparada**: clasificación, datos, revisión y registro incompleto; formalización bloqueada (interfaz y API) |
| Atención Primaria de Salud — Ley 19.378 | **Preparada**: ídem |
| Asistentes de la Educación — Normativa especial | **Preparada**: una sola tarjeta; Ley 19.464 o Ley 21.109 según la naturaleza del empleador, o elección si no está informada |
| Honorarios — Prestación de servicios | **Integrada** (commit `ab25313`): deriva al módulo Honorarios existente |

**Detalle de Honorarios:**
- Conserva el empleador y el prestador. El prestador puede ser un colaborador con contrato vigente o un externo por RUN.
- El regreso al asistente conserva la selección.
- Las personas jurídicas no se registran: GPR no tiene contratos de proveedores.
- La tarjeta solo aparece con permisos de Honorarios. Los permisos de Contratos no dan acceso (la API responde 403).
- No se creó un segundo módulo ni se mezclan las prestaciones con la Nómina laboral.

## 2. Naturaleza jurídica del empleador

- La ficha del empleador (Utilidades → Entidades legales) permite registrarla y mantenerla. Se agregó «Administración delegada (DL 3.166)».
- **No se completó información desconocida:** los 2 empleadores oficiales siguen **sin naturaleza informada**.
- **Bloqueo selectivo:**
  - en los regímenes estatutarios, la revisión exige la naturaleza como **requisito pendiente** e impide formalizar;
  - el asistente enlaza a Entidades legales;
  - el Código del Trabajo no la necesita y no se bloquea;
  - los registros incompletos se pueden guardar.

## 3. Dotación y topes (MREG-06, nuevo)

**Mantenedor** (Regímenes contractuales → Dotación por empleador y régimen):
- registra el total de horas semanales con su vigencia y el acto que la fija;
- las vigencias no se traslapan: para cambiar la dotación se cierra la vigente con motivo;
- aplica el alcance por empleador y deja auditoría;
- solo admite regímenes que tengan topes.

| Régimen | Regla verificada | Comportamiento |
|---|---|---|
| Estatuto Docente, art. 26 | Las horas de contratados no exceden el 20% de la dotación, **salvo** falta de postulantes o de cumplimiento de requisitos en los concursos | **Advertencia** que pide acreditar la excepción. No se convierte en prohibición. |
| APS, art. 14 | Las horas a plazo fijo no exceden el 20% de la dotación; **no se cuentan los reemplazos**; el texto no prevé excepción | **Bloquea** la formalización. Las horas de reemplazo no se suman. |

- **Cálculo del tope:** horas vigentes a la fecha de inicio en la misma modalidad, empleador y régimen, más las nuevas, sobre la dotación vigente a esa fecha.
- **Sin dotación registrada:** la revisión lo informa como pendiente.

## 4. Clasificación de los hallazgos

La revisión entrega cada hallazgo con su nivel:

| Nivel | Efecto |
|---|---|
| Regla verificada (incumplida) | Impide formalizar |
| Requisito obligatorio pendiente | Impide formalizar |
| Requisito condicional pendiente (según modalidad o empleador) | Impide formalizar cuando aplica |
| Regla pendiente de validación jurídica | Informativo |
| Advertencia informativa | Informativo |

- **Borradores:** ningún nivel impide guardar un registro incompleto autorizado.
- **Backend:** un régimen con requisitos de ingreso solo se formaliza desde un registro de contratación del mismo empleador, régimen, persona y modalidad, cuya revisión no tenga hallazgos bloqueantes. Hoy estos regímenes siguen PREPARADOS y se bloquean antes.
- **Prueba en copia** (APS habilitado solo en la copia):

| Intento | Resultado |
|---|---|
| Sin registro | 400 |
| Con requisitos pendientes | 400 |
| Con el registro de otra persona | 400 |
| Con requisitos acreditados | 201 |
| Restituido PREPARADO | Bloqueado otra vez |

  El Código del Trabajo, que no tiene requisitos configurados, no exige registro previo.

## 5. Nómina CT de punta a punta (`test/nomina-ct.functional.mjs`, copias aisladas)

**Recálculo de octubre comparando compilaciones.** Dos copias con los mismos datos: la compilación anterior a MREG (`9cb9e9b`, 117 migraciones) y la actual (122):
- **Resultados idénticos línea por línea:** colaborador, concepto e importe; 49 líneas, misma huella SHA-256; mismos totales por trabajador.
- Ambas difieren por igual del resultado almacenado (37 líneas). Esa diferencia ya existía: proviene de los datos integrados después del cálculo oficial (p. ej., la reintegración retenida de octubre), no de MREG.

**Ciclo completo** (21/21; resultados idénticos con la compilación anterior a MREG):

| Paso | Resultado |
|---|---|
| Contratación CT (900.000, 42 h) e integración | Clase de Datos con sueldo y jornada desde la contratación |
| Cálculo regular | Sueldo 900.000; descuentos 171.360; líquido 728.640. Los demás trabajadores sin cambios. |
| Cierre definitivo del período | Realizado (en la copia) |
| Movimiento retroactivo (sueldo 1.000.000 desde el 15-10, período cerrado) | El Monitor lo identifica para corrección. Clase de Datos: 900.000 hasta el 14-10 y 1.000.000 desde el 15-10. La nómina cerrada no cambia. |
| Nómina de corrección y diferencias | Sueldo de la diferencia 53.333 = 100.000 × 16/30; líquido de la diferencia 43.179. La regular cerrada sigue intacta. |

**Dependencias encontradas:**
- Diciembre no puede cerrarse aún: falta la UF del 31-12-2026, que todavía no está publicada. Por eso el ciclo se probó sobre octubre.
- En la copia se reabrió la ventana de octubre con el mantenedor de calendarios. **No se tocó ningún período oficial.**

## 6. Control de despliegue

| Verificación | Resultado |
|---|---|
| Git | HEAD `ab25313`, más el commit de MREG-06 (sección 8). Commits MREG: `3bdb2b5`, `efb016e`, `90c6275`, `8d1b2a9`, `b827e15`, `5a09f5a`, `85083ba`, `ab25313`. |
| Código fuente vs. compilación desplegada | HEAD compilado aparte = `dist` oficial: 1.070 archivos idénticos ignorando fin de línea, ninguno sin fuente |
| Migraciones | 122 aplicadas; pendiente solo `20261229090000_mreg06_dotacion` (no aplicada, por instrucción) |
| Respaldos permanentes (`C:\Respaldos_GPR`) | SHA-256 correcto en ambos |
| Contratos | 4 contratos oficiales idénticos a los del respaldo previo a MREG-02 (misma huella) |
| Nóminas cerradas | Misma huella; 1 retenido y 8 observados, sin cambios |
| Datos de prueba en la base oficial | 0 usuarios de prueba, 0 registros incompletos |
| Rutas oficiales | Con sesión obligatoria (401 sin credenciales). `/contract-regimes/staffing` aún no existe (MREG-06 sin desplegar); la interfaz lo informa. |
| API oficial | PID 13936. Se reinició fuera de esta sesión desde la última verificación (antes PID 300) y sirve la misma compilación verificada. |

El acceso con sesiones autorizadas se probó en copias: usuarios con contraseña + TOTP, segregación por empleador y perfiles con y sin permiso. No se ingresó a la instalación oficial con credenciales reales.

## 7. Pruebas

| Suite | Resultado |
|---|---|
| Unitarias API | **893/893** |
| Unitarias web | **53/53** |
| `mreg06` (nueva) | **31/31** |
| `mreg05` | 70/70 |
| `mreg01` | 70/70 |
| `nomina-ct` (nueva) | 21/21 |
| Regresión: movimientos · ficha · rutas · cierre | 88 · 56 · 37 · 61 |

Todas sobre copias nuevas con la migración MREG-06 aplicada.

## 8. MREG-06 — archivos y despliegue pendiente

**Archivos:**
- Migración `20261229090000_mreg06_dotacion` y `schema.prisma`.
- API: `contracts/regime-review.ts` y su prueba, `contracts/contract-regimes.ts`, `contracts/contracts.service.ts`, `contracts/dto/create-contract.dto.ts`.
- Web: `HiringClassification.tsx`, `ContractRegimesPage.tsx`.
- Pruebas: `test/mreg06.functional.mjs`, `test/nomina-ct.functional.mjs`, `test/mreg05.functional.mjs` (expectativa del mensaje de dotación).

**Para desplegarlo** (requiere autorización expresa):
1. Respaldo verificado.
2. `prisma migrate deploy`: tabla nueva y una columna; aditiva.
3. Compilación y reinicio de la API.

**Mientras no se despliegue:**
- La interfaz ya visible muestra la sección de dotación como «no publicada por la API».
- La revisión sigue con la advertencia anterior.
- El agrupado de hallazgos aparece cuando la API lo entrega.

## 9. Pendientes para activar cada régimen

| Régimen | Pendientes para formalizar | Pendientes para calcular |
|---|---|---|
| Todos los estatutos | Naturaleza jurídica de cada empleador; dotación registrada (cuando se despliegue MREG-06); plantillas o matrices validadas de sus instrumentos; migración revisada que pase el régimen a OPERATIVO | Motor de cálculo propio, conceptos y fórmulas validadas; hoy figuran como «no implementado» |
| Estatuto Docente | Instrumento de los docentes de SLEP; requisitos de título y antecedentes por función | Componentes del art. 49 y siguientes (tramo, experiencia, asignaciones) |
| APS | Requisitos por categoría (arts. 6 a 9), por verificar uno a uno | Sueldo base por nivel (art. 39) y asignaciones (arts. 25 a 28) |
| Asistentes Ley 19.464 | Validar el Código del Trabajo para el sector particular subvencionado y el DL 3.166 | Reajustes del sector público (art. 4) y conceptos |
| Asistentes Ley 21.109 | Disposiciones de traspaso | Remuneraciones del estatuto |
| Honorarios | Personas jurídicas: no existe un módulo de proveedores | Fuera de la Nómina laboral (el módulo Honorarios ya existe) |

## 10. Despliegue de MREG-06 (2026-11-18, autorizado)

- **Respaldo:** `gpr_pre_mreg06_*.dump` con SHA-256. Se restauró en una copia con los mismos conteos, se aplicó la migración y se ejecutó `mreg06` (31/31) sobre esa copia.
- **Despliegue:** `prisma migrate deploy` en `gpr` (123 migraciones), `nest build` y reinicio de la API (PID 2248).
- **Recuperación:** `dist_ab25313_20261118` y `REVERTIR_MREG06.sql` en `C:\Respaldos_GPR`.
- **Verificación:**
  - `/contract-regimes/staffing` publicada (401 sin sesión);
  - 0 dotaciones registradas, pendientes de que la institución las informe;
  - APS plazo fijo bloqueante y Docente contrata advierte;
  - los mismos 4 contratos y la misma huella de las nóminas cerradas;
  - 1 retenido y 8 observados.
