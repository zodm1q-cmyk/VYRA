import fs from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const configPath = path.join(root, 'capacitor.config.json');
const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
const appId = config.appId;
if (!appId) throw new Error('Could not read appId from capacitor.config.json.');
if (!/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/.test(appId)) {
  throw new Error(`Invalid Android application id in capacitor.config.json: ${appId}`);
}
const packageDir = path.join(root, 'android', 'app', 'src', 'main', 'java', ...appId.split('.'));
const appGradlePath = path.join(root, 'android', 'app', 'build.gradle');
const manifestPath = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
const sourceDir = path.join(root, 'android-native');

const requiredSources = ['ExternalDrivePlugin.java', 'MainActivity.java', 'NativeVideoPlayerActivity.java'];
for (const name of requiredSources) {
  const source = path.join(sourceDir, name);
  try { await fs.access(source); }
  catch { throw new Error(`Required native source is missing: ${path.relative(root, source)}`); }
}
await fs.mkdir(packageDir, { recursive: true });
for (const name of requiredSources) {
  const sourceText = await fs.readFile(path.join(sourceDir, name), 'utf8');
  if (!sourceText.startsWith(`package ${appId};`)) {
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
if (!manifest.includes('android:name=".NativeVideoPlayerActivity"')) {
  const applicationClose = manifest.indexOf('</application>');
  if (applicationClose < 0) throw new Error('AndroidManifest.xml has no </application> element.');
  const activity = `        <activity
            android:name=".NativeVideoPlayerActivity"
            android:configChanges="orientation|keyboardHidden|screenSize|smallestScreenSize|screenLayout|uiMode"
            android:exported="false"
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
console.log('Installed SAF plugin, NativeVideoPlayerActivity, Media3 1.11.2 and LibVLC 3.7.8.');
