import { build } from 'esbuild';
import { stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const backendDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entryPoint = resolve(backendDir, 'dist/src/main.js');
const outfile = resolve(backendDir, 'dist/desktop-main.cjs');

await build({
  entryPoints: [entryPoint],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  outfile,
  keepNames: true,
  minifySyntax: true,
  minifyWhitespace: true,
  minifyIdentifiers: false,
  external: [
    'bcrypt',
    'sharp',
    '@nestjs/microservices',
    '@nestjs/microservices/microservices-module',
    '@nestjs/websockets',
    '@nestjs/websockets/socket-module',
    'class-transformer/storage',
    '@fastify/static',
    '@fastify/view',
    'pg-native',
    'fsevents',
    'swagger-ui-express',
  ],
  logLevel: 'info',
});

const info = await stat(outfile);
if (!info.isFile() || info.size === 0) {
  throw new Error(`Desktop bundle was not generated or is empty: ${outfile}`);
}

const sizeMb = (info.size / (1024 * 1024)).toFixed(2);
console.log(`Bundled desktop backend: ${outfile} (${sizeMb} MB, ${info.size} bytes)`);
