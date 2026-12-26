import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontendDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nextCli = resolve(frontendDirectory, 'node_modules/next/dist/bin/next');
const result = spawnSync(process.execPath, [nextCli, 'build'], {
  cwd: frontendDirectory,
  env: {
    ...process.env,
    POSENGINE_DESKTOP_BUILD: '1',
    NEXT_PUBLIC_BACKEND_URL: 'http://127.0.0.1:3005',
  },
  stdio: 'inherit',
  windowsHide: true,
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
