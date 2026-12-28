import layoutUrl from './seatLayout.png?inline'; // file:// 이미지를 그리면 캔버스를 저장할 수 없어 data URL 로 넣는다
import { countGrades, countSections, MAP_H, MAP_W, SEATS, type Look, type SeatSession } from '../../shared/seat/plan';
import { inkOn } from '../../shared/seat/color';
import { readCapture, type CaptureResult } from '../../shared/seat/capture';

let layout: Promise<HTMLImageElement> | null = null;
/** 좌석을 지운 배치도 (층 · 구역 이름과 외곽선) */
export function loadLayout(): Promise<HTMLImageElement> {
  layout ??= (async () => {
    const img = new Image();
    img.src = layoutUrl;
    await img.decode();
    return img;
  })();
  return layout;
}

/** k: 배치도 1단위당 px */
export function drawMap(t: CanvasRenderingContext2D, img: CanvasImageSource, k: number, st: string, marks: ReadonlySet<number>, look: Look) {
  t.imageSmoothingQuality = 'high';
  t.drawImage(img, 0, 0, MAP_W * k, MAP_H * k);
  const z = 5 * k;
  const ink = inkOn(look.mark);
  SEATS.forEach((s, i) => {
    const x = s.x * k - z / 2;
    const y = s.y * k - z / 2;
    const m = marks.has(i);
    if (m) {
      t.fillStyle = '#000';
      t.fillRect(x - 0.6 * k, y - 0.6 * k, z + 1.2 * k, z + 1.2 * k);
    }
    t.fillStyle = m ? look.mark : look.color(st[i]);
    t.fillRect(x, y, z, z);
    if (m) {
      t.strokeStyle = ink;
      t.lineWidth = 0.9 * k;
      t.beginPath();
      t.moveTo(x + z * 0.2, y + z * 0.52);
      t.lineTo(x + z * 0.42, y + z * 0.75);
      t.lineTo(x + z * 0.82, y + z * 0.25);
      t.stroke();
    }
  });
}

/** 보고용 이미지: 왼쪽 좌석표, 오른쪽 집계표. 앱 테마와 관계없이 흰 바탕 */
export async function drawReport(s: SeatSession, label: string, look: Look): Promise<HTMLCanvasElement> {
  const img = await loadLayout();
  const k = 3, pad = 60, tableW = 760, top = 150;
  const name = label.trim() || '체크 좌석';
  const sections = countSections(look, s.st, s.marks);
  const mw = MAP_W * k, mh = MAP_H * k;
  const left = pad + mw + pad;
  const secY = top + 60 + (look.grades.length + 1) * 62 + 100;
  const c = document.createElement('canvas');
  c.width = left + tableW + pad;
  c.height = Math.max(top + mh + pad, secY + 50 + sections.length * 42 + pad);
  const t = c.getContext('2d')!;
  t.fillStyle = '#fff';
  t.fillRect(0, 0, c.width, c.height);
  const text = (v: string, x: number, y: number, font: string, color = '#1c1c1c', align: CanvasTextAlign = 'left', max?: number) => {
    t.font = `${font} -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif`;
    t.fillStyle = color;
    t.textAlign = align;
    t.fillText(v, x, y, max);
  };
  text(s.title || '좌석 현황', pad, 95, 'bold 52px', '#1c1c1c', 'left', mw);
  t.save();
  t.translate(pad, top);
  drawMap(t, img, k, s.st, new Set(s.marks), look);
  t.restore();

  const cols = [left + 370, left + 550, left + tableW];
  const muted = '#5b5e66';
  let y = top + 30;
  text('등급', left, y, '26px', muted);
  text('현재 잔여', cols[0], y, '26px', muted, 'right');
  text(name, cols[1], y, '26px', muted, 'right', 165);
  text('남는 좌석', cols[2], y, '26px', muted, 'right');
  t.fillStyle = '#1c1c1c';
  t.fillRect(left, y + 16, tableW, 2);
  y += 60;
  const row = (n: string, all: number, marked: number, color?: string) => {
    const bold = color ? '' : 'bold ';
    if (color) {
      t.fillStyle = color;
      t.fillRect(left, y - 22, 24, 24);
    }
    text(n, left + (color ? 38 : 0), y, `${bold}32px`, '#1c1c1c', 'left', 230);
    text(`${all}석`, cols[0], y, `${bold}32px`, '#1c1c1c', 'right');
    text(`${marked}석`, cols[1], y, `${bold}32px`, '#1c1c1c', 'right');
    text(`${all - marked}석`, cols[2], y, 'bold 32px', '#1c1c1c', 'right');
    if (color) {
      t.fillStyle = '#dfe0e4';
      t.fillRect(left, y + 20, tableW, 1);
    }
    y += 62;
  };
  const counts = countGrades(look.grades, s.st, s.marks);
  for (const g of counts) row(g.grade.name, g.all, g.marked, g.grade.color);
  row('합계', counts.reduce((n, g) => n + g.all, 0), s.marks.length);
  t.fillStyle = '#000';
  t.fillRect(left, y - 16, 26, 26);
  t.fillStyle = look.mark;
  t.fillRect(left + 3, y - 13, 20, 20);
  text(`${name} 위치`, left + 38, y + 7, '26px', '#33353a', 'left', tableW - 40);
  if (sections.length > 0) {
    text(`구역별 ${name}`, left, secY, 'bold 30px', '#1c1c1c', 'left', tableW);
    sections.forEach(([n, v], i) => {
      text(n, left, secY + 48 + i * 42, '27px', '#33353a');
      text(`${v}석`, cols[2], secY + 48 + i * 42, 'bold 27px', '#1c1c1c', 'right');
    });
  }
  return c;
}

export async function toJpeg(c: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.93));
  if (!blob) throw new Error('이미지를 만들지 못했습니다');
  return new Uint8Array(await blob.arrayBuffer());
}

/** 캡처 이미지 파일 → 좌석 상태. 좌석표를 못 읽으면 null */
export async function readCaptureFile(file: Blob): Promise<CaptureResult | null> {
  const img = await createImageBitmap(file);
  try {
    const c = document.createElement('canvas');
    return readCapture({
      width: img.width,
      height: img.height,
      read: (w, h) => {
        c.width = w;
        c.height = h;
        const t = c.getContext('2d', { willReadFrequently: true })!;
        t.imageSmoothingQuality = 'high';
        t.drawImage(img, 0, 0, w, h);
        return t.getImageData(0, 0, w, h).data;
      },
    });
  } finally {
    img.close();
  }
}
