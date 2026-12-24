import { Capacitor, registerPlugin } from '@capacitor/core';

const ExternalDrive = registerPlugin('ExternalDrive');

const isAndroidNative = Capacitor.getPlatform() === 'android';

function toDomError(error) {
  const code = String(error?.code || '');
  const message = error?.message || 'خطای دسترسی به هارد رخ داد.';
  if (code === 'PICKER_CANCELLED' || /cancelled|canceled/i.test(message)) {
    return new DOMException('انتخاب پوشه لغو شد.', 'AbortError');
  }
  if (code === 'NOT_FOUND') return new DOMException(message, 'NotFoundError');
  if (code === 'PERMISSION_ERROR') return new DOMException(message, 'NotAllowedError');
  return new Error(message, { cause: error });
}

async function callNative(method, options = {}) {
  try {
    const fn = ExternalDrive?.[method];
    if (typeof fn !== 'function') throw new Error(`Android storage method not available: ${method}`);
    return await fn(options);
  } catch (error) {
    throw toDomError(error);
  }
}

function decodeBase64(value) {
  const binary = atob(value || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function encodeBase64(bytes) {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)));
  }
  return btoa(binary);
}

function normalizeDirectoryItems(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.items)) return result.items;
  // Accept older nested envelopes, but never try to iterate a plain object.
  if (Array.isArray(result?.items?.items)) return result.items.items;
  if (Array.isArray(result?.data?.items)) return result.data.items;
  throw new TypeError('پاسخ فهرست پوشه از اندروید معتبر نیست؛ اتصال هارد را دوباره بررسی کن.');
}

class NativeFileHandle {
  constructor(info, treeUri, parentUri) {
    this.kind = 'file';
    this.name = info.name;
    this.uri = info.uri;
    this.treeUri = treeUri;
    this.parentUri = parentUri;
    this.mimeType = info.mimeType || 'application/octet-stream';
  }

  async getMetadata() {
    const info = await callNative('getFileInfo', { uri: this.uri });
    return {
      name: info.name || this.name,
      size: Math.max(0, Number(info.size) || 0),
      type: info.mimeType || this.mimeType,
      lastModified: Number(info.lastModified) || Date.now()
    };
  }

  async getFile() {
    const info = await callNative('getFileInfo', { uri: this.uri });
    const session = await callNative('beginRead', { uri: this.uri });
    const parts = [];
    let total = 0;
    const expected = Math.max(0, Number(info.size) || 0);
    try {
      // Do not stop at the provider's reported size: some SAF providers return
      // stale/rounded metadata. Read to EOF and compare afterwards so we never
      // silently return a truncated Blob.
      while (true) {
        const result = await callNative('readChunk', { sessionId: session.sessionId, length: 1024 * 1024 });
        const bytes = decodeBase64(result.data);
        const count = Math.max(0, Number(result.bytesRead) || 0);
        if (count !== bytes.byteLength) throw new Error('دادهٔ دریافتی از هارد ناقص است.');
        if (!count) break;
        parts.push(bytes);
        total += count;
        if (total > Number.MAX_SAFE_INTEGER) throw new Error('حجم فایل از حد قابل پردازش مرورگر بیشتر است.');
      }
      if (expected > 0 && total !== expected) {
        // SAF DocumentsProviders sometimes report rounded or stale COLUMN_SIZE.
        // We have consumed the stream through EOF, so the actual byte count is
        // authoritative; keep the file readable and surface the discrepancy.
        console.warn('[VYRA] SAF size metadata differed from the stream length:', {reported: expected, actual: total, name: info.name || this.name});
      }
    } finally {
      await callNative('endRead', { sessionId: session.sessionId }).catch(() => {});
    }
    return new File(parts, info.name || this.name, {
      type: info.mimeType || this.mimeType,
      lastModified: Number(info.lastModified) || Date.now()
    });
  }

  async createWritable() {
    const started = await callNative('beginWrite', {
      parentUri: this.parentUri,
      name: this.name,
      mimeType: this.mimeType
    });
    let closed = false;
    return {
      write: async data => {
        if (closed) throw new TypeError('The writable stream is already closed.');
        const blob = data instanceof Blob ? data : new Blob([data]);
        const partSize = 1024 * 1024; // Keep Base64 bridge payloads bounded; Android uses native streaming for video imports.
        for (let offset = 0; offset < blob.size; offset += partSize) {
          const chunk = new Uint8Array(await blob.slice(offset, Math.min(blob.size, offset + partSize)).arrayBuffer());
          const result = await callNative('writeChunk', {
            sessionId: started.sessionId,
            data: encodeBase64(chunk)
          });
          const bytesWritten = Number(result?.bytesWritten);
          if (bytesWritten !== chunk.byteLength) {
            throw new Error(`نوشتن روی هارد ناقص بود (${Number.isFinite(bytesWritten) ? bytesWritten : 0} از ${chunk.byteLength} بایت).`);
          }
        }
      },
      close: async () => {
        if (closed) return;
        await callNative('finishWrite', { sessionId: started.sessionId });
        closed = true;
      },
      abort: async () => {
        if (closed) return;
        await callNative('abortWrite', { sessionId: started.sessionId }).catch(() => {});
        closed = true;
      }
    };
  }
}

class NativeDirectoryHandle {
  constructor(info, treeUri) {
    this.kind = 'directory';
    this.name = info.name;
    this.uri = info.uri;
    this.treeUri = treeUri || info.treeUri;
  }

  async queryPermission() {
    const result = await callNative('hasAccess');
    return result.granted ? 'granted' : 'denied';
  }

  async requestPermission() {
    return this.queryPermission();
  }

  async getDirectoryHandle(name, options = {}) {
    const info = await callNative('getDirectory', {
      parentUri: this.uri,
      name: String(name),
      create: Boolean(options.create)
    });
    return new NativeDirectoryHandle(info, this.treeUri);
  }

  async getFileHandle(name, options = {}) {
    const info = await callNative('getFile', {
      parentUri: this.uri,
      name: String(name),
      create: Boolean(options.create),
      mimeType: guessMimeType(String(name))
    });
    return new NativeFileHandle(info, this.treeUri, this.uri);
  }

  async removeEntry(name) {
    await callNative('removeEntry', { parentUri: this.uri, name: String(name) });
  }

  async *entries() {
    const result = await callNative('listChildren', { uri: this.uri });
    const items = normalizeDirectoryItems(result);
    for (const info of items) {
      if (!info || typeof info !== 'object' || typeof info.uri !== 'string' || typeof info.name !== 'string') continue;
      const handle = info.kind === 'directory'
        ? new NativeDirectoryHandle(info, this.treeUri)
        : new NativeFileHandle(info, this.treeUri, this.uri);
      yield [info.name, handle];
    }
  }
}

function guessMimeType(name) {
  const extension = String(name).split('.').pop().toLowerCase();
  const types = {
    json: 'application/json', txt: 'text/plain', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4',
    m4v: 'video/x-m4v', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
    avi: 'video/x-msvideo', '3gp': 'video/3gpp', mpg: 'video/mpeg', mpeg: 'video/mpeg',
    '3g2': 'video/3gpp2', mpe: 'video/mpeg', mpv: 'video/mpeg', m2v: 'video/mpeg',
    ts: 'video/mp2t', mts: 'video/mp2t', m2ts: 'video/mp2t', wmv: 'video/x-ms-wmv',
    flv: 'video/x-flv', f4v: 'video/x-flv', ogv: 'video/ogg', vob: 'video/mpeg',
    asf: 'video/x-ms-asf', divx: 'video/x-msvideo', rm: 'application/vnd.rn-realmedia',
    rmvb: 'application/vnd.rn-realmedia-vbr', mxf: 'application/mxf', h265: 'video/hevc', hevc: 'video/hevc', '265': 'video/hevc'
  };
  return types[extension] || 'application/octet-stream';
}

if (isAndroidNative) {
  const nativeDrive = {
    available: true,
    async loadRoot() {
      const result = await callNative('getRoot');
      if (!result?.available) return null;
      return new NativeDirectoryHandle(result, result.treeUri);
    },
    async persistRoot(handle) {
      await callNative('persistRoot', { treeUri: handle.treeUri });
    },
    async pickRoot() {
      const result = await callNative('selectDirectory');
      if (result?.cancelled) throw new DOMException('انتخاب پوشه لغو شد.', 'AbortError');
      return new NativeDirectoryHandle(result, result.treeUri);
    },
    async pickVideoFiles() {
      const result = await callNative('pickVideoFiles');
      return { cancelled: Boolean(result?.cancelled), files: Array.isArray(result?.files) ? result.files : [] };
    },
    async copyContentUriToDrive(options) {
      if (!options?.sourceUri || !options?.parentUri || !options?.name) throw new TypeError('اطلاعات انتقال مستقیم ویدئو کامل نیست.');
      return callNative('copyContentUriToDrive', options);
    },
    async saveVideoToDevice(options) {
      if (!options?.relativePath || !options?.fileName || !options?.sourceKey) throw new TypeError('مسیر، نام و شناسهٔ پایدار ویدئو برای ذخیره در گوشی کامل نیست.');
      return callNative('saveVideoToDevice', options);
    },
    async listLocalVideoCopies(force = false) {
      const result = await callNative('listLocalVideoCopies', {force:Boolean(force)});
      return {copies:Array.isArray(result?.copies) ? result.copies : []};
    },
    async deleteLocalVideoCopy(sourceKey) {
      if (!sourceKey) throw new TypeError('شناسهٔ نسخهٔ محلی معتبر نیست.');
      return callNative('deleteLocalVideoCopy', {sourceKey:String(sourceKey)});
    },
    async addSaveProgressListener(listener) {
      if (typeof listener !== 'function') throw new TypeError('Save progress listener must be a function.');
      return ExternalDrive.addListener('nativeSaveProgress', event => listener(event || {}));
    },
    async addImportProgressListener(listener) {
      if (typeof listener !== 'function') throw new TypeError('Progress listener must be a function.');
      return ExternalDrive.addListener('nativeImportProgress', event => listener(event || {}));
    },
    async createVideoStream(uri, mimeType, name) {
      const result = await callNative('createVideoStream', { uri, mimeType, name });
      if (!result?.url || !result?.token) throw new Error('مسیر خواندن مستقیم فایل از حافظه ساخته نشد.');
      return result;
    },
    async createContentStream(uri, mimeType, name) {
      const result = await callNative('createVideoStream', { uri, mimeType, name });
      if (!result?.url || !result?.token) throw new Error('مسیر خواندن مستقیم فایل محلی ساخته نشد.');
      return result;
    },
    async releaseVideoStream(token) {
      if (!token) return;
      await callNative('releaseVideoStream', { token });
    },
    async getVideoMetadata(uri) {
      const result = await callNative('getVideoMetadata', { uri });
      return { duration: Number(result.duration) || 0, thumbnail: result.thumbnail || '' };
    },
    async openNativeVideoPlayer(uri, title, playlist = [], playlistIndex = 0) {
      if (!uri) throw new TypeError('آدرس فایل ویدئو معتبر نیست.');
      const safePlaylist = Array.isArray(playlist)
        ? playlist.slice(0, 100).filter(item => item && (
            (typeof item.uri === 'string' && item.uri.startsWith('content://')) ||
            (typeof item.relativePath === 'string' && item.relativePath.trim())
          )).map(item => ({
            id: String(item.id ?? ''),
            title: String(item.title || 'VYRA'),
            ...(typeof item.uri === 'string' && item.uri.startsWith('content://') ? {uri:item.uri} : {}),
            ...(typeof item.relativePath === 'string' && item.relativePath.trim() ? {relativePath:item.relativePath} : {})
          }))
        : [];
      return callNative('openNativeVideoPlayer', {
        uri,
        title: title || 'VYRA',
        playlist: safePlaylist,
        playlistIndex: Math.max(0, Math.min(Number(playlistIndex) || 0, Math.max(0, safePlaylist.length - 1)))
      });
    }
  };

  window.__nativeArchiveDrive = nativeDrive;
  // Compatibility shim: the existing archive code continues to use the
  // File System Access API shape, while every operation is backed by SAF.
  window.showDirectoryPicker = async () => nativeDrive.pickRoot();
}
