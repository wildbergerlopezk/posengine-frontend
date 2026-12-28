import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pruneNodeModulesDirectory, prunePostgresDirectory } from '../scripts/windows-runtime-prune.mjs';

async function touch(path, content = 'x') {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, content);
}

test('prunePostgresDirectory removes non-runtime tools and keeps bin, all DLLs, and share', async () => {
  const root = await mkdtemp(join(tmpdir(), 'posengine-pg-prune-'));
  try {
    await touch(join(root, 'bin', 'postgres.exe'), 'exe-content');
    await touch(join(root, 'bin', 'libpq.dll'), 'dll-bin');
    await touch(join(root, 'share', 'extension', 'pg_trgm.control'), 'trgm');
    await touch(join(root, 'share', 'timezone', 'UTC'), 'tz');
    await touch(join(root, 'lib', 'pg_trgm.dll'), 'dll-lib');
    await touch(join(root, 'lib', 'postgres.lib'), 'static-lib');
    await touch(join(root, 'lib', 'libpq.a'), 'static-a');
    await touch(join(root, 'lib', 'postgres.def'), 'def');
    await touch(join(root, 'lib', 'pgxs', 'src', 'Makefile.global'), 'pgxs');
    await touch(join(root, 'pgAdmin 4', 'runtime', 'pgAdmin4.exe'), 'pgadmin');
    await touch(join(root, 'StackBuilder', 'stackbuilder.exe'), 'sb');
    await touch(join(root, 'symbols', 'postgres.pdb'), 'pdb');
    await touch(join(root, 'doc', 'postgres.html'), 'doc');
    await touch(join(root, 'include', 'postgres.h'), 'hdr');

    const result = await prunePostgresDirectory(root);
    assert.ok(result.beforeBytes > result.afterBytes);
    assert.equal(result.removedBytes, result.beforeBytes - result.afterBytes);

    // Must preserve runtime
    assert.equal(existsSync(join(root, 'bin', 'postgres.exe')), true);
    assert.equal(existsSync(join(root, 'bin', 'libpq.dll')), true);
    assert.equal(existsSync(join(root, 'lib', 'pg_trgm.dll')), true);
    assert.equal(existsSync(join(root, 'share', 'extension', 'pg_trgm.control')), true);
    assert.equal(existsSync(join(root, 'share', 'timezone', 'UTC')), true);

    // Must remove non-runtime tools & static C compile artifacts
    for (const removed of [
      'pgAdmin 4',
      'StackBuilder',
      'symbols',
      'doc',
      'include',
      join('lib', 'pgxs'),
      join('lib', 'postgres.lib'),
      join('lib', 'libpq.a'),
      join('lib', 'postgres.def'),
    ]) {
      assert.equal(existsSync(join(root, removed)), false, `${removed} should be removed`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('pruneNodeModulesDirectory removes only .map and .d.*ts declarations and preserves test/docs/runtime files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'posengine-nm-prune-'));
  try {
    await touch(join(root, 'pkg', 'index.js'), 'module.exports = {}');
    await touch(join(root, 'pkg', 'index.cjs'), 'module.exports = {}');
    await touch(join(root, 'pkg', 'index.mjs'), 'export default {}');
    await touch(join(root, 'pkg', 'package.json'), '{}');
    await touch(join(root, 'pkg', 'native.node'), 'bin');
    await touch(join(root, 'pkg', 'lib.dll'), 'dll');
    await touch(join(root, 'pkg', 'test', 'helper.js'), 'needed-at-runtime');
    await touch(join(root, 'pkg', 'docs', 'schema.json'), '{}');
    await touch(join(root, 'pkg', 'index.js.map'), '{}');
    await touch(join(root, 'pkg', 'index.d.ts'), 'export {};');
    await touch(join(root, 'pkg', 'index.d.mts'), 'export {};');
    await touch(join(root, 'pkg', 'index.d.cts'), 'export {};');
    await touch(join(root, 'pkg', 'test', 'types.d.ts'), 'export {};');

    const result = await pruneNodeModulesDirectory(root);
    assert.equal(result.removedFiles, 5);
    assert.ok(result.removedBytes > 0);

    // Must preserve runtime files and test/docs directories
    for (const kept of [
      join('pkg', 'index.js'),
      join('pkg', 'index.cjs'),
      join('pkg', 'index.mjs'),
      join('pkg', 'package.json'),
      join('pkg', 'native.node'),
      join('pkg', 'lib.dll'),
      join('pkg', 'test', 'helper.js'),
      join('pkg', 'docs', 'schema.json'),
    ]) {
      assert.equal(existsSync(join(root, kept)), true, `${kept} should be kept`);
    }

    // Must remove only declaration & sourcemap files
    for (const removed of [
      join('pkg', 'index.js.map'),
      join('pkg', 'index.d.ts'),
      join('pkg', 'index.d.mts'),
      join('pkg', 'index.d.cts'),
      join('pkg', 'test', 'types.d.ts'),
    ]) {
      assert.equal(existsSync(join(root, removed)), false, `${removed} should be removed`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
