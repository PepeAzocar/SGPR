# GPR · Matriz de cumplimiento Ley 21.719 (DP-01)

Evaluación técnica preparada el 2026-11-09 y actualizada en DP-02 el mismo día. **No declara la conformidad jurídica de GPR**: esa conclusión requiere revisión especializada y las decisiones de cada empleadora.

Fuente legal: Ley N.° 21.719, Diario Oficial N.° 44.023 (13-12-2024), CVE 2583630. SHA-256 del PDF oficial: `a760962caa0348d4ad9d7530a42eee12370d5dd74ea968a19ab91f1c86109e2a`. Vigencia: 1-12-2026, primer día del mes 24 tras la publicación (disposición transitoria primera). Un proyecto de postergación (Boletín 18.623-07) estaba en trámite y no es ley a esta fecha.

Clasificación:
- **OV**: obligación legal verificada en el texto oficial.
- **IJ**: interpretación jurídica pendiente de validación.
- **BP**: buena práctica técnica.

Resultados:
- **IMPLEMENTADO**: control en funcionamiento y probado.
- **PREPARADO**: probado en aislamiento, pendiente de autorización.
- **PARCIAL**: cubre una parte del requisito.
- **PENDIENTE**: sin control.

| Norma | Requisito | Tipo | Control implementado | Evidencia | Resultado | Brecha pendiente |
|---|---|---|---|---|---|---|
| Art. 3° b), c) | Finalidad y proporcionalidad por tratamiento | OV | Inventario versionado con finalidad, base legal, categorías y destinatarios; las 19 Clases de Datos quedan asociadas a un tratamiento; matriz completa en `GOBERNANZA_TRATAMIENTOS.md` | `dp_tratamiento`, `dp_clase`; auditor `DP_SIN_FINALIDAD` | PARCIAL | Validación jurídica de las 15 filas (todas siguen en POR_VALIDAR) |
| Art. 3° c) | Conservación limitada | OV | Plazo y fundamento por tratamiento; el auditor alerta conservación vencida solo con plazo determinado | `retentionExpired`; auditor `DP_CONSERVACION_VENCIDA` | PARCIAL | Plazos propuestos y fundamentados (`GOBERNANZA_TRATAMIENTOS.md`), sin cargar en GPR; las normas que los fundan, fuera de la Ley 21.719, deben verificarse en su texto oficial; no hay supresión ni anonimización automática |
| Art. 3° e) | Demostrar cumplimiento | OV | Registros inalterables de accesos, solicitudes, incidentes, decisiones y auditorías; esta matriz | Triggers `gd_inmutable` y `dp_*_guard` | IMPLEMENTADO | — |
| Art. 3° f); 14 quinquies | Seguridad adecuada al riesgo | OV | Permisos granulares en datos bancarios, familiares y sindicales; máscara del número de cuenta, también en altas y ediciones; alcance por empresa en cuentas bancarias. Preparados y probados con los interruptores activos: cifrado de documentos, de respaldos y del número de cuenta; custodia de claves (Shamir 2 de 3); rol de mínimos privilegios; sesión administrativa por cookie con CSRF | `bank-crypto.ts`, `admin-session.ts`, `scripts/`, `CUSTODIA_DE_CLAVES.md`; E2E con el rol mínimo | PARCIAL | Activar cada pieza con autorización y custodia de claves definida |
| Art. 3° h); 14 bis | Confidencialidad del personal | OV | Revelar la cuenta completa exige `people.bank.reveal`, asignado de forma explícita (ADMIN no lo hereda) | Prueba E2E | IMPLEMENTADO | Asignar el permiso solo a quien pague |
| Arts. 4° a 9° | Acceso, rectificación, supresión, oposición y portabilidad | OV | Bandeja por empresa y «Privacidad / Mis Datos» en el Portal; copia JSON sin credenciales ni datos de terceros | `dp_solicitud`; prueba E2E | IMPLEMENTADO | El alcance de la portabilidad (art. 9°) es IJ |
| Art. 6° | Rectificación con efecto remuneracional | IJ | Exige referencia a una nómina de corrección; nunca altera liquidaciones definitivas | `propose()` | IMPLEMENTADO | Comunicar la rectificación a los destinatarios |
| Art. 7° | Supresión con excepciones legales | OV/IJ | El rechazo fundado conserva los datos con obligación legal; nada se borra | Prueba E2E | IMPLEMENTADO | Matriz de obligaciones de conservación (IJ) |
| Art. 8° bis | Decisiones automatizadas: información, explicación, intervención humana y revisión | OV | Una liquidación bloqueada queda registrada con su explicación; el titular la ve y pide revisión humana | `dp_decision_auto`; Portal | PARCIAL | Solo cubre bloqueos de liquidación; la excepción aplicable (letras a, c) es IJ |
| Art. 8° ter; 11 | Bloqueo temporal fundado, respuesta en 2 días hábiles; no afecta el almacenamiento | OV (art. 11 verificado en el texto oficial en DP-02) | Plazo de 2 días hábiles y alerta | `dueDate()` | PARCIAL | No impide técnicamente el tratamiento durante el bloqueo |
| Art. 11 | Respuesta en 30 días corridos, prórroga única hasta 30 días, denegación fundada con aviso del plazo de 30 días hábiles para reclamar ante la Agencia | OV (verificado en el texto oficial en DP-02) | Plazos y prórroga única; el rechazo exige el fundamento y la mención de la Agencia y de los 30 días hábiles; propone una persona y decide otra | `responseIssues()`; restricción `dp_solicitud_doble_control` | IMPLEMENTADO | Procedimientos de autenticación que dicte la Agencia |
| Art. 13 | Bases de licitud distintas del consentimiento | OV | Base propuesta por tratamiento (13 b, 13 c) | Inventario | PARCIAL | Validación jurídica; no usar el consentimiento como base laboral (IJ) |
| Art. 14 ter | Información y política accesible | OV | Políticas versionadas e inalterables, publicadas por una persona distinta y visibles en el Portal | `dp_politica` | PARCIAL | Borradores v0.1 en `politicas/`, estructurados según las letras a) a l) del art. 14 ter; falta la revisión jurídica y la publicación |
| Art. 14 sexies | Reporte a la Agencia, registro y aviso a titulares (sensibles, menores de 14, financieros) | OV | Registro de incidentes con deberes calculados; no se cierra sin reporte, aviso y medidas | `incidentDuties()`; prueba E2E | IMPLEMENTADO | Canal de reporte de la Agencia |
| Art. 15 bis | Contrato con encargados | OV | Encargado y referencia de contrato por empresa | `dp_empresa` | PARCIAL | Suscribir los contratos (IJ) |
| Art. 15 ter | Evaluación de impacto (sensibles sin consentimiento; tratamiento masivo) | OV | Evaluaciones por tratamiento, preparadas y aprobadas por personas distintas; riesgo alto no aprobable | `dp_eipd` | PARCIAL | Elaborarlas (al menos T02, T03, T05, T06, T07 y T08) |
| Art. 16; 16 bis | Datos sensibles y de salud | OV | Clasificación SENSIBLE/ESPECIAL; permisos granulares; cifrado documental preparado | Inventario y guard | PARCIAL | Activar el cifrado; base del art. 16 bis (IJ) |
| Arts. 20 y 44 | Régimen de órganos públicos | OV | Régimen PRIVADO/PÚBLICO por empresa | `dp_empresa.regime` | PARCIAL | Obligaciones propias del Título IV y Ley 20.285 (IJ) |
| — | Separación por empresa | BP | Alcance estricto por empresa en Nómina y, desde DP-02, en cuentas bancarias; auditor `DP_ACCESO_CRUZADO` | Prueba E2E | PARCIAL | Grupo familiar y sindicatos aún sin alcance por empresa; no existe alcance por establecimiento |
| — | Detección de accesos indebidos | BP | Registro de consultas, descargas, exportaciones (incluido el archivo del lote bancario), modificaciones y revelaciones de cuentas; auditor de accesos masivos, descargas, exportaciones, revelaciones, permisos excesivos y rol legado | `privacy-findings.ts`; E2E | IMPLEMENTADO | Calibrar umbrales con el uso real |
| Art. 14 quinquies | Cifrado del número de cuenta | BP | AES-256-GCM con índice ciego, con el mismo formato que Retenciones Judiciales y clave propia; los pagos y los lotes leen el número completo; script de conversión y reversión en una transacción | `bank-crypto.ts`, `encrypt-bank-accounts.mjs`; E2E | PREPARADO | Activar `GPR_BANK_ENCRYPTION` y convertir las cuentas oficiales; las instrucciones de pago históricas siguen en claro |
| Art. 14 quinquies | Sesión administrativa resistente al robo del token | BP | Cookie HttpOnly, Secure y SameSite=Strict con CSRF firmado; Bearer aceptado durante la transición | `admin-session.ts`; E2E | PREPARADO | Activar `ADMIN_COOKIE_AUTH` con HTTPS |
| Art. 14 quinquies | Mínimos privilegios en la base | BP | Rol sin DDL, sin desactivar triggers ni escribir migraciones; las cinco suites E2E corren con él | `least-privilege-role.sql`; E2E | PREPARADO | Crear el rol, rotar credenciales y cambiar `DATABASE_URL` |
| — | Respaldos protegidos | BP (art. 14 quinquies) | `secure-backup.mjs` (AES-256-GCM) con restauración probada | Prueba en copia temporal | PREPARADO | Custodia de la clave y reemplazo de los respaldos en claro |

## Pendientes que requieren autorización o decisión jurídica (actualizado en DP-02)

Todo lo siguiente quedó **preparado y probado en copias temporales**. Nada se activó sobre la información oficial.

1. **Custodia de claves** (decisión previa a todo cifrado): custodios de las 3 partes, ubicación del archivo de claves y periodicidad de la rotación. Ver `CUSTODIA_DE_CLAVES.md`.
2. **Cifrado documental:** `GPR_KEY_FILE` con la clave `storage` y `encrypt-storage.mjs --aplicar`, con la API detenida y un respaldo previo.
3. **Respaldos cifrados:** usar `secure-backup.mjs` y reemplazar los respaldos en claro de `RESPALDOS_BD` (12 a la fecha) solo después de una restauración probada.
4. **Cifrado del número de cuenta:** `GPR_BANK_ENCRYPTION=on` y `encrypt-bank-accounts.mjs --aplicar`. La migración aditiva de columnas está aplicada; las cuentas siguen en claro.
5. **Rol de PostgreSQL de mínimos privilegios:** crear el rol, rotar la contraseña y cambiar `DATABASE_URL`. Las migraciones siguen con el usuario propietario.
6. **Sesión administrativa por cookie:** `ADMIN_COOKIE_AUTH=on`, exige HTTPS (cookie `Secure`).
7. **Validación jurídica:**
   - Los 15 tratamientos, los plazos propuestos y las normas que deben verificarse en su texto oficial.
   - El régimen de la corporación municipal.
   - Los arts. 8° bis, 16 bis y 16 quáter.
   - Las 4 políticas en borrador.
8. **Asignación de permisos:** `privacy.dsr.approve` y `people.bank.reveal` no los tiene nadie. Hay un solo ADMIN, por lo que no se puede cumplir el doble control (proponer y aprobar) sin asignar un segundo usuario.
9. **No implementado:**
   - Alcance por empresa en grupo familiar y sindicatos.
   - Alcance por establecimiento.
   - Impedimento técnico del tratamiento durante un bloqueo temporal.
   - Cifrado de las instrucciones de pago y transferencias históricas.
