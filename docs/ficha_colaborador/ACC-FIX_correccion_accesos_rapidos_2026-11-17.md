# ACC-FIX — Corrección integral de los accesos rápidos de la Ficha del Colaborador

Fecha: 2026-11-17 · Rama `fase13-base` · Sin migraciones (`gpr` sigue en 117) · Sin cambios de datos.

## 1. Diagnóstico

### 1.1 Origen del «Error 404» en Información asociada (causa verificada)

Se reprodujo con la versión de la API anterior al despliegue de FICHA-ACC/MOV-01, compilada desde el
commit `3580641` y ejecutada sobre una copia aislada (`gpr_tmp_acc`) como el mismo usuario
administrador real (ADMIN con alcance LE-001).

| Paso | Hecho comprobado |
|---|---|
| 1 | Al abrir la ficha, «Información asociada» llama a `GET /api/employees/:id/context?rut=…` para validar a la persona. |
| 2 | La API anterior no tenía esa ruta. Express responde un **404 con una página HTML** (`<pre>Cannot GET /api/employees/…/context</pre>`), no con JSON. |
| 3 | El cliente web (`api/client.ts`) solo sabía leer cuerpos JSON. Al no poder leer el mensaje, quedaba con el texto genérico **«Error 404»**. |
| 4 | `PersonRelatedAccess` reconocía la «API desfasada» solo si el mensaje empezaba con `Cannot `. Con «Error 404» lo trató como error **bloqueante** y deshabilitó **los 11 accesos**, incluidos los 5 que ya funcionaban (Domicilio, Teléfonos, Desvinculación, Registro Bancario y Retenciones Judiciales). |

Ese es exactamente el síntoma informado: accesos visibles que no abren y «Error 404» en la sección.

La API vigente (desplegada a las 20:39 del mismo día) ya incluye la ruta. Con ella, los 11 accesos
funcionaban para las 6 personas de la copia. Igual quedaba un defecto real que podía repetirse ante
cualquier desfase entre la web y la API: el cliente **no distinguía**:

- un 404 de **ruta inexistente** (API de otra versión: HTML «Cannot GET»);
- un 404 de **recurso inexistente** (`{"message":"Persona no encontrada"}` en JSON).

### 1.2 Otros hallazgos del diagnóstico

| Hallazgo | Evidencia |
|---|---|
| Domicilio, Teléfonos y Contratos entregaban datos a un usuario de **otro empleador** que modifica el `employeeId` en la URL. | Prueba D de la regresión: 200 con 1 registro (antes de la corrección). |
| La ficha misma (`GET /employees/:id`) se entregaba fuera del alcance. | 200 para el usuario de otra empresa. |
| «Abrir Control de Capacitación» llegaba al módulo **sin filtrar por la persona**. | `/aps-training-years` mostraba todos los controles. |
| Un error transitorio de conexión al validar el contexto bloqueaba todos los accesos hasta cambiar de persona. | El efecto solo se reejecutaba al cambiar de ficha. |

Los demás destinos ya validaban el alcance (403) y filtraban por persona: Grupo Familiar, Historial
Laboral, Desvinculación, Registro Bancario, Retenciones Judiciales, Licencias Médicas y Honorarios.

## 2. Correcciones aplicadas

| Archivo | Cambio |
|---|---|
| `apps/web/src/api/client.ts` | `parseErrorBody` lee el cuerpo como texto e interpreta JSON o HTML. Marca `routeMissing` en el 404 de **ruta** inexistente, con un mensaje legible y nunca «Error 404». El 404 de **recurso** conserva el mensaje del servidor. Nueva función `isRouteMissing(e)`. |
| `apps/web/src/components/PersonRelatedAccess.tsx` | Ruta inexistente: solo se deshabilitan los 6 accesos que dependen del contexto, con un mensaje que los nombra, y los demás siguen operando. Bloquean todo: 401, 403, 404 de recurso y 409. Sin conexión o 5xx no bloquean los accesos independientes. Se agregan el botón «Reintentar» y el aviso «Validando la persona…». |
| `FichaAccesses.tsx`, `HonorariosPage.tsx` | Usan `isRouteMissing` en lugar de comparar el texto `Cannot`. |
| `apps/api/src/common/security/person-visibility.ts` (nuevo) | `assertPersonVisible`: **el mismo criterio** que el contexto de la ficha. 404 si la persona no existe; 403 si sus relaciones están solo en empresas fuera del alcance. Una persona aún sin relaciones sigue visible, igual que en la ficha. |
| `employee-addresses.service.ts`, `employee-phones.service.ts` | Consultas, altas, correcciones y anulaciones exigen que la persona sea visible. |
| `contracts.service.ts` (`findAll`) | Solo entrega contratos de empresas del alcance (`scope.where('legalEntityId')`). Con `payroll.scope.global` no hay restricción. |
| `aps-employee-training-years.service.ts` | La consulta por persona exige que sea visible. |
| `employees.controller.ts` (`GET /employees/:id`) | La ficha de una persona fuera del alcance responde 403. |
| `ApsTrainingYearsPage.tsx` + `FichaAccesses.tsx` | Con `?employeeId=` desde la ficha, el Control de Capacitación se filtra a la persona y preselecciona el funcionario al crear. Incluye «Ver todos». |

No se tocó lo siguiente:
- cálculo de Nómina;
- procedimientos de Honorarios;
- aprobaciones;
- datos;
- estructura de la base (no hubo migraciones).

No se creó ningún módulo nuevo ni se reconstruyó la ficha.

## 3. Resultado por acceso

| Acceso rápido | Ruta de destino (API / pantalla) | Módulo existente | Problema encontrado | Corrección aplicada | Prueba efectuada | Estado final |
|---|---|---|---|---|---|---|
| Domicilio | `GET /employees/:id/addresses` (modal) | Sí | Bloqueado por el 404 mal interpretado; sin control de alcance. | Lectura del 404 de ruta; `assertPersonVisible` en consulta y escritura. | Navegador: abre, persona y RUN correctos, 1 domicilio, retorno. API: 200 en alcance, 403 fuera. | **Operativo y verificado** |
| Teléfonos | `GET /employees/:id/phones` (modal) | Sí | Igual que Domicilio. | Igual que Domicilio. | Navegador y API, incluido un alta desde otra empresa → 403. | **Operativo y verificado** |
| Grupo Familiar | `GET /family-group/employees/:id/members` (modal) | Sí | Bloqueado por el 404. | Lectura del 404 de ruta. | Navegador: 1 integrante. API: 200 / 403. | **Operativo y verificado** |
| Historial Laboral | `GET /employees/:id/labor-history?rut=` (modal) | Sí (MOV-01) | Bloqueado por el 404. | Lectura del 404 de ruta. | Navegador; API: 200, RUN manipulado → 409, otra empresa → 403, sin mezclar personas. | **Operativo y verificado** |
| Contratos | `GET /contracts?employeeId=` (modal) y `/contracts?employeeId=` (pantalla) | Sí | Bloqueado por el 404; la lista no aplicaba el alcance. | Lectura del 404 de ruta; filtro por empresas del alcance. | Navegador: modal → «Gestionar en el módulo» → pantalla con solo el contrato N° 777 → «Volver a la ficha» reabre el acceso. API: 1 de 4 contratos, 0 para otra empresa. | **Operativo y verificado** |
| Capacitación | `GET /aps-employee-training-years?employeeId=` (modal) y `/aps-training-years?employeeId=` (pantalla) | Parcial: solo existe el Control de Capacitación APS (Ley 19.378); no hay módulo general | Bloqueado por el 404; pantalla del módulo sin filtro; sin control de alcance. | Lectura del 404 de ruta; filtro por persona en la pantalla; `assertPersonVisible`. | Navegador: modal (vacío informativo) → módulo filtrado → retorno. API: 200 / 403. | **Operativo y verificado** (solo APS; falta el módulo general, ver §5) |
| Desvinculación | `GET /separations/cases?employeeId=` (modal) | Sí | Bloqueado por el 404. | Lectura del 404 de ruta. | Navegador: «Sin expedientes» (vacío informativo). API: 200 / 403. | **Operativo y verificado** |
| Registro Bancario | `GET /employee-bank-accounts?employeeId=` (modal) | Sí | Bloqueado por el 404. | Lectura del 404 de ruta. | Navegador: 4 cuentas de la persona. API: 200 / 403. | **Operativo y verificado** |
| Retenciones Judiciales | `GET /judicial-retentions/orders?employeeId=` (modal) | Sí | Bloqueado por el 404. | Lectura del 404 de ruta. | Navegador: «Sin obligaciones registradas». API: 200 / 403. | **Operativo y verificado** |
| Licencias Médicas | `GET /medical-leaves?employeeId=` (modal) | Sí | Bloqueado por el 404. | Lectura del 404 de ruta. | Navegador: 1 licencia. API: 200 / 403. | **Operativo y verificado** |
| Honorarios | `GET /honorarios/providers/:id`, `/honorarios/obligations?employeeId=` (modal) y `/honorarios/contratos/:id` (pantalla) | Sí | Bloqueado por el 404. | `isRouteMissing`. | Navegador: modal → «Abrir contrato» (contrato N° 1 de la persona) → retorno. API: 200 / 403. Separado de los contratos laborales. | **Operativo y verificado** |

Clasificación final:

- **Operativos y verificados:** los 11. Capacitación cubre solo el régimen APS.
- **No disponibles por módulo inexistente:** ninguno. La capacitación general (no APS) **no existe** en GPR: el acceso lo informa y no lo simula.
- **Pendientes por error no resuelto:** ninguno.
- **Restringidos por autorización:**
  - Para un usuario de otro empleador, la ficha y los 11 destinos responden 403 y la interfaz muestra «El colaborador no pertenece a las empresas de su alcance».
  - Con el administrador real (ADMIN con alcance LE-001), Registro Bancario responde 403 para las 2 personas sin relación laboral. Es la regla vigente de ese módulo (exige contrato en el alcance) y no se modificó.

**¿Se resolvió el error 404?** Sí. Su causa era el 404 HTML de la ruta `/employees/:id/context`,
que no existía en la API anterior. El cliente lo leía como «Error 404» bloqueante. Ahora:

- con la API vigente no hay 404;
- ante una API desfasada se informa qué falta y solo se deshabilitan los accesos que dependen de esa ruta.

## 4. Pruebas

| Prueba | Resultado |
|---|---|
| Unitarias API (incluye `person-visibility.spec.ts`, 7 casos) | **859/859** |
| Unitarias web (incluye `api/client.test.ts`, 6 casos) | **50/50** |
| Tipos (`tsc`, API build y web) | Sin errores |
| Regresión `apps/api/test/ficha-accesos-rutas.functional.mjs` (nueva) | **37/37** sobre `gpr_tmp_acc`. Cubre contexto 200/401/403/404/409, 404 de ruta frente a recurso, destino de cada acceso con filtro por persona, filtro efectivo y segregación por empleador de los 11 destinos, la ficha y la escritura. |
| Suite FICHA-ACC previa (`ficha-accesos.functional.mjs`) | **56/56** sobre `gpr_tmp_acc2` |
| Navegación real (navegador, API vigente + web corregida) | 11/11 accesos. En cada uno: persona y RUN en la barra de contexto, sin errores en pantalla ni en consola, sin respuestas ≥ 400 y retorno a la ficha. Ciclos completos ficha → módulo → «Volver a la ficha» en Contratos, Honorarios y Capacitación. |
| Navegación real con la API anterior | La sección muestra el aviso y deja operativos los 5 accesos independientes (antes: los 11 bloqueados con «Error 404»). |
| Navegación real con un usuario de otro empleador | La ficha muestra el mensaje de autorización (403), no un enlace roto. |

Para reproducir el estado del usuario real sin usar su contraseña se firmó una sesión de prueba con un
secreto temporal propio de la API de prueba, sobre la copia. Las copias `gpr_tmp_acc*`, los builds
temporales y el worktree se eliminaron al terminar. `gpr` no tiene usuarios de prueba.

## 5. Pendientes

1. **Capacitación general (no APS):** no existe módulo en GPR. Sigue documentado; no se simula.
2. **Registro Bancario para personas sin contrato:** su control exige contrato en el alcance, a diferencia del criterio de la ficha. No se cambió porque es información sensible: decisión del usuario.
3. **Listados generales sin filtrar por alcance** (fuera de los accesos de la ficha): `GET /employees` (lista completa) y `/aps-employee-training-years` sin `employeeId`. Se dejaron como estaban: cambiarlos afecta otras pantallas.
4. **Verificación en la sesión real del usuario:** el despliegue se verificó con la misma compilación y los mismos datos (copia). En la instalación oficial basta con **recargar la página (F5)** de la ficha, porque una pestaña abierta antes del despliegue conserva el error anterior.

## 6. Despliegue

- API oficial recompilada y reiniciada (puerto 3000). Sin sesión responde 401 en `/employees/:id/context` y 404 en rutas inexistentes.
- Web oficial (Vite 5173) sirviendo el código corregido.
- Sin commit al cierre de este informe.
