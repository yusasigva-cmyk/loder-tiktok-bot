import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.git',
  '.aistudio',
  '.vercel',
  '.cache',
  'data',
  'sessions',
  'tmp',
  'temp',
]);

const EXCLUDED_FILE_NAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'credentials.json',
]);

const EXCLUDED_FILE_PATTERNS = [
  /^\.env(?!\.example$)(?:\.|$)/i,
  /^service-account.*\.json$/i,
  /\.(zip|tar|gz|tgz|7z|rar)$/i,
  /\.(db|db-wal|db-shm|db-journal|sqlite|sqlite-wal|sqlite-shm|sqlite3|sqlite3-wal|sqlite3-shm)$/i,
  /\.(mp4|flv|mkv|mov|m4a|avi|webm)$/i,
  /\.(pem|key|p12|pfx|jks|keystore|session|secret)$/i,
  /\.log$/i,
];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date: Date): { modTime: number; modDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const modTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const modDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { modTime, modDate };
}

export function shouldExcludeDirName(dirName: string): boolean {
  return EXCLUDED_DIRS.has(dirName);
}

export function shouldExcludeFileName(fileName: string): boolean {
  if (EXCLUDED_FILE_NAMES.has(fileName)) return true;
  return EXCLUDED_FILE_PATTERNS.some((re) => re.test(fileName));
}

interface CollectedEntry {
  zipPath: string;
  absPath: string;
  mtime: Date;
}

function collectProjectFiles(rootDir: string): CollectedEntry[] {
  const normalizedRoot = path.resolve(rootDir);
  const entries: CollectedEntry[] = [];

  const walk = (currentDir: string) => {
    const dirEntries = fs.readdirSync(currentDir, { withFileTypes: true });
    dirEntries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of dirEntries) {
      const absPath = path.resolve(currentDir, entry.name);
      // Strict confinement inside rootDir (also guards against unexpected path tricks)
      if (!absPath.startsWith(normalizedRoot + path.sep)) continue;

      let stats: fs.Stats;
      try {
        // lstatSync never follows symlinks, so external files cannot be bundled
        stats = fs.lstatSync(absPath);
      } catch {
        continue;
      }

      if (stats.isSymbolicLink()) continue;

      if (stats.isDirectory()) {
        if (shouldExcludeDirName(entry.name)) continue;
        walk(absPath);
      } else if (stats.isFile()) {
        if (shouldExcludeFileName(entry.name)) continue;
        const relPath = path.relative(normalizedRoot, absPath).split(path.sep).join('/');
        if (!relPath || relPath.startsWith('..')) continue;
        entries.push({ zipPath: relPath, absPath, mtime: stats.mtime });
      }
    }
  };

  walk(normalizedRoot);
  return entries;
}

export interface ProjectBackupArchive {
  buffer: Buffer;
  fileName: string;
  fileCount: number;
  uncompressedBytes: number;
  generatedAt: string;
}

function formatBackupFileName(date: Date, ext: 'zip' | 'txt'): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(
    date.getHours()
  )}-${pad(date.getMinutes())}`;
  return `loder-tiktok-bot-${stamp}.${ext}`;
}

const BINARY_EXT_RE =
  /\.(png|jpe?g|gif|webp|avif|bmp|ico|tiff?|woff2?|ttf|otf|eot|pdf|mp3|wav|ogg|flac|wasm|bin|exe|dll|so|dylib)$/i;

function isLikelyBinary(filePath: string, data: Buffer): boolean {
  if (BINARY_EXT_RE.test(filePath)) return true;
  const sampleLen = Math.min(data.length, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (data[i] === 0) return true;
  }
  return false;
}

export interface ProjectBackupTextArchive {
  buffer: Buffer;
  fileName: string;
  fileCount: number;
  skippedBinaryCount: number;
  uncompressedBytes: number;
  generatedAt: string;
}

/**
 * Dynamically builds a single UTF-8 TXT snapshot of the current project source tree.
 * Reuses collectProjectFiles so secrets, build outputs, DBs, recordings, and symlinks are strictly excluded.
 */
export function buildProjectBackupTxt(rootDir: string = process.cwd()): ProjectBackupTextArchive {
  const entries = collectProjectFiles(rootDir);
  const now = new Date();
  const divider = '='.repeat(80);
  const chunks: string[] = [];
  let skippedBinaryCount = 0;
  let uncompressedBytes = 0;

  const fileBodies: string[] = [];
  for (const entry of entries) {
    const rawData = fs.readFileSync(entry.absPath);
    uncompressedBytes += rawData.length;

    if (isLikelyBinary(entry.zipPath, rawData)) {
      skippedBinaryCount += 1;
      fileBodies.push(
        `${divider}\nDOSYA: ${entry.zipPath}\nBOYUT: ${rawData.length} byte (ikili/binary)\n${divider}\n[İkili dosya — içerik TXT çıktısında atlandı]\n`
      );
      continue;
    }

    const text = rawData.toString('utf8').replace(/\r\n/g, '\n');
    const trailing = text.endsWith('\n') ? '' : '\n';
    fileBodies.push(
      `${divider}\nDOSYA: ${entry.zipPath}\nBOYUT: ${rawData.length} byte\n${divider}\n${text}${trailing}`
    );
  }

  chunks.push(
    [
      'LODER TIKTOK BOT — GÜNCEL PROJE YEDEĞİ (TXT)',
      `Oluşturulma Zamanı: ${now.toISOString()}`,
      `Toplam Dosya: ${entries.length} (Atlanan ikili dosya: ${skippedBinaryCount})`,
      `Hariç Tutulanlar: .env*, anahtar/sertifika dosyaları, node_modules, dist, .git, veritabanı ve kayıt dosyaları`,
      '',
      'DOSYA DİZİNİ:',
      ...entries.map((e, i) => `${i + 1}. ${e.zipPath}`),
      '',
    ].join('\n')
  );
  chunks.push(fileBodies.join('\n'));

  const buffer = Buffer.from(chunks.join('\n'), 'utf8');
  return {
    buffer,
    fileName: formatBackupFileName(now, 'txt'),
    fileCount: entries.length,
    skippedBinaryCount,
    uncompressedBytes,
    generatedAt: now.toISOString(),
  };
}

/**
 * Dynamically builds a fresh, standards-compliant ZIP archive of the current project source tree.
 * Excludes secrets (.env*, keys, certs), node_modules, build outputs, local DBs, recordings, and archives.
 */
export function buildProjectBackupZip(rootDir: string = process.cwd()): ProjectBackupArchive {
  const entries = collectProjectFiles(rootDir);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  let uncompressedBytes = 0;

  for (const entry of entries) {
    const rawData = fs.readFileSync(entry.absPath);
    uncompressedBytes += rawData.length;

    const nameBuf = Buffer.from(entry.zipPath, 'utf8');
    const checksum = crc32(rawData);
    const { modTime, modDate } = toDosDateTime(entry.mtime);

    let method = 0; // STORE
    let payload = rawData;
    if (rawData.length > 0) {
      const deflated = zlib.deflateRawSync(rawData, { level: 6 });
      if (deflated.length < rawData.length) {
        method = 8; // DEFLATE
        payload = deflated;
      }
    }

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed to extract
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8); // compression method
    localHeader.writeUInt16LE(modTime, 10);
    localHeader.writeUInt16LE(modDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuf, payload);

    // Central Directory Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(0x0314, 4); // version made by (Unix, 2.0)
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(modTime, 12);
    centralHeader.writeUInt16LE(modDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra field length
    centralHeader.writeUInt16LE(0, 32); // file comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attrs
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // Unix file mode
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuffer = Buffer.concat(centralParts);

  // End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // signature
  eocd.writeUInt16LE(0, 4); // number of this disk
  eocd.writeUInt16LE(0, 6); // disk where central directory starts
  eocd.writeUInt16LE(entries.length, 8); // entries on this disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(centralDirBuffer.length, 12); // size of central directory
  eocd.writeUInt32LE(offset, 16); // offset of start of central directory
  eocd.writeUInt16LE(0, 20); // comment length

  const now = new Date();
  const buffer = Buffer.concat([...localParts, centralDirBuffer, eocd]);
  return {
    buffer,
    fileName: formatBackupFileName(now, 'zip'),
    fileCount: entries.length,
    uncompressedBytes,
    generatedAt: now.toISOString(),
  };
}
