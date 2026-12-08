// 안드로이드 앱을 빌드해서 desktop/resources/bridge.apk 와 버전 정보(bridge.apk.json)로 복사한다.
//   node scripts/copy-apk.mjs          → gradlew assembleRelease 후 복사
//   node scripts/copy-apk.mjs --no-build → 이미 빌드된 APK 만 복사
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const androidDir = path.resolve(here, '../../android');
const outDir = path.join(androidDir, 'app/build/outputs/apk/release');
const resDir = path.resolve(here, '../resources');

if (!process.argv.includes('--no-build')) {
  const win = process.platform === 'win32';
  const r = spawnSync(win ? 'gradlew.bat' : './gradlew', ['assembleRelease'], { cwd: androidDir, stdio: 'inherit', shell: win });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const meta = JSON.parse(fs.readFileSync(path.join(outDir, 'output-metadata.json'), 'utf8'));
const el = meta.elements[0];
fs.mkdirSync(resDir, { recursive: true });
fs.copyFileSync(path.join(outDir, el.outputFile), path.join(resDir, 'bridge.apk'));
fs.writeFileSync(
  path.join(resDir, 'bridge.apk.json'),
  JSON.stringify({ packageName: meta.applicationId, versionCode: el.versionCode, versionName: el.versionName }, null, 2) + '\n',
);
console.log(`bridge.apk ← ${el.outputFile} (${meta.applicationId} v${el.versionName}, code ${el.versionCode})`);
