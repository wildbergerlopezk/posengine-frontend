import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import https from 'node:https';
import { findMicrosoftVcRuntimeDirectory, stagePostgresRuntimeDependencies } from './windows-postgres-runtime.mjs';
import { pruneNodeModulesDirectory, prunePostgresDirectory } from './windows-runtime-prune.mjs';

const NODE_VERSION = 'v24.15.0';
const ARCHIVE_NAME = `node-${NODE_VERSION}-win-x64.zip`;
const RELEASE_URL = `https://nodejs.org/dist/${NODE_VERSION}`;
const NODE_ARCHIVE_SHA256 = 'cc5149eabd53779ce1e7bdc5401643622d0c7e6800ade18928a767e940bb0e62';
const POSTGRES_EDB_VERSION = '18.6-5';
const POSTGRES_ARCHIVE = `postgresql-${POSTGRES_EDB_VERSION}-windows-x64-binaries.zip`;
const POSTGRES_BASE_URL = 'https://get.enterprisedb.com/postgresql';
const POSTGRES_ARCHIVE_SHA256 = 'e2246ba91d22345bc3d017586c09ede52d9df180b1eeb480f050445f1cad84e2';
const MICROSOFT_VC_RUNTIME_SHA256 = new Map([
  ['msvcp140.dll', 'dc1a23807996fa7876a73df67568e1d447e11c100bdcd55bd93c16102b342264'],
  ['vcruntime140.dll', '79fff492268d30dd8a9b0d36ad40f9fb1128fe9c94f3b1fb5059f31a38584055'],
  ['vcruntime140_1.dll', '6355ae86da8aa1ae02abd22dec90ef1cf84157eb208312380674dfe056912a47'],
]);
const frontendDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryDirectory = resolve(frontendDirectory, '..');
const backendDirectory = join(repositoryDirectory, 'backend');
const stageDirectory = join(frontendDirectory, 'src-tauri', 'rt-win');
const markerPath = join(stageDirectory, '.posengine-windows-runtime-stage');
const cacheDirectory = process.env.POSENGINE_RUNTIME_CACHE_DIR || join(frontendDirectory, '.runtime-cache');

const formatMb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(2)} MB`;

if (process.platform !== 'win32') {
  console.log('Windows runtime staging skipped: run this command on Windows x64 before tauri build.');
  process.exit(0);
}
if (process.arch !== 'x64') throw new Error('The Windows desktop package currently supports x64 only.');

async function download(url, destination, redirects = 0) {
  if (redirects > 5) throw new Error('Too many redirects while downloading the pinned runtime.');
  await new Promise((resolvePromise, reject) => {
    https.get(url, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0) && response.headers.location) {
        response.resume();
        resolvePromise(download(new URL(response.headers.location, url).toString(), destination, redirects + 1));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`Runtime download failed with HTTP ${response.statusCode}.`));
        return;
      }
      pipeline(response, createWriteStream(destination)).then(resolvePromise, reject);
    }).on('error', reject);
  });
}

async function sha256File(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

async function downloadCached(url, destination, expectedSha256, cacheName) {
  await mkdir(cacheDirectory, { recursive: true });
  const cachedPath = join(cacheDirectory, cacheName);
  try {
    await access(cachedPath);
    const cachedHash = (await sha256File(cachedPath)).toLowerCase();
    if (cachedHash === expectedSha256.toLowerCase()) {
      console.log(`Using cached runtime archive: ${cacheName} (${cachedHash.slice(0, 12)}…)`);
      await copyFile(cachedPath, destination);
      return;
    }
    console.log(`Cached archive checksum mismatch for ${cacheName}; re-downloading.`);
  } catch {
    // Cache miss
  }
  await download(url, destination);
  const actualHash = (await sha256File(destination)).toLowerCase();
  if (actualHash !== expectedSha256.toLowerCase()) {
    throw new Error(`Checksum mismatch for ${cacheName}: expected ${expectedSha256}, got ${actualHash}.`);
  }
  await copyFile(destination, cachedPath);
}

function run(executable, args, cwd, env = process.env) {
  const result = spawnSync(executable, args, { cwd, env, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${executable} exited with status ${result.status ?? 'unknown'}.`);
}

function extractZip(archivePath, destination) {
  const escapePowerShellPath = (value) => value.replaceAll("'", "''");
  const command = [
    'Add-Type -AssemblyName System.IO.Compression.FileSystem;',
    `[System.IO.Compression.ZipFile]::ExtractToDirectory('${escapePowerShellPath(archivePath)}', '${escapePowerShellPath(destination)}')`,
  ].join(' ');
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], frontendDirectory);
}

function getFreePort() {
  return new Promise((resolvePromise, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolvePromise(address.port));
    });
    server.on('error', reject);
  });
}

async function smokeTestPrunedPostgres(postgresDirectory) {
  const pgBin = join(postgresDirectory, 'bin');
  const tempRoot = await mkdtemp(join(tmpdir(), 'posengine-pg-smoke-'));
  const dataDir = join(tempRoot, 'data');
  const pwFile = join(tempRoot, 'pw.txt');
  const logFile = join(tempRoot, 'pg.log');
  const dumpFile = join(tempRoot, 'smoke.dump');
  const password = randomBytes(16).toString('hex');
  const port = await getFreePort();
  const pgEnv = { ...process.env, PGPASSWORD: password, LC_MESSAGES: 'C' };
  let started = false;

  try {
    await writeFile(pwFile, `${password}\n`, 'utf8');
    run(join(pgBin, 'initdb.exe'), [
      '--username=smoke_admin',
      `--pwfile=${pwFile}`,
      '--encoding=UTF8',
      '--auth-host=scram-sha-256',
      '--auth-local=scram-sha-256',
      '-D',
      dataDir,
    ], tempRoot);
    run(join(pgBin, 'pg_ctl.exe'), [
      '-D',
      dataDir,
      '-l',
      logFile,
      '-o',
      `-h 127.0.0.1 -p ${port}`,
      '-w',
      '-t',
      '60',
      'start',
    ], tempRoot);
    started = true;
    run(join(pgBin, 'psql.exe'), [
      '-X',
      '-w',
      '-h',
      '127.0.0.1',
      '-p',
      String(port),
      '-U',
      'smoke_admin',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      'CREATE EXTENSION IF NOT EXISTS pg_trgm; SELECT 1;',
    ], tempRoot, pgEnv);
    run(join(pgBin, 'pg_dump.exe'), [
      '-w',
      '--format=custom',
      '--file',
      dumpFile,
      '-h',
      '127.0.0.1',
      '-p',
      String(port),
      '-U',
      'smoke_admin',
      'postgres',
    ], tempRoot, pgEnv);
    run(join(pgBin, 'pg_restore.exe'), ['--list', dumpFile], tempRoot, pgEnv);
    console.log('Pruned PostgreSQL smoke test passed (initdb, pg_ctl start, pg_trgm, pg_dump, pg_restore --list).');
  } finally {
    if (started) {
      spawnSync(join(pgBin, 'pg_ctl.exe'), ['-D', dataDir, '-m', 'fast', '-w', '-t', '30', 'stop'], {
        cwd: tempRoot,
        stdio: 'inherit',
        windowsHide: true,
      });
    }
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}

let stageDirectoryExists = true;
try {
  await access(stageDirectory);
} catch {
  stageDirectoryExists = false;
}
if (stageDirectoryExists) {
  try {
    await access(markerPath);
  } catch {
    throw new Error(`Refusing to replace unowned staging directory: ${stageDirectory}`);
  }
  try {
    await rm(stageDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 });
  } catch (error) {
    throw new Error(`Failed to clean owned Windows runtime staging directory (${error.code ?? 'unknown'}): ${error.message}`, { cause: error });
  }
}

await mkdir(join(stageDirectory, 'download'), { recursive: true });
await writeFile(markerPath, 'Generated by frontend/scripts/stage-windows-runtime.mjs\n', { flag: 'wx' });
const archivePath = join(stageDirectory, 'download', ARCHIVE_NAME);
await downloadCached(`${RELEASE_URL}/${ARCHIVE_NAME}`, archivePath, NODE_ARCHIVE_SHA256, ARCHIVE_NAME);

const extractedDirectory = join(stageDirectory, 'download', `node-${NODE_VERSION}-win-x64`);
const extractionDestination = join(stageDirectory, 'download');
await rm(extractedDirectory, { recursive: true, force: true });
extractZip(archivePath, extractionDestination);
await mkdir(join(stageDirectory, 'node'), { recursive: true });
await copyFile(join(extractedDirectory, 'node.exe'), join(stageDirectory, 'node', 'node.exe'));
await cp(join(extractedDirectory, 'node_modules', 'npm'), join(stageDirectory, 'node', 'npm'), { recursive: true });
const nodeExecutable = join(stageDirectory, 'node', 'node.exe');
const npmCli = join(stageDirectory, 'node', 'npm', 'bin', 'npm-cli.js');
await access(nodeExecutable);
await access(npmCli);

const packagedBackend = join(stageDirectory, 'backend');
await mkdir(packagedBackend, { recursive: true });
for (const name of ['dist', 'prisma']) await cp(join(backendDirectory, name), join(packagedBackend, name), { recursive: true });
for (const name of ['package.json', 'package-lock.json', 'prisma.config.ts']) {
  await copyFile(join(backendDirectory, name), join(packagedBackend, name));
}
const runtimeEnv = { ...process.env, PATH: `${dirname(nodeExecutable)};${process.env.PATH ?? ''}` };
run(nodeExecutable, [npmCli, 'ci', '--omit=dev', '--no-audit', '--no-fund'], packagedBackend, runtimeEnv);
const nodePruneResult = await pruneNodeModulesDirectory(join(packagedBackend, 'node_modules'));
console.log(
  `Pruned backend node_modules (.map/.d.*ts): ${formatMb(nodePruneResult.beforeBytes)} -> ${formatMb(nodePruneResult.afterBytes)} (saved ${formatMb(nodePruneResult.removedBytes)}, ${nodePruneResult.removedFiles} files).`,
);
await access(join(packagedBackend, 'dist', 'desktop-main.cjs'));
run(nodeExecutable, ['--check', 'dist/desktop-main.cjs'], packagedBackend, runtimeEnv);
run(
  nodeExecutable,
  ['-e', "require('bcrypt'); require('sharp'); require('./dist/src/generated/prisma/client'); require('jspdf'); require('pg');"],
  packagedBackend,
  runtimeEnv,
);

for (const relativePath of [
  'node_modules/bcrypt/package.json',
  'node_modules/sharp/package.json',
  'node_modules/@prisma/client/package.json',
  'node_modules/prisma/package.json',
]) await access(join(packagedBackend, relativePath));
const bcryptPackage = JSON.parse(await readFile(join(packagedBackend, 'node_modules/bcrypt/package.json'), 'utf8'));
if (bcryptPackage.os && !bcryptPackage.os.includes('win32')) throw new Error('The staged bcrypt package does not advertise Windows support.');

const postgresArchivePath = join(stageDirectory, 'download', POSTGRES_ARCHIVE);
const postgresChecksumPath = `${POSTGRES_BASE_URL}/${POSTGRES_ARCHIVE}.sha256`;
const postgresChecksumFile = join(stageDirectory, 'download', `${POSTGRES_ARCHIVE}.sha256`);
await Promise.all([
  downloadCached(`${POSTGRES_BASE_URL}/${POSTGRES_ARCHIVE}`, postgresArchivePath, POSTGRES_ARCHIVE_SHA256, POSTGRES_ARCHIVE),
  download(postgresChecksumPath, postgresChecksumFile),
]);
const downloadedPostgresChecksum = (await readFile(postgresChecksumFile, 'utf8')).trim().split(/\s+/)[0]?.toLowerCase();
if (downloadedPostgresChecksum !== POSTGRES_ARCHIVE_SHA256) throw new Error('The EDB PostgreSQL checksum document differs from the pinned release checksum.');
extractZip(postgresArchivePath, extractionDestination);
const postgresDirectory = join(extractionDestination, 'pgsql');
const visualStudioRoots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
  .filter(Boolean)
  .map((programFiles) => join(programFiles, 'Microsoft Visual Studio'));
const vcRuntimeDirectory = await findMicrosoftVcRuntimeDirectory(visualStudioRoots, Object.fromEntries(MICROSOFT_VC_RUNTIME_SHA256));
const stagedPostgresDependencies = await stagePostgresRuntimeDependencies(postgresDirectory, vcRuntimeDirectory);
const pgPruneResult = await prunePostgresDirectory(postgresDirectory);
console.log(
  `Pruned PostgreSQL runtime: ${formatMb(pgPruneResult.beforeBytes)} -> ${formatMb(pgPruneResult.afterBytes)} (saved ${formatMb(pgPruneResult.removedBytes)}; removed: ${pgPruneResult.removedEntries.join(', ') || 'none'}).`,
);
for (const binary of ['postgres.exe', 'initdb.exe', 'pg_ctl.exe', 'psql.exe', 'pg_dump.exe', 'pg_restore.exe', 'pg_isready.exe', 'pg_controldata.exe']) {
  await access(join(postgresDirectory, 'bin', binary));
}
run(join(postgresDirectory, 'bin', 'postgres.exe'), ['--version'], frontendDirectory);
await smokeTestPrunedPostgres(postgresDirectory);
await rm(join(stageDirectory, 'node', 'npm'), { recursive: true, force: true });
console.log(`Staged Windows x64 Node ${NODE_VERSION}, PostgreSQL ${POSTGRES_EDB_VERSION}, and production NestJS runtime under ${stageDirectory}`);
for (const dependency of stagedPostgresDependencies) {
  console.log(`Staged PostgreSQL runtime dependency ${dependency.filename} (${dependency.bytes} bytes, SHA-256 ${dependency.sha256}).`);
}
