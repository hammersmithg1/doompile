import { readFile, readdir, mkdir, writeFile, rm, cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
// ZIP STORE is sufficient for these small source archives, avoids an extra
// packaging dependency, and produces byte-identical artifacts on every host.
function zip(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const filename = Buffer.from(name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6); header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(data), 14); header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x0800, 8); directory.writeUInt16LE(33, 14);
    directory.writeUInt32LE(crc32(data), 16); directory.writeUInt32LE(data.length, 20);
    directory.writeUInt32LE(data.length, 24); directory.writeUInt16LE(filename.length, 28);
    directory.writeUInt32LE(offset, 42);
    local.push(header, filename, data); central.push(directory, filename);
    offset += header.length + filename.length + data.length;
  }
  const end = Buffer.alloc(22);
  const centralSize = central.reduce((size, data) => size + data.length, 0);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}
async function tree(directory, prefix = '') {
  const result = [];
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink()) throw new Error('Extension source cannot contain symlinks');
    const relative = prefix + entry.name;
    if (entry.isDirectory()) result.push(...await tree(path.join(directory, entry.name), relative + '/'));
    else if (entry.isFile()) result.push([relative, await readFile(path.join(directory, entry.name))]);
  }
  return result;
}

export async function buildBrowserExtensions({ outputDir = path.join(root, '.build/browser-extensions'), publicDir } = {}) {
  await mkdir(outputDir, { recursive: true });
  const artifacts = [];
  for (const browser of ['chromium', 'firefox']) {
    const directory = path.join(outputDir, browser);
    await rm(directory, { recursive: true, force: true });
    await mkdir(directory, { recursive: true });
    await cp(path.join(here, 'shared'), directory, { recursive: true });
    await cp(path.join(root, 'apps/ios/GigaSearch/Resources/handoff.js'), path.join(directory, 'handoff.js'));
    await cp(path.join(root, 'apps/ios/GigaSearch/Resources/icons'), path.join(directory, 'icons'), { recursive: true });
    await cp(path.join(here, browser, 'manifest.json'), path.join(directory, 'manifest.json'));
    const archive = zip(await tree(directory));
    const filename = `agentic-search-${browser}.zip`;
    await writeFile(path.join(outputDir, filename), archive);
    const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'));
    artifacts.push({ browser, filename, version: manifest.version, bytes: archive.length,
      sha256: createHash('sha256').update(archive).digest('hex'),
      format: 'source-zip', signed: false, normalInstall: false,
      purpose: browser === 'firefox' ? 'Temporary Firefox debugging installation; distribution needs Mozilla signing'
        : 'Unpacked developer installation; ordinary Chrome/Yandex installation needs a store listing',
    });
  }
  const result = { schema: 1, artifacts };
  await writeFile(path.join(outputDir, 'manifest.json'), JSON.stringify(result, null, 2) + '\n');
  if (publicDir) {
    await mkdir(publicDir, { recursive: true });
    for (const filename of [...artifacts.map(artifact => artifact.filename), 'manifest.json']) {
      await cp(path.join(outputDir, filename), path.join(publicDir, filename));
    }
  }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = {};
  for (let index = 2; index < process.argv.length; index += 2) {
    const flag = process.argv[index], value = process.argv[index + 1];
    if (!value || !['--output-dir', '--public-dir'].includes(flag)) throw new Error('Usage: build.mjs [--output-dir PATH] [--public-dir PATH]');
    options[flag === '--output-dir' ? 'outputDir' : 'publicDir'] = path.resolve(value);
  }
  console.log(JSON.stringify(await buildBrowserExtensions(options)));
}
