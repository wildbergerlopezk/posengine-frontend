// Builds the ready-to-deliver pendrive bundle:
//   <out>/PosEngine-Setup-x64.exe   signed NSIS installer
//   <out>/posengine-seed.dump       clean seed (public schema) with offline image URLs
//   <out>/seed-uploads/...          product images referenced by the seed
//   <out>/LEEME-INSTALACION.txt     delivery instructions
//
// Usage: node scripts/build-pendrive.mjs [--dump <path>] [--out <dir>] [--images <dir>] [--installer <exe>]
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, readdirSync, statSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(here, '..');
const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);

const dumpPath = resolve(args.get('dump') ?? 'C:\\PosEngine-Migration\\posengine_backup.dump');
const outDir = resolve(args.get('out') ?? 'C:\\PosEngine-Migration\\pendrive-bundle');
const imagesCache = resolve(args.get('images') ?? 'C:\\PosEngine-Migration\\pendrive-work\\seed-uploads');
const pgBin = join(webDir, 'src-tauri', 'rt-win', 'download', 'pgsql', 'bin');
const nsisDir = join(webDir, 'src-tauri', 'target', 'release', 'bundle', 'nsis');
const LOCAL_ORIGIN = 'http://127.0.0.1:3005/uploads/';
const SUPABASE_PATTERN = /^https:\/\/[a-z0-9-]+\.supabase\.co\/storage\/v1\/object\/public\/product-images\/(.+)$/i;
const exe = (name) => join(pgBin, `${name}.exe`);

function run(cmd, cmdArgs, env = {}) {
  const r = spawnSync(cmd, cmdArgs, { env: { ...process.env, ...env }, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${basename(cmd)} ${cmdArgs.slice(0, 3).join(' ')} failed (${r.status}): ${(r.stderr || r.stdout || '').slice(0, 800)}`);
  return r.stdout;
}

function freePort() {
  return new Promise((ok, fail) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
    s.on('error', fail);
  });
}

function download(url, dest, redirects = 0) {
  return new Promise((ok, fail) => {
    https.get(url, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 5) {
        res.resume();
        return download(new URL(res.headers.location, url).toString(), dest, redirects + 1).then(ok, fail);
      }
      if (res.statusCode !== 200) { res.resume(); return fail(new Error(`HTTP ${res.statusCode} for ${url}`)); }
      pipeline(res, createWriteStream(dest)).then(ok, fail);
    }).on('error', fail);
  });
}

const isWebp = (buf) => buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';

if (!existsSync(dumpPath)) throw new Error(`Source dump not found: ${dumpPath}`);
if (!existsSync(exe('postgres'))) throw new Error('Staged PostgreSQL missing. Run: node scripts/stage-windows-runtime.mjs');

const password = randomBytes(16).toString('hex');
const work = await mkdtemp(join(tmpdir(), 'posengine-seed-'));
const dataDir = join(work, 'data');
const port = await freePort();
let server;
const psqlEnv = { PGPASSWORD: password, PGCLIENTENCODING: 'UTF8', LC_MESSAGES: 'C' };
const conn = ['-h', '127.0.0.1', '-p', String(port), '-U', 'seed_admin'];

try {
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(work, 'pw'), password + '\n');
  run(exe('initdb'), ['--username=seed_admin', `--pwfile=${join(work, 'pw')}`, '--encoding=UTF8', '--auth=scram-sha-256', '-D', dataDir]);
  server = spawn(exe('postgres'), ['-D', dataDir, '-h', '127.0.0.1', '-p', String(port)], { windowsHide: true, stdio: 'ignore' });
  for (let i = 0; ; i++) {
    if (spawnSync(exe('pg_isready'), ['-q', '-h', '127.0.0.1', '-p', String(port)]).status === 0) break;
    if (i > 60) throw new Error('Temporary PostgreSQL did not start.');
    await new Promise((r) => setTimeout(r, 500));
  }
  run(exe('psql'), [...conn, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE DATABASE seed_build ENCODING \'UTF8\''], psqlEnv);
  run(exe('pg_restore'), ['--exit-on-error', '--no-owner', '--no-acl', '--schema=public', ...conn, '-d', 'seed_build', dumpPath], psqlEnv);

  // Collect Supabase image references along with owning tenantId.
  const rows = run(exe('psql'), [...conn, '-d', 'seed_build', '-At', '-F', '\t', '-c',
    `SELECT 'products', id::text, "tenantId"::text, "imageUrl" FROM public.products WHERE "imageUrl" ~* 'supabase\\.co'
     UNION ALL SELECT 'companies', c.id::text, COALESCE((SELECT ct."B"::text FROM public."_CompanyToTenant" ct WHERE ct."A" = c.id LIMIT 1), ''), c."logoUrl" FROM public.companies c WHERE c."logoUrl" ~* 'supabase\\.co'`], psqlEnv)
    .split(/\r?\n/).filter(Boolean).map((l) => l.split('\t'));
  console.log(`Found ${rows.length} Supabase image reference(s).`);

  const seedUploads = join(outDir, 'seed-uploads');
  await rm(outDir, { recursive: true, force: true });
  await mkdir(seedUploads, { recursive: true });

  const UUID_WEBP_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/i;
  const deterministicUuidV4 = (input) => {
    const h = createHash('sha256').update(input).digest();
    h[6] = (h[6] & 0x0f) | 0x40;
    h[8] = (h[8] & 0x3f) | 0x80;
    const hex = h.subarray(0, 16).toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  };

  const statements = [];
  for (const [table, id, tenantId, url] of rows) {
    const m = SUPABASE_PATTERN.exec(url);
    if (!m) throw new Error(`Unrecognized Supabase URL (${table} ${id}): ${url}`);
    const rawKey = decodeURIComponent(m[1]);
    if (rawKey.includes('..')) throw new Error(`Unsafe key: ${rawKey}`);
    const parts = rawKey.split('/');
    const localKey = (parts.length === 2 && parts[0] === tenantId && UUID_WEBP_RE.test(parts[1]))
      ? rawKey
      : `${tenantId}/${deterministicUuidV4(`${tenantId}:${rawKey}`)}.webp`;
    const target = join(seedUploads, ...localKey.split('/'));
    await mkdir(dirname(target), { recursive: true });
    const cached = join(imagesCache, ...rawKey.split('/'));
    if (existsSync(cached)) await copyFile(cached, target); else await download(url, target);
    if (!isWebp(await readFile(target))) throw new Error(`Downloaded file is not WebP: ${rawKey}`);
    const column = table === 'products' ? '"imageUrl"' : '"logoUrl"';
    statements.push(`UPDATE public.${table} SET ${column} = '${LOCAL_ORIGIN}${localKey.replace(/'/g, "''")}' WHERE id::text = '${id.replace(/'/g, "''")}';`);
  }
  if (statements.length) {
    await writeFile(join(work, 'rewrite.sql'), statements.join('\n') + '\n');
    run(exe('psql'), [...conn, '-d', 'seed_build', '-v', 'ON_ERROR_STOP=1', '-f', join(work, 'rewrite.sql')], psqlEnv);
  }
  const left = run(exe('psql'), [...conn, '-d', 'seed_build', '-At', '-c',
    `SELECT (SELECT count(*) FROM public.products WHERE "imageUrl" ~* 'supabase') + (SELECT count(*) FROM public.companies WHERE "logoUrl" ~* 'supabase')`], psqlEnv).trim();
  if (left !== '0') throw new Error(`Supabase references remain after rewrite: ${left}`);

  const seedPath = join(outDir, 'posengine-seed.dump');
  run(exe('pg_dump'), ['--format=custom', '--no-owner', '--no-acl', '--schema=public', '--file', seedPath, ...conn, '-d', 'seed_build'], psqlEnv);
  run(exe('pg_restore'), ['--list', seedPath]);
  console.log(`Seed dump: ${seedPath} (${statSync(seedPath).size} bytes)`);

  // Installer
  let installer = args.get('installer');
  if (!installer) {
    const found = existsSync(nsisDir) ? readdirSync(nsisDir).filter((f) => f.endsWith('-setup.exe')) : [];
    if (found.length !== 1) throw new Error(`Expected exactly one *-setup.exe in ${nsisDir}; found ${found.length}. Build it first (npm run tauri:build:windows).`);
    installer = join(nsisDir, found[0]);
  }
  const installerName = basename(installer);
  await copyFile(installer, join(outDir, installerName));
  if (existsSync(`${installer}.sig`)) await copyFile(`${installer}.sig`, join(outDir, `${installerName}.sig`));

  const sha = async (p) => createHash('sha256').update(await readFile(p)).digest('hex');
  const manifestLines = [];
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
  for (const f of walk(outDir)) manifestLines.push(`${await sha(f)}  ${relative(outDir, f).replaceAll('\\', '/')}`);

  await writeFile(join(outDir, 'LEEME-INSTALACION.txt'), [
    'PosEngine - Instalacion en el local del cliente',
    '================================================',
    '',
    'Contenido de este pendrive (NO separar los archivos: deben quedar en la misma carpeta):',
    `  - ${installerName}      instalador de Windows (x64)`,
    '  - posengine-seed.dump   datos iniciales del negocio',
    '  - seed-uploads\\         imagenes de productos incluidas en los datos',
    '',
    'Pasos:',
    '  1. Conectar el pendrive a la PC del cliente (Windows 10/11 de 64 bits).',
    `  2. Doble clic en ${installerName}. Aceptar el aviso de administrador (UAC).`,
    '     IMPORTANTE: instalar con la misma cuenta de Windows con la que se usara el sistema.',
    '  3. Esperar a que termine (crea la base de datos local y carga los datos). No requiere internet.',
    '  4. Abrir PosEngine desde el acceso directo y entrar con un usuario existente.',
    '',
    'Actualizaciones: dentro de la app aparece un aviso cuando hay una version nueva (se necesita internet).',
    'Aceptar, esperar la descarga y la app se reinicia sola. No hay que volver a usar el pendrive.',
    '',
    'Datos: se guardan en C:\\ProgramData\\PosEngine (base de datos) y en el perfil del usuario (imagenes).',
    'Una reinstalacion o actualizacion NO borra ni reemplaza los datos existentes.',
    'Antes de aplicar cambios de base de datos en una actualizacion la app crea un respaldo automatico.',
    '',
    'Si algo falla: revisar C:\\ProgramData\\PosEngine\\provision-diagnostics',
    '',
  ].join('\r\n'));
  manifestLines.push(`${await sha(join(outDir, 'LEEME-INSTALACION.txt'))}  LEEME-INSTALACION.txt`);
  await writeFile(join(outDir, 'SHA256SUMS.txt'), manifestLines.join('\n') + '\n');
  console.log(`Pendrive bundle ready: ${outDir}`);
} finally {
  if (server && !server.killed) { server.kill(); await new Promise((r) => setTimeout(r, 800)); }
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
}
