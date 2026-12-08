// 맥 · 윈도우 포터블 업데이트 경로: 로컬 가짜 GitHub API 로 확인 → 다운로드 → 설치 파일 열기 → 종료
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Updater } from '../src/main/Updater';

const PAYLOAD = Buffer.alloc(300_000, 7);
let server: http.Server;
let base = '';
let latestTag = 'v0.2.0';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/repos/o/r/releases/latest') {
      res.setHeader('content-type', 'application/json');
      return res.end(
        JSON.stringify({
          tag_name: latestTag,
          html_url: 'https://example.invalid/release',
          assets: ['arm64.dmg', 'x64.dmg', 'portable.exe'].map((k) => ({
            name: k === 'portable.exe' ? `SMS-Bridge-0.2.0-portable.exe` : `SMS-Bridge-0.2.0-${k}`,
            browser_download_url: `${base}/dl/${k}`,
            size: PAYLOAD.length,
          })),
        }),
      );
    }
    if (req.url?.startsWith('/dl/')) {
      res.setHeader('content-length', String(PAYLOAD.length));
      return res.end(PAYLOAD);
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

function make(platform: string, arch: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smsb-upd-'));
  const calls: string[] = [];
  const u = new Updater({
    currentVersion: '0.1.0',
    isPackaged: true,
    platform,
    arch,
    owner: 'o',
    repo: 'r',
    downloadsDir: dir,
    apiBase: base,
    openPath: async (p) => (calls.push('open:' + path.basename(p)), ''),
    showItemInFolder: (p) => calls.push('show:' + path.basename(p)),
    quit: () => calls.push('quit'),
  });
  return { u, dir, calls };
}

describe('Updater (manual)', () => {
  it('맥 arm64: 새 버전을 받아 dmg 를 열고 종료', async () => {
    const { u, dir, calls } = make('darwin', 'arm64');
    expect(u.view.mode).toBe('manual');
    const progress: number[] = [];
    u.on('change', () => u.view.status === 'downloading' && progress.push(u.view.progress ?? 0));
    await u.check();
    expect(u.view).toMatchObject({ status: 'ready', latest: '0.2.0', progress: 100 });
    expect(fs.statSync(path.join(dir, 'SMS-Bridge-0.2.0-arm64.dmg')).size).toBe(PAYLOAD.length);
    expect(progress.length).toBeGreaterThan(1);
    await u.install();
    expect(calls).toEqual(['open:SMS-Bridge-0.2.0-arm64.dmg', 'quit']);
    fs.rmSync(dir, { recursive: true });
  });

  it('이미 받은 파일이 있으면 다시 받지 않는다', async () => {
    const { u, dir } = make('darwin', 'x64');
    fs.writeFileSync(path.join(dir, 'SMS-Bridge-0.2.0-x64.dmg'), PAYLOAD);
    const states: string[] = [];
    u.on('change', () => states.push(u.view.status));
    await u.check();
    expect(states).not.toContain('downloading');
    expect(u.view.status).toBe('ready');
    fs.rmSync(dir, { recursive: true });
  });

  it('최신이면 latest', async () => {
    latestTag = 'v0.1.0';
    const { u, dir } = make('darwin', 'arm64');
    await u.check();
    expect(u.view.status).toBe('latest');
    latestTag = 'v0.2.0';
    fs.rmSync(dir, { recursive: true });
  });

  it('저장소가 비공개(404)면 알기 쉬운 오류', async () => {
    const { u, dir } = make('darwin', 'arm64');
    (u as unknown as { o: { repo: string } }).o.repo = 'private';
    await u.check();
    expect(u.view).toMatchObject({ status: 'error' });
    expect(u.view.error).toContain('비공개');
    fs.rmSync(dir, { recursive: true });
  });

  it('개발 실행(패키징 안 됨)은 off', () => {
    const u = new Updater({
      currentVersion: '0.1.0', isPackaged: false, platform: 'darwin', arch: 'arm64', owner: 'o', repo: 'r', downloadsDir: os.tmpdir(),
      openPath: async () => '', showItemInFolder: () => undefined, quit: () => undefined,
    });
    expect(u.view.mode).toBe('off');
  });

  it('윈도우 설치형은 auto, 포터블은 manual', () => {
    const opts = { currentVersion: '0.1.0', isPackaged: true, platform: 'win32', arch: 'x64', owner: 'o', repo: 'r', downloadsDir: os.tmpdir(),
      openPath: async () => '', showItemInFolder: () => undefined, quit: () => undefined };
    expect(new Updater(opts).view.mode).toBe('auto');
    process.env.PORTABLE_EXECUTABLE_DIR = 'C:\\x';
    expect(new Updater(opts).view.mode).toBe('manual');
    delete process.env.PORTABLE_EXECUTABLE_DIR;
  });
});
