// 장문(LMS) 점검: 폰이 보낸 mms.status 를 화면에 보여 줄 항목(✓ / ⚠ / ✗)으로 바꾼다.
import { describeCarrierStatus, describeSendError, isCarrierRejection, type MmsSendResult, type MmsStatusMsg } from './protocol';

export type CheckLevel = 'ok' | 'warn' | 'error' | 'unknown';

export interface CheckRow {
  key: 'network' | 'carrier' | 'record' | 'result' | 'limit';
  label: string;
  level: CheckLevel;
  text: string;
}

/**
 * 개인 회선의 하루 발송량 참고치. 통신사 · 요금제마다 다르고 공개된 정확한 값이 없어서,
 * 넘는다고 막지 않고 주의만 띄운다.
 */
export const DAILY_SOFT_LIMIT = 500;

export interface MmsCheckContext {
  /** 이번에 보낼 장문 수 */
  plannedMms: number;
  /** 이번에 보낼 전체 문자 수 */
  plannedTotal: number;
  /** 지금 작업에서 통신사가 거부한 장문 수 */
  jobCarrierRejects?: number;
}

export function evaluateMms(s: MmsStatusMsg, ctx: MmsCheckContext): CheckRow[] {
  const rows: CheckRow[] = [];
  const sample: MmsSendResult | undefined = s.test ?? s.last;

  // 1) 네트워크: 장문은 와이파이가 아니라 모바일 데이터망으로 나간다
  if (s.airplane) {
    rows.push({ key: 'network', label: '모바일 데이터', level: 'error', text: '비행기 모드가 켜져 있습니다. 끄고 다시 점검하세요' });
  } else if (s.mobileData === false) {
    rows.push({
      key: 'network',
      label: '모바일 데이터',
      level: 'error',
      text: `모바일 데이터가 꺼져 있습니다. 장문은 데이터망으로 나가므로 ${s.wifi ? '와이파이만으로는 ' : ''}실패할 수 있습니다. 폰에서 모바일 데이터를 켜 주세요`,
    });
  } else if (s.mobileData === true) {
    rows.push({
      key: 'network',
      label: '모바일 데이터',
      level: 'ok',
      text: s.wifi ? '켜짐 · 와이파이 연결 중이어도 장문은 모바일 데이터로 나갑니다' : '켜짐',
    });
  } else {
    rows.push({ key: 'network', label: '모바일 데이터', level: 'unknown', text: '폰에서 확인하지 못했습니다. 모바일 데이터가 켜져 있는지 직접 확인하세요' });
  }

  // 2) 통신사 MMS 설정
  if (s.mmsEnabled === false) {
    rows.push({ key: 'carrier', label: '통신사 MMS', level: 'error', text: '이 SIM 의 통신사 설정에서 MMS 가 꺼져 있습니다' });
  } else if (s.mmsEnabled === true) {
    rows.push({ key: 'carrier', label: '통신사 MMS', level: 'ok', text: s.maxSize ? `사용 가능 · 최대 ${Math.round(s.maxSize / 1024)}KB` : '사용 가능' });
  } else {
    rows.push({ key: 'carrier', label: '통신사 MMS', level: 'unknown', text: '통신사 설정을 읽지 못했습니다' });
  }

  // 3) 실패 코드가 제대로 오는지 (전송 결과 + 통신사 서버 답)
  if (!sample) {
    rows.push({ key: 'result', label: '결과 코드', level: 'unknown', text: '아직 보낸 장문이 없습니다. 아래 "시험 발송"으로 확인하세요' });
  } else if (sample.ok && sample.carrier) {
    rows.push({ key: 'result', label: '결과 코드', level: 'ok', text: `전송 결과 · ${describeCarrierStatus(sample.carrier)}까지 받았습니다` });
  } else if (sample.ok) {
    rows.push({
      key: 'result',
      label: '결과 코드',
      level: 'warn',
      text: '전송 성공 코드는 왔지만 통신사 서버의 답은 받지 못했습니다. 통신사가 거부해도 성공으로 보일 수 있으니 받는 폰에서 한 번 확인하세요',
    });
  } else {
    rows.push({ key: 'result', label: '결과 코드', level: 'error', text: `마지막 장문 실패: ${describeSendError(sample.error)}` });
  }

  // 4) 보낸 문자함 기록 (기본 문자 앱이 아닌 앱이 보낸 장문을 시스템이 남기는지)
  const app = s.defaultSmsApp ? ` (기본 문자 앱: ${s.defaultSmsApp})` : '';
  if (!sample || sample.recorded === undefined) {
    rows.push({ key: 'record', label: '보낸 문자함', level: 'unknown', text: `시험 발송을 하면 폰 보낸 문자함에 남는지 확인합니다${app}` });
  } else if (sample.recorded) {
    rows.push({ key: 'record', label: '보낸 문자함', level: 'ok', text: `보낸 장문이 폰 보낸 문자함에 남습니다${app}` });
  } else {
    rows.push({
      key: 'record',
      label: '보낸 문자함',
      level: 'warn',
      text: `보낸 장문이 폰 보낸 문자함에 남지 않습니다${app}. 받는 사람에게는 갔을 수 있지만, 폰 문자 앱과 "문자 기록 확인"에는 보이지 않습니다`,
    });
  }

  // 5) 하루 발송량 · 스팸 차단
  const today = (s.smsSentToday ?? 0) + (s.mmsSentToday ?? 0);
  const known = s.smsSentToday !== undefined || s.mmsSentToday !== undefined;
  const todayText = known ? `오늘 이 폰에서 보낸 문자 ${today}건 (단문 ${s.smsSentToday ?? '?'} · 장문 ${s.mmsSentToday ?? '?'})` : '오늘 보낸 문자 수를 읽지 못했습니다';
  const rejected = (ctx.jobCarrierRejects ?? 0) > 0 || (sample && !sample.ok && isCarrierRejection(sample.error));
  if (rejected) {
    rows.push({
      key: 'limit',
      label: '한도 · 스팸',
      level: 'error',
      text: `통신사가 장문을 거부했습니다. 하루 한도 초과나 스팸 차단일 수 있습니다. 오늘은 멈추고 통신사에 확인하세요 · ${todayText}`,
    });
  } else if (known && today + ctx.plannedTotal > DAILY_SOFT_LIMIT) {
    rows.push({
      key: 'limit',
      label: '한도 · 스팸',
      level: 'warn',
      text: `${todayText}. 이번 ${ctx.plannedTotal}건까지 하면 ${today + ctx.plannedTotal}건입니다. 개인 회선은 하루 발송량이 막힐 수 있으니 나눠 보내세요`,
    });
  } else {
    rows.push({
      key: 'limit',
      label: '한도 · 스팸',
      level: known ? 'ok' : 'unknown',
      text: `${todayText}. 보내는 중 장문이 3건 연속 실패하면 자동으로 일시정지합니다`,
    });
  }
  return rows;
}

/** 보내기 전에 확인 창에 넣을 경고 (error 수준만) */
export function blockingWarnings(rows: CheckRow[]): string[] {
  return rows.filter((r) => r.level === 'error').map((r) => `· ${r.label}: ${r.text}`);
}
