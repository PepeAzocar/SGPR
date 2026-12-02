# DOC-02 — Documento de origen, registro, aprobación y firma electrónica de posiciones

Complementa DOC-01 (aprobación de versiones, verificación y QR: `docs/cierre/CIERRE_2026-12-01_DOC01_TZ01.md`).

## 1. Principio rector y reglas de oro

**La autoridad define y autoriza; el operador registra; el revisor verifica; el aprobador certifica y firma.**
GPR materializa y resguarda las decisiones de la organización, sin sustituir a quienes tienen facultades para adoptarlas.

1. La autoridad define y autoriza; el operador registra.
2. El documento de origen es obligatorio (desde el borrador).
3. El revisor verifica la concordancia documental.
4. El aprobador certifica y firma.
5. La firma GPR no sustituye la autorización de origen.
6. Una versión aprobada y firmada es inmutable.
7. Una versión rechazada no se reactiva.
8. Toda modificación requiere una nueva versión.
9. Toda nueva definición requiere respaldo autorizado.
10. La documentación histórica no se elimina ni se falsifica.
11. Aprobación y vigencia son eventos diferentes.
12. El backend (y la base) garantizan el cumplimiento de las reglas.
13. Toda actuación es auditable.

Un administrador técnico no adquiere facultades organizacionales: revisar y aprobar exigen `positions.review` / `positions.approve` asignados explícitamente (sin atajo del ADMIN), con segregación por persona (RUN).

## 2. Funcionalidad

| Elemento | Dónde | Qué hace |
|---|---|---|
| Formulario FDSPO | Posiciones → «Descargar formulario de definición de posición»; detalle → «Formulario de definición (modificación / supresión)» | PDF imprimible o rellenable (AcroForm). Creación en blanco; modificación precargada con la versión actual («información actualmente autorizada» + «modificación solicitada»); supresión con las dependencias detectadas. Anexo con códigos y denominaciones válidos. Versión `FDSPO v1.0`. **No crea ni modifica registros ni versiones.** |
| Documento de origen y autorización | Formulario de la posición (sección obligatoria) y panel de aprobación | Registra tipo y número del documento habilitante, emisión y autorización, autoridad y cargo, fecha efectiva autorizada, modalidad de firma de origen, archivo principal y complementarios. Se conserva en Gestión Documental (SHA-256, empresa, usuario, fecha). |
| Flujo | Panel «Aprobación y documento oficial» | Borrador → (declaración del operador) Pendiente de revisión → (declaración del revisor) Pendiente de aprobación → (certificación + firma TOTP) Aprobada. Rechazo por el revisor o el aprobador con observación y tipo de error. |
| Firma de aprobación GPR | Panel, «Aprobar y firmar» | Firma electrónica simple interna con autenticación reforzada TOTP. **No es firma electrónica avanzada.** Al firmar se conserva la ficha oficial en GD en la misma transacción. |
| Ficha oficial | «Generar PDF» / «Descargar ficha oficial conservada» | Preliminar (marca de agua) mientras no se aprueba; la oficial aprobada y firmada se descarga tal como se conservó (no se regenera). Incluye origen, autoridad, fechas, actuaciones, modalidad de firma, estado, código y QR. |
| Políticas documentales | API `/position-documents/policies` (permiso `documents.config`) | Por empresa y movimiento: tipos aceptados, autoridades competentes, modalidad (FES_TOTP / FEA), número de firmas (1–5). Solo endurecen la política base; la base rechaza reducir mínimos. |
| Regularización | Lista de posiciones (marca «Pendiente de regularización») y panel | Vincula un documento de origen a la versión histórica existente sin modificar sus antecedentes; luego sigue el flujo normal. |

### Movimientos y reglas
- **Creación**: documento `CREACION` sin posición; la vigencia desde debe coincidir con la fecha efectiva autorizada.
- **Modificación**: documento `MODIFICACION` de esa posición; la versión se registra con la fecha efectiva autorizada. No se registra una nueva versión mientras otra está en revisión o aprobación.
- **Supresión**: estado inactivo con documento `SUPRESION`; se bloquea si hay contratos vigentes o posiciones subordinadas activas a la fecha efectiva (`GET /positions/:id/suppression-check`). No se elimina nada.
- **Error de registro** (rechazo `ERROR_REGISTRO`): nueva versión con el **mismo** documento (vínculo `CORRECCION`).
- **Error de definición** (rechazo `ERROR_DEFINICION`): el documento queda `OBSERVADO_DEFINICION` y se exige un nuevo documento autorizado.
- Si el documento habilitante contiene todos los antecedentes, no se exige el FDSPO; si no, se exigen complementarios autorizados.
- Un documento escaneado se registra como «firma manuscrita digitalizada (no es firma electrónica)». Si se declara firma electrónica avanzada, el archivo debe contener una firma embebida; GPR la preserva pero **no la valida criptográficamente** (no hay validador habilitado).

### Uso operacional y vigencia
Los contratos se vinculan a la **versión operativa**: la última APROBADA cuya fecha efectiva ya rige. Las versiones históricas «No sometidas» (anteriores a DOC-02) siguen operando con advertencia de regularización. Sin versión operativa, no se admite un contrato nuevo (ni el cambio de posición de un contrato) en la posición.

## 3. Técnica

- Migración `20270110090000_doc02_origen_posiciones` (aditiva). Reversión probada en copia: `docs/posiciones/DOC-02_reversion.sql`.
- Tablas (diseño transversal por `objetoTipo`): `doc_politica` (+ `doc_politica_historial`), `doc_origen`, `doc_origen_vinculo`, `doc_declaracion`, `doc_firma_intencion`, `doc_firma_interna`; columna `posicion_version_evento.tipoRechazo` y acción `FIRMA_PARCIAL`; categoría GD `gdcat_origen_posicion`.
- Guardas en la base: `position_version_guard` exige documento de origen vigente y declaración del operador para pasar a revisión, declaración del revisor para pasar a aprobación, y certificación del aprobador, firma interna con ficha conservada y documento oficial en GD para aprobar. `doc_origen` inmutable (solo se fija la posición creada y el estado con motivo). Declaraciones, vínculos y firmas inmutables. Un paso TOTP no autoriza dos firmas (`UNIQUE(firmanteUserId, totpPaso)`).
- Backend: `src/positions/position-origin.service.ts` (políticas, origen, vínculos, supresión, regularización, declaraciones); `position-documents.service.ts` (transiciones, intención y firma, PDF oficial); `position-documents.controller.ts` (`PositionOriginController` en `/position-documents`); `positions.controller.ts` (origen obligatorio en POST/PATCH); `positions.service.ts` (`hiringCheck` con versión operativa); `position-rules.ts` (`operativeVersion`).
- Firma (dos pasos): `POST /positions/:id/versions/:v/signature-intent` fija hora e identidad (un solo uso, 10 min) y devuelve la ficha prospectiva; el navegador compone el PDF; `POST …/approve-sign` (multipart: `file`, `intentId`, `totp`, `declaration`) verifica TOTP sin reutilización, intención, declaración, PDF (código de verificación e intención) e integridad del documento de origen, y en **una** transacción: consume TOTP e intención, registra declaración y firma (evidencia SHA-256), crea la ficha oficial en GD, registra la emisión verificable y aprueba. Cualquier falla revierte todo.
- `GET /positions/:id/versions/:v/official-pdf` entrega el original conservado (GD verifica su SHA-256 antes de entregarlo).
- Web: `lib/positionFormPdf.ts` (FDSPO, `FDSPO_SECTIONS` con `dtoKey` por campo), `components/OriginDocumentSection.tsx`, `components/PositionApprovalPanel.tsx`, `lib/positionPdf.ts`, `pages/PositionsPage.tsx`.

## 4. Guía breve de operación

1. **Autoridad**: descarga el FDSPO (o emite resolución, decreto, acuerdo o acta), lo completa y lo firma.
2. **Operador** (people.manage): en el formulario de la posición, «Incorporar documento de origen», adjunta el archivo firmado y sus antecedentes; registra fielmente; guarda (la versión queda en Borrador).
3. **Operador**: en el panel, marca la declaración de concordancia y «Enviar a revisión».
4. **Revisor** (POSITION_REVIEWER, otra persona): compara con el documento, marca su declaración y acepta, o rechaza indicando el tipo de error y la observación.
5. **Aprobador** (POSITION_APPROVER, tercera persona, con TOTP activo): marca la certificación, ingresa el código TOTP y «Aprobar y firmar». La ficha oficial queda conservada.
6. **Regularizar** posiciones antiguas: abrir el detalle, incorporar el documento (movimiento «Regularización») y «Regularizar: vincular»; luego seguir los pasos 3–5.

## 5. Pruebas

- `apps/api/test/doc02.functional.mjs` (HTTP, copia aislada): `DIST=dist_doc02 node test/doc02.functional.mjs gpr_tmp_<copia>`.
- `apps/api/src/positions/position-rules.spec.ts` (versión operativa).
- `apps/web/src/lib/positionFormPdf.test.ts` (FDSPO); `apps/web/src/lib/doc02.sample.test.ts` + `apps/api/test/doc02-sample.mjs` (ejemplo de ficha oficial firmada en copia).
- Suites anteriores que registran posiciones usan `test/helpers/doc02-origin.mjs` (documento de origen ficticio, solo en copias).

## 6. Entregables de muestra (docs/fichas/doc02, sin seguimiento en Git)

FDSPO imprimible, rellenable, modificación precargada, supresión, ejemplo ficticio completado; ficha preliminar y ficha oficial firmada en ambiente de pruebas (cuentas técnicas de prueba, datos ficticios).
