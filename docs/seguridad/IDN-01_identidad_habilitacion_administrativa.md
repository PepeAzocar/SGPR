# IDN-01 — Identidad y habilitación administrativa (cierre definitivo)

Fecha: 2026-11-14 · Rama `fase13-base` · Migración `20261222090000_idn01_verificacion_identidad` (`gpr` en 116).

Objetivo: impedir que una persona registre un RUN ajeno, se vincule indebidamente a otra cuenta o eluda la segregación de funciones. Todo funciona sin servicios externos, sin APIs pagadas y sin consultas al Registro Civil.

## 1. Niveles de identidad

| Nivel | Significado | Efecto |
|---|---|---|
| **DECLARADO** | La persona informó un RUN que coincide con otra cuenta o ficha. | Queda como **solicitud sin efecto** (`seg_identidad_solicitud`). No se registra en la cuenta ni vincula nada. |
| **VALIDADO** | Formato y dígito verificador correctos, sin coincidencias con otras personas. | Rige para la segregación de funciones, pero **no acredita identidad**. Los RUN que ya existían quedaron en este nivel. |
| **VERIFICADO** | Un administrador autorizado **distinto** comparó el RUN con un documento oficial, lo digitó de nuevo y dejó evidencia. Excepción: el procedimiento local del administrador inicial. | Único nivel que habilita a administrar Seguridad o a recibir roles con `security.manage`. |

## 2. Controles

1. **Administrar Seguridad exige identidad VERIFICADA.** Aplica a crear o modificar cuentas, asignar roles o permisos, desbloquear, restablecer el segundo factor e incompatibilidades. Validar el dígito verificador no basta.
2. **Roles:** un rol con `security.manage` solo se asigna a cuentas VERIFICADAS. Los demás roles exigen al menos un RUN VALIDADO.
3. **Sin vinculación automática.** Un RUN que coincide con otra cuenta o ficha nunca se agrega solo:
   - **Autodeclaración** (incluida la vía local `--registrar-run`): queda como solicitud DECLARADA, o se rechaza en la vía local.
   - **Registro del RUN por un administrador:** 409.
   - **Alta de una cuenta con un RUN existente:** requiere `verificacion` (documento, evidencia y `vincular: true`). Sin ella: 409.
4. **Verificación administrativa** (Seguridad → Usuarios → «Verificar identidad»):
   - Se digita el RUN desde el documento: si no coincide con el registrado, 409.
   - Documento (cédula, pasaporte u otro oficial) y evidencia de al menos 20 caracteres.
   - La vinculación se confirma explícitamente, con la lista de cuentas.
   - Nadie verifica su propia identidad ni la de sus cuentas.
5. **Cadena de verificación (anti cuentas alternativas):** nadie puede elevar, verificar, corregir ni administrar (desbloqueo, segundo factor, empresas) a la persona que verificó su identidad, ni a quien verificó a esta, y así sucesivamente.
   - Tampoco puede ampliar permisos de un rol que posea alguien de esa cadena.
   - Así, si alguien crea y «verifica» cuentas falsas, ninguna puede elevarlo, ni siquiera con dos niveles de intermediarios.
   - La habilitación solo fluye hacia abajo de la cadena.
6. **Administrador inicial: procedimiento excepcional local**, solo en el servidor:
   - **Única vez:** solo para la cuenta del rol legado ADMIN, y solo mientras no exista ningún administrador verificado. Se cierra en cuanto exista uno, incluida la propia cuenta.
   - **Requisitos:** documento y evidencia. El RUN no puede ser de una cuenta privilegiada. Las coincidencias con cuentas sin privilegios (por ejemplo, su cuenta personal) deben confirmarse una a una, y solo agregan restricciones.
   - **Qué no hace:** no otorga roles, permisos, empresas ni contraseñas.
   - **Pendientes:** si había una declaración pendiente, la resuelve.
   - **Auditoría:** queda registrado como `RECUPERACION_LOCAL`, con usuario y equipo del sistema operativo, y con nivel `VERIFICADO` vía `INICIAL_EXCEPCIONAL`.
7. **Corrección de RUN erróneo:**
   - **Solicitud:** la hace un administrador verificado, con motivo y evidencia. Queda PENDIENTE y sin efecto. Si la cuenta tiene ficha de colaborador, primero se corrige la ficha.
   - **Aprobación:** la da **otro** administrador: distinto del solicitante, de la persona y de su cadena. Debe digitar el RUN desde el documento.
   - **Resultado:** el RUN se corrige, queda VERIFICADO vía `CORRECCION` y se cierran las sesiones del portal.
   - **Garantía en la base de datos:** el trigger de `User` solo permite cambiar el RUN con una corrección APROBADA en la misma transacción.
8. **Auditoría inalterable:**
   - Eventos en `SecurityAuditLog` (append-only): `IDENTIDAD_DECLARADA`, `IDENTIDAD_VERIFICADA` (con las cuentas vinculadas), `IDENTIDAD_CORRECCION_SOLICITADA`, `IDENTIDAD_CORREGIDA` e `IDENTIDAD_SOLICITUD_RECHAZADA`.
   - Un trigger registra **todo** cambio de RUN o nivel como `IDENTIDAD_CAMBIO_REGISTRADO`. Los cambios hechos por SQL directo quedan marcados como `FUERA_DE_LA_APLICACION`.
   - Las solicitudes no se eliminan y, una vez resueltas, no se modifican.
9. **Bloqueos que se mantienen:**
   - no autoasignarse roles;
   - no ampliar un rol propio;
   - no administrar las propias cuentas (por RUN, correo o ficha);
   - incompatibilidades por persona.

## 3. Procedimientos

### A. Administrador inicial (`admin@gpr.local`, mientras no exista otro administrador verificado)

1. Verificar la cédula del titular, idealmente ante un testigo, y anotar serie, vigencia y fecha.
2. En el servidor:
   ```bash
   cd C:\Users\admin\Desktop\GPR_FASE12\apps\api && node dist\security\recovery-cli.js --email admin@gpr.local --motivo "Verificación inicial de identidad" --verificar-inicial <RUN> --documento CEDULA_IDENTIDAD --evidencia "Cédula serie ..., vigente hasta ..., revisada en persona el ... ante ..."
   ```
   Si el RUN coincide con su cuenta personal (por ejemplo, `jazocar.ramos@gmail.com`), el comando la lista y exige `--confirmar-coincidencias "jazocar.ramos@gmail.com"`. Esa coincidencia solo agrega restricciones de segregación.
3. El administrador inicial conserva su acceso legado. Las cuentas que él verificó no pueden asignarle roles por la vía normal. Si necesita roles adicionales (por ejemplo, MASTERDATA), se usa la **autorización excepcional doble** (§7).

### B. Administradores posteriores

1. El administrador verificado crea la cuenta (OPERADOR, con RUN, **sin** roles de Seguridad). La cuenta queda VALIDADA.
2. Compara el documento original de la persona y usa «Verificar identidad»: RUN digitado, documento y evidencia.
3. Asigna el rol, por ejemplo `SYSTEM_ADMIN`.

### C. Cuenta de una persona que ya tiene otra cuenta (mismo RUN)

Se crea con «verificación de identidad» y se confirma la vinculación, o se verifica después con «vincular». Nunca es automático.

### D. RUN erróneo

1. «Corregir RUN»: RUN correcto, motivo y evidencia. La solicitud queda pendiente.
2. **Otro** administrador usa «Verificar y aprobar» o «Rechazar» en «Solicitudes de identidad pendientes».

### E. Recuperación

`recovery-cli` mantiene desbloqueo, segundo factor, clave temporal y alcance de empresas, sin otorgar roles ni permisos. `--registrar-run` solo declara un RUN único (VALIDADO, sin vincular).

## 4. Estado oficial (sin cambios de identidades, roles, permisos ni contraseñas)

- Respaldo previo: `gpr_pre_migr_idn01_20261114_141808_pg18.backup` (+ sha256), verificado por restauración.
- Huella de usuarios, roles, permisos, alcances y credenciales antes y después de migrar: `3b4977115acc5a71b9437ce51d84f5b0`, idéntica.
- Clasificación resultante: 4 cuentas VALIDADAS y 2 sin RUN (`admin@gpr.local` y `veromalverde@gmail.com`). Ninguna VERIFICADA. 0 solicitudes.
- **Efecto inmediato:** nadie puede administrar Seguridad hasta que `admin@gpr.local` ejecute el procedimiento A.

## 5. Riesgo residual

- El sistema no consulta el Registro Civil.
- Un verificador puede mentir sobre un documento. Lo mitigan la evidencia obligatoria, la auditoría inalterable y la cadena de verificación: las cuentas falsas que alguien verifique no pueden elevarlo a él.
- Un superusuario de PostgreSQL podría desactivar los triggers. Ese riesgo se controla con el acceso al servidor.

## 6. Pruebas (copias aisladas de `gpr` + migración, eliminadas al terminar)

| Suite | Resultado |
|---|---|
| **`test/identidad.functional.mjs`** | **64/64** |
| `test/autonomia.functional.mjs` | 81/81 |
| `test/mnt01-cierre.functional.mjs` | 68/68 |
| `test/master-data.functional.mjs` | 62/62 |
| `test/org-delete-http.functional.mjs` | 42/42 |
| Unitarias API / Web | 819/819 · 20/20 |

La suite de identidad cubre:
- niveles;
- suplantación (declarar el RUN de otro operador);
- verificación inicial excepcional (no aplicable a otras cuentas, RUN privilegiado rechazado, evidencia, coincidencias confirmadas, cierre del procedimiento);
- segundo administrador (rol de Seguridad solo si está verificado, RUN del documento distinto, autoverificación y verificación de su cuenta alternativa);
- cadena de cuentas alternativas de dos niveles (no elevan al inicial ni amplían roles de su verificador);
- RUN duplicados y vinculación explícita;
- solicitud de suplantación rechazada por un tercero;
- inalterabilidad por SQL;
- corrección (solicitante ≠ aprobador, RUN digitado, auditoría, cambio por SQL rechazado, bitácora imborrable);
- registro de cambios fuera de la aplicación;
- recuperación local.

En la interfaz se verificó sobre una copia:
- niveles en la lista de usuarios;
- verificación de una cuenta desde el diálogo (el botón queda deshabilitado con evidencia insuficiente);
- solicitud de corrección visible en el panel de pendientes;
- rechazo de la autoaprobación.


## 7. Continuidad operativa: autorización excepcional doble (IDN-02, 2026-11-14)

### Defecto encontrado

La regla de la cadena de verificación impide que una persona reciba privilegios de quienes ella verificó, directa o indirectamente. Como en GPR toda la administración desciende del administrador inicial, el bloqueo era **permanente** en dos casos:
- el administrador inicial nunca podía recibir roles, como MASTERDATA para importar y exportar;
- ningún rol que él poseyera podía ampliarse nunca.

Se reprodujo en una copia, partiendo del estado real de `gpr`, con un segundo y un tercer administrador.

### Corrección: solo para esa regla

La autorización excepcional procede **únicamente** cuando la vía normal está bloqueada por la cadena de verificación. En otro caso responde 400 e indica usar la vía normal.

Requisitos:
- **Dos personas verificadas.** Una solicita, con un motivo de al menos 15 caracteres. **Otra** aprueba, con un comentario de al menos 10.
- **Ninguna puede ser la beneficiaria.** Para ampliar un rol, ninguna puede poseerlo.
- **Independencia:** quien aprueba no puede haber verificado al solicitante ni haber sido verificado por él, directa o indirectamente. Así, una cuenta alternativa no basta.
- **Nunca otorga** roles o permisos de Seguridad (`security.*`) ni el alcance global de nómina.
- Se revalidan las incompatibilidades de roles y la identidad requerida.

Auditoría:
- Eventos `AUTORIZACION_EXCEPCIONAL_SOLICITADA`, `_APROBADA` y `_RECHAZADA`.
- Además, los registros habituales `ROLES_ASIGNADOS` y `PERMISOS_DE_ROL_MODIFICADOS`, con la referencia a la autorización.
- La tabla `seg_autorizacion_excepcional` no admite borrados y queda inalterable al resolverse; un trigger impide que quien solicita apruebe.

Se mantienen sin cambios:
- revocar privilegios por la vía normal;
- la prohibición de autoasignarse roles;
- la verificación de identidad;
- la cadena de verificación para todo lo demás (verificar, corregir RUN, desbloquear, segundo factor, roles de Seguridad).

### Instrucciones operativas (interfaz)

**Habilitar roles a una persona bloqueada** (típicamente el administrador inicial):
1. El administrador A va a Seguridad → **Definición y control de usuarios**.
2. En la fila de la persona, pulsa **«Autorización excepcional»**.
3. Marca los roles (no aparecen los de Seguridad), escribe el motivo y pulsa **«Solicitar»**.
4. El administrador B (otra persona, que no verificó a A ni fue verificado por A) abre la misma pantalla.
5. En **«Autorizaciones excepcionales pendientes»**, B pulsa **«Aprobar»** y escribe su comentario, o **«Rechazar»**.

**Ampliar un rol que posee una persona bloqueada:**
1. El administrador A va a Seguridad → **Define Roles y perfiles** → **Administrar**, marca los permisos y pulsa **«Guardar permisos»**.
2. Si aparece el mensaje de la cadena de verificación, pulsa **«Solicitar autorización excepcional»** y escribe el motivo.
3. El administrador B lo aprueba en **«Autorizaciones excepcionales pendientes»**, en la misma pantalla.

**Estructura mínima recomendada:**
- El administrador inicial verifica a **dos** administradores, B y C, cada uno con su documento.
- B y C son independientes entre sí: ninguno verificó al otro.
- Así, cualquiera de los dos puede solicitar y el otro aprobar.

### Pruebas (copias aisladas de `gpr`, migraciones al día)

| Suite | Resultado |
|---|---|
| **`test/continuidad.functional.mjs` (nueva)** | **41/41** |
| `identidad` | 64/64 |
| `autonomia` | 81/81 |
| `mnt01-cierre` | 68/68 |
| `master-data` | 62/62 |
| `org-delete-http` | 42/42 |
| Unitarias API / Web | 819/819 · 20/20 |

La suite de continuidad reproduce el ciclo completo:
- verificación inicial con un **RUN ficticio de prueba**;
- segundo administrador;
- roles MASTERDATA para operadores;
- el bloqueo, demostrado;
- la autorización excepcional y sus rechazos: no bloqueada, roles de Seguridad, beneficiario, solicitante, aprobador dependiente y cadena de cuentas alternativas;
- la ampliación de un rol;
- la inalterabilidad;
- la revocación.

En la interfaz se verificó la solicitud desde Usuarios, la aprobación por otro administrador y la solicitud desde Roles y perfiles.

### Producción

- Migración aditiva `20261223090000_idn02_autorizacion_excepcional` aplicada en `gpr` (117), después del respaldo `gpr_pre_migr_idn02_20261114_145542_pg18.backup`, verificado por restauración.
- La huella de usuarios, roles, permisos, alcances y credenciales es idéntica antes y después: `3b4977115acc5a71b9437ce51d84f5b0`.
- No se hizo la verificación real de identidad.
