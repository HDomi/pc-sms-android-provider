import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ApkInfo } from './adb/Provisioner';
import { ANDROID_PACKAGE } from '../shared/protocol';

/** electron-builder 의 ${os} 이름과 같게: mac | win | linux */
export function osDir(platform = process.platform): 'mac' | 'win' | 'linux' {
  return platform === 'darwin' ? 'mac' : platform === 'win32' ? 'win' : 'linux';
}

export interface ResourceRoots {
  isPackaged: boolean;
  /** 패키징: process.resourcesPath, 개발: desktop/resources */
  resourcesDir: string;
}

/**
 * 사용할 adb 를 찾는다.
 * 1) SMS_BRIDGE_ADB 환경 변수  2) 앱에 동봉된 adb  3) 개발용 desktop/resources/platform-tools/<os>
 * 4) ANDROID_HOME / 기본 SDK 위치  5) PATH 의 adb
 */
export function findAdb(roots: ResourceRoots, platform = process.platform): string {
  const exe = platform === 'win32' ? 'adb.exe' : 'adb';
  const candidates: string[] = [];
  if (process.env.SMS_BRIDGE_ADB) candidates.push(process.env.SMS_BRIDGE_ADB);
  if (roots.isPackaged) candidates.push(path.join(roots.resourcesDir, 'platform-tools', exe));
  else candidates.push(path.join(roots.resourcesDir, 'platform-tools', osDir(platform), exe));
  for (const env of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]) {
    if (env) candidates.push(path.join(env, 'platform-tools', exe));
  }
  if (platform === 'darwin') candidates.push(path.join(os.homedir(), 'Library/Android/sdk/platform-tools', exe));
  if (platform === 'win32' && process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Android/Sdk/platform-tools', exe));
  if (platform === 'linux') candidates.push(path.join(os.homedir(), 'Android/Sdk/platform-tools', exe));
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return exe; // PATH 에서 찾기
}

/** 동봉된 APK 와 그 버전 정보(bridge.apk.json, npm run apk 가 만든다) */
export function findApk(roots: ResourceRoots): ApkInfo {
  const apkPath = path.join(roots.resourcesDir, 'bridge.apk');
  const metaPath = path.join(roots.resourcesDir, 'bridge.apk.json');
  const info: ApkInfo = { path: fs.existsSync(apkPath) ? apkPath : null, packageName: ANDROID_PACKAGE };
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    info.versionCode = Number(meta.versionCode) || undefined;
    info.versionName = meta.versionName;
    if (meta.packageName) info.packageName = meta.packageName;
  } catch {
    // 메타 없음: 버전 비교 없이 설치만 가능
  }
  return info;
}

/** 파일 내용을 텍스트로. UTF-8 이 아니면 한국어 엑셀 CSV 의 기본인 CP949(EUC-KR)로 읽는다. */
export function decodeText(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('euc-kr').decode(buf);
  }
}
