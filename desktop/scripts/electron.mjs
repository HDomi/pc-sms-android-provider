// electron 실행기. 터미널(에디터 내장 터미널 등)에 ELECTRON_RUN_AS_NODE=1 이 남아 있으면
// Electron 이 Node 로 떠서 app 이 undefined 가 되므로, 그 값을 지우고 실행한다.
import { spawn } from 'node:child_process';
import electron from 'electron';

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', ...process.argv.slice(2)], { stdio: 'inherit', env });
child.on('close', (code) => process.exit(code ?? 0));
