// "연결 문제 해결" 창의 진단 규칙. adb 를 모르는 사람도 읽고 버튼 하나로 고칠 수 있게
// 상태를 [문제 · 이유 · 직접 할 일 · 해결 버튼] 으로 바꾼다. 순수 함수라 테스트에서 그대로 쓴다.
import type { AppState, DeviceView } from './state';

export type FixKind =
  /** 아무것도 안 하고 다시 진단 (케이블을 꽂는 등 사람이 할 일을 한 뒤) */
  | 'recheck'
  /** 연결 초기화 */
  | 'reset'
  /** 다른 프로그램의 adb 를 끄고 연결 초기화 */
  | 'resetKillOthers'
  /** offline 폰 다시 붙이기 */
  | 'fixOffline'
  /** 그 폰을 처음부터 다시 준비 (터널 · 폰 앱 실행) */
  | 'reprovision'
  /** 폰 앱 다시 설치 */
  | 'reinstall'
  /** 폰에서 앱 화면을 열어 권한 창을 띄움 */
  | 'openPhoneApp'
  /** 브라우저로 안내 페이지 열기 (드라이버 받기 등) */
  | 'openUrl'
  /** 윈도우 USB 선택적 일시 중단(절전) 끄기 */
  | 'disableUsbSuspend'
  /** PC 앱 다시 시작 */
  | 'restartApp';

export interface FixAction {
  kind: FixKind;
  label: string;
  serial?: string;
  url?: string;
  /** 누르기 전에 물어볼 말 (다른 프로그램 연결이 끊기는 등) */
  confirm?: string;
}

export interface Finding {
  id: string;
  level: 'error' | 'warn' | 'info';
  /** 무엇이 문제인지 (전문 용어 없이) */
  title: string;
  /** 왜 그런지 · 버튼이 무엇을 하는지 */
  why: string;
  /** 사람이 직접 해야 하는 일 (폰 화면 누르기 · 케이블 등) */
  todo?: string[];
  action?: FixAction;
}

/** 윈도우 장치 관리자에서 읽은 폰 USB 장치 */
export interface UsbDevice {
  status: string;
  cls: string;
  name: string;
  id: string;
}

export interface TroubleshootInput {
  state: Omit<AppState, 'update'>;
  /** 윈도우 장치 목록 (폰 제조사 USB 장치만). 윈도우가 아니거나 못 읽었으면 null */
  usb: UsbDevice[] | null;
  /** 윈도우 USB 절전이 켜져 있음. 모르면 null */
  usbSuspend: boolean | null;
}

export const DRIVER_URLS = {
  samsung: 'https://developer.samsung.com/android-usb-driver',
  google: 'https://developer.android.com/studio/run/win-usb',
  other: 'https://developer.android.com/studio/run/oem-usb',
};

/** 폰 제조사 USB VID → 이름 (드라이버 안내용) */
export const PHONE_VENDORS: Record<string, string> = {
  '04E8': '삼성',
  '18D1': '구글',
  '22B8': '모토로라',
  '1004': 'LG',
  '2717': '샤오미',
  '12D1': '화웨이',
  '0BB4': 'HTC',
  '2A70': '원플러스',
  '0FCE': '소니',
  '05C6': '퀄컴',
  '2D95': '비보',
  '22D9': '오포',
  '0E8D': '미디어텍',
};

const ENABLE_DEBUGGING = [
  '폰 설정 → 휴대전화 정보 → 소프트웨어 정보 → "빌드번호"를 7번 누르기 ("개발자 모드를 켰습니다"가 뜹니다)',
  '설정 맨 아래 "개발자 옵션" → "USB 디버깅" 켜기',
  '케이블을 뺐다 다시 꽂고, 폰에 뜨는 창에서 "허용" 누르기',
];

const ALLOW_ON_PHONE = [
  '폰 잠금을 풀기',
  '폰 화면의 "USB 디버깅을 허용하시겠습니까?"에서 "이 컴퓨터에서 항상 허용"을 체크하고 "허용" 누르기',
  '창이 안 보이면 아래 버튼으로 다시 띄우기',
  '삼성 폰인데 계속 안 뜨면: 설정 → 보안 및 개인정보 보호 → "자동 차단" 끄기',
];

const CABLE_TIPS = [
  '케이블을 뺐다가 다시 꽂기',
  '충전만 되는 케이블이 아닌, 데이터가 되는 케이블 쓰기 (폰 살 때 들어 있던 케이블 권장)',
  'USB 허브 · 키보드 · 모니터 포트 말고 PC 본체에 직접 꽂기',
];

function deviceName(d: DeviceView): string {
  return d.info ? `${d.info.manufacturer} ${d.info.model}` : d.model ?? d.serial;
}

function vendorOf(id: string): string | undefined {
  return /VID_([0-9A-F]{4})/i.exec(id)?.[1]?.toUpperCase();
}

/** ADB 인터페이스로 보이는 장치 */
function isAdbInterface(u: UsbDevice): boolean {
  return u.cls === 'AndroidUsbDeviceClass' || /ADB/i.test(u.name) || /&ADB/i.test(u.id);
}

function driverUrl(vid: string | undefined): string {
  if (vid === '04E8') return DRIVER_URLS.samsung;
  if (vid === '18D1') return DRIVER_URLS.google;
  return DRIVER_URLS.other;
}

/** 진단 결과. 문제가 없으면 빈 배열. 위에 있을수록 먼저 해결해야 하는 문제다. */
export function buildFindings({ state, usb, usbSuspend }: TroubleshootInput): Finding[] {
  const out: Finding[] = [];
  const isWin = state.platform === 'win32';
  const otherDetail = state.adb.otherServerDetail ? ` (${state.adb.otherServerDetail})` : '';

  if (!state.adb.ok) {
    out.push({
      id: 'adb-fail',
      level: 'error',
      title: '폰 연결 도구가 실행되지 않았습니다',
      why: `이 프로그램 안에 있는 폰 연결 도구(adb)가 켜지지 않았습니다. ${state.adb.error ?? ''}`.trim(),
      todo: isWin ? ['백신 · 보안 프로그램이 막았다면 "이호원의 시스템"을 예외로 등록', '그래도 안 되면 PC를 다시 시작'] : ['그래도 안 되면 PC를 다시 시작'],
      action: { kind: 'reset', label: '다시 시도' },
    });
    return out; // adb 가 없으면 나머지는 진단할 수 없다
  }

  if (state.bridge.error) {
    out.push({
      id: 'bridge-fail',
      level: 'error',
      title: '프로그램이 두 번 켜져 있거나, 다른 프로그램과 부딪힙니다',
      why: `폰이 PC로 접속하는 통로를 열지 못했습니다. ${state.bridge.error}`,
      todo: ['작업 표시줄에 "이호원의 시스템"이 두 개 떠 있으면 하나를 닫기'],
      action: { kind: 'restartApp', label: '프로그램 다시 시작' },
    });
  }

  const ready = state.devices.some((d) => d.connected);
  if (state.adb.otherServer && !ready) {
    out.push({
      id: 'other-adb',
      level: 'error',
      title: '다른 프로그램이 폰 연결을 가로채고 있습니다',
      why: `에뮬레이터 · 안드로이드 스튜디오 · 화면 미러링 같은 프로그램이 폰을 먼저 잡고 있어 이 프로그램이 폰을 못 봅니다${otherDetail}. 버튼을 누르면 그 연결을 끄고 다시 연결합니다.`,
      action: {
        kind: 'resetKillOthers',
        label: '가로챈 연결 끄고 다시 연결',
        confirm: '다른 프로그램(에뮬레이터 · 미러링 등)의 폰 연결을 끊고, 이 프로그램으로 다시 연결합니다. 계속할까요?',
      },
    });
  }

  for (const d of state.devices) {
    const name = deviceName(d);
    const needsAuth = d.adbState === 'unauthorized' || (d.adbState === 'offline' && !!d.authPending);
    if (needsAuth) {
      out.push({
        id: `auth:${d.serial}`,
        level: 'warn',
        title: `${name}: 폰 화면에서 "허용"을 눌러 주세요`,
        why: '처음 연결하는 PC는 폰에서 한 번 허용해야 합니다.',
        todo: ALLOW_ON_PHONE,
        action: { kind: 'reset', label: '허용 창 다시 띄우기' },
      });
      continue;
    }
    if (d.adbState === 'offline') {
      out.push({
        id: `offline:${d.serial}`,
        level: 'error',
        title: `${name}: 폰과 통신이 끊겼습니다`,
        why: d.offlineGaveUp
          ? '자동으로 몇 번 다시 붙여 봤지만 풀리지 않았습니다. 버튼을 누르면 연결을 처음부터 다시 합니다.'
          : '폰은 꽂혀 있지만 대화가 안 되는 상태입니다. 버튼을 누르면 다시 붙여 봅니다.',
        todo: d.offlineGaveUp ? [...CABLE_TIPS, '폰 개발자 옵션에서 "USB 디버깅"을 껐다 켜기'] : undefined,
        action: d.offlineGaveUp ? { kind: 'reset', label: '연결 처음부터 다시' } : { kind: 'fixOffline', label: '다시 붙이기' },
      });
      continue;
    }
    if (d.adbState !== 'device') {
      const mode = /recovery|sideload|bootloader|rescue/.test(d.adbState);
      out.push({
        id: `state:${d.serial}`,
        level: 'error',
        title: mode ? `${name}: 폰이 일반 모드로 켜져 있지 않습니다` : `${name}: 폰을 사용할 수 없는 상태입니다 (${d.adbState || '확인 중'})`,
        why: mode ? '폰이 복구 · 업데이트 모드입니다.' : '연결이 아직 완료되지 않았거나, USB 권한 문제입니다.',
        todo: mode ? ['폰을 다시 켜서 평소 화면이 나오게 하기'] : CABLE_TIPS,
        action: mode ? { kind: 'recheck', label: '다 했어요, 다시 확인' } : { kind: 'reset', label: '연결 처음부터 다시' },
      });
      continue;
    }
    // USB 연결은 됨 → 폰 앱 준비 단계
    const s = d.steps;
    if (s.install.status === 'error') {
      const incompatible = /서명이 다른/.test(s.install.detail ?? '');
      out.push({
        id: `install:${d.serial}`,
        level: 'error',
        title: `${name}: 폰에 문자 앱이 설치되지 않았습니다`,
        why: s.install.detail ?? '폰 앱 설치에 실패했습니다.',
        todo: incompatible
          ? ['폰 설정 → 애플리케이션 → "이호원의 시스템" → 삭제', '삭제한 뒤 아래 버튼 누르기']
          : ['폰에 "설치할까요?" 같은 확인 창이 뜨면 "허용" · "설치" 누르기', '폰 개발자 옵션의 "USB를 통해 설치"가 있으면 켜기'],
        action: state.apk.available ? { kind: 'reinstall', label: '폰 앱 설치하기', serial: d.serial } : undefined,
      });
      continue;
    }
    const noSms = d.permissions ? !d.permissions.sendSms : s.permissions.status === 'error';
    if (noSms) {
      out.push({
        id: `perm:${d.serial}`,
        level: 'error',
        title: `${name}: 폰 앱에 문자 보내기 권한이 없습니다`,
        why: '권한이 없으면 문자를 보낼 수 없습니다. 버튼을 누르면 폰에 권한 창이 뜹니다.',
        todo: ['폰 화면에 뜬 "이호원의 시스템"에서 문자 · 전화 권한을 "허용"'],
        action: { kind: 'openPhoneApp', label: '폰에 권한 창 띄우기', serial: d.serial },
      });
      continue;
    }
    if (s.tunnel.status === 'error' || s.service.status === 'error') {
      out.push({
        id: `service:${d.serial}`,
        level: 'error',
        title: `${name}: 폰 앱을 시작하지 못했습니다`,
        why: (s.service.status === 'error' ? s.service.detail : s.tunnel.detail) ?? '폰 앱 실행에 실패했습니다.',
        todo: ['폰 잠금을 풀어 두기'],
        action: { kind: 'reprovision', label: '폰 앱 다시 시작', serial: d.serial },
      });
      continue;
    }
    if (s.connect.status === 'error') {
      out.push({
        id: `connect:${d.serial}`,
        level: 'error',
        title: `${name}: 폰 앱이 PC에 접속하지 않습니다`,
        why: '폰 앱은 켜졌지만 PC와 이어지지 않았습니다. 버튼을 누르면 연결을 처음부터 다시 합니다.',
        todo: ['폰 잠금을 풀고 "이호원의 시스템" 앱이 켜져 있는지 확인'],
        action: { kind: 'reset', label: '연결 처음부터 다시' },
      });
      continue;
    }
    if (!d.connected) {
      out.push({
        id: `wait:${d.serial}`,
        level: 'info',
        title: `${name}: 연결을 준비하는 중입니다`,
        why: '보통 10초 안에 끝납니다. 폰에 확인 창이 뜨면 "허용"을 눌러 주세요.',
        action: { kind: 'recheck', label: '다시 확인' },
      });
    }
  }

  if (state.devices.length === 0) {
    out.push(...noDeviceFindings(isWin, usb, !!state.adb.otherServer));
  }

  const troubled = out.some((f) => f.level === 'error') || state.devices.length === 0;
  if (isWin && usbSuspend && troubled) {
    out.push({
      id: 'usb-suspend',
      level: 'info',
      title: 'PC의 USB 절전 기능이 켜져 있습니다',
      why: '한동안 가만두면 PC가 USB를 잠재워 폰 연결이 끊길 수 있습니다. 버튼을 누르면 USB 절전을 끕니다 (다른 기능엔 영향 없음).',
      action: { kind: 'disableUsbSuspend', label: 'USB 절전 끄기' },
    });
  }
  return out;
}

/** 폰이 하나도 안 보일 때: 윈도우 장치 목록으로 케이블 · 드라이버 · USB 디버깅 중 무엇이 문제인지 가른다. */
function noDeviceFindings(isWin: boolean, usb: UsbDevice[] | null, otherAdb: boolean): Finding[] {
  if (otherAdb) return []; // 위의 "가로채고 있습니다"가 원인이다
  if (!isWin || usb === null) {
    return [
      {
        id: 'no-device',
        level: 'error',
        title: '폰이 보이지 않습니다',
        why: '케이블이 빠졌거나, 폰의 USB 디버깅이 꺼져 있습니다.',
        todo: [...CABLE_TIPS, ...ENABLE_DEBUGGING],
        action: { kind: 'reset', label: '연결 처음부터 다시' },
      },
    ];
  }
  if (usb.length === 0) {
    return [
      {
        id: 'no-usb',
        level: 'error',
        title: 'PC가 폰을 전혀 찾지 못하고 있습니다',
        why: '폰이 케이블로 연결돼 있지 않거나, 케이블이 충전 전용입니다.',
        todo: [...CABLE_TIPS, '폰 잠금을 풀고, 화면에 "USB 사용 용도"가 뜨면 "파일 전송" 고르기'],
        action: { kind: 'recheck', label: '다 했어요, 다시 찾기' },
      },
    ];
  }
  const vid = vendorOf(usb[0].id);
  const vendor = vid ? PHONE_VENDORS[vid] : undefined;
  const broken = usb.filter((u) => u.status !== 'OK');
  const adbOk = usb.some((u) => isAdbInterface(u) && u.status === 'OK');
  if (broken.length > 0 && !adbOk) {
    return [
      {
        id: 'driver',
        level: 'error',
        title: `폰 드라이버가 설치되지 않았습니다${vendor ? ` (${vendor})` : ''}`,
        why: `PC가 폰을 알아보려면 ${vendor ?? '제조사'} USB 드라이버가 필요합니다. 버튼을 누르면 받는 페이지가 열립니다.`,
        todo: ['열린 페이지에서 드라이버를 받아 설치', '설치가 끝나면 케이블을 뺐다 다시 꽂기', '아래 "다시 찾기" 누르기'],
        action: { kind: 'openUrl', label: `${vendor ?? ''} 드라이버 받기`.trim(), url: driverUrl(vid) },
      },
    ];
  }
  if (!adbOk) {
    return [
      {
        id: 'debugging-off',
        level: 'error',
        title: '폰의 "USB 디버깅"이 꺼져 있습니다',
        why: `PC가 ${vendor ? `${vendor} ` : ''}폰을 찾았지만, 문자를 보내려면 폰에서 "USB 디버깅"을 켜야 합니다.`,
        todo: ENABLE_DEBUGGING,
        action: { kind: 'recheck', label: '다 했어요, 다시 찾기' },
      },
    ];
  }
  return [
    {
      id: 'adb-stuck',
      level: 'error',
      title: '폰은 연결됐는데 프로그램이 못 잡고 있습니다',
      why: '폰 연결 도구가 멈춘 것 같습니다. 버튼을 누르면 연결을 처음부터 다시 합니다.',
      todo: ['폰 화면에 "허용" 창이 떠 있으면 누르기'],
      action: { kind: 'resetKillOthers', label: '연결 처음부터 다시' },
    },
  ];
}
