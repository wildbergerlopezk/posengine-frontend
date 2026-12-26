import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontendDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nextCli = resolve(frontendDirectory, 'node_modules/next/dist/bin/next');
const result = spawnSync(
  process.execPath,
  [nextCli, 'dev', '--hostname', '127.0.0.1', '--port', '3000'],
  {
    cwd: frontendDirectory,
    env: {
      ...process.env,
      NEXT_TURBOPACK: 'false',
      NEXT_PUBLIC_BACKEND_URL: 'http://127.0.0.1:3005',
    },
    stdio: 'inherit',
  },
);

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
