// GPR · Ambiente DEMO aislado: API de prueba en el puerto 3100 sobre la COPIA gpr_tmp_demo.
// - Nunca apunta a la base oficial gpr (se detiene si la base no es una copia gpr_tmp_*).
// - Usa un secreto de sesión propio, generado en cada inicio y guardado solo en memoria:
//   una sesión del ambiente DEMO no sirve en GPR oficial (puerto 3000), ni al revés.
// - No muestra contraseñas ni datos de conexión.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const api = path.resolve(__dirname, '..', 'apps', 'api');
const env = Object.fromEntries(fs.readFileSync(path.join(api, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const COPIA = 'gpr_tmp_demo';
const u = new URL(env.DATABASE_URL); u.pathname = '/' + COPIA;
if (!/^\/gpr_tmp_[a-z0-9_]+$/.test(u.pathname)) { console.error('Base no permitida: el ambiente DEMO solo usa copias gpr_tmp_*'); process.exit(2); }
console.log(`GPR · Ambiente DEMO · API de prueba en http://localhost:3100 · base ${COPIA} (copia aislada, no es la base oficial)`);
const p = spawn(process.execPath, ['dist/main.js'], {
  cwd: api, stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: u.toString(), PORT: '3100', CORS_ORIGIN: 'http://localhost:5190', JWT_SECRET: crypto.randomBytes(32).toString('hex') },
});
p.on('exit', (c) => process.exit(c ?? 0));
