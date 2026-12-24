import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 22) {
  throw new Error(`Capacitor 8 requires Node.js 22 or newer. Current version: ${process.version}`);
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd || root,
      stdio: 'inherit',
      shell: isWindows,
      env: process.env
    });
    child.once('error', reject);
    child.once('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} failed with exit code ${code ?? 'unknown'}.`));
    });
  });
}

const capacitorCli = path.join(root, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
const androidDir = path.join(root, 'android');
const appGradle = path.join(androidDir, 'app', 'build.gradle');
const gradleWrapper = path.join(androidDir, isWindows ? 'gradlew.bat' : 'gradlew');

console.log('\n[1/8] Verifying source syntax and package identifiers…');
await run(process.execPath, ['scripts/verify-source.mjs']);

console.log('\n[2/8] Building the JavaScript-to-SAF bridge…');
await run(process.execPath, ['scripts/build-bridge.mjs']);

console.log('\n[3/8] Running source smoke tests…');
await run(process.execPath, ['--test', 'tests/source-smoke.test.mjs']);

console.log('\n[4/8] Creating the Android project when needed…');
try {
  await fs.access(appGradle);
} catch {
  try { await fs.access(androidDir); }
  catch { /* No generated Android directory yet; Capacitor will create it. */ }
  try {
    await fs.access(androidDir);
    throw new Error('An incomplete android/ directory already exists. Back it up, remove that generated directory, then run this command again.');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  await fs.access(capacitorCli).catch(() => { throw new Error('Capacitor CLI is missing. Run npm ci before building.'); });
  await run(process.execPath, [capacitorCli, 'add', 'android']);
}

console.log('\n[5/8] Installing the native SAF plugin, Compose player UI and video engines…');
await run(process.execPath, ['scripts/prepare-android.mjs']);

console.log('\n[6/8] Synchronizing Capacitor and web assets…');
await run(process.execPath, [capacitorCli, 'sync', 'android']);

console.log('\n[7/8] Re-applying the canonical native source overlay…');
await run(process.execPath, ['scripts/prepare-android.mjs']);

console.log('\n[8/8] Building the debug APK…');
await fs.access(gradleWrapper).catch(() => { throw new Error('Gradle wrapper is missing after Capacitor sync; delete the generated android/ folder and retry.'); });
await fs.chmod(gradleWrapper, 0o755).catch(() => {});
await run(gradleWrapper, ['assembleDebug', '--no-daemon', '--stacktrace'], { cwd: androidDir });
const apkSource = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const apkStat = await fs.stat(apkSource).catch(() => null);
if (!apkStat?.isFile() || apkStat.size < 1024) {
  throw new Error('Gradle completed but a valid debug APK was not found at android/app/build/outputs/apk/debug/app-debug.apk.');
}
const releaseDir = path.join(root, 'release');
await fs.mkdir(releaseDir, { recursive: true });
const apkTarget = path.join(releaseDir, 'VYRA-debug.apk');
await fs.copyFile(apkSource, apkTarget);
console.log(`\nSUCCESS: ${apkTarget} (${(apkStat.size / 1024 / 1024).toFixed(1)} MiB)`);
