# GPR · Custodia de claves de cifrado (DP-02)

**Estado: PREPARADO, pendiente de decisión.** No se generó ninguna clave productiva y no se activó ningún cifrado sobre información oficial. Las decisiones marcadas **[DECIDIR]** corresponden a la empleadora.

## 1. Qué claves existen

| Clave | Protege | Interruptor | Si se pierde |
|---|---|---|---|
| `storage` | Documentos del almacenamiento privado: licencias médicas, Gestión Documental, documentos judiciales, finiquitos y contratos | Presencia de la clave | Los documentos cifrados **no se recuperan** |
| `backup` | Respaldos PostgreSQL cifrados (`scripts/secure-backup.mjs`) | Uso del script | Los respaldos cifrados **no se restauran** |
| `bank` | Número de cuenta bancaria del colaborador | `GPR_BANK_ENCRYPTION=on` | Las cuentas cifradas no se leen y los pagos se detienen con el error 503, sin dar datos |
| `RJ_BANK_KEY` (existente) | Datos de beneficiarios de Retenciones Judiciales | Ya en uso | Igual que `bank`, para los beneficiarios judiciales |

Cada uso deriva su propia clave AES-256 mediante HKDF. El material de una clave nunca se usa directamente.

## 2. Dónde vive cada cosa (separación)

- **Archivo de claves:** un JSON fuera del repositorio, de `ALMACENAMIENTO_PRIVADO` y de `RESPALDOS_BD`. Por ejemplo, `C:\GPR_Claves\gpr-claves.json`, con permisos NTFS solo para la cuenta de servicio que ejecuta la API y para un administrador. La API lo lee desde `GPR_KEY_FILE`. `key-custody.mjs generar` rechaza crear el archivo dentro del proyecto.
- **Respaldos cifrados:** en `RESPALDOS_BD` o en un medio externo, **nunca junto al archivo de claves**.
- **Partes de recuperación:** 3 partes con umbral 2 (esquema de Shamir). Cada custodio guarda una sola.
  - Custodio sugerido 1: representante legal.
  - Custodio sugerido 2: responsable de seguridad o TI.
  - Custodio sugerido 3: sobre sellado en una caja fuerte o en una notaría.
  - **[DECIDIR]** quiénes son los custodios.
  - Una parte sola no revela ningún byte de la clave; con dos cualesquiera se reconstruye.

## 3. Procedimiento de activación (requiere autorización expresa)

1. Generar las claves en el servidor:
   ```bash
   node scripts/key-custody.mjs generar C:\GPR_Claves\gpr-claves.json
   ```
   Anotar las huellas, que no son secretas.
2. Verificar las claves:
   ```bash
   node scripts/key-custody.mjs verificar C:\GPR_Claves\gpr-claves.json
   ```
3. Dividir el archivo en partes:
   ```bash
   node scripts/key-custody.mjs dividir C:\GPR_Claves\gpr-claves.json E:\partes 3 2
   ```
   Entregar cada parte a su custodio, en un medio distinto, y borrar la carpeta temporal.
4. **Probar la recuperación antes de cifrar nada.** Reconstruir con dos partes en otra ruta y verificar que la huella coincide:
   ```bash
   node scripts/key-custody.mjs reconstruir <salida> <parte1> <parte2>
   ```
5. Hacer un respaldo PostgreSQL en claro y un respaldo cifrado. Restaurar el cifrado en una base temporal con `secure-backup.mjs restore`.
6. Cifrar los documentos con la API detenida:
   1. Simular:
      ```bash
      node scripts/encrypt-storage.mjs <ALMACENAMIENTO_PRIVADO>
      ```
   2. Aplicar:
      ```bash
      node scripts/encrypt-storage.mjs <ALMACENAMIENTO_PRIVADO> --aplicar
      ```
   3. Verificar:
      ```bash
      node scripts/encrypt-storage.mjs <ALMACENAMIENTO_PRIVADO> --verificar
      ```
7. Cifrar las cuentas con la API detenida y `GPR_BANK_ENCRYPTION=on` en `.env`.
   1. Simular:
      ```bash
      node scripts/encrypt-bank-accounts.mjs
      ```
   2. Aplicar:
      ```bash
      node scripts/encrypt-bank-accounts.mjs --aplicar
      ```
   3. Verificar:
      ```bash
      node scripts/encrypt-bank-accounts.mjs --verificar
      ```
   La «huella del conjunto» debe ser **igual** antes y después.
8. Iniciar la API y comprobar la descarga de un documento, la revelación de una cuenta con `people.bank.reveal` y un lote bancario de prueba.
9. Reemplazar los respaldos en claro de `RESPALDOS_BD` por respaldos cifrados. Se borran **solo después** de comprobar la restauración de los cifrados. **[DECIDIR]** si se conserva una copia en claro en un medio fuera de línea.

## 4. Reversión

- **Documentos:**
  ```bash
  node scripts/encrypt-storage.mjs <carpeta> --descifrar
  ```
  Un archivo que no descifra se deja intacto y se informa.
- **Cuentas:**
  ```bash
  node scripts/encrypt-bank-accounts.mjs --revertir
  ```
  Se ejecuta en una sola transacción. Después hay que quitar `GPR_BANK_ENCRYPTION`.
- **Respaldos:** los respaldos en claro anteriores se conservan hasta cumplir el paso 9.

## 5. Rotación y compromiso de una clave

- **Rotación programada [DECIDIR periodicidad]:**
  1. Generar un archivo nuevo.
  2. Descifrar con la clave anterior (`--descifrar` / `--revertir`) y cifrar con la nueva, siempre con un respaldo previo.
  3. Redistribuir las partes y destruir las anteriores.
- **Sospecha de compromiso:**
  1. Registrar un incidente (art. 14 sexies).
  2. Rotar de inmediato las claves afectadas.
  3. Evaluar si los datos expuestos estaban cifrados, porque eso define el riesgo para los titulares.

## 6. Pruebas realizadas (copias temporales, datos ficticios)

- **Generación y partes:**
  - Generación de claves; el archivo dentro del proyecto se rechaza.
  - División en 3 partes; las partes 1+3 y 2+3 reconstruyen el archivo idéntico.
  - Una parte repetida y una parte alterada se rechazan.
  - Una parte sola no coincide con la clave (0 de 222 bytes).
- **Documentos:**
  - Simulación, cifrado e idempotencia.
  - Verificación contra el manifiesto; se detectan un archivo alterado y una clave distinta.
  - La reversión deja los archivos idénticos a los originales.
- **Respaldo PostgreSQL cifrado:**
  - Se generó, verificó y restauró en una base temporal con conteos iguales a la copia: 338 tablas, 19 liquidaciones, neto 72.815.489 y 105 migraciones.
  - Se rechaza sin clave y con una clave distinta.
- **Cuentas:** el resultado del cifrado, la verificación y la reversión en las copias está en el informe DP-02.
