# GPR · Crear la instancia de ENSAYO en Oracle Cloud Always Free (Santiago)

**Objetivo:** una VM Oracle Linux 9 ARM64 de **2 OCPU y 12 GB** para validar GPR **solo con datos ficticios**.

- Sin datos reales, sin DNS y sin publicar el portal.
- **Costo adicional: $0.** Se crean únicamente recursos *Always Free*.

> Las etiquetas de la consola de Oracle cambian con el tiempo. Si un nombre no coincide exactamente, busca el equivalente y **no continúes** si un recurso no muestra la marca **«Always Free-eligible»**.

## Reglas de costo cero (léelas antes de empezar)

1. **No hagas *Upgrade* a Pay As You Go.** La cuenta queda en *Free Tier*.
2. **Créditos de prueba:** durante los primeros **30 días** la cuenta trae USD 300 en créditos de prueba. Todo lo que crees fuera de Always Free consume esos créditos, y **Oracle lo recupera (lo elimina) al terminar la prueba**. Para el ensayo crea **solo** lo que indica esta guía.
3. **Límite de A1:** como máximo **2 OCPU y 12 GB** en total en todas las instancias A1. Si al terminar la prueba hay más, Oracle **deshabilita y luego borra todas** las instancias A1.
4. **Almacenamiento:** el volumen de arranque por defecto (47–50 GB) entra en los 200 GB gratuitos. No crees volúmenes adicionales ni políticas de respaldo de volúmenes. Object Storage se usará más adelante para respaldos cifrados, y siempre por debajo de 20 GB (si al terminar la prueba hay más de 20 GB, Oracle **borra todos los objetos**).

| Recurso | ¿Always Free? | En esta guía |
|---|---|---|
| VM.Standard.A1.Flex, 2 OCPU y 12 GB (Ampere, aarch64) | Sí (hasta 2 OCPU y 12 GB en total) | **Sí** |
| Volumen de arranque de 47–50 GB | Sí (200 GB en total, sumando arranque y bloque) | **Sí** |
| VCN, subred pública, *internet gateway*, tabla de rutas y *security list* | Sí (hasta 2 VCN) | **Sí** (las crea el asistente) |
| IP pública efímera de la VM | Incluida con la VNIC | **Sí** |
| Presupuesto (Budget) con alerta | Sin costo | **Sí** |
| Load balancer, Autonomous DB, volúmenes extra, respaldos de volumen, Vault, otra región | Algunos son Always Free, pero **no se necesitan** | **No crear** |
| Formas E3, E4 o E5, GPU, o A1 por encima de 2 OCPU y 12 GB | **No** | **No crear** |

## Paso 1 · Registro (lo haces tú)

1. Entra en `https://www.oracle.com/cloud/free/` y haz clic en **Start for free**. Usa un correo institucional.
2. **Home Region: «Chile Central (Santiago)»** (`sa-santiago-1`). Revísalo dos veces: los recursos Always Free solo existen en la región de origen.
3. La verificación de identidad (teléfono y tarjeta) la haces tú, solo en `oracle.com`. Según Oracle, la tarjeta no se cobra si no haces *Upgrade*.
4. Al terminar, entra en la consola: `https://cloud.oracle.com`.

## Paso 2 · Presupuesto con alerta en USD 1 (antes de crear nada)

1. Menú ☰ → **Billing & Cost Management** → **Budgets** → **Create Budget**.
2. Completa estos datos:
   - **Name:** `gpr-costo-cero`
   - **Target:** el *compartment* raíz (*tenancy*)
   - **Schedule:** *Monthly*
   - **Budget amount:** `1` (USD)
   - **Alert rule:** *Actual spend*, umbral `1` % (o USD 0.01), con tu correo.
3. Guarda. Cualquier cobro, por mínimo que sea, te llegará por correo.

## Paso 3 · Comprobar la disponibilidad de A1 en Santiago

1. Menú ☰ → **Governance & Administration** → **Limits, Quotas and Usage**.
2. Filtra por **Service:** *Compute*, **Scope:** el dominio de disponibilidad de Santiago, y busca **«Standard A1 cores»** y **«Standard A1 memory»**. Deben permitir al menos 2 núcleos y 12 GB.

## Paso 4 · Crear la instancia

Menú ☰ → **Compute** → **Instances** → **Create instance**. Completa los apartados en este orden.

**1. Nombre y ubicación**
- **Name:** `gpr-ensayo-01`
- **Compartment:** el raíz.
- **Placement:** el dominio de disponibilidad que ofrezca. Si aparece **«Out of capacity»**, prueba otro dominio de disponibilidad o reintenta más tarde. No cambies a una forma de pago.

**2. Imagen y forma**
- **Image** → **Change image** → **Oracle Linux** → **Oracle Linux 9** (la versión más reciente). Con la forma A1, la consola usa la variante **aarch64**.
- **Shape** → **Change shape** → **Ampere** → **VM.Standard.A1.Flex**:
  - **OCPU:** `2`
  - **Memory (GB):** `12`
- Comprueba que aparezca la marca **«Always Free-eligible»**.

**3. Red**
- **Create new virtual cloud network** y **Create new public subnet**, con los nombres por defecto.
- **Assign a public IPv4 address:** **Yes**. Es efímera; no hace falta reservarla.

**4. Claves SSH** → **Paste public keys**. Pega **exactamente** esta línea, que es la clave pública dedicada al ensayo. La privada no sale del equipo de GPR:

```
ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAJQnnvg8qqLzR/E3DCq489Rn8eOcTkT2zJ9zSg5Fl6z gpr-ensayo-oracle-20261110
```

Huella: `SHA256:qNZ1lciUHIQVJHkYopjsfsOKahrZTIgkmgGx9zLYlgM`.

**5. Volumen de arranque:** deja el **tamaño por defecto**. No marques *Specify a custom boot volume size* y no asignes políticas de respaldo.

**6. Opciones avanzadas:** no las cambies.

**7. Crear y verificar**
- Haz clic en **Create** y espera el estado **Running**.
- Anota la **Public IP address**.
- En **Compute → Instances**, confirma de nuevo la marca **Always Free** en la instancia.

## Paso 5 · Limitar el acceso SSH a tu IP (sin abrir 80 ni 443)

1. Averigua tu IP pública, por ejemplo buscando «cuál es mi IP» en el navegador.
2. En la instancia: **Primary VNIC** → la **Subnet** → **Security Lists** → *Default Security List*.
3. Edita la regla de entrada del **puerto 22** con origen `0.0.0.0/0` y cambia el origen a `<tu-ip>/32`.
4. **No agregues reglas para 80 ni 443:** en el ensayo no se publica nada. Si tu IP cambia (conexión doméstica), actualiza esa regla.

## Paso 6 · Qué me entregas para continuar

Solo necesito:
- la **IP pública** de la instancia;
- tu confirmación de que la instancia muestra **Always Free** y de que el presupuesto quedó creado.

**No compartas contraseñas, códigos ni datos de la tarjeta.** El acceso es exclusivamente con la clave SSH dedicada.

## Lo que haré en la instancia (con datos 100 % ficticios)

1. Copiar el código del commit vigente con un **bundle Git** (sin push público).
2. Instalar con `deploy/oracle/ensayo/instalar-ensayo-ol9.sh`, desde los repositorios oficiales de Oracle Linux, EPEL y PGDG:
   - Node 22, PostgreSQL 18 y `contrib`;
   - Chromium (no snap), Carlito, `es_CL` y nginx.
3. Ejecutar `validar-instancia.sh` (Node, PostgreSQL 18, Prisma, Chromium y PDF, zona horaria, *locale*, firewall y SELinux).
4. Ejecutar `preparar-base.sh` y las tres baterías (78 + 14 + 20), y `verificar-exposicion.sh` contra la IP desde fuera.
5. Entregar el informe con la evidencia y luego **borrar** la base de ensayo.

## Al terminar el ensayo (para no dejar nada que pueda costar)

- **Si la VM sigue para la siguiente etapa:** no se hace nada. Sigue siendo Always Free.
- **Si no se usará:** **Terminate** la instancia, marcando *Permanently delete the attached boot volume*, y borra la VCN si ya no se usa.
- **Clave del ensayo:** cuando ya no se use, quita la línea de `~/.ssh/authorized_keys` en la VM (o termina la VM) y borra `~/.ssh/gpr_oracle_ensayo*` en el equipo de GPR.
