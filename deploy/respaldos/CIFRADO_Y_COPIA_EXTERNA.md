# GPR · Cifrado y copia externa de los respaldos locales (PREPARADO, NO EJECUTADO)

**Estado:** la herramienta está lista y probada con respaldos ficticios. **Los 14 archivos reales no se han tocado.** Ejecutar requiere tu autorización expresa.

## 1. Situación actual (inventario de solo lectura, 10-11-2026)

`node apps/api/scripts/cifrar-respaldos.mjs inventario RESPALDOS_BD`:
- **14 archivos (12,6 MB)**, todos **sin cifrar**. Contienen remuneraciones y datos personales.
- **3 están vacíos (0 bytes):** son respaldos fallidos y no sirven para recuperar.
  - `gpr_pre_fase12_20260928_214349.backup`
  - `gpr_pre_fase12_20260928_214413.backup`
  - `gpr_pre_fase12_20261022_074243.backup`
- **11 son válidos:** `pg_restore -l` los lee completos (entre 585 y 2.565 entradas cada uno).
- **Mismo disco:** están junto a la base, el código y los bundles de Git. No hay copia fuera del equipo.

Además, hay copias en el Escritorio (`GPR_RESPALDOS_B0_20261020`, `GPR_Respaldos_Git`, `GPR_RESPALDO_PRE_FASE12_20260928`). Se tratan igual en una segunda pasada.

## 2. Solución

**Herramienta:** `apps/api/scripts/cifrar-respaldos.mjs`.
- **Cifrado:** AES-256-GCM (autenticado).
- **Clave:** la clave de respaldos de DP-02 (`GPR_KEY_FILE` → `backup`), la misma que usa `secure-backup.mjs`. Nunca se imprime; solo se muestra su huella.
- **Cabecera autenticada:** nombre original, tamaño y SHA-256 del original. Si se altera cualquier byte, la verificación falla.
- **Garantías:**
  - **Los originales no se modifican**, porque se leen en modo lectura.
  - Nunca escribe dentro de la carpeta de origen y nunca sobrescribe.
  - Sin `--ejecutar`, solo simula.
  - Verifica cada copia recién escrita.
  - Deja un manifiesto con el SHA-256 de cada original y de cada cifrado.
- **Omite** los respaldos vacíos o con un formato desconocido.

**Prueba con respaldos ficticios** (base temporal con 108 migraciones, sin datos reales):

| Prueba | Resultado |
|---|---|
| Simulación | No escribió nada |
| Destino dentro del origen | Rechazado |
| Cifrado y verificación inmediata | OK; originales idénticos (SHA-256) |
| Reintento | No sobrescribe |
| Contenido cifrado | Ilegible (sin `PGDMP` ni textos de la base) |
| Alteración de 1 bit | Detectada |
| Clave incorrecta | Rechazada |
| `verificar --estructura` | `pg_restore -l` lee el contenido descifrado (2.577 entradas) |
| `restaurar-prueba` en una base aislada | Idéntica: 344 tablas, 108 migraciones, mismos catálogos |
| Base oficial como destino | Rechazada |
| Archivo vacío (respaldo fallido) | Omitido |

## 3. Procedimiento (al autorizarlo)

**Paso 0 · Custodia de la clave (decisión tuya, requisito previo).** Si aún no existe el archivo de claves de DP-02:

```bash
node apps/api/scripts/key-custody.mjs generar <ruta-fuera-del-proyecto>/gpr-claves.json
```

```bash
node apps/api/scripts/key-custody.mjs dividir <ruta>/gpr-claves.json <carpeta-partes> 3 2
```

Las 3 partes se entregan a 3 custodios; con 2 cualesquiera se reconstruye la clave. **Sin la clave, los respaldos cifrados no se pueden recuperar.** Por eso su custodia se decide antes de cifrar.

**Paso 1 · Simulación** (no escribe nada):

```bash
GPR_KEY_FILE=<ruta>/gpr-claves.json node apps/api/scripts/cifrar-respaldos.mjs cifrar RESPALDOS_BD <destino-fuera-del-proyecto>
```

**Paso 2 · Cifrado** (crea copias; no toca los originales):

```bash
GPR_KEY_FILE=<ruta>/gpr-claves.json node apps/api/scripts/cifrar-respaldos.mjs cifrar RESPALDOS_BD <destino> --ejecutar
```

**Paso 3 · Verificación:**

```bash
GPR_KEY_FILE=<ruta>/gpr-claves.json node apps/api/scripts/cifrar-respaldos.mjs verificar <destino> --estructura
```

Además, una **restauración de prueba** del más reciente en una base aislada:

```bash
GPR_KEY_FILE=<ruta>/gpr-claves.json node apps/api/scripts/cifrar-respaldos.mjs restaurar-prueba <destino>/gpr_pre_portal02_20261110_100430_pg18.backup.gprenc gpr_restaur_prueba
```

Luego se comparan las huellas por tabla y se borra esa base.

**Paso 4 · Copia externa** (solo los `.gprenc` y el manifiesto; **nunca** la clave ni los originales). Opciones, de mayor a menor recomendación:

| Destino | Costo | Notas |
|---|---|---|
| Oracle Object Storage, *bucket* **privado** en Santiago | $0 (≤ 20 GB) | Hoy son unos 13 MB cifrados. **No** usar *Pre-Authenticated Requests* públicos. Subir con la CLI de OCI y una clave API de un usuario con permiso solo sobre ese *bucket* (se configura cuando exista la cuenta) |
| Disco USB externo cifrado, guardado fuera de la oficina | Costo del disco | Copia sin conexión: protege frente a ransomware y frente a la pérdida de la cuenta en la nube |
| Hosting V2Networks, carpeta fuera de `public_html` | $0 (ya contratado) | Solo archivos cifrados. Es un servidor compartido, así que queda como tercera copia |

**Regla 3-2-1:** el original en el PC, una copia en Object Storage y una copia sin conexión.

**Paso 5 · Originales.** Después de verificar las copias externas, decidir si los originales sin cifrar se reemplazan por sus versiones cifradas. **Esto no se hace sin una autorización aparte.** La herramienta no borra nada.

## 4. Política de conservación

Ver `docs/arquitectura/ORACLE-01_INFRAESTRUCTURA_PORTAL.md` §4. Los 3 respaldos vacíos pueden eliminarse con tu autorización: no contienen datos.
