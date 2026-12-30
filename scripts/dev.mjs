import { context } from 'esbuild';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const buildTime = new Date().toISOString();

const ctx = await context({
  entryPoints: ['src/index.js'],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  legalComments: 'inline',
  outfile: '_worker.js',
  define: { __BUILD_TIME__: JSON.stringify(buildTime) },
  banner: { js: '// build: ' + buildTime },
});
await ctx.watch();

const wranglerBin = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const child = spawn(process.execPath, [wranglerBin, 'dev', ...process.argv.slice(2)], {
  stdio: 'inherit',
});

async function shutdown(code = 0) {
  child.kill();
  await ctx.dispose().catch(() => {});
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
child.on('exit', (code) => shutdown(code ?? 0));
