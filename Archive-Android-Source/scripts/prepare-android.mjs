import fs from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const configPath = path.join(root, 'capacitor.config.json');
const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
const packageJson = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const appVersion = String(packageJson.version || '').trim();
const versionMatch = appVersion.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
if (!versionMatch) throw new Error(`Invalid package.json version for Android release: ${appVersion || 'missing'}`);
const appVersionCode = Number(versionMatch[1]) * 1000000 + Number(versionMatch[2]) * 1000 + Number(versionMatch[3]);
if (!Number.isSafeInteger(appVersionCode) || appVersionCode < 1 || appVersionCode > 2100000000) {
  throw new Error(`Android versionCode is outside the supported range for ${appVersion}.`);
}
const appId = config.appId;
if (!appId) throw new Error('Could not read appId from capacitor.config.json.');
if (!/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/.test(appId)) {
  throw new Error(`Invalid Android application id in capacitor.config.json: ${appId}`);
}
const packageDir = path.join(root, 'android', 'app', 'src', 'main', 'java', ...appId.split('.'));
const appGradlePath = path.join(root, 'android', 'app', 'build.gradle');
const manifestPath = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
const rootGradlePath = path.join(root, 'android', 'build.gradle');
const sourceDir = path.join(root, 'android-native');

const requiredSources = [
  'ExternalDrivePlugin.java',
  'MainActivity.java',
  'NativeVideoPlayerActivity.java',
  'VyraPlayerCompose.kt',
  'VyraPlayerButton.kt'
];
for (const name of requiredSources) {
  const source = path.join(sourceDir, name);
  try { await fs.access(source); }
  catch { throw new Error(`Required native source is missing: ${path.relative(root, source)}`); }
}
await fs.mkdir(packageDir, { recursive: true });
for (const name of requiredSources) {
  const sourceText = await fs.readFile(path.join(sourceDir, name), 'utf8');
  const packagePattern = new RegExp(`^\\s*package\\s+${escapeRegExp(appId)}\\s*;?\\s*$`, 'm');
  if (!packagePattern.test(sourceText)) {
    throw new Error(`${name} must declare package ${appId}; refusing to copy a mismatched native source.`);
  }
  await fs.writeFile(path.join(packageDir, name), sourceText, 'utf8');
}

let appGradle = await fs.readFile(appGradlePath, 'utf8');
const namespaceMatch = appGradle.match(/\bnamespace\s*(?:=\s*)?['"]([^'"]+)['"]/);
const applicationIdMatch = appGradle.match(/\bapplicationId\s*(?:=\s*)?['"]([^'"]+)['"]/);
if (!namespaceMatch || namespaceMatch[1] !== appId) {
  throw new Error(`Android namespace mismatch. Expected ${appId}, found ${namespaceMatch?.[1] || 'missing'}.`);
}
if (!applicationIdMatch || applicationIdMatch[1] !== appId) {
  throw new Error(`Android applicationId mismatch. Expected ${appId}, found ${applicationIdMatch?.[1] || 'missing'}.`);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ensureDependency(gradleText, coordinates) {
  const [group, artifact, version] = coordinates.split(':');
  const prefix = escapeRegExp(`${group}:${artifact}:`);
  const dependencyPattern = new RegExp(
    `^(\\s*implementation\\s*(?:\\(\\s*)?['"]${prefix})([^'"]+)(['"]\\s*\\)?\\s*)$`,
    'm'
  );
  const current = gradleText.match(dependencyPattern);
  if (current) {
    if (current[2] === version) return gradleText;
    return gradleText.replace(dependencyPattern, `$1${version}$3`);
  }
  const block = gradleText.match(/dependencies\s*\{[\s\S]*?^\}/m);
  if (!block) throw new Error(`Could not find dependencies { } block to add ${coordinates}.`);
  const updated = block[0].replace(/^\}/m, `    implementation "${coordinates}"\n}`);
  return gradleText.replace(block[0], updated);
}

// Jetpack Compose 1.11 (BOM 2026.04.01) stays on the project's Android 36 toolchain.
// Compose 1.12+ requires compileSdk 37, so it is intentionally not pulled in here.
// Compose is used only for player controls; Capacitor and playback engines stay intact.
let rootGradle = await fs.readFile(rootGradlePath, 'utf8');
function ensureBuildscriptClasspath(text, coordinate) {
  const marker = coordinate.split(':').slice(0, 2).join(':');
  if (text.includes(marker)) return text;
  const buildscriptMatch = text.match(/buildscript\s*\{[\s\S]*?^\}/m);
  if (!buildscriptMatch) throw new Error(`Could not find buildscript block to add ${coordinate}.`);
  const dependencyMatch = buildscriptMatch[0].match(/dependencies\s*\{[\s\S]*?^\s*\}/m);
  if (!dependencyMatch) throw new Error(`Could not find buildscript dependencies block to add ${coordinate}.`);
  const updatedBlock = dependencyMatch[0].replace(/^\s*\}/m, `        classpath "${coordinate}"\n    }`);
  return text.replace(dependencyMatch[0], updatedBlock);
}
function ensurePluginRepository(text) {
  if (text.includes('plugins.gradle.org/m2')) return text;
  const repositoriesMatch = text.match(/buildscript\s*\{[\s\S]*?repositories\s*\{[\s\S]*?^\s*\}/m);
  if (!repositoriesMatch) throw new Error('Could not find buildscript repositories to resolve the Kotlin Compose compiler plugin.');
  const updatedBlock = repositoriesMatch[0].replace(/^\s*\}/m, `        maven { url 'https://plugins.gradle.org/m2/' }\n    }`);
  return text.replace(repositoriesMatch[0], updatedBlock);
}
rootGradle = ensurePluginRepository(rootGradle);
rootGradle = ensureBuildscriptClasspath(rootGradle, 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.21');
rootGradle = ensureBuildscriptClasspath(rootGradle, 'org.jetbrains.kotlin.plugin.compose:org.jetbrains.kotlin.plugin.compose.gradle.plugin:2.4.21');
await fs.writeFile(rootGradlePath, rootGradle, 'utf8');

const androidPlugin = "apply plugin: 'com.android.application'";
if (!appGradle.includes(androidPlugin)) {
  throw new Error('Could not find the Android application plugin line before enabling Kotlin.');
}
for (const pluginLine of [
  "apply plugin: 'org.jetbrains.kotlin.android'",
  "apply plugin: 'org.jetbrains.kotlin.plugin.compose'",
]) {
  if (!appGradle.includes(pluginLine)) {
    appGradle = appGradle.replace(androidPlugin, `${androidPlugin}\n${pluginLine}`);
  }
}
function updateTopLevelBlock(text, blockName, updater) {
  const pattern = new RegExp(`(^${blockName}\\s*\\{)([\\s\\S]*?)(^\\})`, 'm');
  const match = text.match(pattern);
  if (!match) throw new Error(`Could not find ${blockName} { } block.`);
  const original = match[0];
  const updated = updater(original);
  return text.replace(original, updated);
}
appGradle = updateTopLevelBlock(appGradle, 'android', android => {
  const defaultStart = android.search(/^\s*defaultConfig\s*\{/m);
  if (defaultStart < 0) throw new Error('Could not find defaultConfig { } block to set the Android app version.');
  const openBrace = android.indexOf('{', defaultStart);
  let depth = 0;
  let closeBrace = -1;
  for (let index = openBrace; index < android.length; index++) {
    if (android[index] === '{') depth++;
    else if (android[index] === '}' && --depth === 0) { closeBrace = index; break; }
  }
  if (closeBrace < 0) throw new Error('The Android defaultConfig block is not balanced.');
  let body = android.slice(openBrace + 1, closeBrace);
  const setLine = (text, key, value) => {
    const line = new RegExp(`^(\\s*)${key}\\s+.*$`, 'm');
    if (line.test(text)) return text.replace(line, `$1${key} ${value}`);
    return `${text.replace(/\s*$/, '')}\n        ${key} ${value}\n`;
  };
  body = setLine(body, 'versionCode', appVersionCode);
  body = setLine(body, 'versionName', `\"${appVersion}\"`);
  return android.slice(0, openBrace + 1) + body + android.slice(closeBrace);
});
function ensureNestedStatement(text, parentBlock, childBlock, statement) {
  return updateTopLevelBlock(text, parentBlock, parent => {
    if (childBlock) {
      const childPattern = new RegExp(`(^\\s*${childBlock}\\s*\\{)([\\s\\S]*?)(^\\s*\\})`, 'm');
      const child = parent.match(childPattern);
      if (child) {
        if (child[0].includes(statement.trim())) return parent;
        return parent.replace(child[0], child[0].replace(/^\s*\}/m, `        ${statement.trim()}\n    }`));
      }
      return parent.replace(/^\}/m, `    ${childBlock} {\n        ${statement.trim()}\n    }\n}`);
    }
    if (parent.includes(statement.trim())) return parent;
    return parent.replace(/^\}/m, `    ${statement.trim()}\n}`);
  });
}
appGradle = ensureNestedStatement(appGradle, 'android', 'buildFeatures', 'compose true');
appGradle = ensureNestedStatement(appGradle, 'android', 'compileOptions', 'sourceCompatibility JavaVersion.VERSION_21\n        targetCompatibility JavaVersion.VERSION_21');
// Kotlin JVM bytecode must match Capacitor 8's Java 21 toolchain.
appGradle = ensureNestedStatement(appGradle, 'android', 'kotlinOptions', 'jvmTarget = "21"');
function ensureDependencyLine(text, configuration, coordinate) {
  const declaration = coordinate.startsWith('platform(') ? coordinate : `"${coordinate}"`;
  const exactLine = new RegExp(`^\\s*${escapeRegExp(configuration)}\\s+${escapeRegExp(declaration)}\\s*$`, 'm');
  if (exactLine.test(text)) return text;
  const dependencies = text.match(/dependencies\s*\{[\s\S]*?^\}/m);
  if (!dependencies) throw new Error(`Could not find dependencies block to add ${coordinate}.`);
  const line = `    ${configuration} ${declaration}`;
  return text.replace(dependencies[0], dependencies[0].replace(/^\}/m, `${line}\n}`));
}
for (const [configuration, coordinate] of [
  ['implementation', 'platform("androidx.compose:compose-bom:2026.04.01")'],
  ['implementation', 'androidx.compose.ui:ui'],
  ['implementation', 'androidx.compose.foundation:foundation'],
  ['implementation', 'androidx.compose.material3:material3'],
  ['implementation', 'androidx.compose.material:material-icons-extended'],
  ['implementation', 'androidx.compose.ui:ui-tooling-preview'],
  ['implementation', 'androidx.activity:activity-compose:1.13.0'],
  ['debugImplementation', 'androidx.compose.ui:ui-tooling']
]) {
  appGradle = ensureDependencyLine(appGradle, configuration, coordinate);
}

// Keep all media libraries on one pinned, compatible release. The Native player
// tries Media3 first and LibVLC second for formats/codecs the device cannot decode.
for (const dependency of [
  'androidx.media3:media3-exoplayer:1.11.2',
  'androidx.media3:media3-ui:1.11.2',
  'org.videolan.android:libvlc-all:3.7.8'
]) {
  appGradle = ensureDependency(appGradle, dependency);
}
await fs.writeFile(appGradlePath, appGradle, 'utf8');

let manifest = await fs.readFile(manifestPath, 'utf8');
if (!manifest.includes('android.permission.MODIFY_AUDIO_SETTINGS')) {
  const applicationOpen = manifest.indexOf('<application');
  if (applicationOpen < 0) throw new Error('AndroidManifest.xml has no <application> element.');
  manifest = manifest.slice(0, applicationOpen) + '    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />\n\n    ' + manifest.slice(applicationOpen);
}
if (!manifest.includes('android:name=".NativeVideoPlayerActivity"')) {
  const applicationClose = manifest.indexOf('</application>');
  if (applicationClose < 0) throw new Error('AndroidManifest.xml has no </application> element.');
  const activity = `        <activity
            android:name=".NativeVideoPlayerActivity"
            android:configChanges="orientation|keyboardHidden|screenSize|smallestScreenSize|screenLayout|uiMode"
            android:exported="false"
            android:supportsPictureInPicture="true"
            android:screenOrientation="unspecified"
            android:theme="@style/AppTheme.NoActionBar" />\n\n`;
  manifest = manifest.slice(0, applicationClose) + activity + manifest.slice(applicationClose);
}
if (!manifest.includes('android:name=".MainActivity"')) {
  throw new Error('AndroidManifest.xml does not declare .MainActivity.');
}
await fs.writeFile(manifestPath, manifest, 'utf8');

const stringsPath = path.join(root, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml');
try {
  let strings = await fs.readFile(stringsPath, 'utf8');
  if (/<string\s+name="app_name">/.test(strings)) {
    strings = strings.replace(/(<string\s+name="app_name">)[\s\S]*?(<\/string>)/, '$1VYRA$2');
    await fs.writeFile(stringsPath, strings, 'utf8');
  }
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

const gradlePropertiesPath = path.join(root, 'android', 'gradle.properties');
try {
  let properties = await fs.readFile(gradlePropertiesPath, 'utf8');
  const ensureProperty = (text, key, value) => {
    const pattern = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=.*$`, 'm');
    if (pattern.test(text)) return text.replace(pattern, `${key}=${value}`);
    return `${text.replace(/\s*$/, '')}\n${key}=${value}\n`;
  };
  properties = ensureProperty(properties, 'org.gradle.caching', 'true');
  properties = ensureProperty(properties, 'org.gradle.jvmargs', '-Xmx3g -Dfile.encoding=UTF-8 -XX:MaxMetaspaceSize=1g');
  properties = ensureProperty(properties, 'android.useAndroidX', 'true');
  await fs.writeFile(gradlePropertiesPath, properties, 'utf8');
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

console.log(`Android native layer prepared for ${appId}.`);
console.log('Installed SAF plugin, NextPlayer-derived Compose controls, Media3 1.11.2 and LibVLC 3.7.8.');
