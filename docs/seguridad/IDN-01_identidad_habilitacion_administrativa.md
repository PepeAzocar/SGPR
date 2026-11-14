# IDN-01 — Identidad y habilitación administrativa

Fecha: 2026-11-14 · Rama `fase13-base` · Origen: riesgo residual del informe AUT-01: `admin@gpr.local` sin RUN registrado.

## 1. Diagnóstico

- **Cómo compara personas el sistema.** La segregación de funciones (SEG-ID) compara personas, no cuentas: dos cuentas son la misma persona si comparten correo, ficha de colaborador o RUN.
- **El punto débil.** Si la cuenta que administra no tiene RUN, el sistema no reconoce sus otras cuentas. Por ejemplo, el administrador inicial podía crear una cuenta alternativa con otro correo, sin RUN o con un RUN distinto, y usarla para habilitarse a sí mismo.
- **El caso concreto.** En `gpr` hay dos cuentas con privilegios y sin RUN:
  - `admin@gpr.local`: ADMIN legado;
  - `veromalverde@gmail.com`: operador con el rol SIGNATURE_APPROVER.

## 2. Correcciones

Se usaron solo los mecanismos existentes: RUN de la cuenta o de la ficha, `IdentityService`, la bitácora `SecurityAuditLog` y la recuperación local. No hay migraciones.

| Garantía | Control implementado |
|---|---|
| 1. Toda cuenta con privilegios tiene una identidad verificable | (a) Crear cuentas, modificarlas, activarlas o desactivarlas, asignar roles, crear o editar roles, cambiar permisos de un rol, desbloquear, restablecer el segundo factor y administrar incompatibilidades exige que **quien opera** tenga RUN propio o de su ficha. Si no lo tiene: 403 «Identidad requerida». (b) **Asignar roles** a una cuenta sin RUN ni ficha se rechaza (400); retirar roles sí se permite. |
| 2. Ninguna cuenta alternativa autoriza sus propias elevaciones | Con identidad obligatoria en ambos extremos, todas las cuentas con el mismo RUN o la misma ficha son una sola persona. Las reglas existentes (no autoasignarse roles, no ampliar un rol propio, no modificar las propias cuentas) se aplican entonces también a las cuentas alternativas. |
| 3. El segundo administrador exige identidad distinta y autorización independiente | Crear un administrador con el mismo RUN de quien lo crea se rechaza (403). Desde ese momento, la habilitación de cada persona la hace otra persona identificada. |
| 4. Recuperación administrativa sin modificar la base de datos a mano | `recovery-cli` agrega `--registrar-run <RUN>`. Solo funciona en cuentas sin identidad, una sola vez. Valida el dígito verificador, no otorga roles ni permisos y queda en la bitácora como `RECUPERACION_LOCAL`, con el usuario y el equipo del sistema operativo. |
| 5. La regularización no bloquea el acceso ni permite autoelevarse | El ingreso y las demás funciones siguen disponibles. Solo se bloquea la administración de Seguridad hasta registrar el RUN. La regularización (detalle abajo) no otorga ningún privilegio. |

Detalle de la regularización (garantía 5):
- Se hace en Seguridad → panel **«Mi identidad»**, en Roles y perfiles y en Usuarios.
- Es única, con declaración de que el RUN es propio, y se registra como `IDENTIDAD_REGULARIZADA`.
- El RUN queda **inmutable** después.
- Si el RUN ya figura en cuentas **sin privilegios** de la misma persona (por ejemplo, su cuenta personal de colaborador), esas cuentas quedan vinculadas. Eso solo agrega restricciones.
- Si el RUN figura en una cuenta **con privilegios**, se rechaza: la vinculación la hace otro administrador.

**Visibilidad de la brecha:** «Definición y control de usuarios» muestra las cuentas activas con privilegios sin RUN, con roles o con ADMIN/RRHH legado, para regularizarlas.

**Qué no se modificó:**
- Ninguna contraseña, identidad, rol ni permiso oficial.
- `admin@gpr.local` y `veromalverde@gmail.com` siguen sin RUN: su regularización corresponde a las personas o administradores, siguiendo el procedimiento del §3.
- `veromalverde@gmail.com` conserva su rol actual; mientras no tenga RUN no puede recibir roles nuevos.

## 3. Procedimiento

### A. Regularizar la cuenta inicial (`admin@gpr.local`)

1. El titular ingresa a GPR como siempre: el acceso no cambia.
2. Abre Seguridad → **Define Roles y perfiles** (o **Definición y control de usuarios**).
3. En el panel **«Mi identidad: regularización requerida»**, escribe **su propio RUN**, marca la declaración y pulsa **«Registrar mi identidad»**.
   - Si el titular ya tiene una cuenta personal de colaborador con ese RUN, el sistema la vincula automáticamente; esa cuenta no tiene privilegios.
   - Si el RUN aparece en otra cuenta **con privilegios**, el sistema lo rechaza. En ese caso, otro administrador debe verificar y vincular.
4. Desde ese momento puede administrar Seguridad. El RUN ya no se puede cambiar.

**Si no puede usar la interfaz** (recuperación local, en el servidor, con un motivo de al menos 10 caracteres):

```bash
cd C:\Users\admin\Desktop\GPR_FASE12\apps\api && node dist\security\recovery-cli.js --email admin@gpr.local --motivo "Regularización de identidad; verificada en persona" --registrar-run 12345678-5
```

Ejecutar el comando sin `--registrar-run` solo muestra el estado, por ejemplo `identidad=SIN RUN REGISTRADO`.

### B. Habilitar un segundo administrador

1. Con su identidad ya regularizada, el administrador inicial crea en **Definición y control de usuarios** una cuenta para **otra persona**:
   - tipo OPERADOR;
   - su RUN real, que el sistema rechaza si coincide con el del creador;
   - empresas;
   - rol `SYSTEM_ADMIN`.
2. La persona nueva ingresa y enrola su segundo factor.
3. Desde ese momento rige el control de cuatro ojos: el segundo administrador asigna roles al inicial y a las demás personas, y viceversa. Nadie se autoeleva, ni siquiera con otra cuenta.

### C. Cuentas privilegiadas existentes sin RUN (hoy `veromalverde@gmail.com`)

Hay dos vías:
- **Por otro administrador:** en Usuarios → «Modificar» → «RUN de la persona», tras verificar su identidad.
- **Por la propia persona:** desde «Mi identidad», si tiene `security.manage`.

### D. Riesgo residual (organizacional)

El RUN se declara: el sistema valida el dígito verificador, la unicidad frente a cuentas privilegiadas y que no cambie, pero no lo contrasta con el Registro Civil. Para cubrirlo:
- verificar la identidad en persona al crear cada cuenta OPERADOR y al registrar un RUN;
- revisar periódicamente los eventos `USUARIO_CREADO`, `IDENTIDAD_REGULARIZADA` y `RECUPERACION_LOCAL` en la bitácora de seguridad.

## 4. Pruebas (copias aisladas de `gpr`, eliminadas al terminar)

| Suite | Resultado |
|---|---|
| **`test/identidad.functional.mjs` (nueva)** | **37/37** |
| `test/autonomia.functional.mjs` (ahora regulariza la identidad al inicio) | 82/82 |
| `test/mnt01-cierre.functional.mjs` (íd.) | 68/68 |
| `test/master-data.functional.mjs` | 62/62 |
| `test/org-delete-http.functional.mjs` | 42/42 |
| Unitarias API | 819/819 |
| Web | 20/20 |

Cobertura de IDN-01:
- Acceso conservado sin RUN.
- 9 operaciones de Seguridad bloqueadas sin identidad.
- Regularización: declaración obligatoria, dígito verificador, rechazo del RUN de una cuenta con privilegios, vinculación de la cuenta personal sin privilegios, registro inmutable y auditado, y ningún privilegio otorgado.
- Segundo administrador con el propio RUN rechazado; con RUN distinto, aceptado.
- Cuenta alternativa sin RUN: no recibe roles. Vinculada a su titular: el titular no puede darle roles.
- Cuenta existente sin RUN: no recibe roles nuevos hasta que otro administrador registra su RUN.
- Recuperación local `--registrar-run`: diagnóstico, rechazo del RUN de una cuenta con privilegios, registro y auditoría, inmutabilidad, sin roles.
- Ninguna respuesta 5xx.

Verificación en la interfaz, sobre la copia y como `admin@gpr.local`:
- Se muestra el panel «Mi identidad».
- Se ve el bloqueo de Seguridad con su mensaje.
- Un RUN con dígito verificador incorrecto se rechaza.
- El registro funciona y la lista de usuarios y el aviso se actualizan.
