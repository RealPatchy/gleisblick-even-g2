// Cross-platform build (Windows, macOS, Linux).
//   node build.mjs          -> dist/ for the glasses
//   node build.mjs --test   -> build-test/ modules for `node --test`
//   STT_URL=https://... node build.mjs   (use your own speech worker)
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';

const sttUrl = process.env.STT_URL || 'https://benchmate-stt.sven-gobeli.workers.dev/stt';

if (process.argv.includes('--test')) {
  for (const m of ['time', 'transit', 'commute', 'ride', 'voice', 'i18n', 'audio']) {
    await build({ entryPoints: [`src/${m}.ts`], bundle: true, format: 'esm', platform: 'node', outfile: `build-test/${m}.js`, logLevel: 'warning' });
  }
} else {
  rmSync('dist', { recursive: true, force: true });
  mkdirSync('dist', { recursive: true });
  await build({
    entryPoints: ['src/main.ts'], bundle: true, format: 'esm', target: 'es2020', minify: true,
    outfile: 'dist/main.js', define: { __STT_URL__: JSON.stringify(sttUrl) }, logLevel: 'warning',
  });
  copyFileSync('index.html', 'dist/index.html');
  console.log(`Built dist/ (voice service: ${sttUrl})`);
}
