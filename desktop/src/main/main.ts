import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppController } from './AppController';
import { Updater } from './Updater';
import { decodeText, findAdb, findApk } from './paths';
import { DEFAULT_BRIDGE_PORT } from '../shared/protocol';
import type { AppState, IpcResult, StartJobRequest } from '../shared/state';
import { DRIVER_URLS, type FixAction } from '../shared/troubleshoot';
import pkg from '../../package.json';
import { AiSettings } from './ai/AiSettings';
import { GEMINI_MODEL, checkGeminiKey } from './ai/Gemini';
import { SeatStore, freePath, parseText, safeFileName } from './seat/SeatStore';
import { parsePlan, type SeatPlan } from '../shared/seat/plan';
import { sanitizeThreads, summarizeInbox } from './ai/summarizeInbox';
import { fillMessage } from './ai/fillMessage';

const SMOKE = process.argv.includes('--smoke');
const BRIDGE_PORT = Number(process.env.SMS_BRIDGE_PORT) || DEFAULT_BRIDGE_PORT;
// 다른 adb(5037)와 서버를 서로 죽이지 않도록 전용 포트
const ADB_SERVER_PORT = Number(process.env.SMS_BRIDGE_ADB_PORT) || 5137;
// 맥: 최신 macOS 에서 adb 의 기본 USB 방식(IOKit)이 서버 시작 중 멈추는 경우가 있어 libusb 방식을 기본으로 쓴다.
// 끄려면 ADB_LIBUSB=0 으로 실행.
const ADB_ENV: Record<string, string> =
  process.platform === 'darwin' && process.env.ADB_LIBUSB === undefined ? { ADB_LIBUSB: '1' } : {};

let win: BrowserWindow | null = null;
let controller: AppController | null = null;
let updater: Updater | null = null;
let aiSettings: AiSettings | null = null;
/** 종료 정리를 시작함 (before-quit 에서 다시 하지 않게) */
let quitting = false;

function fullState(): AppState {
  return { ...controller!.getState(), update: updater!.view };
}

if (!SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
}

function roots() {
  return {
    isPackaged: app.isPackaged,
    resourcesDir: app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'),
  };
}

async function wrap<T>(fn: () => T | Promise<T>): Promise<IpcResult<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 1000,
    minHeight: 680,
    show: false,
    title: '이호원의 시스템',
    backgroundColor: '#14171c', // 기본 테마(다크) 배경. 첫 페인트 전 흰 화면 방지
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  w.removeMenu();
  if (!SMOKE) w.once('ready-to-show', () => w.show());
  // 외부 링크(드라이버 안내 등)는 기본 브라우저로
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) void w.loadURL(devUrl);
  else void w.loadFile(path.join(__dirname, '../renderer/index.html'));
  return w;
}

/** 고른 곳에 파일을 쓴다. 실패 이유는 사용자가 알 수 있는 말로 */
async function writePicked(file: string, data: string | Buffer): Promise<void> {
  try {
    await fs.writeFile(file, data);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    const why = ({ ENOENT: '폴더가 없습니다', EACCES: '이 위치에 저장할 권한이 없습니다', EPERM: '이 위치에 저장할 권한이 없거나 파일이 열려 있습니다', EBUSY: '파일이 다른 프로그램에서 열려 있습니다', ENOSPC: '디스크에 남은 공간이 없습니다', EROFS: '읽기 전용 위치입니다' } as Record<string, string>)[code];
    throw new Error(`${path.basename(file)} 파일을 저장하지 못했습니다: ${why ?? (e as Error).message}`);
  }
}

/** 좌석 이미지 탭: 작업 저장 · 작업 파일 · 보고용 이미지 */
function registerSeatIpc(store: SeatStore): void {
  ipcMain.handle('seat:load', () => wrap(() => store.load()));
  ipcMain.handle('seat:save', (_e, plan: unknown) => wrap(() => store.save(plan)));
  ipcMain.handle('seat:export', (_e, raw: unknown) =>
    wrap(async () => {
      const plan = parsePlan(raw);
      if (!plan) throw new Error('좌석 작업의 형식이 올바르지 않습니다');
      const r = await dialog.showSaveDialog(win!, {
        title: '좌석 작업 파일 저장',
        defaultPath: `좌석체크_작업_${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: '좌석 작업 파일', extensions: ['json'] }],
      });
      if (r.canceled || !r.filePath) return null;
      await writePicked(r.filePath, JSON.stringify(plan));
      return r.filePath;
    }),
  );
  ipcMain.handle('seat:import', () =>
    wrap(async (): Promise<SeatPlan | null> => {
      const r = await dialog.showOpenDialog(win!, {
        title: '좌석 작업 파일 열기',
        properties: ['openFile'],
        filters: [{ name: '좌석 작업 파일', extensions: ['json'] }],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      const plan = parseText(await fs.readFile(r.filePaths[0], 'utf8'));
      if (!plan) throw new Error('좌석 작업 파일이 아닙니다');
      return plan;
    }),
  );
  // 한 장이면 저장 위치를, 여러 장이면 폴더를 한 번만 묻는다
  ipcMain.handle('seat:saveImages', (_e, images: { name: string; data: Uint8Array }[]) =>
    wrap(async () => {
      if (!Array.isArray(images) || images.length === 0) throw new Error('저장할 이미지가 없습니다');
      const list = images.map((x) => ({ name: safeFileName(String(x.name)), data: Buffer.from(x.data) }));
      if (list.length === 1) {
        const r = await dialog.showSaveDialog(win!, {
          title: '보고용 이미지 저장',
          defaultPath: `${list[0].name}.jpg`,
          filters: [{ name: 'JPG 이미지', extensions: ['jpg'] }],
        });
        if (r.canceled || !r.filePath) return null;
        await writePicked(r.filePath, list[0].data);
        return r.filePath;
      }
      const r = await dialog.showOpenDialog(win!, {
        title: `보고용 이미지 ${list.length}장을 저장할 폴더`,
        buttonLabel: '여기에 저장',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      for (const x of list) await writePicked(freePath(r.filePaths[0], x.name, '.jpg'), x.data);
      return r.filePaths[0];
    }),
  );
}

function registerIpc(c: AppController, u: Updater, ai: AiSettings): void {
  ipcMain.handle('state:get', () => fullState());
  ipcMain.handle('update:check', () => wrap(() => u.check()));
  ipcMain.handle('update:install', () =>
    wrap(async () => {
      const job = c.jobs.current;
      if (job && (job.state === 'running' || job.state === 'starting')) {
        throw new Error('문자를 보내는 중입니다. 끝나거나 일시정지한 뒤 업데이트하세요');
      }
      // 설치 프로그램은 앱을 실행한 채로 뜨고, 앱이 몇 초 안에 안 끝나면 강제로 끝낸 뒤 "닫을 수 없음"을 띄운다.
      // 그래서 업데이트(설치 프로그램 실행) 전에 폰 정리 · adb 서버 종료를 먼저 끝내 둔다.
      if (u.view.mode === 'auto') {
        quitting = true; // before-quit 에서 정리를 다시 하지 않게
        await c.shutdown();
      }
      try {
        await u.install();
      } catch (e) {
        if (u.view.mode === 'auto') app.quit(); // 이미 정리해 버려 앱을 더 쓸 수 없다
        throw e;
      }
    }),
  );
  ipcMain.handle('device:reprovision', (_e, serial: string, reinstall?: boolean) => wrap(() => c.reprovision(serial, !!reinstall)));
  ipcMain.handle('device:fixOffline', () => wrap(() => c.fixOffline()));
  ipcMain.handle('device:reset', (_e, killOthers?: boolean) => wrap(() => c.resetConnection({ killOthers: !!killOthers })));
  ipcMain.handle('fix:diagnose', () => wrap(() => c.troubleshoot()));
  ipcMain.handle('fix:apply', (_e, a: FixAction) =>
    wrap(async () => {
      if (a.kind === 'openUrl') {
        // 화면에서 넘어온 값이라 우리 안내 페이지만 연다
        if (!a.url || !Object.values(DRIVER_URLS).includes(a.url)) throw new Error('열 수 없는 주소입니다');
        await shell.openExternal(a.url);
        return;
      }
      if (a.kind === 'restartApp') {
        app.relaunch();
        app.quit();
        return;
      }
      await c.applyFix(a);
    }),
  );
  ipcMain.handle('diag:logs', (_e, serial: string | null) => wrap(() => c.getLogs(serial)));
  ipcMain.handle('diag:run', (_e, serial: string | null) => wrap(() => c.runDiagnostics(serial)));
  ipcMain.handle('history:query', (_e, serial: string, numbers: string[], sinceMs: number) =>
    wrap(() => c.queryHistory(String(serial), Array.isArray(numbers) ? numbers.map(String) : [], Number(sinceMs) || 0)),
  );
  ipcMain.handle('history:open', (_e, serial: string, number: string) => wrap(() => c.openConversation(String(serial), String(number))));
  ipcMain.handle('inbox:query', (_e, serial: string, sinceMs: number, scope: unknown) =>
    wrap(() => c.queryInbox(String(serial), Number(sinceMs) || 0, scope === 'read' || scope === 'all' ? scope : 'unread')),
  );
  ipcMain.handle('inbox:summarize', (_e, threads: unknown, showInfo: unknown) =>
    wrap(async () => {
      const list = sanitizeThreads(threads);
      if (list.length === 0) return {};
      const t0 = Date.now();
      let calls = 0;
      try {
        const r = await summarizeInbox(list, typeof showInfo === 'string' ? showInfo : '', ai.apiKey(), { onCall: (n) => (calls += n) });
        c.log.add(null, 'info', `AI 정리 · ${list.length}명 → ${Object.keys(r).length}명 정리됨 · 모델 ${GEMINI_MODEL} · 요청 ${calls}번 · ${Date.now() - t0}ms`);
        return r;
      } catch (e) {
        c.log.add(null, 'warn', `AI 정리 실패 · ${list.length}명 · ${Date.now() - t0}ms · ${(e as Error).message}`);
        throw e;
      }
    }),
  );
  ipcMain.handle('ai:fill', (_e, template: unknown, info: unknown) =>
    wrap(async () => {
      const t0 = Date.now();
      try {
        const { attempts, ...r } = await fillMessage(String(template ?? ''), String(info ?? ''), ai.apiKey());
        c.log.add(null, 'info', `AI 채우기 · 모델 ${GEMINI_MODEL} · 요청 ${attempts}번 · ${Date.now() - t0}ms${r.missing.length ? ` · 못 채움: ${r.missing.join(', ')}` : ''}`);
        return r;
      } catch (e) {
        c.log.add(null, 'warn', `AI 채우기 실패 · ${Date.now() - t0}ms · ${(e as Error).message}`);
        throw e;
      }
    }),
  );
  ipcMain.handle('ai:get', () => wrap(() => ai.view()));
  ipcMain.handle('ai:set', (_e, change: { apiKey?: unknown }) => wrap(() => ai.set(typeof change?.apiKey === 'string' ? { apiKey: change.apiKey } : {})));
  ipcMain.handle('ai:check', () => wrap(() => checkGeminiKey(ai.apiKey())));
  ipcMain.handle('job:start', (_e, req: StartJobRequest) => wrap(() => c.startJob(req)));
  ipcMain.handle('job:pause', () => wrap(() => c.jobs.pause()));
  ipcMain.handle('job:resume', () => wrap(() => c.jobs.resume()));
  ipcMain.handle('job:cancel', () => wrap(() => c.jobs.cancel()));
  ipcMain.handle('job:retry', (_e, serial?: string) => wrap(() => c.retryJob(serial)));
  ipcMain.handle('mms:check', (_e, serial: string, subId?: number, test?: { number: string; text: string; subject?: string }) =>
    wrap(() =>
      c.checkMms(
        String(serial),
        typeof subId === 'number' ? subId : undefined,
        test && typeof test === 'object' ? { number: String(test.number ?? ''), text: String(test.text ?? ''), subject: test.subject ? String(test.subject) : undefined } : undefined,
      ),
    ),
  );
  ipcMain.handle('job:clear', () => wrap(() => c.jobs.clear()));
  ipcMain.handle('job:export', () =>
    wrap(async () => {
      const csv = c.jobs.toCsv();
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      const r = await dialog.showSaveDialog(win!, {
        title: '전송 결과 저장',
        defaultPath: `문자전송결과_${stamp}.csv`,
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      });
      if (r.canceled || !r.filePath) return null;
      await fs.writeFile(r.filePath, csv, 'utf8');
      return r.filePath;
    }),
  );
  ipcMain.handle('file:openNumbers', () =>
    wrap(async () => {
      const r = await dialog.showOpenDialog(win!, {
        title: '번호 목록 불러오기',
        properties: ['openFile'],
        filters: [{ name: '번호 목록 (CSV, TXT)', extensions: ['csv', 'txt', 'tsv'] }],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      const buf = await fs.readFile(r.filePaths[0]);
      if (buf.length > 20 * 1024 * 1024) throw new Error('파일이 너무 큽니다 (20MB 이하)');
      return { name: path.basename(r.filePaths[0]), text: decodeText(buf) };
    }),
  );
}

async function main(): Promise<void> {
  await app.whenReady();
  const r = roots();
  controller = new AppController({
    adbPath: findAdb(r),
    adbServerPort: ADB_SERVER_PORT,
    bridgePort: BRIDGE_PORT,
    apk: findApk(r),
    adbEnv: ADB_ENV,
  });
  const publish = pkg.build.publish[0];
  updater = new Updater({
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    owner: publish.owner,
    repo: publish.repo,
    downloadsDir: app.getPath('downloads'),
    openPath: (p) => shell.openPath(p),
    showItemInFolder: (p) => shell.showItemInFolder(p),
    quit: () => app.quit(),
  });
  aiSettings = new AiSettings(path.join(app.getPath('userData'), 'ai-settings.json'), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (t) => safeStorage.encryptString(t),
    decrypt: (b) => safeStorage.decryptString(b),
  });
  registerIpc(controller, updater, aiSettings);
  // 스모크는 실제 작업 파일을 건드리지 않는다
  registerSeatIpc(new SeatStore(path.join(SMOKE ? path.join(os.tmpdir(), `sms-bridge-smoke-${process.pid}`) : app.getPath('userData'), 'seat-plan.json')));

  // 상태 변경을 화면으로 (작업이 클 때 너무 자주 보내지 않도록 120ms 로 묶음)
  let pending: NodeJS.Timeout | null = null;
  const push = () => {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      win?.webContents.send('state', fullState());
    }, 120);
  };
  controller.on('change', push);
  updater.on('change', push);

  win = createWindow();
  win.on('closed', () => (win = null));
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  if (SMOKE) {
    // 화면 없이 띄워서 렌더러 · preload · main 이 이어지는지만 확인하고 끝낸다 (npm run smoke)
    const loaded = new Promise<void>((res) => win!.webContents.once('did-finish-load', () => res()));
    await controller.start();
    await loaded;
    try {
      await new Promise((res) => setTimeout(res, 1500));
      const probe = await win.webContents.executeJavaScript(
        `({ bridge: typeof window.bridge, title: document.querySelector('h1')?.textContent, panels: document.querySelectorAll('section.panel').length })`,
      );
      // 번호 칩 입력: 엑셀에서 복사한 것처럼 붙여넣고 칩 수를 센다
      const chips = await win.webContents.executeJavaScript(`(async () => {
        const input = document.querySelector('.chip-draft');
        const dt = new DataTransfer();
        dt.setData('text/plain', '이름\\t번호\\n홍길동\\t010-1234-5678\\n01011112222 01033334444, 010 5555 6666\\n010-1234-5678\\n12345');
        input.focus();
        input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 300));
        return {
          ok: [...document.querySelectorAll('.chip:not(.bad):not(.more)')].map((c) => c.textContent.replace('×', '').trim()),
          bad: [...document.querySelectorAll('.chip.bad')].map((c) => c.textContent.replace('×', '').trim()),
        };
      })()`);
      console.log('SMOKE chips', JSON.stringify(chips));
      // 좌석 이미지 탭: 열리고, 배치도가 그려지고, 문자 탭의 입력이 남아 있는가
      const seat = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const tab = (n) => document.querySelectorAll('.app-tabs button')[n].click();
        tab(1);
        await wait(600);
        const cv = document.querySelector('.seat-stage canvas');
        const lit = cv ? cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data.some((v, i) => i % 4 === 0 && v === 0x66) : false;
        const sessions = document.querySelectorAll('.seat-sessions button').length;
        tab(0);
        await wait(100);
        return { lit, sessions, chips: document.querySelectorAll('.chip:not(.bad):not(.more)').length };
      })()`);
      console.log('SMOKE seat', JSON.stringify(seat));
      if (process.env.SMOKE_SHOT) {
        const img = await win.webContents.capturePage();
        await fs.writeFile(process.env.SMOKE_SHOT, img.toPNG());
      }
      const state = controller.getState();
      console.log('SMOKE', JSON.stringify({ probe, adb: state.adb, bridge: state.bridge, apk: state.apk, devices: state.devices.length }));
      const ok = probe.bridge === 'object' && probe.panels >= 3 && state.bridge.listening && chips.ok.length === 4 && chips.bad.length === 1 && seat.lit && seat.sessions === 5 && seat.chips === 4;
      console.log(ok ? 'SMOKE OK' : 'SMOKE FAIL');
      await controller.shutdown();
      app.exit(ok ? 0 : 1);
    } catch (e) {
      console.error('SMOKE FAIL', e);
      app.exit(1);
    }
    return;
  }

  await controller.start();
  updater.start();
}

app.on('before-quit', (e) => {
  if (quitting || !controller) return;
  e.preventDefault();
  quitting = true;
  updater?.stop();
  // 폰 서비스에 종료를 알리고, 터널을 지우고, 우리 adb 서버를 내린다.
  // (윈도우 업데이트 버튼은 이 정리를 먼저 끝낸 뒤 설치 프로그램을 띄우므로 여기를 건너뛴다)
  void controller.shutdown().finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());

void main();
