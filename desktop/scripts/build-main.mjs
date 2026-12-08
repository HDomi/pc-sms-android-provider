// main · preload 를 CommonJS 한 파일씩으로 묶는다. (--watch 로 개발용 감시)
import { build, context } from 'esbuild';

const watch = process.argv.includes('--watch');
const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'electron-updater', 'bufferutil', 'utf-8-validate'],
  logLevel: 'info',
};
const targets = [
  { ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main/main.js' },
  { ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload/preload.js' },
];

if (watch) {
  for (const t of targets) await (await context(t)).watch();
} else {
  await Promise.all(targets.map((t) => build(t)));
}
