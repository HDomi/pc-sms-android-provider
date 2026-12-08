import type { BridgeApi } from '../main/preload';

declare global {
  interface Window {
    bridge: BridgeApi;
  }
}

export const bridge = (): BridgeApi => window.bridge;
