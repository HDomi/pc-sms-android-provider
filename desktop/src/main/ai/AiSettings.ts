import fs from 'node:fs';
import path from 'node:path';
import { GEMINI_MODEL } from './Gemini';

/** 키 암호화 (main.ts 에서 Electron safeStorage 를 넘긴다. 테스트 · 못 쓰는 환경은 없음) */
export interface KeyCipher {
  available(): boolean;
  encrypt(text: string): Buffer;
  decrypt(buf: Buffer): string;
}

interface Stored {
  /** safeStorage 로 암호화한 키 (base64) */
  keyEnc?: string;
  /** 암호화를 못 쓰는 PC 에서만 */
  keyPlain?: string;
}

/** 화면에 보여 줄 설정 (키 자체는 보내지 않는다) */
export interface AiSettingsView {
  hasKey: boolean;
  /** 키 끝 4자리 */
  keyHint?: string;
  /** 쓰는 모델 (고정) */
  model: string;
  /** 키를 이 PC 계정으로 암호화해 저장했는가 */
  encrypted: boolean;
}

/**
 * Gemini API 키 · 모델 설정. 앱 사용자 데이터 폴더의 ai-settings.json 에 둔다 (앱을 업데이트해도 남는다).
 * 키는 OS 의 키 저장소(맥 키체인 · 윈도우 DPAPI)로 암호화해 저장한다.
 */
export class AiSettings {
  private data: Stored = {};

  constructor(private file: string, private cipher?: KeyCipher) {
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8')) as Stored;
    } catch {
      this.data = {};
    }
  }

  apiKey(): string {
    if (this.data.keyEnc && this.cipher?.available()) {
      try {
        return this.cipher.decrypt(Buffer.from(this.data.keyEnc, 'base64'));
      } catch {
        return '';
      }
    }
    return this.data.keyPlain ?? '';
  }

  view(): AiSettingsView {
    const key = this.apiKey();
    return { hasKey: !!key, keyHint: key ? key.slice(-4) : undefined, model: GEMINI_MODEL, encrypted: !!this.data.keyEnc };
  }

  /** apiKey: undefined = 그대로, '' = 지움 */
  set(change: { apiKey?: string }): AiSettingsView {
    // 예전 버전이 남긴 모델 설정은 지운다 (모델은 GEMINI_MODEL 로 고정)
    delete (this.data as { model?: string }).model;
    if (change.apiKey !== undefined) {
      const k = change.apiKey.trim();
      if (k && !/^[\x21-\x7e]{20,200}$/.test(k)) throw new Error('API 키 형식이 아닙니다 (AI Studio 에서 복사한 키를 그대로 붙여 넣어 주세요)');
      delete this.data.keyEnc;
      delete this.data.keyPlain;
      if (k) {
        if (this.cipher?.available()) this.data.keyEnc = this.cipher.encrypt(k).toString('base64');
        else this.data.keyPlain = k;
      }
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
    return this.view();
  }
}
