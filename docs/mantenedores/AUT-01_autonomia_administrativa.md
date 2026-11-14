# AUT-01 — Revisión final de la autonomía administrativa de GPR

Fecha: 2026-11-14 · Base: MNT-01 (`abace23`) y su cierre (`b85b660`) · Rama `fase13-base`.
Objetivo: administrar mantenedores, parámetros, importaciones y permisos **íntegramente desde la interfaz**, sin
intervenciones técnicas posteriores.

Alcance de los cambios:
- Solo se corrigieron defectos demostrados.
- No se reconstruyeron módulos.
- No hubo migraciones.
- La base oficial `gpr` no se modificó: 0 permisos MASTERDATA asignados, 38 roles, 6 usuarios y 115 migraciones, igual que antes de la revisión.

## 1. Resultado por actividad

| # | Actividad | Resultado | Evidencia |
|---|---|---|---|
| 1 | Asignar, modificar y revocar los 57 permisos MASTERDATA desde Seguridad → Define Roles y perfiles | **Cumple, tras corregir D1 y D2** | Grilla área × operación; el cambio rige en la siguiente solicitud, sin reiniciar; la bitácora registra antes y después |
| 2 | Procedimiento seguro para el administrador inicial | **Cumple** (§3) | Nadie puede autoasignarse privilegios; la recuperación local no otorga roles ni permisos |
| 3 | Los 57 mantenedores accesibles según el permiso | **Cumple** | Administrador 57/57 con todas sus operaciones; consulta 57/57 solo lectura; operador 23 |
| 4 | Importación: plantilla, validación, errores y confirmación | **Cumple, tras corregir D4 y D5** | 47/47 mantenedores importables recorren el ciclo completo |
| 5 | Plantillas con los códigos válidos de los catálogos relacionados | **Cumple, tras corregir D3 y D5** | Cargos, Profesiones, Especialidades, Establecimientos (APS y lugares de trabajo) y Centros de costo |
| 6 | Registros nuevos visibles de inmediato en los selectores | **Cumple, tras corregir D6** | Verificado en la API y en la interfaz |
| 7 | Búsqueda, filtros, paginación, orden y exportación | **Cumple** | Excel y CSV en los 57; exportación de los resultados filtrados; respeta el alcance por empresa |
| 8 | Sin autorización no se crea, edita, elimina, importa ni exporta | **Cumple** | 798 intentos de escritura de usuarios sin permiso rechazados; operador limitado a su área; rutas alternativas cerradas |
| 9 | Auditoría con usuario, fecha, acción, objeto y cambios | **Cumple, tras corregir D7** | Alta y modificación auditadas en los 47 mantenedores importables, también por rutas alternativas |
| 10 | Pruebas con administrador, operador limitado y consulta | **Cumple** | `test/autonomia.functional.mjs` 80/80 en copia aislada |

Notas sobre las cifras:
- **Actividad 3:** el operador ve 23 mantenedores: los 17 de su área (Cargos, posiciones y profesiones), donde opera, y los 6 de Estructura organizacional, solo en consulta.
- **Actividad 8:** los 798 intentos corresponden a 7 operaciones × 57 mantenedores × 2 perfiles (consulta y sin permisos).
- **Actividad 9:** también se registran la eliminación definitiva, la eliminación por el endpoint oficial, las cargas y todo cambio de roles.

## 2. Defectos demostrados y corregidos

| # | Defecto (cómo se demostró) | Corrección |
|---|---|---|
| D1 | **Roles y perfiles ocultaba 9 de los 13 módulos de permisos.** La pantalla mostraba una lista fija de 5 módulos. Los permisos de Gestión documental, Firma electrónica, Licencias médicas, Feriados, Asignación familiar, Certificados, Portal, Estructura y otros no podían asignarse desde la interfaz. | La pantalla lista todos los módulos que entrega la API, con su denominación (`pages/permissionModules.ts` y su prueba). |
| D2 | **No se podían crear roles desde la interfaz.** Sin roles nuevos, un perfil «operador de mantenedores» o «consulta» exigía mezclar permisos en roles existentes o una intervención técnica. | «Nuevo rol»: código, denominación y descripción. El rol nace **sin permisos**. Además: «Editar» (denominación y descripción; el código no cambia) y «Bitácora» por rol. Rutas nuevas: `POST /security/roles`, `PATCH /security/roles/:id` (security.manage) y `GET /security/roles/:id/audit` (security.view). Eventos `ROL_CREADO` y `ROL_MODIFICADO`. La grilla MASTERDATA (área × operación) muestra cuántos permisos se otorgarán y cuántos se revocarán antes de guardar. |
| D3 | **Las hojas de referencia de las plantillas ofrecían empresas y registros fuera del alcance del usuario.** Por ejemplo, la hoja «Ref Empresa» incluía DEMO-GPR para un usuario de LE-001, en 20 plantillas. La carga los rechazaba después. | Las hojas de referencia listan solo las empresas del alcance del usuario y los registros de esas empresas o comunes. |
| D4 | **Especialidades: una fila sin profesión pasaba la validación y fallaba al confirmar** (409). | En el registro: `requiredCols` (profesión obligatoria) y `colLabels` (la columna se llama «Profesión»). El error se informa en la vista previa. |
| D5 | **Centros de costo: la plantilla pedía «Identificador interno» del responsable.** Era imposible de completar desde la interfaz y habría expuesto datos personales. Las columnas APS mostraban nombres técnicos (`communeId`…). | El responsable se excluye de la plantilla y se asigna en el formulario. Las columnas APS usan denominaciones en español (Comuna, Tipo de establecimiento, Entidad administradora, Servicio de salud, División). |
| D6 | **Un registro creado mientras la pantalla estaba abierta no aparecía en los selectores al reabrir el formulario** hasta recargar la página. Creado en otra ventana o importado: lo demostró la familia ocupacional ZZ-AUT-FAM1 en el formulario de Cargos. | Los selectores se recargan cada vez que se abre el formulario de alta o edición. |
| D7 | **Un alta por una ruta alternativa (`POST /api/BANKS`) se ejecutaba sin registrarse en la bitácora.** La bitácora de catálogos interpretaba la URL cruda. | La bitácora usa la ruta canónica que Nest atiende, igual que los guards y el alcance por empresa. |

No se modificaron: el modelo de datos, los permisos existentes ni las asignaciones de roles.

## 3. Procedimiento: administrador inicial y administradores adicionales

### Reglas que el sistema hace cumplir

Las reglas se aplican por persona, según su RUN, en todas sus cuentas:
- Nadie se asigna roles a sí mismo. Solo puede **quitarse** roles, nunca agregarlos.
- Nadie amplía los permisos de un rol que posee. Sí puede retirarlos.
- Nadie modifica su propia cuenta en empresas, vínculo, identidad, desbloqueo ni MFA.
- No existe ningún procedimiento para otorgar privilegios fuera de la interfaz. La recuperación local (`RECUPERAR_CLAVE_ADMIN.bat` / `seg:recuperar`) solo genera clave temporal, desbloquea, restablece MFA y asigna empresas, todo auditado. **No puede asignar roles ni permisos** (lo verifica la prueba).
- Importar y exportar exigen el permiso MASTERDATA explícito. El ADMIN legado no los obtiene implícitamente.

> **Actualización IDN-01 (cierre):** administrar Seguridad exige identidad **VERIFICADA**. El paso 0 es que el administrador inicial ejecute la verificación excepcional local (`recovery-cli --verificar-inicial`). Los administradores posteriores se crean sin roles de Seguridad, se verifican con «Verificar identidad» y solo entonces reciben `SYSTEM_ADMIN`. Quien fue verificado por el administrador inicial no puede elevarlo. Ver `docs/seguridad/IDN-01_identidad_habilitacion_administrativa.md`.

### Pasos cuando solo existe `admin@gpr.local` (ADMIN legado)

1. **Crear los roles.** En Seguridad → **Define Roles y perfiles** → **Nuevo rol**, crear, por ejemplo:
   - `MAESTROS_ADMIN`: administrador de mantenedores.
   - `MAESTROS_OPERADOR`: operador de un área.
   - `MAESTROS_CONSULTA`: consulta.
2. **Asignar sus permisos.** En cada rol, **Administrar** → grilla MASTERDATA → marcar las casillas → **Guardar permisos**:
   - «Toda la fila» marca las 7 operaciones de un área.
   - «Administrar parámetros sensibles» se requiere además para escribir en AFP, salud, mutualidades, cajas, regímenes, tablas legales y empresas.
   - El administrador inicial puede hacerlo porque no posee esos roles.
3. **Habilitar un segundo administrador**, que debe ser **otra persona**. En Seguridad → **Definición y control de usuarios** → nueva cuenta:
   - Tipo OPERADOR, con su RUN real.
   - Empresas de su alcance.
   - Rol `SYSTEM_ADMIN`, que incluye Seguridad.
   - En su primer ingreso, la persona enrola su segundo factor (MFA).
4. **El segundo administrador asigna los roles** a las demás personas y, si corresponde, también al administrador inicial: control de cuatro ojos.
5. **Revisar el procedimiento.** Desde ese momento, toda ampliación de privilegios la hace un administrador distinto del beneficiado. Para revisarlo se usan dos vistas: «Bitácora» de cada rol y el historial de cada usuario.

### Riesgo residual (organizacional)

`admin@gpr.local` no tiene RUN registrado, así que el sistema no puede detectar que esa misma persona cree una segunda cuenta a su nombre con otro correo.

Recomendaciones:
- El segundo administrador registra el RUN del titular de `admin@gpr.local`.
- El alta de cada cuenta OPERADOR se coteja con la identidad verificada de la persona.
- Se revisa periódicamente el evento `USUARIO_CREADO` en la bitácora de seguridad.

## 4. Instrucciones: administrar permisos desde la interfaz

Todas las operaciones se hacen en Seguridad → **Define Roles y perfiles** y requieren `security.manage`.

- **Crear un rol:** «Nuevo rol», luego «Crear rol». El rol nace vacío.
- **Otorgar permisos:** «Administrar», marcar las casillas, revisar el aviso «Cambios por guardar: N a otorgar, M a revocar» y pulsar «Guardar permisos».
- **Modificar o revocar:** desmarcar las casillas y guardar. El cambio rige en la siguiente acción del usuario, sin reiniciar ni volver a ingresar.
- **Asignar el rol a una persona:** Seguridad → Definición y control de usuarios → la cuenta → marcar el rol → guardar. Lo hace otro administrador, nunca el mismo beneficiado.
- **Auditar:** «Bitácora» del rol muestra fecha, usuario, alta y cada permiso otorgado (+) o revocado (−).

Ejemplos de perfiles:

| Perfil | Permisos |
|---|---|
| Administrador de mantenedores | Las 8 filas completas + «Administrar parámetros sensibles» (57 permisos) |
| Operador de un área (p. ej. Cargos, posiciones y profesiones) | Consultar, Crear, Modificar, Importar, Exportar de esa fila (+ Consultar de las áreas que solo necesita ver) |
| Consulta | Columna «Consultar» de las 8 áreas |

## 5. Instrucciones: importar registros desde la interfaz

Requisitos de permisos del área: **Importar** (que exige también **Crear**) y, para actualizar, **Modificar**.

1. Entrar al mantenedor, por cualquiera de dos vías:
   - Utilidades → Parámetros del sistema → **Mantenedores y parámetros** → área → mantenedor.
   - Su pantalla propia, por ejemplo Cargos o Centros de costo.
2. **Importar Excel** → **1. Descargar plantilla oficial**. La plantilla trae:
   - la hoja «Datos»: encabezados y una fila de ejemplo, que se borra;
   - la hoja «Instrucciones»: columna, si es obligatoria y el formato admitido;
   - una hoja «Ref …» por cada catálogo relacionado, con sus códigos válidos, denominación y estado, y solo los de las empresas de su alcance.
3. Completar una fila por registro:
   - Las referencias se indican por **código**.
   - Las asociaciones múltiples se separan con «;», por ejemplo las competencias de un cargo: `COMP-01; COMP-02`.
   - Las fechas van como AAAA-MM-DD.
4. Elegir la modalidad:
   - **Crear**: un código existente se informa como error.
   - **Crear y actualizar**: un código existente se actualiza; una celda vacía no cambia el valor.
5. Subir el archivo. La **vista previa** informa:
   - columnas no reconocidas y obligatorias faltantes;
   - cada fila con su acción (CREAR / ACTUALIZAR / ERROR) y sus errores, por ejemplo: código inexistente o inactivo, empresa fuera de alcance, fecha inválida, obligatorio vacío.
6. Marcar la **confirmación** y pulsar **Importar**:
   - Cada fila se procesa por el servicio oficial del mantenedor, con las mismas validaciones, bitácora y permisos.
   - Las filas con error se omiten.
7. Consultar el resultado en **Bitácora de cargas**: quién, cuándo, filas creadas, actualizadas y fallidas.

No admiten importación masiva, por su sensibilidad (se mantienen registro a registro): entidades legales, regímenes jurídicos, AFP, instituciones de salud, mutualidades, cajas de compensación, categorías APS, reglas de duración de capacitación, indicadores económicos y tabla del impuesto único.

## 6. Pruebas

Las pruebas se ejecutaron en copias aisladas restauradas del respaldo de `gpr` de hoy; la suite de Estructura usó la copia validada de la empresa de demostración. Cada suite corrió en su propia copia; las copias se eliminaron al terminar.

| Suite | Resultado |
|---|---|
| **`test/autonomia.functional.mjs` (nueva, AUT-01)** | **80/80** |
| `test/mnt01-cierre.functional.mjs` | 67/67 |
| `test/master-data.functional.mjs` | 62/62 |
| `test/org-delete-http.functional.mjs` | 42/42 |
| `test/org-structure.functional.mjs` (copia de la empresa de demostración) | 54/54 |
| Unitarias API (vitest) | 819/819 |
| Web (vitest, incluye `permissionModules.test.ts`) | 20/20 |

Contenido de la suite AUT-01, todo por la API que usa la interfaz:
- Administrador inicial: crea los roles, asigna sus permisos y habilita a un segundo administrador.
- El segundo administrador crea las cuentas de administrador de mantenedores, operador limitado, consulta y sin permisos.
- Intentos de autoasignación y de ampliar un rol propio, que el sistema rechaza.
- Revocación con efecto inmediato y bitácora con antes y después.
- Capacidades de los 57 mantenedores por perfil.
- 798 denegaciones, más las del operador fuera de su área.
- Ciclo completo de importación en los 47 mantenedores importables.
- Hojas de referencia comparadas con el catálogo vigente y con el alcance.
- Selectores inmediatos.
- Exportación Excel y CSV de los 57.
- Auditoría de alta, modificación, eliminación y rutas alternativas.
- Ninguna respuesta 5xx en 1.640 solicitudes.

Verificación en la interfaz, sobre la copia aislada:
- Como segundo administrador: alta del rol, otorgamiento de 8 permisos con la grilla, revocación de 1, bitácora del rol y mensaje de segregación de funciones al intentar ampliar SYSTEM_ADMIN.
- Formulario de Cargos: la familia ocupacional creada en otra ventana aparece al reabrirlo.

## 7. Integración

- Sin migraciones: los cambios son solo de código.
- API compilada y reiniciada (puerto 3000).
- La web (Vite) toma los cambios al recargar.
- Base `gpr`: sin cambios.
- Ningún permiso se concedió automáticamente.
- **Pendiente humano:**
  - crear los roles y asignar los permisos MASTERDATA siguiendo el §3;
  - registrar el RUN del titular de `admin@gpr.local`.
