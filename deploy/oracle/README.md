# GPR · Despliegue futuro en Oracle Cloud Always Free (ARQ-PORTAL-02) — PREPARADO, NO APLICADO

Nada de esta carpeta se ha aplicado. Hay que autorizar expresamente cada uno de estos pasos:
- crear la cuenta y la VM;
- cambiar el DNS;
- migrar la base oficial;
- activar los secretos, el cifrado y el correo.

Arquitectura y fundamentos: `docs/arquitectura/ARQ-PORTAL-02_CONEXION_GPR_PORTAL.md`.

## 1. Componentes en una VM (Ampere A1, región Santiago, **Oracle Linux 9 aarch64**)

> **Por qué Oracle Linux 9 y no Ubuntu (ORACLE-01).** En Ubuntu, Chromium solo se distribuye como *snap*. Un snap tiene un `/tmp` privado, así que no puede leer el HTML temporal que GPR le entrega para imprimir el PDF oficial. Oracle Linux 9 tiene `chromium` nativo en EPEL, PostgreSQL 18 en PGDG (aarch64), Node 22 en AppStream y la fuente `google-carlito-fonts`. Todo esto se debe confirmar con `validar-instancia.sh` en la VM real.

| Componente | Dónde escucha | Publicado |
|---|---|---|
| nginx + TLS (Let's Encrypt) | 0.0.0.0:443 y :80 (redirección) | **Sí**: único punto público |
| Build público del portal (`apps/web/dist-portal`) | lo sirve nginx | Sí, solo archivos estáticos |
| API «portal» (`GPR_API_SURFACE=portal`) | 127.0.0.1:3001 | Solo `/api/portal/*`, `/api/public/certificates/*` y `/api/health`, a través de nginx |
| API «administración» (`GPR_API_SURFACE=admin`) | 127.0.0.1:3000 | **No**. Solo por túnel SSH |
| PostgreSQL 18 | 127.0.0.1:5432 (`listen_addresses = 'localhost'`) | **No** |
| Documentos (`/srv/gpr/storage`) | disco local, fuera de cualquier raíz web | **No**. Se entregan solo por la API autenticada |
| Chromium headless (PDF oficiales) | proceso local | No |

Los dos procesos usan **el mismo build** y **la misma base**. No hay sincronización.

## 2. Cómo se impide que la administración sea pública (defensa en capas)

1. **Red (Oracle):** la *security list* y el NSG abren solo el 443 y el 80 (redirección). El 22 queda limitado a la IP del operador, si es posible. Nunca se abren el 3000, el 3001 ni el 5432.
2. **Sistema operativo:**
   - `firewalld` en la zona pública, con solo `http`, `https` y `ssh`. PostgreSQL y las dos APIs escuchan solo en `127.0.0.1` (`HOST=127.0.0.1`).
   - SELinux en modo *enforcing*, con `setsebool -P httpd_can_network_connect 1` (nginx → 127.0.0.1:3001) y el contexto `httpd_sys_content_t` en `/srv/gpr/portal-web`.
3. **nginx:** solo existe el sitio del portal. Su lista de rutas `/api` es explícita y todo lo demás bajo `/api/` responde 404 (`nginx-portal.conf`). No hay bloque `server` para la administración.
4. **Código (E-3):** el proceso público arranca con `GPR_API_SURFACE=portal`. Un middleware previo a todo responde 404 a cualquier ruta fuera de la lista, aunque llegue un token administrativo válido.
   - La ruta se canonicaliza: mayúsculas, `..`, `%2e`, `%2f`, `\` y `//` se rechazan.
   - El proceso público tampoco ejecuta tareas administrativas en segundo plano.
5. **Identidades separadas:**
   - La cookie del portal (`gpr_portal_sid`, HttpOnly, `SameSite=Strict`, más CSRF) no autentica la administración.
   - El token administrativo no autentica el portal.
   - Los roles y permisos administrativos no se evalúan en el portal: el portal autoriza por la identidad del colaborador y las empresas de sus contratos.
6. **Verificación:** antes y después de publicar, ejecutar desde una red externa `./verificar-exposicion.sh portal.dominio.cl <ip>`. Debe salir con código 0.

## 3. Acceso administrativo (sin herramientas nuevas)

Desde el equipo del operador se usa el cliente OpenSSH incluido en Windows, con clave y sin contraseña de sistema:

```bash
ssh -N -L 8443:127.0.0.1:3000 gpr-ops@<ip-publica>
```

Con el túnel abierto, la web administrativa (build `apps/web/dist`, `VITE_API_URL=http://localhost:8443/api`) se usa en el navegador local. Al cerrar el túnel, la administración deja de ser alcanzable. El Portal Local (asistencia, `/api/portal-assist`) forma parte de la administración y funciona por el mismo túnel.

## 4. Instalación (resumen ordenado)

1. **Usuario y carpetas:** usuario de servicio `gpr` sin shell; carpetas `/srv/gpr/{api,portal-web,storage,backups}` con permisos 750, dueño `gpr`.
2. **PostgreSQL 18 (PGDG, EL9 aarch64, con `postgresql18-contrib` para `btree_gist`):**
   - `timezone = 'America/Santiago'`.
   - Base creada con `LC_COLLATE/LC_CTYPE 'es_CL.UTF-8'`: la base actual usa la collation de Windows `Spanish_Chile.936`, así que se restaura con `pg_restore --no-owner` en una base creada previamente, y se revisan los ordenamientos de texto.
   - `listen_addresses='localhost'`, y `pg_hba` solo `host gpr gpr_app 127.0.0.1/32 scram-sha-256`.
   - Rol mínimo con `apps/api/scripts/least-privilege-role.sql` (DP-02).
3. **Node 22 (AppStream EL9, aarch64), Chromium (EPEL, no snap) y la fuente `google-carlito-fonts`** (sustituto métrico de Calibri, la fuente del recibo oficial). Después: `npm ci --omit=dev` en `apps/api` y `prisma migrate deploy`. La migración se aplica **solo con autorización** y tras un respaldo verificado.
4. **Builds:**
   - `npm run build` en `apps/api`.
   - `npm run build:portal` en `apps/web`, **sin variables**: la API es del mismo origen (`/api`). `PORTAL_API_URL` solo se usa para una URL https distinta, y el build rechaza rutas locales (por ejemplo, las que genera Git Bash). → `/srv/gpr/portal-web/<versión>`, con el enlace `current` apuntando a esa versión.
5. **Variables de entorno:** `/etc/gpr/portal.env` y `/etc/gpr/admin.env` desde las plantillas `*.env.example`, con los secretos generados en el servidor (`openssl rand -hex 48`).
6. **Servicios:**
   - Copiar `gpr-portal.service` y `gpr-admin.service` en `/etc/systemd/system/`.
   - Ejecutar `systemctl enable --now gpr-admin gpr-portal`.
7. **Publicación:** nginx con `nginx-portal.conf`, más `certbot --nginx`.
8. **Verificación:** `verificar-exposicion.sh` y luego la batería E2E con cuentas ficticias.

## 5. Actualización y reversión

- **Versiones:** cada versión se instala en `/srv/gpr/api/<commit>` y `/srv/gpr/portal-web/<commit>`. El enlace simbólico `current` se cambia y se reinician los servicios.
- **Reversión:** volver a apuntar `current` a la versión anterior y reiniciar.
- **Migraciones:** son aditivas. Antes de una migración siempre hay un respaldo verificado; no se revierte el esquema sobre datos oficiales sin restaurar ese respaldo.

## 6. Respaldos y monitorización

- **Respaldo nocturno:** `pg_dump -Fc` + `tar` de `/srv/gpr/storage`, cifrados con la clave pública de respaldo (`scripts/secure-backup.mjs`, DP-02).
  - Copias en Object Storage (20 GB gratis) y una copia externa cifrada en V2Networks.
  - Prueba de restauración trimestral.
- **Monitor externo** (cron en V2Networks, cada 5 minutos): `GET https://portal.dominio.cl/api/health` debe responder 200 con `"db":"ok"`. Si falla dos veces seguidas, se envía una alerta por correo.
- **Registros:** journald (sin cuerpos de solicitud ni datos personales); rotación de 14 días.

## 7. Correo (E-5)

- **Cola persistente:** ambos procesos trabajan la cola `col_correo_cola` sin duplicar envíos.
- **Requisito antes de publicar:** proveedor SMTP institucional con SPF, DKIM y DMARC del dominio remitente verificados.
- **Recuperación de contraseña:** no se encola, porque el enlace es secreto. Si el envío falla, el colaborador solicita otro.

## 8. ORACLE-01: validación en la instancia real y ensayo con datos ficticios

Antes de instalar GPR, en la VM recién creada:

1. `bash deploy/oracle/validar-instancia.sh` comprueba:
   - aarch64, memoria y disco;
   - Node 22 y OpenSSL 3 (Prisma);
   - PostgreSQL 18 con `btree_gist`, solo local, zona horaria y locale `es_CL`;
   - Chromium sin snap, Calibri → Carlito, y que se pueda **generar un PDF con los mismos parámetros que GPR**;
   - firewalld, puertos internos, SELinux y salida SMTP 587.

   Si termina con «INSTANCIA NO APTA», no se continúa.
2. `bash deploy/oracle/ensayo/preparar-base.sh`: base temporal `gpr_ensayo` (rol sin superusuario, 108 migraciones, seed de catálogos públicos), API `dist_ensayo` y build público. **Sin datos reales.**
3. `source /tmp/gpr-ensayo/entorno.sh`, y desde `apps/api`:
   - `node ../../deploy/oracle/ensayo/arq-e2e.mjs`: 78 pruebas (publicación, accesos, separación, idempotencia, cola de correo, recuperación).
   - `node ../../deploy/oracle/ensayo/modules-smoke.mjs`: 14 pruebas de Nómina, Personas, Gestión Documental, Portal Local y libros.
   - `node ../../deploy/oracle/ensayo/ensayo-origen-unico.mjs`: 20 pruebas de origen único, cookies `Secure`, CSRF, exposición, caídas y guardas de producción.
     - Con `ENSAYO_URL=https://127.0.0.1` usa el **nginx real** de la instancia (`nginx-portal.conf` con un certificado de prueba).
     - Sin esa variable, usa el proxy de emulación `origen-unico-proxy.mjs`.
4. Desde **otra red**: `verificar-exposicion.sh <ip-o-dominio> <ip>`.

Solo cuando estos cuatro pasos pasen en la VM se puede declarar **«validado en Oracle»**. Al terminar, borrar la base `gpr_ensayo` y el rol `gpr_ensayo_owner`.

Resultados en el equipo local (Windows x64, 10-11-2026): 78/78, 14/14 y 20/20. **Esto no valida aarch64 ni Oracle.**
