import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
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
  assert.equal([...player.matchAll(/private void showToast\s*\(/g)].length, 1,
    'The player must have exactly one lifecycle-safe showToast helper.');
  assert.ok([...player.matchAll(/\bshowToast\s*\(/g)].length >= 3,
    'The helper should be used by at least the track selectors.');
});


test('Native player UI is based on NextPlayer-derived Compose controls and preserves the existing engines', async () => {
  const player = await read('android-native/NativeVideoPlayerActivity.java');
  const compose = await read('android-native/VyraPlayerCompose.kt');
  const button = await read('android-native/VyraPlayerButton.kt');
  const notice = await read('third_party/nextplayer/NOTICE.md');
  assert.match(player, /new VyraPlayerOverlayView\(this, new PlayerActionBridge\(\)\)/);
  assert.match(player, /private ExoPlayer media3Player/);
  assert.match(player, /private LibVLC libVLC/);
  assert.match(compose, /TopControls\(/);
  assert.match(compose, /MiddleControls\(/);
  assert.match(compose, /BottomControls\(/);
  assert.match(compose, /PlayerGestureSurface\(/);
  assert.match(compose, /onSetVolumePercent/);
  assert.match(compose, /onSetBrightnessPercent/);
  assert.match(compose, /onPictureInPicture/);
  assert.match(button, /PressInteraction\.Press/);
  assert.match(notice, /GPL-3\.0/);
});

test('Compose player uses compatible pointer, bottom-sheet, and Android view APIs', async () => {
  const compose = await read('android-native/VyraPlayerCompose.kt');
  assert.match(compose, /import androidx\.compose\.foundation\.gestures\.awaitFirstDown/);
  assert.match(compose, /import androidx\.compose\.foundation\.gestures\.detectTapGestures/);
  assert.doesNotMatch(compose, /import androidx\.compose\.ui\.input\.pointer\.awaitFirstDown/);
  assert.doesNotMatch(compose, /import androidx\.compose\.ui\.input\.pointer\.awaitPointerEvent/);
  assert.match(compose, /class VyraPlayerOverlayView\([\s\S]*?\) : FrameLayout\(context\)/);
  assert.match(compose, /private val composeView = ComposeView\(context\)/);
  assert.match(compose, /contentWindowInsets = \{ WindowInsets\.navigationBars \}/);
  assert.match(compose, /horizontalMagnitude: Float = kotlin\.math\.abs\(dx\)/);
  assert.match(compose, /detectTapGestures\(/);
});

test('Native playlist resolves metadata through SAF without moving video bytes over the JS bridge', async () => {
  const native = await read('android-native/ExternalDrivePlugin.java');
  const bridge = await read('src/native-drive-bridge.js');
  const app = await read('www/js/archive-app.js');
  assert.match(native, /resolvePlaylistUris\(uri, requestedPlaylist, requestedIndex\)/);
  assert.match(native, /resolveRelativePath\(workspace, relativePath, childrenCache\)/);
  assert.match(native, /DocumentsContract/);
  assert.match(bridge, /relativePath:item\.relativePath/);
  assert.match(bridge, /uri:item\.uri/);
  assert.match(app, /MAX_NATIVE_QUEUE = 80/);
  assert.match(app, /nativeQueueIndex/);
});

test('Android release version is synchronized from package.json during clean preparation', async () => {
  const prepare = await read('scripts/prepare-android.mjs');
  const packageJson = JSON.parse(await read('package.json'));
  assert.match(prepare, /const appVersion = String\(packageJson\.version/);
  assert.match(prepare, /const appVersionCode = Number\(versionMatch\[1\]\) \* 1000000/);
  assert.match(prepare, /setLine\(body, 'versionCode', appVersionCode\)/);
  assert.match(prepare, /setLine\(body, 'versionName'/);
  assert.match(prepare, /defaultConfig/);
  assert.equal(packageJson.version, '1.2.4');
});

test('Clean Android preparation enables Compose and the native player permissions', async () => {
  const prepare = await read('scripts/prepare-android.mjs');
  assert.match(prepare, /org\.jetbrains\.kotlin:kotlin-gradle-plugin/);
  assert.match(prepare, /org\.jetbrains\.kotlin\.plugin\.compose/);
  assert.match(prepare, /androidx\.compose\.material3:material3/);
  assert.match(prepare, /androidx\.activity:activity-compose/);
  assert.match(prepare, /MODIFY_AUDIO_SETTINGS/);
  assert.match(prepare, /supportsPictureInPicture="true"/);
  assert.match(prepare, /compose-bom:2026\.04\.01/);
  assert.match(prepare, /compileSdk 37, so it is intentionally not pulled in/);
});


test('Player gesture sampling avoids recomposition and preserves long-press speed restoration', async () => {
  const compose = await read('android-native/VyraPlayerCompose.kt');
  assert.match(compose, /private class PlayerTransformState/);
  assert.match(compose, /rememberUpdatedState\(onLongPressRelease\)/);
  assert.match(compose, /pointerInput\(locked, state\.isPlaying, transformResetKey\)/);
  assert.doesNotMatch(compose, /pointerInput\(locked, state\.isPlaying, state\.speed\)/);
  assert.match(compose, /var seekTarget = seekStart/);
  assert.match(compose, /hypot\(\(p2\.x - p1\.x\)\.toDouble\(\), \(p2\.y - p1\.y\)\.toDouble\(\)\)\.toFloat\(\)/);
  assert.match(compose, /val touchSlop = LocalViewConfiguration\.current\.touchSlop/);
});

test('Player gesture levels start from the device volume and brightness instead of arbitrary defaults', async () => {
  const player = await read('android-native/NativeVideoPlayerActivity.java');
  assert.match(player, /initializeSystemControlLevels\(\)/);
  assert.match(player, /getStreamVolume\(AudioManager\.STREAM_MUSIC\)/);
  assert.match(player, /Settings\.System\.SCREEN_BRIGHTNESS/);
  assert.match(player, /resetVideoTransform\(\)/);
});


test('Player controls keep their press collector stable across playback refreshes', async () => {
  const button = await read('android-native/VyraPlayerButton.kt');
  const compose = await read('android-native/VyraPlayerCompose.kt');
  assert.match(button, /LaunchedEffect\(interactionSource\)/);
  assert.match(button, /rememberUpdatedState\(onClick\)/);
  assert.match(button, /rememberUpdatedState\(onLongClick\)/);
  assert.doesNotMatch(button, /LaunchedEffect\(interactionSource, onClick, onLongClick\)/);
  assert.match(compose, /onClick = onScale, onLongClick = onResetZoom/);
  assert.match(compose, /finally \{\s*currentLongPressRelease\(\)/);
});


test('Player top controls adapt to narrow Android screens without crowding the title', async () => {
  const compose = await read('android-native/VyraPlayerCompose.kt');
  const topControls = compose.slice(compose.indexOf('private fun TopControls'), compose.indexOf('private fun MiddleControls'));
  assert.match(topControls, /BoxWithConstraints\(/);
  assert.match(topControls, /val compact = maxWidth < 560\.dp/);
  assert.match(topControls, /if \(!compact\) \{/);
  assert.match(topControls, /TextOverflow\.Ellipsis/);
  assert.match(compose, /OptionTile\("موتور پخش", Icons\.Default\.Speed, onDecoder/);
});


test('Full-screen gestures do not steal touches from visible top and bottom controls', async () => {
  const compose = await read('android-native/VyraPlayerCompose.kt');
  assert.match(compose, /topControlsExclusionPx = with\(density\) \{ 92\.dp\.toPx\(\) \}/);
  assert.match(compose, /bottomControlsExclusionPx = with\(density\) \{ 148\.dp\.toPx\(\) \}/);
  assert.match(compose, /currentState\.controlsVisible && !locked[\s\S]{0,180}topControlsExclusionPx[\s\S]{0,120}bottomControlsExclusionPx/);
  assert.match(compose, /return@awaitEachGesture/);
});


test('LibVLC playback speed uses the void Java API without boolean setRate expressions', async () => {
  const player = await read('android-native/NativeVideoPlayerActivity.java');
  assert.match(player, /private boolean trySetVlcPlaybackRate\(float speed\)/);
  assert.match(player, /player\.setRate\(speed\);\s*return true;/);
  assert.match(player, /!trySetVlcPlaybackRate\(playbackSpeed\)/);
  assert.match(player, /!trySetVlcPlaybackRate\(safeSpeed\)/);
  assert.doesNotMatch(player, /!\s*vlcPlayer\.setRate\s*\(/);
  assert.doesNotMatch(player, /if\s*\([^\n]*vlcPlayer\.setRate\s*\(/);
});


test('video-card three-dot action saves to a user-selected phone folder instead of sharing', async () => {
  const app = await read('www/js/archive-app.js');
  const html = await read('www/index.html');
  const bridge = await read('src/native-drive-bridge.js');
  assert.match(app, /data-save-video="\$\{id\}"/);
  assert.match(app, /ذخیره در گوشی/);
  assert.match(app, /ذخیره‌شده روی گوشی/);
  assert.match(app, /disabled aria-disabled=\"true\" role=\"menuitem\"/);
  assert.doesNotMatch(app, /data-share-video/);
  assert.match(app, /saveVideoFromCard\(save\.dataset\.saveVideo, save\.dataset\.videoScope\)/);
  assert.match(html, /id="videoSaveModal"/);
  assert.match(bridge, /saveVideoToDevice\(options\)/);
  assert.match(bridge, /addSaveProgressListener\(listener\)/);
});

test('native phone export uses SAF folder selection and direct bounded-memory stream copy', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const method = plugin.slice(plugin.indexOf('public void saveVideoToDevice(PluginCall call)'), plugin.indexOf('private Uri resolveArchiveWorkspace'));
  const transfer = plugin.slice(plugin.indexOf('private CopyResult copySafDocumentToDirectory'), plugin.indexOf('private void writeBytesDocument'));
  assert.match(method, /Intent\.ACTION_OPEN_DOCUMENT_TREE/);
  assert.match(method, /saveVideoToDeviceResult/);
  assert.match(method, /getBridge\(\)\.execute\(\(\) -> performSaveVideoToDevice/);
  assert.match(method, /resolveRelativePath\(sourceWorkspace, relativePath, sourceChildrenCache\)/);
  assert.match(method, /copySafDocumentToDirectory\(/);
  assert.match(transfer, /new byte\[1024 \* 1024\]/);
  assert.match(plugin, /notifyListeners\("nativeSaveProgress"/);
  assert.match(method, /"VYRA Exports"/);
  assert.match(method, /"Character_Info\.txt"/);
  assert.match(method, /profilePhotoSaved/);
  assert.doesNotMatch(method + transfer, /Base64|byte\[\]\s+videoBytes/);
});

test('native phone export protects previous destination files and avoids duplicate video names', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  assert.match(plugin, /uniqueDocumentName\(videoFolder, videoName\)/);
  assert.match(plugin, /\.vyra-export-part-/);
  assert.match(plugin, /commitWrite\(destinationParent, temp, safeFinalName, mime\)/);
  assert.match(plugin, /catch \(Exception error\)[\s\S]*?deleteDocument\(resolver, temp\)/);
  assert.match(plugin, /releasePersistableUriPermission\(/);
});


test('Native SAF phone export does not run long copies on the Android UI thread', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const callback = plugin.slice(plugin.indexOf('private void saveVideoToDeviceResult'), plugin.indexOf('private void performSaveVideoToDevice'));
  assert.match(callback, /getBridge\(\)\.execute\(/);
  assert.doesNotMatch(callback, /openInputStream|openOutputStream|copySafDocumentToDirectory/);
  const worker = plugin.slice(plugin.indexOf('private void performSaveVideoToDevice'), plugin.indexOf('private boolean sameStorageVolume'));
  assert.match(worker, /copySafDocumentToDirectory/);
  assert.match(worker, /keepDestinationGrant = true/);
  assert.match(worker, /takePersistableUriPermission/);
  assert.match(worker, /releasePersistableUriPermission/);
});


test('a phone copy shadows exactly one HDD video and is revalidated so deleting it restores the HDD record', async () => {
  const app = await read('www/js/archive-app.js');
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const bridge = await read('src/native-drive-bridge.js');
  assert.match(app, /function localVideoSourceKey\(video, scope = 'character'\)/);
  assert.match(app, /storageLocation:'local'/);
  assert.match(app, /hddStorageLocation:'external'/);
  assert.match(app, /localUri:copy\.documentUri/);
  assert.match(app, /return applyLocalVideoCopies\(records, 'character'\)/);
  assert.match(app, /const getRandomVideos = async \(\) => \{[\s\S]*?applyLocalVideoCopies\(records, 'random'\)/);
  const playerStart = app.indexOf('async function openPlayer(id, scope = \'character\')');
  const playerEnd = app.indexOf('function closePlayer(restoreScroll = true)', playerStart);
  const playerMethod = app.slice(playerStart, playerEnd);
  const androidPath = playerMethod.slice(playerMethod.indexOf('if (androidNativePlaybackRequired)'), playerMethod.indexOf('// Browser preview mode remains available outside Android'));
  assert.match(androidPath, /currentUri = String\(video\.localUri\)/);
  assert.match(androidPath, /nativeDrive\.openNativeVideoPlayer\(/);
  assert.match(androidPath, /item\.storageLocation === 'local'.*item\.localUri/s);
  assert.doesNotMatch(androidPath, /createVideoStream|resolveVideoBlob|playerModal/);
  assert.match(androidPath, /Deliberately fail closed on Android/);
  assert.match(bridge, /uri:item\.uri/);
  assert.match(plugin, /if \(workspace == null\)/);
  assert.match(app, /refreshLocalVideoCopyIndex\(true\)/);
  assert.match(app, /if \(!localVideoCopyIndex\.has\(video\.localSourceKey\)\)/);
  assert.match(app, /deleteLocalVideoCopy\(existing\.localSourceKey\)/);
  assert.match(plugin, /PREF_LOCAL_VIDEO_COPIES/);
  assert.match(plugin, /listLocalVideoCopies\(PluginCall call\)/);
  assert.match(plugin, /documentInfo\(videoUri\)/);
  assert.match(plugin, /deleteLocalVideoCopy\(PluginCall call\)/);
  assert.match(plugin, /releaseUnusedLocalCopyGrants\(reconciled\)/);
  assert.match(bridge, /listLocalVideoCopies\(force = false\)/);
  const registryList = plugin.slice(plugin.indexOf('public void listLocalVideoCopies'), plugin.indexOf('public void deleteLocalVideoCopy'));
  assert.match(registryList, /validationError instanceof NotFoundException/);
  assert.match(registryList, /validationError instanceof java\.io\.FileNotFoundException/);
  assert.match(registryList, /item\.put\(\"availability\", \"unknown\"\)/);
  assert.doesNotMatch(registryList, /LOCAL_COPY_RECONCILE_FAILED/);
  assert.match(bridge, /deleteLocalVideoCopy\(sourceKey\)/);
});


test('local SAF reconciliation preserves rows on transient provider failures', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const method = plugin.slice(plugin.indexOf('public void listLocalVideoCopies'), plugin.indexOf('@PluginMethod\n    public void deleteLocalVideoCopy'));
  assert.match(method, /uncertainDocuments/);
  assert.match(method, /validationError instanceof NotFoundException/);
  assert.match(method, /validationError instanceof java\.io\.FileNotFoundException/);
  assert.match(method, /item\.put\("availability", "unknown"\)/);
  assert.doesNotMatch(method, /LOCAL_COPY_RECONCILE_FAILED/);
  assert.match(method, /call\.resolve\(response\)/);
});

test('local character and video snapshots remain renderable without a mounted HDD', async () => {
  const app = await read('www/js/archive-app.js');
  assert.match(app, /function localVideoRecordFromCopy\(copy\)/);
  assert.match(app, /function mergeLocalCharacterSnapshot\(character, copies\)/);
  assert.match(app, /const getAllCharacters = async \(\) => \{[\s\S]*?localVideoCopyIndex/);
  assert.match(app, /const getCharacterVideos = async characterId => \{[\s\S]*?localCopiesForCharacter\(characterId\)/);
  assert.match(app, /const getCharacter = async id =>/);
  assert.match(app, /function loadDriveManifestForRead\(context = 'archive read'\)/);
  assert.match(app, /HDD manifest read was deferred[\s\S]*?local archive data remains available/);
  assert.match(app, /loadDriveManifestForRead\('character videos'\)/);
  assert.match(app, /localProfilePhotoUri/);
});

test('local profile images use a native SAF stream rather than requiring the HDD', async () => {
  const app = await read('www/js/archive-app.js');
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  assert.match(app, /createVideoStream\(\s*character\.localProfilePhotoUri/);
  assert.match(plugin, /suppliedMime != null && suppliedMime\.matches/);
});

test('save-to-phone snapshot stores enough character metadata for offline reconstruction', async () => {
  const app = await read('www/js/archive-app.js');
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  assert.match(app, /const snapshot = \{\.\.\.character\}/);
  assert.match(plugin, /mapping\.put\("characterMetadata", characterMetadata\)/);
  assert.match(plugin, /mapping\.put\("profilePhotoUri", profilePhotoUri\.toString\(\)\)/);
  assert.match(plugin, /mapping\.put\("profilePhotoMimeType", imageMime\)/);
});


test('local SAF inventory is force-refreshable and throttles stable provider lookups', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const bridge = await read('src/native-drive-bridge.js');
  const app = await read('www/js/archive-app.js');
  assert.match(plugin, /call\.getBoolean\("force", false\)/);
  assert.match(plugin, /now - lastValidatedAt < 15000L/);
  assert.match(bridge, /listLocalVideoCopies\(force = false\)/);
  assert.match(app, /nativeDrive\.listLocalVideoCopies\(requestForce\)/);
});

test('Android local and HDD videos always launch the same native player with mixed SAF URI playlists', async () => {
  const app = await read('www/js/archive-app.js');
  const bridge = await read('src/native-drive-bridge.js');
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const start = app.indexOf('async function openPlayer(id, scope = \'character\')');
  const end = app.indexOf('function closePlayer(restoreScroll = true)', start);
  const method = app.slice(start, end);
  const android = method.slice(method.indexOf('if (androidNativePlaybackRequired)'), method.indexOf('// Browser preview mode remains available outside Android'));
  assert.match(android, /video\.localUri/);
  assert.match(android, /openNativeVideoPlayer\(/);
  assert.match(android, /relativePath:String\(item\.relativePath \|\| ''\)/);
  assert.match(android, /uri:String\(item\.localUri\)/);
  assert.doesNotMatch(android, /player\.src|playerModal|createVideoStream|resolveVideoBlob/);
  assert.ok(bridge.includes("startsWith('content://')"));
  assert.match(plugin, /A phone-only playlist consists entirely of persisted SAF content URIs/);
  assert.match(plugin, /treeUri = savedTreeUri\(\)/);
});

test('Android never initializes the retired HTML player controls', async () => {
  const app = await read('www/js/archive-app.js');
  assert.match(app, /androidNativePlaybackRequired = nativeAndroidArchive \|\|\s*window\.Capacitor\?\.getPlatform\?\.\(\) === 'android'/);
  assert.match(app, /if \(!androidNativePlaybackRequired\) setupPlayer\(\);/);
  const start = app.indexOf('async function openPlayer(id, scope = \'character\')');
  const end = app.indexOf('function closePlayer(restoreScroll = true)', start);
  const method = app.slice(start, end);
  const android = method.slice(method.indexOf('if (androidNativePlaybackRequired)'), method.indexOf('// Browser preview mode remains available outside Android'));
  assert.match(android, /openNativeVideoPlayer\(/);
  assert.doesNotMatch(android, /playerModal|playerVideo|player\.src/);
});

test('native player preflights selected SAF URIs and skips stale neighboring queue entries', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const start = plugin.indexOf('private ResolvedPlaylist resolvePlaylistUris');
  const end = plugin.indexOf('private Uri resolveRelativePath', start);
  const method = plugin.slice(start, end);
  assert.match(method, /JSObject mediaInfo = documentInfo\(itemUri\)/);
  assert.match(method, /if \(i == safeRequestedIndex\) throw unavailableEntry/);
  assert.match(method, /Skip stale neighboring items/);
});

test('local export reconciliation removes stale copies when their selected parent path or listing no longer contains them', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const method = plugin.slice(plugin.indexOf('public void listLocalVideoCopies'), plugin.indexOf('@PluginMethod\n    public void deleteLocalVideoCopy'));
  assert.match(plugin, /private Map<String, JSONObject> childDocumentEntries\(/);
  assert.match(plugin, /private JSONObject requireListedChild\(/);
  assert.match(method, /requireListedChild\(Uri\.parse\(exportRootValue\), Uri\.parse\(characterFolderValue\)/);
  assert.match(method, /requireListedChild\(Uri\.parse\(characterFolderValue\), Uri\.parse\(videoFolderValue\)/);
  assert.match(method, /requireListedChild\(Uri\.parse\(videoFolderValue\), videoUri/);
  assert.match(method, /if \(listedVideo != null\) \{[\s\S]*?info = new JSObject\(\)/);
  assert.match(method, /requireListedChild\(Uri\.parse\(characterFolderValue\), photoUri/);
  assert.match(method, /validationError instanceof NotFoundException/);
  assert.match(plugin, /mapping\.put\("exportRootUri", exportRoot\.toString\(\)\)/);
});

test('local profile image falls back to the HDD portrait if the phone export image disappears', async () => {
  const app = await read('www/js/archive-app.js');
  const mergeStart = app.indexOf('function mergeLocalCharacterSnapshot');
  const mergeEnd = app.indexOf('async function applyLocalVideoCopies', mergeStart);
  const merge = app.slice(mergeStart, mergeEnd);
  const hydrateStart = app.indexOf('async function hydrateCharacterImage');
  const hydrateEnd = app.indexOf('async function removeExternalCharacterImage', hydrateStart);
  const hydrate = app.slice(hydrateStart, hydrateEnd);
  assert.match(merge, /hddImageStorageLocation/);
  assert.match(merge, /hddImageRelativePath/);
  assert.match(hydrate, /localProfilePhotoUriUnavailable = true/);
  assert.match(hydrate, /hddImagePath/);
  assert.match(hydrate, /imageStorageLocation:'external'/);
  assert.match(hydrate, /character\.imageStorageLocation = 'external'/);
  assert.match(app, /function imageUrl\(character\)[\s\S]*?localProfilePhotoUrl/);
  const refreshStart = app.indexOf('async function refreshExternalDriveListViews');
  const refreshEnd = app.indexOf('const refreshExternalVideoListViews', refreshStart);
  assert.match(app.slice(refreshStart, refreshEnd), /await hydrateCharacterImage\(character\)/);
  const openStart = app.indexOf('async function openCharacter(id)');
  const openEnd = app.indexOf('function videoCardMarkup', openStart);
  assert.match(app.slice(openStart, openEnd), /await hydrateCharacterImage\(detailCharacter\)/);
});

test('deleted local-only characters leave stale detail and return to the refreshed home list', async () => {
  const app = await read('www/js/archive-app.js');
  const start = app.indexOf('async function refreshExternalDriveListViews');
  const end = app.indexOf('const refreshExternalVideoListViews', start);
  const refresh = app.slice(start, end);
  assert.match(refresh, /let character = await getCharacter\(requestedCharacterId\)/);
  assert.match(refresh, /const manifest = await loadDriveManifest\(\)/);
  assert.match(refresh, /if \(!character\) \{[\s\S]*?invalidateArchiveDataCaches\(\);[\s\S]*?showHome\(\);[\s\S]*?await renderHome\(true\)/);
  assert.match(refresh, /Character refresh deferred because the connected HDD manifest is temporarily unavailable/);
});

test('re-saved local characters keep the HDD portrait fallback and schedule home-card hydration', async () => {
  const app = await read('www/js/archive-app.js');
  const mergeStart = app.indexOf('function mergeLocalCharacterSnapshot');
  const mergeEnd = app.indexOf('async function applyLocalVideoCopies', mergeStart);
  const merge = app.slice(mergeStart, mergeEnd);
  assert.match(merge, /merged\.hddImageStorageLocation === 'external'/);
  assert.match(merge, /metadata\.hddImageStorageLocation === 'external'/);
  assert.match(merge, /merged\.hddImageRelativePath \|\| metadata\.hddImageRelativePath/);
  const scheduleStart = app.indexOf('function scheduleCharacterImageHydration');
  const scheduleEnd = app.indexOf('async function renderHome', scheduleStart);
  const schedule = app.slice(scheduleStart, scheduleEnd);
  assert.match(schedule, /character\?\.hddImageStorageLocation === 'external'/);
  assert.match(schedule, /externalDriveState !== 'connected'/);
});

test('temporary local registry refresh failures preserve the last in-memory snapshot', async () => {
  const app = await read('www/js/archive-app.js');
  const start = app.indexOf('async function refreshLocalVideoCopyIndex(force = false)');
  const end = app.indexOf('function applyLocalVideoCopy(video, scope = \'character\')', start);
  assert.ok(start >= 0 && end > start, 'local registry refresh function should exist');
  const refresh = app.slice(start, end);
  assert.match(refresh, /localVideoCopyIndex = next/);
  assert.match(refresh, /catch \(error\) \{[\s\S]*?last durable snapshot remains active/);
  assert.match(refresh, /return localVideoCopyIndex/);
  assert.doesNotMatch(refresh, /catch \(error\) \{[\s\S]*?localVideoCopyIndex\s*=\s*new Map/);
});


test('Android checked JSONException in local-copy reconciliation is handled transactionally', async () => {
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const method = plugin.slice(plugin.indexOf('public void listLocalVideoCopies'), plugin.indexOf('@PluginMethod\n    public void deleteLocalVideoCopy'));
  assert.match(method, /try\s*\{\s*while\s*\(keys\.hasNext\(\)\)/);
  assert.match(method, /catch\s*\(org\.json\.JSONException\s+reconciliationError\)/);
  assert.match(method, /reconciled\s*=\s*registry/);
  assert.match(method, /fallbackKeys\s*=\s*registry\.keys\(\)/);
  assert.match(method, /registryChanged\s*=\s*false/);
  assert.match(method, /preserving the last durable registry snapshot/);
});


test('deleted or uncertain phone exports cannot shadow the authoritative HDD video', async () => {
  const app = await read('www/js/archive-app.js');
  const plugin = await read('android-native/ExternalDrivePlugin.java');
  const applyStart = app.indexOf('function applyLocalVideoCopy(video, scope');
  const applyEnd = app.indexOf('function localVideoRecordFromCopy', applyStart);
  const apply = app.slice(applyStart, applyEnd);
  const localRecordStart = app.indexOf('function localVideoRecordFromCopy');
  const localRecordEnd = app.indexOf('function localCopiesForCharacter', localRecordStart);
  const localRecord = app.slice(localRecordStart, localRecordEnd);
  assert.match(apply, /copy\.availability !== 'available'/);
  assert.match(localRecord, /copy\.availability !== 'available'/);
  assert.match(app, /copy\?\.availability === 'available'/);
  assert.match(plugin, /recentlyChecked && "available"\.equals\(item\.optString\("availability", ""\)\)/);
});

test('phone-copy registry changes are diffed and reconciled while VYRA is foregrounded', async () => {
  const app = await read('www/js/archive-app.js');
  assert.match(app, /function localVideoCopyIndexesEqual\(/);
  assert.match(app, /localVideoCopyIndexRevision\+\+/);
  assert.match(app, /window\.setInterval\(async \(\) => \{[\s\S]*?document\.hidden[\s\S]*?refreshLocalVideoCopyIndex\(true\)/);
  assert.match(app, /\}, 12000\)/);
  const refreshStart = app.indexOf('async function refreshExternalDriveListViews');
  const refreshEnd = app.indexOf('const refreshExternalVideoListViews', refreshStart);
  const refresh = app.slice(refreshStart, refreshEnd);
  assert.match(refresh, /localCopiesAlreadyReconciled = false/);
  assert.match(refresh, /localVideoCopyIndexRevision !== previousLocalRevision\) invalidateArchiveDataCaches/);
});

test('Android playback force-validates the selected phone copy before choosing its URI', async () => {
  const app = await read('www/js/archive-app.js');
  const start = app.indexOf('async function openPlayer(id, scope');
  const end = app.indexOf('function closePlayer(restoreScroll = true)', start);
  const method = app.slice(start, end);
  const force = method.indexOf('await refreshLocalVideoCopyIndex(true)');
  const lookup = method.indexOf('video = await getVideo(id, scope)');
  assert.ok(force >= 0 && lookup > force, 'SAF reconciliation must happen before reading the selected playback record');
});

test('detail header accepts the native SAF image stream URL after asynchronous video render', async () => {
  const app = await read('www/js/archive-app.js');
  assert.match(app, /if \(!isCurrent\(\) \|\| \(\!\(loadedCharacter\?\.image instanceof Blob\) && !loadedCharacter\?\.localProfilePhotoUrl\)\) return/);
});

test('UI sound engine waits for AudioContext resume before scheduling oscillator nodes', async () => {
  const source = await read('www/js/audio-feedback.js');
  const documentListeners = new Map();
  const created = [];
  class FakeParam {
    constructor(value = 0) { this.value = value; }
    setValueAtTime(value) { this.value = value; }
    exponentialRampToValueAtTime(value) { this.value = value; }
    cancelScheduledValues() {}
    setTargetAtTime(value) { this.value = value; }
  }
  class FakeNode {
    constructor() {
      this.gain = new FakeParam(); this.frequency = new FakeParam(); this.Q = new FakeParam();
      this.threshold = new FakeParam(); this.knee = new FakeParam(); this.ratio = new FakeParam();
      this.attack = new FakeParam(); this.release = new FakeParam(); this.starts = [];
    }
    connect() {}
    disconnect() {}
    start(at) { this.starts.push(at); created.push(this); }
    stop() {}
  }
  class FakeAudioContext {
    constructor() { this.state = 'suspended'; this.currentTime = 2; this.sampleRate = 44100; this.destination = {}; }
    addEventListener() {}
    resume() { this.state = 'running'; return Promise.resolve(); }
    createBiquadFilter() { return new FakeNode(); }
    createDynamicsCompressor() { return new FakeNode(); }
    createGain() { return new FakeNode(); }
    createOscillator() { return new FakeNode(); }
    createBufferSource() { return new FakeNode(); }
    createBuffer(_channels, length) { const data = new Float32Array(length); return {getChannelData:() => data}; }
  }
  const document = {
    hidden:false,
    visibilityState:'visible',
    documentElement:{dataset:{theme:'light'}},
    addEventListener(type, callback) {
      const current = documentListeners.get(type) || [];
      current.push(callback); documentListeners.set(type, current);
    },
    getElementById() { return null; }
  };
  const window = {AudioContext:FakeAudioContext, performance:{now:() => 1000}};
  const localStorage = {getItem:() => '1', setItem() {}};
  vm.runInNewContext(source, {window, document, localStorage, console, Math, MutationObserver:undefined});

  assert.equal(window.ArchiveSfx.state, 'unavailable');
  const result = window.ArchiveSfx.play('success');
  assert.equal(result, true);
  assert.equal(created.length, 0, 'no oscillator should be scheduled while context is suspended');
  await Promise.resolve();
  await Promise.resolve();
  // VM promise callbacks are flushed on the next host event-loop turn.
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(created.length >= 3, 'oscillators should be scheduled after resume succeeds');
  assert.equal(window.ArchiveSfx.state, 'running');
});


test('drive resume callbacks do not pass verification booleans as reconciliation options', async () => {
  const app = await read('www/js/archive-app.js');
  assert.match(app, /verifyExternalDrive\(\)\.then\(\(\) => refreshExternalDriveListViews\(\)\)/);
  assert.doesNotMatch(app, /verifyExternalDrive\(\)\.then\(refreshExternalDriveListViews\)/);
});


test('opening a character force-checks its phone folder and rejects deleted cached snapshots', async () => {
  const app = await read('www/js/archive-app.js');
  const start = app.indexOf('async function openCharacter(id)');
  const end = app.indexOf('function videoCardMarkup', start);
  const method = app.slice(start, end);
  const force = method.indexOf('await refreshLocalVideoCopyIndex(true)');
  const lookup = method.indexOf('let detailCharacter = await getCharacter(selectedId)');
  assert.ok(force >= 0 && lookup > force, 'character opening must validate the local SAF inventory first');
  assert.match(method, /if \(!detailCharacter\) \{[\s\S]*?await refreshExternalDriveListViews\(true\)/);
  assert.match(method, /if \(!detailCharacter\) throw new Error\('این شخصیت دیگر نسخهٔ محلی معتبر/);
});


test('a forced SAF refresh cannot reuse an older non-forced in-flight request', async () => {
  const app = await read('www/js/archive-app.js');
  assert.match(app, /let localVideoCopyIndexPromiseForce = false/);
  assert.match(app, /if \(!force \|\| localVideoCopyIndexPromiseForce\) return pending/);
  assert.match(app, /await pending\.catch\(\(\) => \{\}\)/);
  assert.match(app, /if \(localVideoCopyIndexPromise\) return refreshLocalVideoCopyIndex\(true\)/);
  assert.match(app, /nativeDrive\.listLocalVideoCopies\(requestForce\)/);
});
