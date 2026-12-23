import { AdbError, type AdbRunner } from './AdbRunner';
import type { StepKey, StepStatus } from '../../shared/state';

export interface ApkInfo {
  path: string | null;
  packageName: string;
  versionCode?: number;
  versionName?: string;
}

export type StepReporter = (step: StepKey, status: StepStatus, detail?: string) => void;

const SERVICE = '.BridgeService';
const ACTIVITY = '.ui.StatusActivity';

/**
 * 폰 하나를 "문자 보낼 준비 완료" 상태로 만든다.
 * 설치 → 권한 → 설정 → 터널 → 서비스 실행. 마지막 '연결' 단계는 폰이 hello 를 보내면 AppController 가 채운다.
 * 실패해도 되는 단계(권한 · 설정)는 warn 으로 남기고 계속 간다.
 */
export class Provisioner {
  constructor(
    private adb: AdbRunner,
    private serial: string,
    private apk: ApkInfo,
    private port: number,
    private token: string,
    private report: StepReporter,
    private opts: { reinstall?: boolean } = {},
  ) {}

  async run(): Promise<boolean> {
    const sdk = await this.sdkInt();
    if (!(await this.install())) return false;
    await this.grantPermissions(sdk);
    await this.applySettings();
    if (!(await this.tunnel())) return false;
    return this.startService();
  }

  private async sdkInt(): Promise<number> {
    const r = await this.adb.shell(this.serial, ['getprop', 'ro.build.version.sdk'], 10_000);
    return parseInt(r.stdout.trim(), 10) || 0;
  }

  /** 설치된 버전. 없으면 null. */
  async installedVersion(): Promise<number | null> {
    const r = await this.adb.shell(this.serial, ['dumpsys', 'package', this.apk.packageName], 20_000);
    return parseInstalledVersion(r.stdout);
  }

  private async install(): Promise<boolean> {
    const step: StepKey = 'install';
    this.report(step, 'running', '설치된 버전 확인 중');
    const installed = await this.installedVersion();
    const bundled = this.apk.versionCode;

    if (!this.apk.path) {
      if (installed != null) {
        this.report(step, 'warn', `설치됨 (v${installed}) · PC에 동봉된 APK가 없어 업데이트 확인 못 함`);
        return true;
      }
      this.report(step, 'error', 'PC 앱에 bridge.apk 가 없습니다 (개발 중이면 npm run apk)');
      return false;
    }
    if (!this.opts.reinstall && installed != null && bundled != null && installed >= bundled) {
      this.report(step, 'ok', `설치됨 (v${installed})`);
      return true;
    }

    this.report(
      step,
      'running',
      installed == null
        ? '설치 중 · 폰에 확인 창이 뜨면 허용을 눌러 주세요'
        : this.opts.reinstall
          ? `다시 설치 중 (v${installed} → v${bundled ?? '?'})`
          : `업데이트 중 (v${installed} → v${bundled})`,
    );
    // -r: 덮어쓰기(데이터 유지), -g: 설치하면서 런타임 권한 모두 허용
    const r = await this.adb.run(['install', '-r', '-g', this.apk.path], { serial: this.serial, timeoutMs: 180_000 });
    const out = `${r.stdout}\n${r.stderr}`;
    if (r.code === 0 && /Success/.test(out)) {
      this.report(step, 'ok', `설치 완료 (v${bundled ?? '?'})`);
      return true;
    }
    this.report(step, 'error', describeInstallError(out));
    return false;
  }

  private async grantPermissions(sdk: number): Promise<void> {
    const step: StepKey = 'permissions';
    this.report(step, 'running');
    // READ_SMS: 문자 기록 확인 · 받은 문자 정리용. READ_CONTACTS: 받은 문자 정리에서 저장된 이름 표시용. 둘 다 읽기만 한다.
    const perms = ['android.permission.SEND_SMS', 'android.permission.READ_PHONE_STATE', 'android.permission.READ_SMS', 'android.permission.READ_CONTACTS'];
    if (sdk >= 33) perms.push('android.permission.POST_NOTIFICATIONS');
    const failed: string[] = [];
    for (const p of perms) {
      const r = await this.adb.shell(this.serial, ['pm', 'grant', this.apk.packageName, p], 15_000);
      if (r.code !== 0 || /Exception|Error|Failure/i.test(r.stdout + r.stderr)) failed.push(p.split('.').pop()!);
    }
    if (failed.length === 0) this.report(step, 'ok');
    else
      this.report(
        step,
        'warn',
        `자동 허용 실패(${failed.join(', ')}). 샤오미 계열은 개발자 옵션의 "USB 디버깅(보안 설정)"을 켜거나, 폰에 뜨는 권한 창에서 허용을 눌러 주세요`,
      );
  }

  private async applySettings(): Promise<void> {
    const step: StepKey = 'settings';
    this.report(step, 'running');
    const cmds: string[][] = [
      // 30분에 30건이 넘으면 뜨는 "계속 보낼까요?" 확인 창을 없앤다.
      ['settings', 'put', 'global', 'sms_outgoing_check_max_count', '100000'],
      // 화면이 꺼져도 서비스가 잠들지 않게 절전 예외에 넣는다.
      ['dumpsys', 'deviceidle', 'whitelist', `+${this.apk.packageName}`],
    ];
    const failed: string[] = [];
    for (const c of cmds) {
      const r = await this.adb.shell(this.serial, c, 15_000);
      if (r.code !== 0 || /Exception|Error|Failure/i.test(r.stdout + r.stderr)) failed.push(c[0] === 'settings' ? '발송 한도' : '절전 예외');
    }
    if (failed.length === 0) this.report(step, 'ok');
    else this.report(step, 'warn', `${failed.join(', ')} 설정 실패 · 많이 보낼 때 폰에 확인 창이 뜰 수 있습니다`);
  }

  private async tunnel(): Promise<boolean> {
    const step: StepKey = 'tunnel';
    this.report(step, 'running');
    try {
      await this.adb.check(['reverse', `tcp:${this.port}`, `tcp:${this.port}`], { serial: this.serial, timeoutMs: 15_000 });
      this.report(step, 'ok', `폰 127.0.0.1:${this.port} → PC`);
      return true;
    } catch (e) {
      this.report(step, 'error', `adb reverse 실패: ${(e as Error).message}`);
      return false;
    }
  }

  private async startService(): Promise<boolean> {
    const step: StepKey = 'service';
    this.report(step, 'running');
    const startService = () =>
      this.adb.shell(
        this.serial,
        ['am', 'start-foreground-service', '-n', `${this.apk.packageName}/${SERVICE}`, '--es', 'token', this.token, '--ei', 'port', String(this.port)],
        15_000,
      );
    const failed = (r: { code: number; stdout: string; stderr: string }) => r.code !== 0 || /Error|Exception/i.test(r.stdout + r.stderr);

    let svc = await startService();
    if (!failed(svc)) {
      this.report(step, 'ok');
      return true;
    }
    // 설치 직후 '중지됨' 상태라 서비스가 안 뜨는 기기가 있다 → 앱 화면을 한 번 열고 다시 시도한다.
    // (토큰은 화면으로 넘기지 않는다. 폰의 다른 앱이 화면을 열어 가짜 토큰을 넣을 수 있기 때문)
    await this.adb.shell(this.serial, ['am', 'start', '-n', `${this.apk.packageName}/${ACTIVITY}`], 15_000);
    await new Promise((r) => setTimeout(r, 1500));
    svc = await startService();
    if (!failed(svc)) {
      this.report(step, 'ok', '폰에서 앱 화면을 연 뒤 시작함');
      return true;
    }
    this.report(step, 'error', `폰 앱 실행 실패: ${(svc.stdout + svc.stderr).trim().split('\n')[0]}`);
    return false;
  }

  /** PC 앱 종료 · 기기 정리 때: 터널 제거 */
  static async cleanup(adb: AdbRunner, serial: string, port: number): Promise<void> {
    await adb.run(['reverse', '--remove', `tcp:${port}`], { serial, timeoutMs: 5_000 }).catch(() => undefined);
  }
}

export function parseInstalledVersion(dumpsys: string): number | null {
  const m = /versionCode=(\d+)/.exec(dumpsys);
  return m ? parseInt(m[1], 10) : null;
}

export function describeInstallError(out: string): string {
  const code = /\[?(INSTALL_[A-Z_]+)/.exec(out)?.[1];
  switch (code) {
    case 'INSTALL_FAILED_UPDATE_INCOMPATIBLE':
      return '서명이 다른 같은 앱이 이미 설치돼 있습니다. 폰에서 "이호원의 시스템" 앱을 지우고 다시 연결해 주세요';
    case 'INSTALL_FAILED_VERSION_DOWNGRADE':
      return '폰에 더 새 버전이 설치돼 있습니다';
    case 'INSTALL_FAILED_USER_RESTRICTED':
    case 'INSTALL_FAILED_ABORTED':
      return '폰에서 설치를 허용하지 않았습니다. 개발자 옵션의 "USB를 통해 설치"를 켜고, 확인 창에서 허용을 눌러 주세요';
    case 'INSTALL_FAILED_INSUFFICIENT_STORAGE':
      return '폰 저장 공간이 부족합니다';
    case 'INSTALL_FAILED_OLDER_SDK':
      return '안드로이드 8.0 이상에서만 쓸 수 있습니다';
    default:
      return `설치 실패: ${(code ?? out.trim().split('\n').pop() ?? '').slice(0, 200)}`;
  }
}

export { AdbError };
