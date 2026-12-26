import { constants as fsConstants } from 'node:fs';
import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const POSTGRES_RUNTIME_DEPENDENCIES = [
  'msvcp140.dll',
  'vcruntime140.dll',
  'vcruntime140_1.dll',
];
const EDB_VCRUNTIME140_SHA256 = '052ad6a20d375957e82aa6a3c441ea548d89be0981516ca7eb306e063d5027f4';

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export async function findMicrosoftVcRuntimeDirectory(visualStudioRoots, expectedHashes) {
  const requiredFiles = Object.keys(expectedHashes);
  const fallbackCandidates = [];

  for (const root of visualStudioRoots) {
    let years = [];
    try {
      years = await readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const year of years) {
      if (!year.isDirectory()) continue;
      let editions = [];
      try {
        editions = await readdir(join(root, year.name), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const edition of editions) {
        if (!edition.isDirectory()) continue;
        const redistributableRoot = join(root, year.name, edition.name, 'VC', 'Redist', 'MSVC');
        let versions = [];
        try {
          versions = await readdir(redistributableRoot, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const version of versions) {
          if (!version.isDirectory()) continue;
          const x64Root = join(redistributableRoot, version.name, 'x64');
          let packages = [];
          try {
            packages = await readdir(x64Root, { withFileTypes: true });
          } catch {
            continue;
          }
          for (const packageDirectory of packages) {
            if (!packageDirectory.isDirectory() || !packageDirectory.name.startsWith('Microsoft.VC')) continue;
            const candidate = join(x64Root, packageDirectory.name);
            let matchesPinned = true;
            let hasValidDlls = true;
            for (const filename of requiredFiles) {
              try {
                const bytes = await readFile(join(candidate, filename));
                if (bytes.length < 2 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
                  hasValidDlls = false;
                  matchesPinned = false;
                  break;
                }
                if (sha256(bytes) !== expectedHashes[filename].toLowerCase()) {
                  matchesPinned = false;
                }
              } catch {
                hasValidDlls = false;
                matchesPinned = false;
                break;
              }
            }
            if (matchesPinned) return candidate;
            if (hasValidDlls && packageDirectory.name.endsWith('.CRT')) {
              fallbackCandidates.push({ version: version.name, candidate });
            }
          }
        }
      }
    }
  }

  if (fallbackCandidates.length > 0) {
    fallbackCandidates.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
    return fallbackCandidates[0].candidate;
  }

  throw new Error('Microsoft x64 VC Redistributable CRT runtime was not found in the installed Visual Studio redist folders.');
}

/**
 * PostgreSQL's ICU DLLs import MSVCP140.dll and VCRUNTIME140_1.dll in addition
 * to VCRUNTIME140.dll. Copy the complete x64 CRT set from Microsoft's VC
 * Redistributable next to PostgreSQL executables for app-local loading.
 */
export async function stagePostgresRuntimeDependencies(
  postgresDirectory,
  vcRuntimeDirectory,
  { edbVcruntime140Sha256 = EDB_VCRUNTIME140_SHA256 } = {},
) {
  const postgresBinDirectory = join(postgresDirectory, 'bin');
  if (!vcRuntimeDirectory) throw new Error('Microsoft VC Redistributable source directory is required.');
  await mkdir(postgresBinDirectory, { recursive: true });

  const staged = [];
  for (const filename of POSTGRES_RUNTIME_DEPENDENCIES) {
    const source = join(vcRuntimeDirectory, filename);
    const destination = join(postgresBinDirectory, filename);
    let sourceBytes;
    try {
      sourceBytes = await readFile(source);
    } catch (error) {
      throw new Error(`Required PostgreSQL runtime dependency is missing from the pinned Microsoft VC Redistributable: ${filename}`, { cause: error });
    }

    let destinationBytes = null;
    try {
      destinationBytes = await readFile(destination);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const sourceHash = sha256(sourceBytes);
    const destinationHash = destinationBytes ? sha256(destinationBytes) : null;
    if (destinationHash !== sourceHash) {
      const isPinnedEdbRuntime = filename === 'vcruntime140.dll'
        && destinationHash === edbVcruntime140Sha256.toLowerCase();
      if (destinationBytes && !isPinnedEdbRuntime) {
        throw new Error(`PostgreSQL runtime dependency already exists with unexpected contents: ${filename}`);
      }
      await copyFile(source, destination, destinationBytes ? 0 : fsConstants.COPYFILE_EXCL);
    }

    const finalBytes = await readFile(destination);
    if (sha256(finalBytes) !== sourceHash) {
      throw new Error(`PostgreSQL runtime dependency did not stage byte-for-byte: ${filename}`);
    }
    staged.push({ filename, bytes: finalBytes.length, sha256: sourceHash });
  }

  return staged;
}
