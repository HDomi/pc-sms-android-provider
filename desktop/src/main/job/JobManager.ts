import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { HelloMsg, ItemStatus, PcToPhone, PhoneToPc } from '../../shared/protocol';
import { describeSendError, isCarrierRejection } from '../../shared/protocol';
import type { ItemView, JobCounts, JobView, StartJobRequest } from '../../shared/state';
import { formatNumber } from '../../shared/phone';
import { toCsv } from '../../shared/csv';

type Sender = (serial: string, msg: PcToPhone) => boolean;

const ACTIVE = new Set(['starting', 'running', 'paused']);

/** 장문이 이만큼 연속 실패하면 자동으로 일시정지한다 (데이터망 문제 · 통신사 한도 · 스팸 차단 의심) */
export const MMS_FAIL_PAUSE = 3;

/**
 * 발송 작업 하나를 PC 쪽에서 관리한다. 실제 발송 순서 · 상태의 기준은 폰 DB이고,
 * 여기는 폰이 보내 주는 item.status / job.state 를 받아 화면용 표를 유지한다.
 * 한 번에 작업 하나만 둔다 (폰 한 대가 순차로 보내므로).
 *
 * 이벤트: 'change'
 */
export class JobManager extends EventEmitter {
  private job: JobView | null = null;
  private byId = new Map<string, ItemView>();
  private mmsFailStreak = 0;

  constructor(private send: Sender) {
    super();
  }

  get current(): JobView | null {
    return this.job;
  }

  isActive(): boolean {
    return !!this.job && ACTIVE.has(this.job.state);
  }

  start(req: StartJobRequest): string {
    if (this.isActive()) throw new Error('진행 중인 작업이 있습니다. 끝나거나 취소한 뒤 다시 시도하세요');
    if (!req.items.length) throw new Error('받는 사람이 없습니다');
    if (req.items.some((i) => !i.text.trim())) throw new Error('내용이 빈 문자가 있습니다');
    const intervalMs = Math.max(1000, Math.round(req.intervalMs));

    const id = 'job-' + randomUUID().slice(0, 8);
    const items: ItemView[] = req.items.map((it, i) => ({
      id: String(i + 1),
      number: it.number,
      name: it.name,
      text: it.text,
      kind: it.kind === 'mms' ? ('mms' as const) : ('sms' as const),
      subject: it.kind === 'mms' && it.subject?.trim() ? it.subject.trim() : undefined,
      status: 'queued' as ItemStatus,
    }));
    const job: JobView = {
      id,
      serial: req.serial,
      state: 'starting',
      intervalMs,
      subId: req.subId,
      createdAt: Date.now(),
      connected: true,
      items,
      counts: count(items),
    };
    const ok = this.send(req.serial, {
      type: 'job.start',
      jobId: id,
      intervalMs,
      subId: req.subId,
      items: items.map((i) => ({
        id: i.id,
        number: i.number,
        text: i.text,
        ...(i.kind === 'mms' ? { kind: 'mms' as const, ...(i.subject ? { subject: i.subject } : {}) } : {}),
      })),
    });
    if (!ok) throw new Error('폰이 연결돼 있지 않습니다');
    this.setJob(job);
    return id;
  }

  pause(): void {
    this.control('job.pause');
  }
  resume(): void {
    this.control('job.resume');
  }
  cancel(): void {
    this.control('job.cancel');
  }

  private control(type: 'job.pause' | 'job.resume' | 'job.cancel'): void {
    const j = this.job;
    if (!j || !ACTIVE.has(j.state)) throw new Error('진행 중인 작업이 없습니다');
    if (!this.send(j.serial, { type, jobId: j.id })) throw new Error('폰이 연결돼 있지 않습니다');
  }

  /** 끝난 작업에서 보내지 못한 건(실패 · 취소 · 미전송)만 모아 새 작업으로 보낸다. */
  retryUnsent(serial?: string): string {
    const j = this.job;
    if (!j) throw new Error('작업이 없습니다');
    if (ACTIVE.has(j.state)) throw new Error('작업이 끝난 뒤에 다시 보낼 수 있습니다');
    const rest = j.items.filter((i) => i.status !== 'sent');
    if (!rest.length) throw new Error('다시 보낼 건이 없습니다');
    if (rest.some((i) => !i.text)) throw new Error('본문을 모르는 건이 있습니다 (PC 앱을 다시 켠 뒤 폰에서 이어받은 작업). 새로 작성해 보내 주세요');
    return this.start({
      serial: serial ?? j.serial,
      intervalMs: j.intervalMs,
      subId: j.subId,
      items: rest.map((i) => ({ number: i.number, name: i.name, text: i.text, kind: i.kind, subject: i.subject })),
    });
  }

  clear(): void {
    if (this.isActive()) throw new Error('진행 중인 작업은 지울 수 없습니다. 먼저 취소하세요');
    this.job = null;
    this.byId.clear();
    this.emit('change');
  }

  // ---- 폰에서 온 메시지 ----

  handleMessage(serial: string, msg: PhoneToPc): void {
    const j = this.job;
    if (!j || j.serial !== serial) return;
    switch (msg.type) {
      case 'item.status': {
        if (msg.jobId !== j.id) return;
        const it = this.byId.get(msg.itemId);
        if (!it) return;
        it.status = msg.status;
        it.error = msg.error ? describeSendError(msg.error) : undefined;
        if (msg.parts) it.parts = msg.parts;
        if (msg.mms) it.mms = msg.mms;
        it.updatedAt = Date.now();
        j.counts = count(j.items);
        if (it.kind === 'mms' && (msg.status === 'sent' || msg.status === 'failed')) this.onMmsResult(j, msg.status === 'sent', msg.error);
        break;
      }
      case 'job.state': {
        if (msg.jobId !== j.id) return;
        j.state = msg.state;
        if (msg.state === 'done' || msg.state === 'cancelled') j.finishedAt = Date.now();
        break;
      }
      case 'error': {
        if (msg.jobId && msg.jobId !== j.id) return;
        j.lastError = msg.message || msg.code;
        if (j.state === 'starting') {
          j.state = 'interrupted';
          j.finishedAt = Date.now();
        }
        break;
      }
      default:
        return;
    }
    this.emit('change');
  }

  /** 장문 연속 실패를 세다가 MMS_FAIL_PAUSE 건이 되면 남은 건을 멈춘다. 계속 보내 봐야 실패하거나 회선이 막힐 수 있다 */
  private onMmsResult(j: JobView, ok: boolean, error?: string): void {
    if (ok) {
      this.mmsFailStreak = 0;
      return;
    }
    if (isCarrierRejection(error)) j.carrierRejects = (j.carrierRejects ?? 0) + 1;
    this.mmsFailStreak++;
    if (this.mmsFailStreak < MMS_FAIL_PAUSE || j.state !== 'running') return;
    this.mmsFailStreak = 0;
    const why = isCarrierRejection(error)
      ? '통신사가 장문을 거부하고 있습니다 (하루 한도 · 스팸 차단 의심)'
      : `장문 전송이 계속 실패합니다 (${describeSendError(error)})`;
    j.lastError = `장문이 ${MMS_FAIL_PAUSE}건 연속 실패해 자동으로 일시정지했습니다. ${why}. 장문 점검을 다시 해 보고 "이어서 보내기"를 누르세요`;
    this.send(j.serial, { type: 'job.pause', jobId: j.id });
  }

  /** 폰이 (다시) 붙었을 때. 폰 DB 의 작업 상태로 표를 맞춘다. */
  handleHello(serial: string, hello: HelloMsg): void {
    const snap = hello.job;
    const j = this.job;
    if (snap) {
      if (j && j.id === snap.jobId) {
        j.serial = serial;
        j.connected = true;
        j.state = snap.state;
        j.intervalMs = snap.intervalMs;
        for (const s of snap.items) {
          const it = this.byId.get(s.id);
          if (!it) continue;
          it.status = s.status;
          it.error = s.error ? describeSendError(s.error) : undefined;
          if (s.kind) it.kind = s.kind;
        }
        j.counts = count(j.items);
        this.emit('change');
        return;
      }
      if (!this.isActive()) {
        // PC 앱을 다시 켰는데 폰에 끝나지 않은 작업이 남아 있는 경우: 폰 기준으로 이어받는다 (본문은 모름).
        const items: ItemView[] = snap.items.map((s) => ({
          id: s.id,
          number: s.number,
          name: '',
          text: '',
          kind: s.kind,
          status: s.status,
          error: s.error ? describeSendError(s.error) : undefined,
        }));
        this.setJob({
          id: snap.jobId,
          serial,
          state: snap.state,
          intervalMs: snap.intervalMs,
          createdAt: Date.now(),
          connected: true,
          items,
          counts: count(items),
          lastError: '이전에 폰에서 진행하던 작업을 이어받았습니다',
        });
        return;
      }
    }
    if (j && j.serial === serial) {
      j.connected = true;
      if (ACTIVE.has(j.state) && !snap) {
        // 폰에 작업 기록이 없음 (앱을 지웠다 다시 설치 등)
        j.state = 'interrupted';
        j.finishedAt = Date.now();
        j.lastError = '폰에 이 작업 기록이 없습니다. 보내지 못한 건은 "다시 보내기"로 보내 주세요';
      }
      this.emit('change');
    }
  }

  handleDisconnect(serial: string): void {
    const j = this.job;
    if (!j || j.serial !== serial) return;
    j.connected = false;
    // 폰은 연결이 끊기면 스스로 멈춘다 (PROTOCOL.md 4절).
    if (j.state === 'running' || j.state === 'starting') j.state = 'paused';
    this.emit('change');
  }

  toCsv(): string {
    const j = this.job;
    if (!j) throw new Error('작업이 없습니다');
    const label: Record<ItemStatus, string> = { queued: '대기', sending: '전송 중', sent: '성공', failed: '실패', cancelled: '취소' };
    return toCsv([
      ['순번', '이름', '번호', '종류', '결과', '사유', '조각 수', '처리 시각', '내용'],
      ...j.items.map((i) => [
        i.id,
        i.name,
        formatNumber(i.number),
        i.kind === 'mms' ? '장문' : '단문',
        label[i.status],
        i.error ?? '',
        i.parts ?? '',
        i.updatedAt ? new Date(i.updatedAt).toLocaleString('ko-KR') : '',
        i.text,
      ]),
    ]);
  }

  private setJob(job: JobView): void {
    this.job = job;
    this.byId = new Map(job.items.map((i) => [i.id, i]));
    this.mmsFailStreak = 0;
    this.emit('change');
  }
}

export function count(items: ItemView[]): JobCounts {
  const c: JobCounts = { total: items.length, sent: 0, failed: 0, cancelled: 0, pending: 0 };
  for (const i of items) {
    if (i.status === 'sent') c.sent++;
    else if (i.status === 'failed') c.failed++;
    else if (i.status === 'cancelled') c.cancelled++;
    else c.pending++;
  }
  return c;
}
