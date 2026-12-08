// 개발 실행: main/preload 감시 빌드 + Vite 개발 서버 + Electron
import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import { context } from 'esbuild';
import electron from 'electron';

const common = { bundle: true, platform: 'node', target: 'node22', format: 'cjs', sourcemap: true, external: ['electron', 'electron-updater', 'bufferutil', 'utf-8-validate'] };
for (const [entry, out] of [['src/main/main.ts', 'dist/main/main.js'], ['src/main/preload.ts', 'dist/preload/preload.js']]) {
  const ctx = await context({ ...common, entryPoints: [entry], outfile: out });
  await ctx.rebuild();
  await ctx.watch();
}
const server = await createServer({ configFile: 'vite.config.mts' });
await server.listen();
const url = server.resolvedUrls.local[0];
console.log('renderer:', url);
const child = spawn(electron, ['.'], { stdio: 'inherit', env: (() => { const e = { ...process.env, VITE_DEV_SERVER_URL: url }; delete e.ELECTRON_RUN_AS_NODE; return e; })() });
child.on('close', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
