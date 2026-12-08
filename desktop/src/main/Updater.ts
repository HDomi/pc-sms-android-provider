import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateView } from '../shared/state';
import { compareVersions, pickAsset, type ReleaseAsset } from '../shared/version';

export interface UpdaterOptions {
  currentVersion: string;
  isPackaged: boolean;
  platform: string;
  arch: string;
  /** GitHub 릴리즈 저장소 (package.json build.publish) */
  owner: string;
  repo: string;
  downloadsDir: string;
  /** 테스트용. 기본 https://api.github.com */
  apiBase?: string;
  /** 외부 동작 (Electron 의존을 main.ts 에 둔다) */
  openPath: (p: string) => Promise<string>;
  showItemInFolder: (p: string) => void;
  quit: () => void;
}

const FIRST_CHECK_MS = 10_000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/**
 * GitHub 릴리즈 기반 업데이트.
 *
 * 윈도우 설치형(auto): electron-updater 가 latest.yml 을 보고 새 버전을 백그라운드로 받아 둔다.
 *   사용자가 "업데이트"를 누르면 앱 종료 → 설치 진행 창(oneClick NSIS) → 끝나면 앱 자동 실행.
 * 맥 · 윈도우 포터블(manual): 코드 서명 없는 맥 앱은 스스로 교체할 수 없고(Squirrel.Mac 은 서명 필수),
 *   포터블 exe 는 설치본이 없다. GitHub API 로 새 버전을 확인해 설치 파일을 '다운로드' 폴더에 받고,
 *   "설치 파일 열기"를 누르면 dmg 를 열거나(맥) 파일 위치를 보여 주고(포터블) 앱을 끝낸다.
 *
 * 이벤트: 'change'
 */
export class Updater extends EventEmitter {
  view: UpdateView;
  private timer: NodeJS.Timeout | null = null;
  private downloadedFile: string | null = null;
  private auto: import('electron-updater').AppUpdater | null = null;

  constructor(private o: UpdaterOptions) {
    super();
    const portable = !!process.env.PORTABLE_EXECUTABLE_DIR; // electron-builder portable 실행기가 넣어 준다
    const forced = process.env.SMS_BRIDGE_UPDATE_TEST === '1';
    const mode: UpdateView['mode'] =
      !o.isPackaged && !forced ? 'off' : o.platform === 'win32' && !portable ? 'auto' : o.platform === 'darwin' || portable ? 'manual' : 'off';
    this.view = { mode, status: 'idle', current: o.currentVersion };
  }

  start(): void {
    if (this.view.mode === 'off') return;
    setTimeout(() => void this.check(), FIRST_CHECK_MS);
    this.timer = setInterval(() => void this.check(), CHECK_EVERY_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async check(): Promise<void> {
    if (this.view.mode === 'off') throw new Error('개발 실행에서는 업데이트를 확인하지 않습니다');
    if (['checking', 'downloading', 'ready'].includes(this.view.status)) return;
    this.set({ status: 'checking', error: undefined });
    try {
      if (this.view.mode === 'auto') await this.checkAuto();
      else await this.checkManual();
    } catch (e) {
      this.set({ status: 'error', error: friendlyError(e) });
    }
  }

  /** 화면의 "업데이트" 버튼 */
  async install(): Promise<void> {
    if (this.view.status !== 'ready') throw new Error('설치할 업데이트가 없습니다');
    if (this.view.mode === 'auto') {
      // isSilent=false: 설치 진행 창을 보여 준다. 설치가 끝나면 앱을 다시 실행한다 (autoRunAppAfterInstall).
      this.auto!.quitAndInstall(false, true);
      return;
    }
    const file = this.downloadedFile!;
    if (this.o.platform === 'darwin') {
      const err = await this.o.openPath(file); // dmg 를 열면 "응용 프로그램 폴더로 끌어 놓기" 창이 뜬다
      if (err) throw new Error(err);
    } else {
      this.o.showItemInFolder(file);
    }
    this.o.quit();
  }

  // ---- 윈도우 설치형 ----

  private async checkAuto(): Promise<void> {
    if (!this.auto) {
      // import() 로 부르면 Node 가 CJS 를 ESM 으로 감싸면서 getter 로 정의된 autoUpdater 를 못 찾아 undefined 가 된다.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { autoUpdater } = require('electron-updater') as typeof import('electron-updater');
      autoUpdater.setFeedURL({ provider: 'github', owner: this.o.owner, repo: this.o.repo, releaseType: 'release' });
      autoUpdater.autoDownload = true; // 새 버전이 있으면 미리 받아 둔다
      autoUpdater.autoInstallOnAppQuit = true; // 받은 뒤 그냥 종료해도 다음 실행 전에 설치된다
      autoUpdater.on('update-available', (info) => this.set({ status: 'downloading', latest: info.version, progress: 0 }));
      autoUpdater.on('update-not-available', () => this.set({ status: 'latest' }));
      autoUpdater.on('download-progress', (p) => this.set({ status: 'downloading', progress: Math.round(p.percent) }));
      autoUpdater.on('update-downloaded', (info) => this.set({ status: 'ready', latest: info.version, progress: 100 }));
      autoUpdater.on('error', (e) => this.set({ status: 'error', error: friendlyError(e) }));
      this.auto = autoUpdater;
    }
    this.set({ releaseUrl: `https://github.com/${this.o.owner}/${this.o.repo}/releases/latest` });
    await this.auto.checkForUpdates();
  }

  // ---- 맥 · 포터블 ----

  private async checkManual(): Promise<void> {
    const res = await fetch(`${this.o.apiBase ?? 'https://api.github.com'}/repos/${this.o.owner}/${this.o.repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'sms-bridge-updater' },
    });
    if (res.status === 404) throw new Error('릴리즈를 찾을 수 없습니다 (저장소가 비공개이거나 릴리즈가 없음)');
    if (!res.ok) throw new Error(`GitHub 응답 ${res.status}`);
    const rel = (await res.json()) as { tag_name: string; html_url: string; assets: ReleaseAsset[] };
    const latest = rel.tag_name.replace(/^v/, '');
    this.set({ latest, releaseUrl: rel.html_url });
    if (compareVersions(latest, this.o.currentVersion) <= 0) return this.set({ status: 'latest' });

    const asset = pickAsset(rel.assets, { platform: this.o.platform, arch: this.o.arch, portable: this.o.platform === 'win32' });
    if (!asset) throw new Error('이 PC 에 맞는 설치 파일이 릴리즈에 없습니다');
    const dest = path.join(this.o.downloadsDir, asset.name);
    if (fs.existsSync(dest) && asset.size && fs.statSync(dest).size === asset.size) {
      this.downloadedFile = dest;
      return this.set({ status: 'ready', progress: 100 });
    }
    this.set({ status: 'downloading', progress: 0 });
    await this.download(asset, dest);
    this.downloadedFile = dest;
    this.set({ status: 'ready', progress: 100 });
  }

  private async download(asset: ReleaseAsset, dest: string): Promise<void> {
    const res = await fetch(asset.browser_download_url, { headers: { 'User-Agent': 'sms-bridge-updater' } });
    if (!res.ok || !res.body) throw new Error(`다운로드 실패 (${res.status})`);
    const total = Number(res.headers.get('content-length')) || asset.size || 0;
    const tmp = dest + '.download';
    const out = fs.createWriteStream(tmp);
    let got = 0;
    let lastPct = -1;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        got += chunk.length;
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct !== lastPct) {
          lastPct = pct;
          this.set({ progress: pct });
        }
      }
      await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
      fs.renameSync(tmp, dest);
    } catch (e) {
      out.destroy();
      fs.rmSync(tmp, { force: true });
      throw e;
    }
  }

  private set(patch: Partial<UpdateView>): void {
    this.view = { ...this.view, ...patch };
    this.emit('change');
  }
}

function friendlyError(e: unknown): string {
  const msg = (e as Error)?.message ?? String(e);
  if (/404|Unable to find latest version|HttpError: 404/i.test(msg)) return '릴리즈를 찾을 수 없습니다 (저장소가 비공개이거나 릴리즈가 없음)';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::ERR|fetch failed/i.test(msg)) return '인터넷에 연결할 수 없습니다';
  return msg.split('\n')[0].slice(0, 200);
}
