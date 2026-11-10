# GPR · ORACLE-01 — Preparación y validación de infraestructura del Portal Público

**Estado: PREPARADO Y ENSAYADO LOCALMENTE. NO VALIDADO EN ORACLE.**
- Este equipo no tiene ARM64, Docker ni WSL. No hay cuenta ni instancia de Oracle.
- Ninguna afirmación de este documento sobre aarch64 u Oracle es una validación. Todas se comprueban con `deploy/oracle/validar-instancia.sh` y el ensayo en la instancia real.

Fecha: 10-11-2026 · Versión de GPR: `b31201f` (108 migraciones).

## 1. Compatibilidad con Linux ARM64 (aarch64)

| Componente | Evidencia (verificada aquí) | En aarch64 | Validación en Oracle |
|---|---|---|---|
| API en ejecución (NestJS, `pg`, `bcryptjs`, Prisma 7.10 con generador `prisma-client` y `@prisma/adapter-pg`) | Ningún binario nativo entre las dependencias de producción. Prisma 7 no usa motor de consultas nativo con adaptador | JavaScript puro: compatible | `arq-e2e.mjs` |
| Migraciones (CLI de Prisma, motor de esquema) | Prisma 7.10 declara `linux-arm64-openssl-3.0.x`, que se descarga al instalar | Compatible con OpenSSL 3 | `preparar-base.sh` |
| Herramientas de compilación (rolldown 1.2.6, lightningcss 1.33.0, oxlint 1.81.0) | Publican `*-linux-arm64-gnu` (registro npm) | Compatibles | `npm run build:portal` |
| PostgreSQL 18 y `btree_gist` | Las 108 migraciones corren con un rol sin superusuario en PG 16 y 18 (x64). PGDG publica EL9 aarch64 | Probable | `validar-instancia.sh` |
| Chromium para el PDF oficial | `PayslipPdfService` admite `PDF_CHROME_PATH` y `/usr/bin/chromium*`; no requiere cambios de código | **Riesgo:** en Ubuntu, Chromium es *snap* (con `/tmp` privado, falla). En Oracle Linux 9, EPEL ofrece `chromium` nativo | `validar-instancia.sh` genera un PDF con los mismos parámetros que GPR |
| Fuente del recibo oficial | La plantilla usa `Calibri, Carlito, …`. Calibri no existe en Linux | Instalar `google-carlito-fonts` (métricas idénticas) | `fc-match Calibri` → Carlito |
| Zona horaria | La base y Node usan `America/Santiago` | Configurar el sistema, PostgreSQL y `TZ` | `validar-instancia.sh` |
| Collation de la base | La base actual usa `Spanish_Chile.936`, una collation propia de Windows | Crear la base con `es_CL.UTF-8` y restaurar con `pg_restore --no-owner` en una base creada previamente. Revisar ordenamientos de texto | Restauración de prueba (sin datos reales hasta autorizar) |

## 2. Ensayo local de la arquitectura (datos ficticios, base temporal con 108 migraciones)

| Batería | Resultado | Qué cubre |
|---|---|---|
| `arq-e2e.mjs` (versión del repositorio) | **78/78** | Publicación de definitivas; preliminares ocultas; PDF; accesos ajenos; separación entre empresas y entre portal y administración; idempotencia; cola de correo; recuperación |
| `modules-smoke.mjs` | **14/14** | Nómina (resultados, detalle, PDF oficial), Gestión de Personas, Gestión Documental, bandeja de vacaciones, libros y Portal Local (asistencia de solo lectura) |
| `ensayo-origen-unico.mjs` | **20/20** (dos corridas seguidas) | Ver el detalle abajo |
| Navegador real (vista previa) | OK | Ver el detalle abajo |

`ensayo-origen-unico.mjs` monta el portal y la API detrás de un proxy HTTPS idéntico a `nginx-portal.conf`, con la API pública en modo `production`. Verifica:
- recarga de URL internas y encabezados de seguridad;
- cookie de sesión `HttpOnly; Secure; SameSite=Strict; Path=/api/portal` y CSRF de doble envío;
- 404 a la administración, incluso saltándose el proxy;
- que los puertos no sean alcanzables desde la red del equipo (solo 127.0.0.1);
- 502 controlado cuando cae la API, con sesión y solicitud intactas tras el reinicio;
- que el portal sigue atendiendo si cae la administración;
- que la API no arranca con cookies inseguras ni con un `JWT_SECRET` débil.

En el navegador real: ingreso por el mismo origen, la página lee el token CSRF, la cookie de sesión es invisible para JavaScript, una acción protegida responde 403 sin token y 200 con él, y la ruta administrativa responde 404.

**Defecto encontrado y corregido.** Al compilar desde Git Bash, `VITE_API_URL=/api` se convertía en `C:/Program Files/Git/api`, y el portal publicado no podía llamar a su API (la CSP lo bloqueó). Además, el build público heredaba `apps/web/.env`, que es la configuración local de la administración. Ahora `vite.portal.config.ts`:
- usa `/api` por defecto;
- solo acepta `PORTAL_API_URL` con una ruta del mismo origen o una URL `https`;
- rechaza rutas locales.

La prueba OU-04 detecta este caso.

## 3. Diseño de protección (resumen; detalle en `deploy/oracle/README.md`)

- **PostgreSQL:**
  - `listen_addresses='localhost'` y `pg_hba` solo para `127.0.0.1`/`::1` con `scram-sha-256`.
  - La aplicación usa un rol mínimo (`least-privilege-role.sql`), nunca el superusuario.
  - Sin puerto 5432 en la red ni en el firewall.
- **Documentos:**
  - `/srv/gpr/storage`, con permisos 750 para el usuario `gpr` y fuera de toda raíz web.
  - Solo se entregan por la API autenticada, que verifica el SHA-256.
  - Cifrado en reposo (DP-02) pendiente de autorización.
- **Credenciales:**
  - `/etc/gpr/*.env` con permisos 600, generadas en el servidor y distintas de las de este PC.
  - Nunca en el repositorio, en el build público ni en los registros.
  - El servicio público no arranca con secretos débiles ni con cookies sin `Secure` (probado: OU-19 y OU-20).
- **Administración:**
  - Solo por túnel SSH (`ssh -L`) con clave; el puerto 22 se limita a tu IP.
  - Sin bloque en nginx, y el proceso público responde 404 a toda ruta administrativa.
- **Respaldos:**
  - `pg_dump` y almacenamiento cifrados con la clave pública (`secure-backup.mjs`).
  - Copias en Object Storage y una copia externa en V2Networks. Restauración probada trimestralmente.

## 4. Respaldo productivo actual: protección y conservación

**Hallazgos (solo lectura, 10-11-2026):**
- **Permisos de `GPR_FASE12/RESPALDOS_BD`:** solo SYSTEM, Administradores y el usuario `admin`. Correcto para un equipo de un solo usuario. Está ignorada por Git.
- **Nube:** OneDrive está en ejecución pero sin carpetas configuradas; el Escritorio (`C:\Users\admin\Desktop`) no está redirigido ni sincronizado.
- **⚠ Cifrado de los respaldos:** los 14 respaldos `.backup` (12,6 MB, del 28-09-2026 al 10-11-2026) **no están cifrados** (formato `PGDMP` legible). Contienen remuneraciones y datos personales.
- **⚠ Respaldos fallidos:** **3 de los 14 están vacíos (0 bytes)**: dos del 28-09-2026 y uno del 22-10-2026. Hay 11 respaldos válidos, que `pg_restore -l` lee completos. La solución de cifrado está en `deploy/respaldos/CIFRADO_Y_COPIA_EXTERNA.md` (no ejecutada).
- **⚠ Otras copias:** hay más respaldos en el Escritorio (`GPR_RESPALDOS_B0_20261020`, `GPR_Respaldos_Git`, `GPR_RESPALDO_PRE_FASE12_20260928`), sin cifrar y con el mismo nivel de protección.
- **⚠ Punto único de falla:** los respaldos, los bundles de Git y el código están **en el mismo disco** que la base. Si el equipo se pierde o se daña, se pierde todo.
- **Cifrado del disco (BitLocker):** no se pudo consultar sin privilegios de administrador. Verificar con `manage-bde -status C:` como administrador.
- **PostgreSQL local:** escucha en todas las interfaces (`listen_addresses='*'`), pero `pg_hba.conf` solo admite 127.0.0.1/::1, así que una conexión remota se rechaza. Recomendación: `listen_addresses='localhost'`. Es un cambio de configuración que requiere tu autorización y no se aplicó.

**Política de conservación propuesta.** No está aplicada y no se borró nada. Los plazos legales de conservación de la documentación laboral deben validarse jurídicamente.

| Tipo | Frecuencia | Conservación | Ubicación |
|---|---|---|---|
| Previo a una intervención (`gpr_pre_*`) | Antes de cada migración o despliegue | Hasta la siguiente versión mayor + 90 días (mínimo las últimas 10) | Local, cifrado, más una copia externa |
| Diario (automático en Oracle) | 1 al día | 30 días | Object Storage, cifrado |
| Semanal | 1 a la semana | 12 semanas | Object Storage, cifrado |
| Mensual | 1 al mes | 24 meses (o el plazo legal que se valide) | Copia externa cifrada (V2Networks u otra) |
| Prueba de restauración | Trimestral | Registro de la evidencia | Base aislada |

Antes de aplicar la política:
1. Decidir quiénes custodian las claves de respaldo (DP-02: Shamir 2 de 3).
2. Cifrar los respaldos existentes con `secure-backup.mjs`.
3. Llevar una copia cifrada fuera del equipo.

## 5. Dependencias que hoy impiden operar sin este computador

| Dependencia | Situación actual | Cómo se resuelve en Oracle |
|---|---|---|
| Base oficial `gpr` | PostgreSQL 18 en este PC | PostgreSQL 18 en la VM (migración autorizada) |
| API | `node dist/main` iniciado a mano, **sin servicio**: no arranca tras un reinicio del PC | Servicios `systemd` con reinicio automático (`gpr-portal`, `gpr-admin`) |
| Documentos (Gestión Documental, licencias, certificados) | `GPR_FASE12/ALMACENAMIENTO_PRIVADO` en este disco | `/srv/gpr/storage` en la VM (copia verificada por SHA-256) |
| Secretos (`JWT_SECRET`, `RJ_BANK_KEY`) | `apps/api/.env` en este PC | Nuevos, generados en el servidor |
| Generación de PDF | Chrome/Edge de Windows | Chromium EPEL + Carlito en la VM |
| Logos del empleador | `apps/web/public/branding` (ruta relativa) | `BRANDING_PUBLIC_DIR` |
| Respaldos | Solo en este disco, sin cifrar | Cifrados y externos (sección 4) |
| Código fuente | Repositorio local y bundles en el mismo disco (sin remoto, por política) | Copia del bundle en la VM y en un respaldo externo cifrado; definir un remoto privado (decisión tuya) |
| Compilación | En este PC (Git Bash, Windows) | Compilación en la VM (`npm ci` y builds aarch64) |
| Instalador `INSTALAR_GPR_FASE12.ps1` | PowerShell/Windows | Procedimiento Linux de `deploy/oracle/README.md` |
| Collation `Spanish_Chile.936` | Propia de Windows | `es_CL.UTF-8` al restaurar |
| Correo | Canal ARCHIVO (sin envío) | SMTP institucional (autorización) |

Después de migrar, este PC solo se necesita para abrir el túnel SSH de administración, y cualquier otro equipo con OpenSSH sirve.

## 6. Pasos para crear la cuenta de Oracle y comprobar la disponibilidad en Santiago (los haces tú)

1. **Registro:** en `https://www.oracle.com/cloud/free/`, con un correo institucional.
   - Elegir como **Home Region «Chile Central (Santiago)» (`sa-santiago-1`)**. La región de origen no se puede cambiar después, y los recursos Always Free solo existen en ella.
   - Oracle pide una tarjeta para verificar la identidad. Según Oracle, no cobra mientras se usen solo recursos gratuitos. No ingreses la tarjeta en ningún sitio que no sea `oracle.com`.
2. **Control de costos:** nada más entrar, crear un **presupuesto con alerta en USD 1** (Billing → Budgets) para enterarte de cualquier cobro.
3. **Disponibilidad:** Compute → Instances → Create, con la imagen **Oracle Linux 9 (aarch64)** y la forma **VM.Standard.A1.Flex** de 2 OCPU y 12 GB.
   - Si aparece *Out of capacity*, reintentar en otro dominio de disponibilidad u otro horario.
   - Pasar la cuenta a *Pay As You Go* aumenta la disponibilidad y, según Oracle, evita que se recupere una instancia ociosa. Sigue sin costo si no se superan los límites gratuitos. Es una decisión tuya, porque deja la cuenta habilitada para cobrar.
4. **Red:**
   - VCN con subred pública.
   - *Security list* o NSG con 443 y 80 abiertos al público, y 22 **solo desde tu IP**.
   - Sin 3000, 3001 ni 5432.
5. **Acceso:** usar una clave SSH generada en tu equipo (`ssh-keygen -t ed25519`). Oracle solo recibe la clave **pública**.
6. **Validación:** en la VM, `validar-instancia.sh` y luego el ensayo (`deploy/oracle/README.md` §8). Si algo falla, se corrige antes de cualquier paso con datos reales.
7. **Siguientes etapas, con autorización:** instalación definitiva, migración de la base oficial, DNS y TLS, SMTP y publicación.

## 7. Costos posibles

| Concepto | Costo |
|---|---|
| VM A1 de 2 OCPU y 12 GB, 200 GB de bloque, 20 GB de Object Storage y 10 TB de salida | **$0** dentro de los límites Always Free (Oracle redujo el límite de A1 de 4/24 a 2/12) |
| Exceder esos límites o crear recursos fuera de la capa gratuita (más OCPU, más volúmenes o respaldos, otra región) | Pago por uso. Lo evitan el presupuesto con alerta y no crear nada fuera de lo descrito |
| Cuenta *Pay As You Go* (opcional) | $0 si no se exceden los límites, pero la cuenta queda habilitada para cobrar |
| Dominio, DNS y hosting V2Networks | Ya contratados |
| Correo SMTP | El plan gratuito de un proveedor tiene límites diarios; volumen mayor = pago (decisión tuya) |
| Certificado TLS (Let's Encrypt) | $0 |

## 8. Bloqueos

1. **Sin entorno ARM64:** no es posible validar aquí. Se valida en la instancia; instalar WSL o Docker en este PC requiere cambiar la configuración del sistema y tu autorización.
2. **La cuenta de Oracle** requiere tus datos y tu tarjeta.
3. **Por confirmar en la VM:** que haya capacidad A1 en Santiago y que Chromium de EPEL funcione en aarch64.
4. **Con tu autorización, en etapas posteriores:** migración de la base oficial (incluye el cambio de collation), DNS, secretos, SMTP, y el cifrado y custodia de los respaldos.

## 9. Próximos pasos

1. Tú: crear la cuenta (§6, pasos 1 a 5) e informar la IP pública. Sin compartir contraseñas: solo se usa la clave SSH.
2. En la VM: `validar-instancia.sh`, `preparar-base.sh` y las tres baterías, más `verificar-exposicion.sh` desde fuera. Recién entonces, **«validado en Oracle»**.
3. Decidir sobre los respaldos: custodios de las claves, cifrado de los existentes y copia externa.
4. Planificar la migración real: ventana, respaldo verificado, restauración con `es_CL.UTF-8`, comparación de huellas por tabla (como en la migración 108) y verificación de documentos por SHA-256.
