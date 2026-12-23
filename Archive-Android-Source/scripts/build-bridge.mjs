import { build } from 'esbuild';

await build({
  entryPoints: ['src/native-drive-bridge.js'],
  outfile: 'www/native-drive-adapter.js',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: ['chrome70'],
  minify: true,
  sourcemap: false,
  legalComments: 'none'
});
console.log('Native Android SAF adapter bundled.');
