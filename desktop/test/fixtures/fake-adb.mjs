#!/usr/bin/env node
// 테스트용 가짜 adb. 기기 하나(FAKE001)가 꽂혀 있는 것처럼 동작하고,
// am start-foreground-service 를 받으면 가짜 폰(mock-phone.mjs)을 띄워 PC 로 접속시킨다.
// FAKE_ADB_LOG 에 받은 명령을 한 줄씩 남긴다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let args = process.argv.slice(2);
if (process.env.FAKE_ADB_LOG) fs.appendFileSync(process.env.FAKE_ADB_LOG, args.join(' ') + '\n');
if (args[0] === '-s') args = args.slice(2);
const [cmd, ...rest] = args;
const out = (s) => process.stdout.write(s);

switch (cmd) {
  case 'version':
    out('Android Debug Bridge version 1.0.41\nVersion 99.0.0-fake\n');
    break;
  case 'start-server':
  case 'kill-server':
    break;
  case 'track-devices': {
    const body = 'FAKE001\tdevice product:fake model:Pixel_Test device:fake transport_id:1\n';
    out(body.length.toString(16).padStart(4, '0') + body);
    setInterval(() => {}, 1 << 30);
    break;
  }
  case 'install':
    out('Performing Streamed Install\nSuccess\n');
    break;
  case 'reverse':
    break;
  case 'shell': {
    const line = rest.join(' ');
    if (line.startsWith('getprop ro.build.version.sdk')) out('34\n');
    else if (line.startsWith('dumpsys package')) out(process.env.FAKE_INSTALLED ? `    versionCode=${process.env.FAKE_INSTALLED} minSdk=26 targetSdk=35\n` : '');
    else if (line.startsWith('am start-foreground-service')) {
      const token = rest[rest.indexOf('token') + 1];
      const port = rest[rest.indexOf('port') + 1];
      const child = spawn(process.execPath, [path.join(here, 'mock-phone.mjs'), port, token], { detached: true, stdio: 'ignore' });
      child.unref();
      out('Starting service: Intent { cmp=com.smsbridge.provider/.BridgeService (has extras) }\n');
    }
    break;
  }
  default:
    process.stderr.write(`fake adb: unknown ${cmd}\n`);
    process.exit(1);
}
