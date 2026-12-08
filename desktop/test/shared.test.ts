import { describe, expect, it } from 'vitest';
import { formatNumber, mergeRecipients, normalizeNumber, parseRecipientList } from '../src/shared/phone';
import { compareVersions, pickAsset } from '../src/shared/version';
import { analyzeMessage, renderTemplate } from '../src/shared/message';
import { toCsv } from '../src/shared/csv';

describe('normalizeNumber', () => {
  it.each([
    ['010-1234-5678', '01012345678'],
    ['010 1234 5678', '01012345678'],
    ['(010)1234.5678', '01012345678'],
    ['+82 10-1234-5678', '01012345678'],
    ['+82 010 1234 5678', '01012345678'],
    ['821012345678', '01012345678'],
    ['1012345678', '01012345678'], // 엑셀이 앞자리 0 을 지운 경우
    ['011-123-4567', '0111234567'],
    ['02-123-4567', '021234567'],
    ['031-1234-5678', '03112345678'],
    ['1588-1234', '15881234'],
    ['+1 415 555 0100', '+14155550100'],
  ])('%s → %s', (raw, want) => expect(normalizeNumber(raw)).toBe(want));

  it.each(['홍길동', '010-12', '12345', '010-1234-5678-9999', 'abc010'])('%s → null', (raw) => expect(normalizeNumber(raw)).toBeNull());
});

describe('parseRecipientList', () => {
  it('번호만, 탭(엑셀), 쉼표, 머리글, 중복, 오류 줄을 처리한다', () => {
    const r = parseRecipientList(
      ['이름\t번호', '010-1111-2222', '홍길동\t010-2222-3333', '김철수, 01033334444', '010-1111-2222', '이상한 줄 123', '', '"박영희","010-4444-5555"'].join('\r\n'),
    );
    expect(r.recipients.map((x) => [x.name, x.number])).toEqual([
      ['', '01011112222'],
      ['홍길동', '01022223333'],
      ['김철수', '01033334444'],
      ['박영희', '01044445555'],
    ]);
    expect(r.duplicates).toBe(1);
    expect(r.invalid).toEqual([{ line: 6, raw: '123', reason: '번호 형식이 아님' }]);
  });

  it('한 줄에 번호만 여러 개면 각각 한 명', () => {
    const r = parseRecipientList('010-1111-2222, 010-3333-4444; 01055556666');
    expect(r.recipients.map((x) => x.number)).toEqual(['01011112222', '01033334444', '01055556666']);
  });

  it('번호가 이름보다 앞에 있어도 된다', () => {
    expect(parseRecipientList('01012345678\t홍길동').recipients[0]).toMatchObject({ name: '홍길동', number: '01012345678' });
  });
});

describe('parseRecipientList · 공백 구분', () => {
  const nums = (t: string) => parseRecipientList(t).recipients.map((x) => x.number);

  it('공백으로 구분한 번호 목록', () => {
    expect(nums('01011112222 01033334444  010-5555-6666')).toEqual(['01011112222', '01033334444', '01055556666']);
  });
  it('띄어 쓴 번호 하나는 쪼개지 않는다', () => {
    expect(nums('010 1234 5678')).toEqual(['01012345678']);
    expect(nums('02 123 4567')).toEqual(['021234567']);
    expect(nums('1588 1234')).toEqual(['15881234']);
    expect(nums('+82 10 1234 5678')).toEqual(['01012345678']);
  });
  it('띄어 쓴 번호 여러 개도 공백으로 이어져 있으면 각각', () => {
    expect(nums('010 1234 5678 010 2222 3333')).toEqual(['01012345678', '01022223333']);
  });
  it('이름과 번호가 한 칸에 공백으로', () => {
    const r = parseRecipientList('홍길동 010-1234-5678\n김 철수 01022223333, 박영희 010 3333 4444');
    expect(r.recipients.map((x) => [x.name, x.number])).toEqual([
      ['홍길동', '01012345678'],
      ['김 철수', '01022223333'],
      ['박영희', '01033334444'],
    ]);
  });
  it('엑셀 여러 열 (이름 · 번호 · 메모)', () => {
    const r = parseRecipientList('이름\t전화\t메모\n홍길동\t010-1234-5678\t단골\n김철수\t1022223333\t');
    expect(r.recipients.map((x) => [x.name, x.number])).toEqual([
      ['홍길동', '01012345678'],
      ['김철수', '01022223333'],
    ]);
  });
  it('끝에 남은 숫자 조각은 형식 오류', () => {
    const r = parseRecipientList('01012345678 1234');
    expect(r.recipients.map((x) => x.number)).toEqual(['01012345678']);
    expect(r.invalid.map((x) => x.raw)).toEqual(['1234']);
  });
});

describe('mergeRecipients', () => {
  it('기존 칩과 겹치는 번호는 건너뛴다', () => {
    const a = parseRecipientList('01011112222\n01033334444').recipients;
    const b = parseRecipientList('01033334444 01055556666').recipients;
    const m = mergeRecipients(a, b);
    expect(m.list.map((x) => x.number)).toEqual(['01011112222', '01033334444', '01055556666']);
    expect(m).toMatchObject({ added: 1, duplicates: 1 });
  });
});

describe('업데이트 버전 · 파일 고르기', () => {
  it('compareVersions', () => {
    expect(compareVersions('v0.2.0', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', 'v0.1.0')).toBe(0);
    expect(compareVersions('0.1.0', '0.1.1')).toBeLessThan(0);
  });
  it('pickAsset', () => {
    const assets = [
      'SMS-Bridge-0.2.0-arm64.dmg',
      'SMS-Bridge-0.2.0-x64.dmg',
      'SMS-Bridge-Setup-0.2.0.exe',
      'SMS-Bridge-Setup-0.2.0.exe.blockmap',
      'SMS-Bridge-0.2.0-portable.exe',
      'latest.yml',
    ].map((name) => ({ name, browser_download_url: 'u/' + name }));
    expect(pickAsset(assets, { platform: 'darwin', arch: 'arm64', portable: false })?.name).toBe('SMS-Bridge-0.2.0-arm64.dmg');
    expect(pickAsset(assets, { platform: 'darwin', arch: 'x64', portable: false })?.name).toBe('SMS-Bridge-0.2.0-x64.dmg');
    expect(pickAsset(assets, { platform: 'win32', arch: 'x64', portable: true })?.name).toBe('SMS-Bridge-0.2.0-portable.exe');
    expect(pickAsset(assets, { platform: 'win32', arch: 'x64', portable: false })?.name).toBe('SMS-Bridge-Setup-0.2.0.exe');
  });
});

describe('formatNumber', () => {
  it.each([
    ['01012345678', '010-1234-5678'],
    ['0111234567', '011-123-4567'],
    ['021234567', '02-123-4567'],
    ['0212345678', '02-1234-5678'],
    ['15881234', '1588-1234'],
  ])('%s → %s', (n, want) => expect(formatNumber(n)).toBe(want));
});

describe('message', () => {
  it('{이름} {번호} 치환', () => {
    expect(renderTemplate('{이름}님 ({번호}) 안녕, {이름}', { name: '홍길동', number: '010-1-2' })).toBe('홍길동님 (010-1-2) 안녕, 홍길동');
  });
  it('영문은 GSM7 160자 기준', () => {
    expect(analyzeMessage('a'.repeat(160))).toMatchObject({ encoding: 'GSM7', segments: 1, krBytes: 160 });
    expect(analyzeMessage('a'.repeat(161))).toMatchObject({ encoding: 'GSM7', segments: 2 });
  });
  it('한글은 UCS2 70자 기준 + 국내 바이트', () => {
    expect(analyzeMessage('가'.repeat(45))).toMatchObject({ encoding: 'UCS2', segments: 1, krBytes: 90 });
    expect(analyzeMessage('가'.repeat(70))).toMatchObject({ segments: 1, krBytes: 140 });
    expect(analyzeMessage('가'.repeat(71))).toMatchObject({ segments: 2 });
    expect(analyzeMessage('가'.repeat(135))).toMatchObject({ segments: 3 });
  });
  it('빈 문자', () => expect(analyzeMessage('')).toMatchObject({ chars: 0, segments: 0 }));
});

describe('csv', () => {
  it('BOM, 따옴표, 줄바꿈 이스케이프', () => {
    expect(toCsv([['a', 'b,c'], ['"x"', 'l1\nl2']])).toBe('﻿a,"b,c"\r\n"""x""","l1\nl2"\r\n');
  });
});
