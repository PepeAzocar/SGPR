# GPR · ARQ-PORTAL-02 — Conexión de GPR Administrativo con el Portal del Trabajador

**Estado:** propuesta validada técnicamente con datos ficticios (10-11-2026). **No autoriza despliegue productivo ni migración de la base oficial.**

## Resumen

1. **GPR ya es un solo sistema.** El Portal no tiene base propia: lee y escribe en la misma base PostgreSQL, a través de la misma API NestJS y con los mismos servicios transaccionales que la administración. No hace falta sincronizar. Una nómina cerrada aparece en la siguiente consulta del portal, y una solicitud enviada desde el portal ya está en la bandeja administrativa al confirmarse la transacción. Está demostrado en las pruebas 1d, 6a y 7b (46/46, §H).
2. **Recomendación:** un servidor Oracle Always Free en Santiago aloja la API, PostgreSQL, los documentos y el frontend del portal **bajo un mismo origen HTTPS**. Hay dos procesos de la misma versión: *portal*, publicado solo con sus rutas, y *administración*, nunca publicada, accesible solo por túnel SSH. V2Networks queda como página de estado y mantenimiento, monitor externo y destino de copias cifradas.
3. **Cambio respecto de la propuesta inicial.** Con el código actual, **no** se recomienda alojar el frontend del portal en V2Networks:
   - El portal lee el token CSRF desde `document.cookie` (`apps/web/src/colaborador/portalApi.ts`), y la API emite esa cookie solo para su propio host. Con el frontend en V2Networks y la API en Oracle, en hosts distintos, toda operación de escritura fallaría por CSRF.
   - V2Networks usa LiteSpeed compartido y, en la práctica, no permite reenviar `/api` hacia otro servidor (no verificado en su configuración).
   - Alojar el frontend en V2Networks exigiría modificar la entrega del CSRF (ajuste E-7), y aun así el portal no funcionaría si Oracle está caído.

## A. Diagrama de arquitectura

```mermaid
flowchart LR
  subgraph Internet
    W[Colaborador<br/>navegador / móvil]
    O[Operador RR.HH.<br/>su computador]
  end
  subgraph V2N[V2Networks · cPanel compartido]
    ST[Página de estado y mantenimiento]
    MON[cron: monitor externo HTTPS]
    BK2[(Copia externa de respaldos<br/>cifrados con GPG)]
  end
  subgraph OCI[Oracle Always Free · Santiago · VM Arm 2 OCPU / 12 GB]
    NG[nginx :443 TLS<br/>portal.dominio.cl]
    FE[Build estático del portal<br/>/colaborador /verificar]
    PA[Proceso API «portal»<br/>127.0.0.1:3001<br/>solo /api/portal/* y /api/public/certificates]
    AA[Proceso API «administración»<br/>127.0.0.1:3000 · todas las rutas<br/>+ web administrativa]
    PG[(PostgreSQL 18<br/>solo localhost)]
    DOC[(Almacenamiento privado<br/>documentos GD · SHA-256)]
    CH[Chromium headless<br/>PDF oficiales]
    OS[(Object Storage 20 GB<br/>respaldos cifrados)]
  end
  W -- HTTPS cookie HttpOnly + CSRF --> NG
  NG --> FE
  NG -- /api/portal --> PA
  O -- túnel SSH con clave<br/>ssh -L 8443:127.0.0.1:3000 --> AA
  PA --> PG
  AA --> PG
  PA --> DOC
  AA --> DOC
  AA --> CH
  PA -. primer PDF oficial .-> CH
  PG -- pg_dump nocturno cifrado --> OS
  OS -. copia .-> BK2
  MON -- GET /api/portal/auth/capabilities --> NG
  ST -. aviso si OCI cae .- W
```

**Reglas del diagrama:**
- **PostgreSQL** escucha solo en `127.0.0.1`. La lista de seguridad de Oracle abre únicamente el puerto 443 y el 22; este último solo con clave SSH y, si es posible, limitado a tu IP.
- **La administración** no pasa por nginx: solo se alcanza con un túnel SSH. El cliente OpenSSH viene incluido en Windows, así que no hay que instalar nada.
- **Los documentos** quedan en disco, fuera de cualquier ruta web, y se entregan solo mediante endpoints autenticados que verifican su SHA-256.
- **Un solo origen** (`portal.dominio.cl`): cookies `SameSite=Strict`, CSRF de doble envío y CORS sin comodines funcionan sin modificar código.
- **Sin dependencia de tu computador:** solo se usa para abrir el túnel cuando se trabaja en la administración.

## B. Matriz de intercambio de información

Una sola base y servicios comunes: no hay copias ni sincronización. «Inmediato» significa que el cambio es visible en la siguiente consulta, tras el `COMMIT` de la transacción. El portal no hace *push*: la pantalla se actualiza al navegar o recargar.

| Operación | Origen → destino | API / servicio | Momento | Autorización |
|---|---|---|---|---|
| Liquidación definitiva | Cierre del proceso (Adm.) → Portal | `GET /api/portal/payslips`, `/payslips/:id` · `EmployeeRecordsService` (filtro `PUBLISHED`) | Inmediato tras el cierre | Sesión del portal; `employeeId` de la sesión; FINAL + vigente + no bloqueada + proceso CLOSED |
| PDF de la liquidación | Gestión Documental → Portal | `GET /payslips/:id/pdf` (versión oficial GD, SHA-256 verificado) | Inmediato. Si aún no hay recibo oficial, se emite al primer pedido (Chromium) | Igual que la anterior; descarga auditada en `employeeDocumentAudit` y `portal_auditoria` |
| Corrección de nómina | Cierre de la corrección → Portal | Igual; tipo «Corrección N» | Inmediato tras el cierre | Igual; se conserva su número e historial |
| Licencias médicas | Registro administrativo → Portal | `GET /portal/medical-leaves` (selección explícita **sin diagnóstico**) | Inmediato | Sesión del portal y propio colaborador |
| Contratos y datos laborales | Administración → Portal | `GET /portal/me/contracts`, `/me/personal` | Inmediato | Propio colaborador; empresas de sus contratos |
| Saldos de vacaciones | Motor de feriado → Portal | `GET /portal/vacations?legalEntityId=` (saldo **derivado**, nunca almacenado) | Se calcula en cada consulta | Propio colaborador; contrato de la empresa elegida |
| Certificados | Portal (pedido) ↔ GD | `POST /portal/certificates`, `GET /certificates/:id/download`; verificación pública `/api/public/certificates/:code` | Inmediato (PDF en JS puro) | Propio colaborador; código de verificación de un solo propósito |
| Solicitud de vacaciones o permiso | Portal → Bandeja administrativa | `POST /portal/absences` (clave de idempotencia) → `GET /api/vacations/requests` | Inmediato tras el commit; aviso a los aprobadores | CSRF; contrato vigente; circuito `aus_circuito` (jefatura → RR.HH. `vacations.review`) |
| Resolución de la solicitud | Administración → Portal | `POST /api/vacations/requests/:id/decision` → `GET /portal/absences/:id` | Inmediato; notificación interna; correo genérico | `vacations.review` + alcance por empresa + segregación (nadie resuelve lo propio ni dos etapas) |
| Respuesta a una observación o desistimiento | Portal → Administración | `POST /portal/absences/:id/respond` · `/withdraw` | Inmediato | Propio colaborador y CSRF |
| Solicitudes de privacidad (Ley 21.719) | Portal → Bandeja DSR | `POST /portal/privacy/requests`, `GET /portal/privacy` | Inmediato | Propio colaborador; la rectificación no altera liquidaciones definitivas |
| Notificaciones | Servicios → Portal / correo | `PortalNotificationsService.notify` | Notificación en la misma operación; correo **diferido** (`setImmediate`, sin reintento: E-5) | Texto genérico, sin montos ni RUT (prueba 8d) |
| Consultas o reclamos sobre liquidaciones | Portal → Administración | **No implementado** (E-8) | — | — |
| Actualización de datos personales | Portal → Administración | Hoy solo como solicitud de **rectificación** (DSR). No hay edición directa (E-9) | — | — |
| Acuse de recibo documental | Portal → GD | **No implementado** en el portal; la firma electrónica es solo administrativa (E-10) | — | — |

## C. Ejemplo completo: nómina

| Paso | Qué ocurre | Dónde | Visible en el portal |
|---|---|---|---|
| 1. Cálculo | El motor genera los `PayrollResult` (estado CALCULATED) del proceso | Administración (túnel) | **No** (prueba 2a: 404 por id y por PDF) |
| 2. Test de Consistencia | **Hoy es solo una página vacía.** Las conciliaciones del Libro de Remuneraciones y los hallazgos del Agente Auditor cumplen parte del rol | Administración | No |
| 3. Aprobaciones y bloqueo de pagos | Flujo existente del proceso | Administración | No (prueba 2b: resultados FINAL con el proceso sin cerrar no se publican) |
| 4. Cierre definitivo | El proceso pasa a CLOSED (`closedAt`, `closedBy`); los triggers impiden cambiar resultados definitivos | Administración | **Sí, en la siguiente consulta** (prueba 1d) |
| 5. Autorización de publicación | **No existe como paso separado:** el cierre equivale a publicar. Si se exige, ver E-1 | — | — |
| 6. Documento oficial | El recibo GPR-LIQ-1 se emite en Gestión Documental (al cerrar o al primer pedido), con SHA-256 | API (Chromium) | El PDF descargado coincide byte a byte en cada descarga (3b) y no se duplica (3c) |
| 7. Aviso | Hoy no hay notificación automática de «nueva liquidación» (E-2) | — | — |
| 8. Consulta | La colaboradora filtra por año, mes y empresa; las correcciones se muestran como «Corrección N» (1b, 1c, 9b) | Portal | Solo las suyas (4a, 4b) |
| 9. Descarga | `GET /payslips/:id/pdf`, `Cache-Control: no-store`, registro de auditoría (3d) | Portal | — |

**Decisión: basta con consultar los registros definitivos, sin un evento de publicación.**
- Con una sola base, el estado CLOSED del proceso es la fuente de verdad. Un evento sería una segunda fuente que podría desincronizarse.
- Si se quiere una **autorización de publicación** distinta del cierre, debe guardarse como un dato del proceso (por ejemplo, `publishedAt`/`publishedBy`, con un permiso propio) y agregarse al filtro `PUBLISHED`. Sería un **registro**, no un mensaje. Ver E-1.

## D. Ejemplo completo: solicitud de vacaciones

| Paso | Qué ocurre | Prueba |
|---|---|---|
| 1. Envío | La colaboradora autenticada envía `FERIADO_LEGAL` del L al X, con `x-gpr-csrf` y `idempotencyKey`. Sin el encabezado CSRF, se rechaza con 403 | 5b |
| 2. Validación | Contrato vigente de la empresa elegida, tipo solicitable desde el portal, calendario y feriados, saldo. Un bloqueo `pg_advisory_xact_lock` serializa los envíos del colaborador | 5c |
| 3. Registro | Número único `AUS-2026-000001`, estado ENVIADA, paso del circuito, PDF de la solicitud en GD, auditoría `AUSENCIA_SOLICITADA` | 5c, 8f |
| 4. Reintentos | Un reenvío con la misma clave, incluso tras caer la API, devuelve la misma solicitud. Dos envíos **simultáneos** nunca duplican, pero el segundo recibe un 400 («ya tienes la solicitud…») en vez de la respuesta idempotente (E-4) | 12a, 12b |
| 5. Saldo mientras está pendiente | No se registra ningún movimiento. El saldo mostrado reserva los días (disponible 90 → 87, «en solicitud» 3) | 5d |
| 6. Bandeja | La solicitud aparece en `GET /api/vacations/requests` para RR.HH. de **su** empresa. RR.HH. de otra empresa no la ve ni puede resolverla (403). La jefatura directa se omite si no está registrada (`skipIfMissing`) | 6a, 10b, 10c |
| 7. Resolución | RR.HH. aprueba. Se revalida el saldo con los datos del momento, se imputa por anualidad (FIFO), se emite la resolución en GD y se audita. Una segunda aprobación devuelve 409 | 7a, 7c |
| 8. Saldo | Disponible 87, «en solicitud» 0, comprometido 3 | 7b |
| 9. Consulta y aviso | El portal muestra APROBADA; otro colaborador recibe 404; notificación SOLICITUD_APROBADA y correo genérico | 8a–8e |

## E. Diagnóstico técnico

**Ya funciona (validado el 10-11-2026):**
- Una sola base, migrable con un rol sin superusuario en PostgreSQL 16 y 18.
- Publicación de liquidaciones FINAL y CLOSED, sin preliminares.
- PDF oficial desde Gestión Documental, con huella y auditoría.
- Protección contra el acceso horizontal.
- Separación entre empresas, también para el operador de RR.HH.
- Varios contratos por persona.
- Sesión del portal persistida en la base (sobrevive a un reinicio), CSRF, cierre de sesión con revocación, y separación entre el token administrativo y la cookie del portal.
- Solicitudes de ausencia con circuito, segregación de funciones, idempotencia y bloqueo por colaborador.
- Saldos derivados.
- Notificaciones sin montos.
- Certificados.
- Solicitudes de privacidad.
- Licencias sin diagnóstico.

**Actualización del 10-11-2026: E-3, E-4, E-5 y E-6 implementados y probados** (E2E 78/78 con datos ficticios: las 46 originales y 32 nuevas de aislamiento, idempotencia, cola de correo y recuperación; evidencia en `evidencias/arq-portal-02-e2e-v2.log`).

| Id | Estado | Implementación |
|---|---|---|
| E-3 | Implementado | `src/common/surface/` (`GPR_API_SURFACE` = portal, admin o all; denegación por defecto previa al enrutamiento; `/api/health` sin datos; `HOST`). Configuración para Oracle en `deploy/oracle/` |
| E-4 | Implementado | La clave se resuelve dentro de la transacción, bajo un bloqueo por clave y otro por colaborador. Valida que sea el mismo usuario, el mismo colaborador y la misma operación (`idempotency.ts`) |
| E-5 | Implementado | Cola `col_correo_cola` (migración `20261214090000`, **no aplicada en la base oficial**), `mail-queue.service.ts`, reintentos con espera creciente y límite, deduplicación, *lease* con `SKIP LOCKED` y candados en la base |
| E-6 | Implementado | `apps/web/portal.html`, `src/portal-main.tsx`, `vite.portal.config.ts` y `npm run build:portal`: 384 KB, sin sesión ni páginas administrativas |

**Necesita ajustes (código acotado, sin tocar el motor de nómina):**

| Id | Ajuste | Motivo |
|---|---|---|
| E-1 | Autorización de publicación separada del cierre (opcional) | Lo pide el flujo propuesto; hoy cerrar equivale a publicar |
| E-2 | Notificación «nueva liquidación disponible» al cerrar | Hoy el colaborador no recibe aviso |
| E-3 | Superficie de la API por proceso (`GPR_API_SURFACE=portal`): devolver 404 en código para todo lo que no sea `/api/portal/*` o `/api/public/certificates`, más `/api/health` sin datos | La separación hoy depende solo de nginx; debe poder comprobarse en el código |
| E-4 | Revisar la clave de idempotencia **dentro** del bloqueo de la transacción | Un envío simultáneo recibe 400 en vez de la misma respuesta (sin duplicar) |
| E-5 | Cola de correo con reintento (`emailStatus` ERROR o NO_APLICA → reenviar con espera creciente) | El correo se envía una sola vez fuera de la transacción; un fallo SMTP o un reinicio pierde el aviso |
| E-6 | Build separado del portal (`/colaborador` y `/verificar`, sin el código de la administración) | No publicar el código del frontend administrativo |
| E-7 | Solo si el frontend va en otro host: entregar el CSRF en la respuesta (login y sesión) en vez de leerlo de `document.cookie` | Incompatibilidad entre hosts distintos (Resumen, punto 3) |
| — | `JWT_SECRET` y `PORTAL_MFA_KEY` propios del servidor, SMTP institucional con SPF/DKIM/DMARC, cookie admin con HTTPS (DP-02), cifrado de documentos y respaldos (DP-02) | Ya preparados; activarlos requiere tu autorización |

**No implementado:**

| Id | Funcionalidad |
|---|---|
| E-8 | Consultas o reclamos sobre liquidaciones (tipo de solicitud, bandeja y circuito) |
| E-9 | Actualización directa de datos personales con revisión de RR.HH. (hoy solo como rectificación DSR) |
| E-10 | Acuse de recibo o firma de documentos desde el portal |
| E-11 | Test de Consistencia como control previo al cierre (hoy es solo una página vacía) |
| E-12 | Monitorización: endpoint de salud, alertas y registros técnicos sin datos personales |
| E-13 | Bandeja administrativa unificada: hoy las ausencias están en `/vacations/admin` y la privacidad en la bandeja DSR |

## F. Riesgos y costos

| Riesgo | Efecto | Mitigación |
|---|---|---|
| Oracle no tiene capacidad Arm en Santiago al crear la VM | No se puede crear el servidor | Reintentar. Como alternativa, una cuenta *Pay As You Go* sin superar los límites gratuitos ($0, con tarjeta registrada) |
| Oracle recupera una instancia ociosa (CPU, red y memoria bajo el 20% durante 7 días) | Caída total | Cuenta *Pay As You Go* (según Oracle, la recuperación aplica a cuentas solo gratuitas; verificar al contratar) |
| Sin SLA, un solo servidor | Indisponibilidad del portal y de la administración | Monitor externo en V2Networks, página de mantenimiento, restauración documentada (RTO de 4 h) |
| Caída de Oracle | El portal y la administración quedan fuera de servicio; las solicitudes no se pierden porque el cliente reintenta con la misma clave (11a, 12b) | Avisar en la página de estado de V2Networks |
| Caída de V2Networks | Solo se pierde la página de estado y la copia externa; el portal sigue operando | — |
| Respaldo inconsistente entre la base y los documentos | Documentos huérfanos o faltantes | `pg_dump` y luego copia del almacenamiento. Los documentos son inmutables, así que basta con verificar que toda versión GD tenga su archivo con el mismo SHA-256 (el Auditor ya lo comprueba) |
| Recursos: 2 OCPU y 12 GB para el motor de nómina, Chromium y el portal | Lentitud en los cierres masivos | La base actual pesa 33 MB; el LRE con 3.000 colaboradores tomó 6 s en el PC. Medirlo en la VM antes de migrar |
| V2Networks compartido: 1 CPU y 4 GB con Nexus-Wood | — | No aloja datos personales en claro |
| Ley 21.719 | Oracle actúa como encargado del tratamiento; los datos quedan en Chile | DPA de Oracle, registro de tratamientos, cifrado de documentos y respaldos (DP-02) |

**Costo mensual adicional: $0.** Oracle exige una tarjeta para verificar la identidad y V2Networks ya está contratado. El dominio es propio; cambiar el DNS requiere tu autorización. El correo requiere un proveedor SMTP institucional: si es gratuito, verificar sus límites.

## G. Plan de implementación (sin afectar Nómina)

| # | Tarea | Depende de | Toca Nómina |
|---|---|---|---|
| 1 | E-3 superficie de API, E-6 build del portal, E-4 idempotencia y E-5 cola de correo, con pruebas | — | No |
| 2 | E-2 aviso de nueva liquidación y, si lo decides, E-1 autorización de publicación | 1 | No (solo lee el estado del proceso) |
| 3 | Crear la cuenta Oracle y la VM en Santiago: PostgreSQL 18 solo local, nginx, Chromium, firewall 443/22, usuario de servicio | Tu autorización y la cuenta | No |
| 4 | Copia completa de GPR en la VM **con datos ficticios**: repetir esta batería (46 pruebas) por HTTPS desde una red externa y medir los tiempos del motor | 1, 3 | No |
| 5 | Respaldos cifrados (`secure-backup.mjs`) hacia Object Storage y V2Networks; prueba de restauración completa, base y documentos | 3 | No |
| 6 | Secretos del servidor, SMTP con SPF/DKIM/DMARC, registro de tratamientos y DPA | Tu autorización | No |
| 7 | Migración de la base oficial: respaldo verificado, ventana sin cálculos, `pg_restore` en la VM, comparación de huellas y conteos | 1–6 y tu autorización expresa | Solo la traslada, sin cambiarla |
| 8 | DNS `portal.dominio.cl` → VM; TLS; publicación; prueba de usuario autenticado desde una red externa | 7 y tu autorización | No |
| 9 | E-8 a E-13 según tu prioridad | 8 | No |

## H. Pruebas ejecutadas (10-11-2026)

**Entorno de prueba:**
- Base temporal `gpr_arq_e2e`, creada solo con las migraciones (107) y el seed de catálogos públicos.
- Rol dueño sin superusuario.
- **Datos 100% ficticios:** dos empresas; dos colaboradores, uno con dos contratos; seis liquidaciones (cerrada, corrección, calculada con resultados FINAL, preliminar); cuatro cuentas.
- API real (`node dist/main.js`) como proceso aparte, detenida y reiniciada durante la prueba.
- Correo por el canal ARCHIVO, sin envíos.

**Resultado: 46 OK · 0 FALLA.** Evidencia en `evidencias/arq-portal-02-e2e.log`.

| Escenario pedido | Pruebas |
|---|---|
| 1. Publicación de nómina definitiva | 1, 1b, 1c, 1d |
| 2. Rechazo de preliminares | 2a–2d |
| 3. PDF autorizado | 3a–3d |
| 4. Documentos ajenos | 4a–4f |
| 5. Solicitud de vacaciones | 5a–5e |
| 6. Bandeja administrativa | 6a, 6b |
| 7. Aprobación y saldo | 7a–7c |
| 8. Resultado en el portal | 8a–8f |
| 9. Varios contratos | 9a, 9b |
| 10. Separación entre empresas | 10a–10c |
| 11. Recuperación tras una interrupción | 11a, 11b |
| 12. Reintentos sin duplicados | 12a, 12b |

Además se probó: login sin revelar si la cuenta existe, y cierre de sesión con revocación.

**Reglas de integridad de PostgreSQL que actuaron durante la prueba:**
- `Contract_no_overlap_same_staff_category`: contratos traslapados en el mismo estamento.
- `PayrollProcess_type_shape_check`: estados válidos por tipo de proceso.
- Unicidad de la secuencia de resultados por persona y período.

**No probado:**
- Despliegue en Oracle real, TLS, DNS, red externa y dispositivos móviles: falta la cuenta y tu autorización.
- Chromium en Arm.
- Rendimiento del motor en la VM.
