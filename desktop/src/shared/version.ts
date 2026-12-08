// 업데이트 확인에 쓰는 순수 함수 (테스트: test/version.test.ts)

/** 'v1.2.3' · '1.2.3' 비교. a > b 면 양수 */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

/**
 * 이 PC 에 맞는 설치 파일을 고른다 (릴리즈 파일 이름 규칙은 package.json build.*.artifactName).
 * 맥: SMS-Bridge-<버전>-<arm64|x64>.dmg / 윈도우 포터블: SMS-Bridge-<버전>-portable.exe / 윈도우 설치형: SMS-Bridge-Setup-<버전>.exe
 */
export function pickAsset(
  assets: ReleaseAsset[],
  target: { platform: string; arch: string; portable: boolean },
): ReleaseAsset | undefined {
  if (target.platform === 'darwin') {
    const arch = target.arch === 'arm64' ? 'arm64' : 'x64';
    return assets.find((a) => a.name.endsWith(`-${arch}.dmg`));
  }
  if (target.platform === 'win32') {
    return target.portable
      ? assets.find((a) => a.name.endsWith('-portable.exe'))
      : assets.find((a) => /Setup-[\d.]+\.exe$/.test(a.name));
  }
  return undefined;
}
