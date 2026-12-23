import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = [
  'scripts/build-bridge.mjs',
  'scripts/prepare-android.mjs',
  'scripts/build-android.mjs',
  'scripts/verify-source.mjs',
  'src/native-drive-bridge.js',
  'www/js/archive-app.js',
  'www/js/refractive-dock.js',
  'www/js/audio-feedback.js'
];
for (const relative of files) {
  const result = spawnSync(process.execPath, ['--check', path.join(root, relative)], { encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || `Syntax check failed: ${relative}\n`);
    process.exit(result.status || 1);
  }
}

const html = await fs.readFile(path.join(root, 'www/index.html'), 'utf8');
const scriptBlocks = [...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/gi)];
if (!scriptBlocks.length) throw new Error('The theme bootstrap script was not found in www/index.html.');
for (let index = 0; index < scriptBlocks.length; index++) {
  const temporary = path.join(root, `.vyra-inline-check-${index}.js`);
  await fs.writeFile(temporary, scriptBlocks[index][1], 'utf8');
  try {
    const result = spawnSync(process.execPath, ['--check', temporary], { encoding: 'utf8' });
    if (result.status !== 0) {
      process.stderr.write(result.stderr || result.stdout || `Inline script ${index + 1} has a syntax error.\n`);
      process.exit(result.status || 1);
    }
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

const cssPath = path.join(root, 'www/css/app.css');
await fs.access(cssPath);
if (!html.includes('./css/app.css') || !html.includes('./js/archive-app.js') || !html.includes('./js/refractive-dock.js') || !html.includes('./js/audio-feedback.js')) {
  throw new Error('The modular CSS/JavaScript assets are not all referenced by www/index.html.');
}

const config = JSON.parse(await fs.readFile(path.join(root, 'capacitor.config.json'), 'utf8'));
const appId = config.appId;
if (appId !== 'com.vyra.archive') throw new Error(`Unexpected capacitor appId: ${appId || 'missing'}`);
for (const file of ['ExternalDrivePlugin.java', 'MainActivity.java', 'NativeVideoPlayerActivity.java']) {
  const source = await fs.readFile(path.join(root, 'android-native', file), 'utf8');
  if (!source.startsWith(`package ${appId};`)) throw new Error(`${file} package does not match ${appId}.`);
}

console.log(`Source verification passed: ${files.length} source modules, ${scriptBlocks.length} inline bootstrap script(s), and modular CSS assets.`);
