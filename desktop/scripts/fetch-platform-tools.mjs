// 구글 공식 platform-tools 에서 adb 만 꺼내 desktop/resources/platform-tools/<os>/ 에 둔다.
//   node scripts/fetch-platform-tools.mjs win   → adb.exe, AdbWinApi.dll, AdbWinUsbApi.dll
//   node scripts/fetch-platform-tools.mjs mac   → adb
// 배포 빌드(dist:win / dist:mac) 전에 한 번 실행한다.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const target = process.argv[2];
const spec = {
  win: { zip: 'platform-tools-latest-windows.zip', files: ['adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll'] },
  mac: { zip: 'platform-tools-latest-darwin.zip', files: ['adb'] },
  linux: { zip: 'platform-tools-latest-linux.zip', files: ['adb'] },
}[target];
if (!spec) {
  console.error('사용법: node scripts/fetch-platform-tools.mjs <win|mac|linux>');
  process.exit(1);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const dest = path.resolve(here, '../resources/platform-tools', target);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-bridge-pt-'));
const zipPath = path.join(work, spec.zip);
const extractDir = path.join(work, 'x');
fs.mkdirSync(extractDir);

const url = `https://dl.google.com/android/repository/${spec.zip}`;
console.log('download', url);
const res = await fetch(url);
if (!res.ok) throw new Error(`다운로드 실패: ${res.status}`);
fs.writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()));

// macOS · Windows 10+ 의 tar(bsdtar)는 zip 을 풀 수 있다.
const r = spawnSync('tar', ['-xf', zipPath, '-C', extractDir], { stdio: 'inherit' });
if (r.status !== 0) throw new Error('압축 해제 실패');

fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });
for (const f of spec.files) {
  const src = path.join(extractDir, 'platform-tools', f);
  fs.copyFileSync(src, path.join(dest, f));
  if (target !== 'win') fs.chmodSync(path.join(dest, f), 0o755);
}
fs.copyFileSync(path.join(extractDir, 'platform-tools', 'NOTICE.txt'), path.join(dest, 'NOTICE.txt'));
fs.rmSync(work, { recursive: true, force: true });
console.log('done →', dest, spec.files.join(', '));
