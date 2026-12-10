import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export interface AdbResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class AdbError extends Error {
  constructor(message: string, public result?: AdbResult) {
    super(message);
  }
}

export interface AdbCommandResult extends AdbResult {
  args: string[];
  serial?: string;
  ms: number;
}

/**
 * adb 실행 래퍼.
 * 다른 프로그램(안드로이드 스튜디오, 폰 관리 프로그램)의 adb 와 서로 서버를 죽이지 않도록
 * 전용 포트(ANDROID_ADB_SERVER_PORT)로 우리 adb 서버를 띄운다.
 */
export class AdbRunner {
  /** 모든 adb 명령이 끝날 때 불린다 (진단 로그용) */
  onResult?: (r: AdbCommandResult) => void;
  /**
   * 앱 종료 중. adb 클라이언트는 서버가 없으면 새로 띄우므로, 서버를 내린 뒤에 명령이 하나라도 돌면
   * adb 서버가 설치 폴더에서 되살아나 남는다 (윈도우 업데이트 · 삭제가 "닫을 수 없음"에서 멈춤).
   * 그래서 닫힌 뒤에는 어떤 명령도 실행하지 않는다.
   */
  private closed = false;

  constructor(
    public readonly adbPath: string,
    public readonly serverPort: number,
    private extraEnv: Record<string, string> = {},
  ) {}

  private env(): NodeJS.ProcessEnv {
    return { ...process.env, ...this.extraEnv, ANDROID_ADB_SERVER_PORT: String(this.serverPort) };
  }

  get isClosed(): boolean {
    return this.closed;
  }

  run(args: string[], opts: { serial?: string; timeoutMs?: number } = {}): Promise<AdbResult> {
    if (this.closed) return Promise.resolve({ code: 1, stdout: '', stderr: '앱 종료 중이라 adb 명령을 실행하지 않음' });
    const full = opts.serial ? ['-s', opts.serial, ...args] : args;
    const started = Date.now();
    return new Promise<AdbResult>((resolve) => {
      execFile(
        this.adbPath,
        full,
        { env: this.env(), timeout: opts.timeoutMs ?? 30_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
        (err, stdout, stderr) => {
          const code = err ? (typeof (err as NodeJS.ErrnoException).code === 'number' ? Number((err as NodeJS.ErrnoException).code) : 1) : 0;
          resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stdout ? err.message : '')) });
        },
      );
    }).then((r) => {
      try {
        this.onResult?.({ ...r, args, serial: opts.serial, ms: Date.now() - started });
      } catch {
        // 로그 실패가 명령 결과를 바꾸면 안 된다
      }
      return r;
    });
  }

  /** 실패(종료 코드 ≠ 0)면 AdbError 를 던진다. */
  async check(args: string[], opts: { serial?: string; timeoutMs?: number } = {}): Promise<string> {
    const r = await this.run(args, opts);
    if (r.code !== 0) throw new AdbError((r.stderr || r.stdout).trim() || `adb ${args.join(' ')} 실패`, r);
    return r.stdout;
  }

  /** adb shell. 인자는 폰 쪽 sh 가 공백으로 이어 붙여 해석하므로, 공백 · 특수문자가 없는 값만 넘긴다. */
  shell(serial: string, cmd: string[], timeoutMs?: number): Promise<AdbResult> {
    return this.run(['shell', ...cmd], { serial, timeoutMs });
  }

  async version(): Promise<string> {
    const out = await this.check(['version'], { timeoutMs: 10_000 });
    return out.split(/\r?\n/)[0]?.trim() ?? '';
  }

  /**
   * adb 서버를 띄운다. start-server 가 띄운 서버 프로세스는 부모의 stdout/stderr 를 물려받아 계속 쥐고 있으므로
   * 출력 파이프를 연결하면 execFile 이 끝나지 않는다 → 출력을 버리고 종료 코드만 본다.
   */
  startServer(timeoutMs = 20_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const p = spawn(this.adbPath, ['start-server'], { env: this.env(), stdio: 'ignore', windowsHide: true });
      const timer = setTimeout(() => {
        p.kill();
        reject(new AdbError('adb start-server 시간 초과'));
      }, timeoutMs);
      p.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      p.on('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new AdbError(`adb start-server 실패 (종료 코드 ${code})`));
      });
    });
  }

  killServer(): Promise<AdbResult> {
    return this.run(['kill-server'], { timeoutMs: 5_000 });
  }

  /** 앱 종료: 이후 명령을 막고 우리 adb 서버를 내린다. 여러 번 불러도 된다 */
  async close(): Promise<void> {
    this.closed = true;
    await new Promise<void>((resolve) => {
      execFile(this.adbPath, ['kill-server'], { env: this.env(), timeout: 5_000, windowsHide: true }, () => resolve());
    });
  }

  /** 다른 포트에서 도는 adb 서버(보통 다른 프로그램의 5037)를 끈다. */
  killServerOnPort(port: number): Promise<AdbResult> {
    return new Promise((resolve) => {
      execFile(
        this.adbPath,
        ['kill-server'],
        { env: { ...this.env(), ANDROID_ADB_SERVER_PORT: String(port) }, timeout: 5_000, windowsHide: true },
        (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout: String(stdout), stderr: String(stderr || err?.message || '') }),
      );
    });
  }

  spawnTrackDevices(): ChildProcessWithoutNullStreams {
    if (this.closed) throw new Error('앱 종료 중');
    return spawn(this.adbPath, ['track-devices', '-l'], { env: this.env(), windowsHide: true });
  }
}
