# Portal del Colaborador — Tratamiento de datos personales (Ley 19.628 y Ley 21.719, vigente desde el 01-12-2026)

Insumo para el Registro de Actividades de Tratamiento (RAT) y la política de privacidad de la empresa.
La validación jurídica corresponde a la empresa.

| Elemento | Portal del Colaborador |
|---|---|
| Responsable | Empleador de cada trabajador (cada empresa con contrato vigente o histórico) |
| Finalidad | Autoservicio laboral: consulta de vacaciones, descansos, liquidaciones, licencias médicas, certificados y documentos; solicitudes de ausencia |
| Base de licitud | Ejecución del contrato de trabajo y cumplimiento de obligaciones legales (Código del Trabajo; Ord. DT 821/2023 sobre documentación laboral electrónica) |
| Titulares | Trabajadores con una cuenta vinculada a su ficha (vínculo único, auditado en Seguridad) |
| Datos tratados | Identificación y contacto; contrato; remuneraciones (liquidaciones definitivas); feriados y descansos; licencias médicas **sin diagnóstico**; certificados |
| Datos sensibles | Licencias médicas. Solo se muestran tipo, fechas, días, estado, entidad pagadora, días subsidiados y de carencia, y avisos explícitos de RR.HH. No se publican diagnósticos, profesional tratante, documentos clínicos, observaciones internas ni montos ni valorizaciones del empleador |
| Destinatarios | Solo el titular. La verificación pública de certificados muestra número, tipo, emisor, fecha, estado, huella SHA-256 e iniciales del titular |
| Seguridad | HTTPS obligatorio en el despliegue; cookie HttpOnly, Secure y SameSite=Strict; protección CSRF; segundo factor opcional; bloqueo por intentos fallidos y limitación de solicitudes; contraseñas con bcrypt; tokens de un solo uso guardados como hash; aislamiento por colaborador y por empresa verificado en el servidor; documentos con SHA-256 y verificación al descargar |
| Trazabilidad | Registro `col_auditoria`, encadenado por hash y de solo agregar. Registra la identidad, el colaborador, la empresa, la fecha y hora, el tipo de evento, el documento y el resultado de cada ingreso, consulta, descarga, emisión, solicitud y aprobación; también los intentos rechazados |
| Conservación | Documentos laborales: según la categoría documental (`retentionYears`). Registros de auditoría: permanentes (solo agregar). Sesiones e intentos: definir una política de depuración |
| Derechos del titular | Acceso (el propio portal); rectificación (se solicita a RR.HH.); oposición y portabilidad según el procedimiento de la empresa |
| Pendientes para el 01-12-2026 | Incorporar este tratamiento al RAT de la empresa; publicar la política de privacidad y su enlace en el portal; designar el canal de ejercicio de derechos; definir los plazos de depuración de sesiones e intentos; revisar los contratos con el proveedor de correo y el de hosting (encargados de tratamiento) |
