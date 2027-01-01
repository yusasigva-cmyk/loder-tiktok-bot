import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildProjectBackupTxt,
  buildProjectBackupZip,
  shouldExcludeDirName,
  shouldExcludeFileName,
} from './projectBackup.ts';

function readZipEntryNames(buf: Buffer): string[] {
  const names: string[] = [];
  let offset = 0;
  while (offset + 30 <= buf.length) {
    const sig = buf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const compressedSize = buf.readUInt32LE(offset + 18);
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    names.push(name);
    offset += 30 + nameLen + extraLen + compressedSize;
  }
  return names;
}

describe('projectBackup dynamic ZIP generator', () => {
  it('excludes secrets, runtime artifacts, databases, and build directories', () => {
    for (const d of ['node_modules', 'dist', 'build', '.git', '.aistudio', 'data', 'sessions', 'tmp']) {
      assert.equal(shouldExcludeDirName(d), true, `${d} should be excluded`);
    }
    assert.equal(shouldExcludeDirName('src'), false);
    assert.equal(shouldExcludeDirName('server'), false);

    assert.equal(shouldExcludeFileName('.env'), true);
    assert.equal(shouldExcludeFileName('.env.local'), true);
    assert.equal(shouldExcludeFileName('.env.production'), true);
    assert.equal(shouldExcludeFileName('.env.example'), false);
    assert.equal(shouldExcludeFileName('private.pem'), true);
    assert.equal(shouldExcludeFileName('server.key'), true);
    assert.equal(shouldExcludeFileName('loder.db'), true);
    assert.equal(shouldExcludeFileName('loder.db-wal'), true);
    assert.equal(shouldExcludeFileName('old-backup.zip'), true);
    assert.equal(shouldExcludeFileName('video.mp4'), true);
    assert.equal(shouldExcludeFileName('service-account-prod.json'), true);
    assert.equal(shouldExcludeFileName('package.json'), false);
    assert.equal(shouldExcludeFileName('server.ts'), false);
  });

  it('builds a valid ZIP from a temp project tree and ignores secrets & symlinks', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loder-zip-test-'));
    const outsideFile = path.join(os.tmpdir(), `loder-outside-${Date.now()}.txt`);
    try {
      fs.writeFileSync(path.join(tmpRoot, 'package.json'), '{"name":"demo"}');
      fs.writeFileSync(path.join(tmpRoot, '.env.example'), 'GEMINI_API_KEY=\n');
      fs.writeFileSync(path.join(tmpRoot, '.env'), 'SECRET=should_never_be_zipped');
      fs.writeFileSync(path.join(tmpRoot, 'stale.zip'), 'old zip bytes');
      fs.mkdirSync(path.join(tmpRoot, 'src'), { recursive: true });
      fs.writeFileSync(path.join(tmpRoot, 'src', 'App.tsx'), 'export const App = () => null;');
      fs.mkdirSync(path.join(tmpRoot, 'node_modules', 'pkg'), { recursive: true });
      fs.writeFileSync(path.join(tmpRoot, 'node_modules', 'pkg', 'index.js'), 'ignored');
      fs.writeFileSync(outsideFile, 'outside secret');
      try {
        fs.symlinkSync(outsideFile, path.join(tmpRoot, 'leak.txt'));
      } catch {
        // symlink creation may fail on restricted filesystems
      }

      const archive = buildProjectBackupZip(tmpRoot);
      assert.ok(archive.buffer.length > 0);
      assert.equal(archive.buffer.readUInt32LE(0), 0x04034b50);
      assert.match(archive.fileName, /^loder-tiktok-bot-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.zip$/);

      const names = readZipEntryNames(archive.buffer);
      assert.deepEqual(names, ['.env.example', 'package.json', 'src/App.tsx']);
      assert.equal(archive.fileCount, 3);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      fs.rmSync(outsideFile, { force: true });
    }
  });

  it('packages the real workspace cleanly without secrets or bloat', () => {
    const archive = buildProjectBackupZip(process.cwd());
    const names = readZipEntryNames(archive.buffer);
    assert.ok(archive.fileCount >= 50, `Expected >= 50 files, got ${archive.fileCount}`);
    assert.ok(names.includes('package.json'));
    assert.ok(names.includes('server.ts'));
    assert.ok(names.includes('src/App.tsx'));
    assert.ok(names.includes('.env.example'));
    assert.equal(names.some((n) => /^\.env(?!\.example$)/.test(path.basename(n))), false);
    assert.equal(names.some((n) => n.startsWith('node_modules/') || n.startsWith('dist/') || n.startsWith('.git/')), false);
    assert.equal(names.some((n) => n.endsWith('.zip') || n.endsWith('.db')), false);
  });

  it('builds a clean UTF-8 TXT snapshot skipping binaries, secrets, and symlinks', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loder-txt-test-'));
    try {
      fs.writeFileSync(path.join(tmpRoot, 'package.json'), '{"name":"demo"}');
      fs.writeFileSync(path.join(tmpRoot, '.env.example'), 'GEMINI_API_KEY=\n');
      fs.writeFileSync(path.join(tmpRoot, '.env'), 'SECRET=should_never_be_exported');
      fs.writeFileSync(path.join(tmpRoot, 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
      fs.mkdirSync(path.join(tmpRoot, 'src'), { recursive: true });
      fs.writeFileSync(path.join(tmpRoot, 'src', 'App.tsx'), 'export const App = () => "Merhaba";');

      const txt = buildProjectBackupTxt(tmpRoot);
      const body = txt.buffer.toString('utf8');
      assert.match(txt.fileName, /^loder-tiktok-bot-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.txt$/);
      assert.equal(txt.fileCount, 4);
      assert.equal(txt.skippedBinaryCount, 1);
      assert.ok(body.includes('DOSYA DİZİNİ:'));
      assert.ok(body.includes('DOSYA: src/App.tsx'));
      assert.ok(body.includes('export const App = () => "Merhaba";'));
      assert.ok(body.includes('[İkili dosya — içerik TXT çıktısında atlandı]'));
      assert.equal(body.includes('should_never_be_exported'), false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
