import { build } from 'esbuild';

const buildTime = new Date().toISOString();

await build({
  entryPoints: ['src/index.js'],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  legalComments: 'inline',
  outfile: '_worker.js',
  define: { __BUILD_TIME__: JSON.stringify(buildTime) },
  banner: { js: '// build: ' + buildTime },
});
