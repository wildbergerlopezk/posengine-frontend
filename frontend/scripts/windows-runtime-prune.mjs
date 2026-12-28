import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

const POSTGRES_NON_RUNTIME_DIRS = [
  'pgAdmin 4',
  'StackBuilder',
  'symbols',
  'doc',
  'include',
];

const STATIC_LIB_FILE_PATTERN = /\.(lib|a|def)$/i;
const NODE_PRUNE_FILE_PATTERN = /\.(map|d\.ts|d\.mts|d\.cts)$/i;

export async function dirSizeBytes(directory) {
  let total = 0;
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }

  for (const entry of entries) {
    const fullPath = join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      total += await dirSizeBytes(fullPath);
    } else if (entry.isFile()) {
      const info = await stat(fullPath);
      total += info.size;
    }
  }
  return total;
}

/**
 * Removes non-runtime tools and C development artifacts from an EnterpriseDB
 * PostgreSQL Windows extraction while preserving all of bin/, all .dll files,
 * and all of share/.
 */
export async function prunePostgresDirectory(postgresDirectory) {
  const beforeBytes = await dirSizeBytes(postgresDirectory);
  const removedEntries = [];

  for (const name of POSTGRES_NON_RUNTIME_DIRS) {
    const target = join(postgresDirectory, name);
    try {
      await stat(target);
      await rm(target, { recursive: true, force: true });
      removedEntries.push(name);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  const libDirectory = join(postgresDirectory, 'lib');
  let libEntries = [];
  try {
    libEntries = await readdir(libDirectory, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  for (const entry of libEntries) {
    const target = join(libDirectory, entry.name);
    if (entry.isDirectory() && entry.name.toLowerCase() === 'pgxs') {
      await rm(target, { recursive: true, force: true });
      removedEntries.push('lib/pgxs');
    } else if (entry.isFile() && STATIC_LIB_FILE_PATTERN.test(entry.name)) {
      await rm(target, { force: true });
      removedEntries.push(`lib/${entry.name}`);
    }
  }

  const afterBytes = await dirSizeBytes(postgresDirectory);
  return {
    beforeBytes,
    afterBytes,
    removedBytes: Math.max(0, beforeBytes - afterBytes),
    removedEntries,
  };
}

/**
 * Removes only TypeScript declarations and source maps from node_modules.
 * Never deletes directories (such as test/ or docs/) or runtime files.
 */
export async function pruneNodeModulesDirectory(nodeModulesDirectory) {
  const beforeBytes = await dirSizeBytes(nodeModulesDirectory);
  let removedFiles = 0;

  async function walk(directory) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }

    for (const entry of entries) {
      const fullPath = join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && NODE_PRUNE_FILE_PATTERN.test(entry.name)) {
        await rm(fullPath, { force: true });
        removedFiles += 1;
      }
    }
  }

  await walk(nodeModulesDirectory);
  const afterBytes = await dirSizeBytes(nodeModulesDirectory);
  return {
    beforeBytes,
    afterBytes,
    removedBytes: Math.max(0, beforeBytes - afterBytes),
    removedFiles,
  };
}
