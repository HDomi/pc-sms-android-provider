import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// 배포 빌드에만 CSP 를 넣는다 (개발 서버는 React 새로고침용 인라인 스크립트가 필요).
const csp = (): Plugin => ({
  name: 'csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      '<meta charset="UTF-8" />',
      `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:" />`,
    ),
});

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react(), csp()],
  build: { outDir: '../../dist/renderer', emptyOutDir: true },
  server: { port: 5199, strictPort: true },
  test: { root: '.', include: ['test/**/*.test.ts'], testTimeout: 30_000 },
} as never);
