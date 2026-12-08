import { EventEmitter } from 'node:events';
import { WebSocketServer, WebSocket } from 'ws';
import { PROTOCOL_VERSION, type HelloMsg, type PcToPhone, type PhoneToPc } from '../../shared/protocol';

const HELLO_TIMEOUT_MS = 5_000;
const PING_EVERY_MS = 10_000;
const DEAD_AFTER_MS = 30_000;

interface Session {
  serial: string;
  ws: WebSocket;
  lastSeen: number;
}

/**
 * 폰 앱이 adb reverse 터널로 접속하는 WebSocket 서버. 127.0.0.1 에만 연다.
 * 첫 메시지 hello 의 토큰으로 어느 기기인지 알아내고, 그 뒤 메시지는 기기 시리얼과 함께 내보낸다.
 *
 * 이벤트: 'session'(serial, hello) · 'message'(serial, msg) · 'close'(serial) · 'listening' · 'error'(err)
 */
export class WsServer extends EventEmitter {
  private wss: WebSocketServer | null = null;
  private sessions = new Map<string, Session>();
  private pingTimer: NodeJS.Timeout | null = null;

  /** @param authenticate 토큰 → 기기 시리얼. 모르는 토큰이면 null */
  constructor(public readonly port: number, private authenticate: (token: string) => string | null) {
    super();
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({ host: '127.0.0.1', port: this.port, maxPayload: 16 * 1024 * 1024 });
      const onError = (e: Error) => {
        wss.close();
        reject(e);
      };
      wss.once('error', onError);
      wss.once('listening', () => {
        wss.off('error', onError);
        wss.on('error', (e) => this.emit('error', e));
        this.wss = wss;
        this.pingTimer = setInterval(() => this.heartbeat(), PING_EVERY_MS);
        this.emit('listening');
        resolve();
      });
      wss.on('connection', (ws) => this.onConnection(ws));
    });
  }

  async close(): Promise<void> {
    if (this.pingTimer) clearInterval(this.pingTimer);
    for (const s of this.sessions.values()) s.ws.close(1001, 'pc closing');
    this.sessions.clear();
    await new Promise<void>((r) => (this.wss ? this.wss.close(() => r()) : r()));
    this.wss = null;
  }

  isConnected(serial: string): boolean {
    return this.sessions.has(serial);
  }

  send(serial: string, msg: PcToPhone): boolean {
    const s = this.sessions.get(serial);
    if (!s || s.ws.readyState !== WebSocket.OPEN) return false;
    s.ws.send(JSON.stringify(msg));
    return true;
  }

  /** 폰 쪽 서비스도 멈추게 session.close 를 보내고 끊는다. */
  closeSession(serial: string): void {
    const s = this.sessions.get(serial);
    if (!s) return;
    this.send(serial, { type: 'session.close' });
    s.ws.close(1000, 'closed by pc');
  }

  private onConnection(ws: WebSocket): void {
    let serial: string | null = null;
    const helloTimer = setTimeout(() => ws.close(4000, 'hello timeout'), HELLO_TIMEOUT_MS);

    ws.on('message', (data) => {
      let msg: PhoneToPc;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') return;

      if (serial === null) {
        if (msg.type !== 'hello') return; // hello 전 메시지는 무시
        clearTimeout(helloTimer);
        const hello = msg as HelloMsg;
        if (hello.protocol !== PROTOCOL_VERSION) {
          ws.send(JSON.stringify({ type: 'error', code: 'bad_protocol', message: `PC protocol ${PROTOCOL_VERSION}` }));
          ws.close(4002, 'bad protocol');
          return;
        }
        const who = this.authenticate(String(hello.token ?? ''));
        if (!who) {
          ws.send(JSON.stringify({ type: 'error', code: 'bad_token', message: 'unknown token' }));
          ws.close(4001, 'bad token');
          return;
        }
        serial = who;
        // 같은 기기의 이전 연결이 남아 있으면 정리
        const old = this.sessions.get(serial);
        if (old) {
          this.sessions.delete(serial);
          old.ws.close(4003, 'replaced');
        }
        this.sessions.set(serial, { serial, ws, lastSeen: Date.now() });
        ws.send(JSON.stringify({ type: 'welcome', protocol: PROTOCOL_VERSION }));
        this.emit('session', serial, hello);
        return;
      }

      const s = this.sessions.get(serial);
      if (s && s.ws === ws) {
        s.lastSeen = Date.now();
        if (msg.type !== 'pong') this.emit('message', serial, msg);
      }
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (serial && this.sessions.get(serial)?.ws === ws) {
        this.sessions.delete(serial);
        this.emit('close', serial);
      }
    });
    ws.on('error', () => undefined);
  }

  private heartbeat(): void {
    const now = Date.now();
    for (const s of this.sessions.values()) {
      if (now - s.lastSeen > DEAD_AFTER_MS) {
        s.ws.terminate();
        continue;
      }
      if (s.ws.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ type: 'ping', t: now }));
    }
  }
}
