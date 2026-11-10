# GPR en Oracle Always Free · Riesgos de disponibilidad y procedimiento de recuperación

Rige para el ensayo y para una eventual operación productiva, que aún no está decidida.

**Metas propuestas:**
- **RPO 24 h:** como máximo se pierde un día de datos (respaldo diario).
- **RTO 4 h:** el servicio vuelve en menos de 4 horas ante la pérdida total de la VM.

## 1. Riesgos

| # | Riesgo | Probabilidad / efecto | Mitigación |
|---|---|---|---|
| R1 | **Sin SLA:** una sola VM, sin redundancia | Media / el portal y la administración quedan fuera de línea | Monitor externo (V2Networks) y página de estado; recuperación §2 |
| R2 | **Recuperación de instancias ociosas:** Oracle puede recuperar una A1 con CPU, red y memoria bajo el 20% (percentil 95) durante 7 días | Alta en el ensayo; media en producción con poco uso / pérdida de la VM | Respaldos externos diarios y reconstrucción con script (§2.4). Pasar a *Pay As You Go* reduce el riesgo, pero es una decisión tuya (§3) |
| R3 | **Fin de la prueba gratuita (30 días):** se recupera todo lo creado con créditos fuera de Always Free. Si A1 supera 2 OCPU y 12 GB, todas las A1 se deshabilitan y se borran a los 30 días. Object Storage por encima de 20 GB: se borran todos los objetos | Baja si se sigue la guía / pérdida de recursos | Crear solo lo marcado Always Free; presupuesto con alerta; Object Storage por debajo de 20 GB |
| R4 | **Sin capacidad A1** para recrear la VM en Santiago | Media / demora la recuperación | Respaldo del volumen de arranque (5 gratuitos); reintento; como contingencia, volver a operar en el PC local (§2.5) |
| R5 | **Mantención de Oracle:** reinicio o migración de la VM | Baja / minutos | Servicios `systemd` con reinicio automático; PostgreSQL al arranque |
| R6 | **Falla del disco o corrupción de la base** | Baja / pérdida de datos | Respaldos diarios cifrados y externos; prueba de restauración trimestral |
| R7 | **Despliegue defectuoso** | Media / falla funcional | Versiones en carpetas con enlace `current`, reversión inmediata; migraciones con reversión validada |
| R8 | **Pérdida o suspensión de la cuenta** (pago, verificación o abuso) | Baja / pérdida total en Oracle | Copias externas fuera de Oracle (USB y V2Networks); el PC local como contingencia en frío |
| R9 | **Certificado TLS vencido** | Baja / el navegador bloquea el portal | Renovación automática con certbot y alerta del monitor 14 días antes |
| R10 | **IP efímera nueva** al recrear la VM | Media en la recuperación / el DNS apunta a la IP vieja | Actualizar el registro DNS (TTL bajo, 300 s) como parte del procedimiento |
| R11 | **Correo bloqueado** (el puerto 25 está cerrado por Oracle) | Cierta / no se envían avisos | SMTP institucional por el 587; la cola de correo reintenta (E-5) |
| R12 | **Pérdida de la clave de respaldos** | Baja / respaldos irrecuperables | Custodia Shamir 2 de 3 (DP-02) y prueba de reconstrucción |

## 2. Procedimientos de recuperación

**2.1 · Cae un proceso** (portal o administración)
- `systemd` lo reinicia solo (`Restart=always`).
- La sesión del colaborador sigue válida, porque vive en PostgreSQL (probado: OU-16 y REC-02).
- Las solicitudes en curso se reintentan con la misma clave de idempotencia, sin duplicarse (OU-17 y 12b).
- **Verificar:** `systemctl status gpr-portal gpr-admin` y `curl -s https://<dominio>/api/health`.

**2.2 · Se reinicia la VM**
- PostgreSQL y los dos servicios arrancan solos.
- La cola de correo retoma lo pendiente (MAIL-06).
- **Verificar:** lo mismo que en 2.1, más `validar-instancia.sh`.

**2.3 · Despliegue defectuoso**
1. `ln -sfn /srv/gpr/api/<versión-anterior> /srv/gpr/api/current` (y lo mismo para `portal-web`).
2. `systemctl restart gpr-admin gpr-portal`.
3. Si hubo una migración: aplicar su script de reversión validado (`deploy/recuperacion/`). Si la reversión no aplica, restaurar el respaldo previo (2.4, pasos 4 a 6).

**2.4 · Pérdida de la VM (reconstrucción, RTO 4 h)**
1. Crear una nueva VM con `CREAR_INSTANCIA_ALWAYS_FREE.md`, o restaurar el respaldo del volumen de arranque si existe.
2. `instalar-ensayo-ol9.sh` (paquetes base) y `validar-instancia.sh`.
3. Instalar GPR desde el bundle Git de la versión vigente (`deploy/oracle/README.md` §4).
4. Descargar el último respaldo cifrado (Object Storage, USB o V2Networks).
5. `cifrar-respaldos.mjs verificar --estructura`. Luego restaurarlo en la base nueva creada con `es_CL.UTF-8`, y comparar las huellas por tabla con el manifiesto.
6. Restaurar los documentos (`/srv/gpr/storage`) desde su copia cifrada y verificar el SHA-256 de cada versión documental (`gd-integridad`).
7. Generar secretos nuevos y cerrar todas las sesiones previas.
8. Actualizar el DNS a la nueva IP; aplicar TLS; ejecutar `verificar-exposicion.sh`.
9. Registrar el incidente y la pérdida efectiva de datos (desde el último respaldo).

**2.5 · Contingencia: Oracle no disponible por un período largo** (cuenta suspendida o sin capacidad)
- GPR sigue funcionando **localmente** en el PC (modo `all`), restaurando el último respaldo cifrado.
- El portal público queda fuera de servicio y se avisa por la página de estado de V2Networks.
- Al volver Oracle, se migra de nuevo (procedimiento de migración con huellas).

**2.6 · Corrupción de datos detectada**
1. Detener `gpr-portal` y `gpr-admin`.
2. Respaldar el estado actual, aunque esté dañado (evidencia).
3. Restaurar el último respaldo válido en una base aislada y compararlo.
4. Con tu autorización, reemplazar la base y documentar las operaciones perdidas para reingresarlas.

## 3. Decisiones pendientes que afectan la disponibilidad

1. **Pay As You Go:**
   - Reduce el riesgo de recuperación de instancias ociosas y de falta de capacidad.
   - Sigue en $0 si no se exceden los límites, pero la cuenta queda habilitada para cobrar.
   - Hoy **no** se hace, por tu instrucción.
2. **Custodia de la clave de respaldos** (DP-02): sin ella no hay respaldos externos cifrados.
3. **Frecuencia y destinos** de los respaldos en producción (propuesta: diario a Object Storage, semanal a USB).
