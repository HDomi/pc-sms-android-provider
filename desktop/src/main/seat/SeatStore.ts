import fs from 'node:fs';
import path from 'node:path';
import { freshPlan, parsePlan, type SeatPlan } from '../../shared/seat/plan';

export interface SeatLoadResult {
  plan: SeatPlan;
  /** 저장 파일이 깨져 새로 시작했을 때, 깨진 파일을 옮겨 둔 이름 */
  brokenFile?: string;
}

/**
 * 좌석 작업(회차 · 체크 · 색)을 앱 사용자 데이터 폴더의 seat-plan.json 에 둔다 (앱을 업데이트해도 남는다).
 * 쓰는 도중 꺼져도 파일이 깨지지 않게 임시 파일에 쓴 뒤 바꿔치기한다. 종료 직전 저장도 끝나도록 동기로 쓴다.
 */
export class SeatStore {
  constructor(private file: string) {}

  load(): SeatLoadResult {
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { plan: freshPlan() };
      throw new Error(`좌석 작업을 읽지 못했습니다: ${(e as Error).message}`);
    }
    const plan = parseText(text);
    if (plan) return { plan };
    // 덮어써서 잃지 않도록 옮겨 두고 새로 시작
    const broken = this.file.replace(/\.json$/, `.broken-${Date.now()}.json`);
    fs.renameSync(this.file, broken);
    return { plan: freshPlan(), brokenFile: path.basename(broken) };
  }

  save(raw: unknown): void {
    const plan = parsePlan(raw);
    if (!plan) throw new Error('좌석 작업의 형식이 올바르지 않아 저장하지 않았습니다');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(plan), 'utf8');
    fs.renameSync(tmp, this.file);
  }
}

export function parseText(text: string): SeatPlan | null {
  try {
    return parsePlan(JSON.parse(text));
  } catch {
    return null;
  }
}

/** 화면에서 넘어온 이름을 윈도우 · 맥에서 쓸 수 있는 파일 이름으로 */
export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\x00-\x1f\s]+/g, '_').replace(/^\.+/, '').slice(0, 120) || '좌석현황';
}

/** 폴더에 같은 이름이 있으면 덮어쓰지 않고 " (2)" 를 붙인다 */
export function freePath(dir: string, base: string, ext: string): string {
  for (let n = 1; ; n++) {
    const p = path.join(dir, `${base}${n > 1 ? ` (${n})` : ''}${ext}`);
    if (!fs.existsSync(p)) return p;
  }
}
