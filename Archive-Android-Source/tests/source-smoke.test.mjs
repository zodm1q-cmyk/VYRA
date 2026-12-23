import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = relative => fs.readFile(path.join(root, relative), 'utf8');
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('Capacitor package id and native Java packages agree', async () => {
  const config = JSON.parse(await read('capacitor.config.json'));
  const appId = config.appId;
  assert.equal(appId, 'com.vyra.archive');
  const packagePattern = new RegExp(`^package ${escapeRegExp(appId)};`, 'm');
  for (const file of ['ExternalDrivePlugin.java', 'MainActivity.java', 'NativeVideoPlayerActivity.java']) {
    assert.match(await read(`android-native/${file}`), packagePattern);
  }
});

test('Android OTG connection does not require browser IndexedDB', async () => {
  const html = await read('www/js/archive-app.js');
  assert.match(html, /if\s*\(!window\.__nativeArchiveDrive\?\.available\)\s*requireIndexedDbForVideos\(\)/);
  assert.match(html, /window\.__nativeArchiveDrive\?\.available/);
});

test('database upgrades preserve legacy stores and local archive keys', async () => {
  const html = await read('www/js/archive-app.js');
  assert.match(html, /const DB_VERSION = 5/);
  assert.doesNotMatch(html, /database\.deleteObjectStore\(['"](?:characters|videos|randomVideos)['"]\)/);
  assert.match(html, /function purgeLegacyDeviceContent\(\)\s*\{[\s\S]{0,350}return false;/);
});

test('video import writes original File data and records external path', async () => {
  const html = await read('www/js/archive-app.js');
  assert.match(html, /writeExternalVideoFile\(file, id, scope, character/);
  assert.match(html, /storageLocation:\s*'external',\s*relativePath/);
  assert.match(html, /await saveVideo\(pendingRecord, scope\)/);
});

test('native video player has two playback engines', async () => {
  const player = await read('android-native/NativeVideoPlayerActivity.java');
  assert.match(player, /new ExoPlayer\.Builder/);
  assert.match(player, /startVlcFallback/);
  assert.match(player, /new LibVLC/);
});

test('SAF adapter closes read sessions and native plugin supports chunked writes', async () => {
  const bridge = await read('src/native-drive-bridge.js');
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  assert.match(bridge, /finally\s*\{\s*await callNative\('endRead'/);
  assert.match(plugin, /public void beginWrite\(PluginCall call\)/);
  assert.match(plugin, /public void writeChunk\(PluginCall call\)/);
  assert.match(plugin, /public void finishWrite\(PluginCall call\)/);
});


test('Native SAF writes verify every acknowledged chunk', async () => {
  const bridge = await read('src/native-drive-bridge.js');
  assert.match(bridge, /bytesWritten !== chunk\.byteLength/);
  assert.match(bridge, /SAF size metadata differed from the stream length/);
});

test('Native SAF finalization never deletes a committed file on metadata-query failure', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  assert.match(plugin, /committed = commitWrite\(session\)/);
  assert.match(plugin, /A provider can successfully commit\/rename a file/);
  assert.match(plugin, /call\.resolve\(result\);/);
});

test('Capacitor app label is clean and matches the Android package', async () => {
  const config = JSON.parse(await read('capacitor.config.json'));
  assert.equal(config.appName, 'VYRA');
  assert.doesNotMatch(config.appName, /[\u0600-\u06FF]/);
});


test('manifest cache refresh failures cannot roll back a committed archive index', async () => {
  const html = await read('www/js/archive-app.js');
  assert.match(html, /The manifest is already durable at this point/);
  assert.match(html, /Archive \${label} invalidation failed after a successful manifest commit/);
});

test('video import cleanup handles failures before record metadata is assembled', async () => {
  const html = await read('www/js/archive-app.js');
  assert.match(html, /const cleanupRecord = pendingRecord \|\| \{storageLocation:'external', relativePath\}/);
  assert.match(html, /let driveAvailable = false/);
  assert.match(html, /let refreshFailed = false/);
});

test('native SAF lifecycle closes streams and removes only unfinished temporary writes', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  assert.match(plugin, /protected void handleOnDestroy\(\)/);
  assert.match(plugin, /session\.stream\.close\(\)/);
  assert.match(plugin, /deleteDocument\(resolver, session\.tempUri\)/);
});

test('unknown SAF file length does not create an unsafe truncated HTTP range response', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  assert.match(plugin, /Only AssetFileDescriptor's actual declared length is safe/);
  assert.match(plugin, /descriptor\.getLength\(\) : -1L/);
  assert.doesNotMatch(plugin, /descriptor\.getLength\(\) != AssetFileDescriptor\.UNKNOWN_LENGTH\s*\? descriptor\.getLength\(\) : media\.size/);
});

test('GitHub Actions builds on every push and uses the nested source directory', async () => {
  // In the combined GitHub repository, the workflow is at the repository root
  // and this source package lives one directory below it. Keep compatibility
  // with a standalone source checkout where .github is alongside package.json.
  let workflow;
  try { workflow = await read('../.github/workflows/android-build.yml'); }
  catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    workflow = await read('.github/workflows/android-build.yml');
  }
  assert.match(workflow, /push:\s*\n/);
  assert.doesNotMatch(workflow, /branches:/);
  assert.match(workflow, /working-directory: Archive-Android-Source/);
  assert.match(workflow, /npm run build:android/);
  assert.match(workflow, /release\/VYRA-debug\.apk/);
});


test('Native SAF cleans staged files when a writable stream cannot be opened', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const beginWrite = plugin.slice(plugin.indexOf('public void beginWrite'), plugin.indexOf('public void writeChunk'));
  assert.match(beginWrite, /Uri temp = null/);
  assert.match(beginWrite, /openOutputStream\(temp, "w"\)/);
  assert.match(beginWrite, /if \(temp != null\)\s*\{[\s\S]*?deleteDocument\(getContext\(\)\.getContentResolver\(\), temp\)/);
});

test('SAF root grant is committed before the previous grant can be released', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const selectResult = plugin.slice(plugin.indexOf('private void selectDirectoryResult'), plugin.indexOf('@PluginMethod\n    public void getRoot'));
  assert.match(selectResult, /\.commit\(\)/);
  assert.ok(selectResult.indexOf('boolean saved = prefs()') < selectResult.indexOf('releasePersistableUriPermission'));
  assert.match(plugin, /if \(!prefs\(\)\.edit\(\)\.remove\(PREF_TREE_URI\)\.commit\(\)\)/);
});


test('Android video import copies content URIs natively without Base64 through WebView', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const bridge = await read('src/native-drive-bridge.js');
  const app = await read('www/js/archive-app.js');
  assert.match(plugin, /Intent\.ACTION_OPEN_DOCUMENT/);
  assert.match(plugin, /public void copyContentUriToDrive\(PluginCall call\)/);
  assert.match(plugin, /BufferedInputStream input = new BufferedInputStream\(rawInput, 1024 \* 1024\)/);
  assert.match(plugin, /BufferedOutputStream output = new BufferedOutputStream\(rawOutput, 1024 \* 1024\)/);
  assert.match(plugin, /notifyListeners\("nativeImportProgress"/);
  assert.match(bridge, /async pickVideoFiles\(\)/);
  assert.match(bridge, /async copyContentUriToDrive\(options\)/);
  assert.match(app, /addNativeVideoFiles\(selection\.files, videoAddTarget\)/);
  assert.match(app, /nativeDrive\.copyContentUriToDrive\(/);
  assert.match(app, /event\.stopImmediatePropagation\(\)/);
});

test('VYRA native player uses a file descriptor and retries LibVLC with software decoding', async () => {
  const player = await read('android-native/NativeVideoPlayerActivity.java');
  assert.match(player, /openAssetFileDescriptor\(mediaUri, "r"\)/);
  assert.match(player, /new Media\(libVLC, vlcAssetDescriptor\.getFileDescriptor\(\)\)/);
  assert.match(player, /--avcodec-hw=none/);
  assert.match(player, /setEnableDecoderFallback\(true\)/);
  assert.match(player, /onDoubleTap/);
  assert.match(player, /setPlaybackSpeed/);
});

test('VYRA web source is split into external CSS and focused JavaScript modules', async () => {
  const html = await read('www/index.html');
  assert.match(html, /\.\/css\/app\.css/);
  assert.match(html, /\.\/js\/archive-app\.js/);
  assert.match(html, /\.\/js\/refractive-dock\.js/);
  assert.match(html, /\.\/js\/audio-feedback\.js/);
  await read('www/css/app.css');
  await read('www/js/archive-app.js');
  await read('www/js/refractive-dock.js');
  await read('www/js/audio-feedback.js');
});


test('Android adapter exposes native import APIs and the source keeps Base64 fallback chunks bounded', async () => {
  const bridgeSource = await read('src/native-drive-bridge.js');
  const adapter = await read('www/native-drive-adapter.js');

  // Check chunk sizing in readable source. esbuild is allowed to fold constants
  // and rename locals while minifying, so generated variable names are not API.
  assert.match(bridgeSource, /const partSize\s*=\s*1024\s*\*\s*1024/);
  assert.doesNotMatch(bridgeSource, /768\s*\*\s*1024/);

  // The generated bundle is checked for its public integration surface only.
  assert.match(adapter, /pickVideoFiles/);
  assert.match(adapter, /copyContentUriToDrive/);
  assert.match(adapter, /addImportProgressListener/);
});


test('clean Android build regenerates the bridge before running tests and Gradle', async () => {
  const build = await read('scripts/build-android.mjs');
  const workflow = await read('../.github/workflows/android-build.yml').catch(async error => {
    if (error?.code !== 'ENOENT') throw error;
    return read('.github/workflows/android-build.yml');
  });
  const bridgeBuild = build.indexOf("scripts/build-bridge.mjs");
  const smokeTests = build.indexOf("tests/source-smoke.test.mjs");
  const capacitorAdd = build.indexOf("'add', 'android'");
  const gradleBuild = build.indexOf("'assembleDebug'");

  assert.ok(bridgeBuild >= 0 && smokeTests > bridgeBuild, 'Bridge must be rebuilt before smoke tests.');
  assert.ok(capacitorAdd > smokeTests && gradleBuild > capacitorAdd, 'Tests must pass before Android generation and Gradle.');
  assert.match(workflow, /npm run build:android/);
  assert.doesNotMatch(workflow, /npm run test:source/, 'Workflow must not test a stale checked-in bundle before rebuilding it.');
});

test('LibVLC player label reflects the active hardware/software and source attempt', async () => {
  const player = await read('android-native/NativeVideoPlayerActivity.java');
  assert.match(player, /vlcAttempt >= 3 \? "نرم‌افزاری" : "سخت‌افزاری"/);
  assert.match(player, /vlcAttempt == 2 \|\| vlcAttempt == 4/);
});


test('Native Java color literals stay within valid integer/long widths', async () => {
  for (const file of ['ExternalDrivePlugin.java', 'MainActivity.java', 'NativeVideoPlayerActivity.java']) {
    const source = await read(`android-native/${file}`);
    for (const match of source.matchAll(/\b0[xX]([0-9A-Fa-f]+)(L?)/g)) {
      assert.ok(match[1].length <= 8 || match[2] === 'L', `${file} has an oversized hex literal: ${match[0]}`);
      assert.ok(match[1].length <= 16, `${file} has a hex literal wider than a Java long: ${match[0]}`);
    }
  }
});

test('Native player exposes real Media3 and LibVLC audio/subtitle track selectors', async () => {
  const player = await read('android-native/NativeVideoPlayerActivity.java');
  assert.match(player, /getCurrentTracks\(\)\.getGroups\(\)/);
  assert.match(player, /new TrackSelectionOverride/);
  assert.match(player, /getAudioTracks\(\)/);
  assert.match(player, /getSpuTracks\(\)/);
  assert.match(player, /setSpuTrack\(id\)/);
});


test('Native video player declares the toast helper used by audio/subtitle selectors', async () => {
  const player = await read('android-native/NativeVideoPlayerActivity.java');
  assert.match(player, /import android\.widget\.Toast;/);
  assert.match(player, /private void showToast\(String message\)/);
  assert.match(player, /Toast\.makeText\(getApplicationContext\(\), message, Toast\.LENGTH_SHORT\)\.show\(\)/);
  assert.match(player, /Looper\.myLooper\(\) == Looper\.getMainLooper\(\)/);
  assert.match(player, /mainHandler\.post\(display\)/);
  assert.equal([...player.matchAll(/\bshowToast\s*\(/g)].length, 3,
    'Expected one showToast declaration and the two track-selector calls.');
});
