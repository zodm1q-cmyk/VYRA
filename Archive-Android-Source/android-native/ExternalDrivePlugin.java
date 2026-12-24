package com.vyra.archive;

import android.content.ContentResolver;
import android.content.ClipData;
import android.graphics.Bitmap;
import android.media.MediaMetadataRetriever;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.AssetFileDescriptor;
import android.content.Context;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.FilterInputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;

import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URLConnection;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

@CapacitorPlugin(name = "ExternalDrive")
public class ExternalDrivePlugin extends Plugin {
    private static final String PREFS = "archive_external_drive_v1";
    private static final String PREF_TREE_URI = "tree_uri";
    // Phone copies are a device-local shadow index; the HDD manifest remains authoritative.
    private static final String PREF_LOCAL_VIDEO_COPIES = "local_video_copies_v1";
    private static final String PREF_LOCAL_COPY_GRANTS = "local_video_copy_tree_grants_v1";
    private static final int DEFAULT_CHUNK = 1024 * 1024;
    private static final String MEDIA_PATH = "/__vyra_media__/";
    private static final String MEDIA_HOST = "localhost";
    private static final long MEDIA_TOKEN_TTL_MS = 2L * 60L * 60L * 1000L;
    private static final ConcurrentHashMap<String, MediaStream> mediaStreams = new ConcurrentHashMap<>();

    private static final class MediaStream {
        final Uri uri;
        final String mimeType;
        volatile long lastAccessAt;

        MediaStream(Uri uri, String mimeType) {
            this.uri = uri;
            this.mimeType = mimeType;
            this.lastAccessAt = System.currentTimeMillis();
        }
    }

    private static final class CopyResult {
        final Uri uri;
        final long bytes;
        CopyResult(Uri uri, long bytes) { this.uri = uri; this.bytes = bytes; }
    }

    private static final class ByteRange {
        final long start;
        final long end;

        ByteRange(long start, long end) {
            this.start = start;
            this.end = end;
        }

        long length() { return end - start + 1; }
    }

    private static final class LimitedInputStream extends FilterInputStream {
        private long remaining;

        LimitedInputStream(InputStream input, long limit) {
            super(input);
            this.remaining = Math.max(0, limit);
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0) return -1;
            int value = in.read();
            if (value >= 0) remaining--;
            return value;
        }

        @Override
        public int read(byte[] buffer, int offset, int length) throws IOException {
            if (length == 0) return 0;
            if (remaining <= 0) return -1;
            int requested = (int) Math.min((long) length, remaining);
            int count = in.read(buffer, offset, requested);
            if (count > 0) remaining -= count;
            return count;
        }

        @Override
        public long skip(long count) throws IOException {
            if (count <= 0 || remaining <= 0) return 0;
            long skipped = in.skip(Math.min(count, remaining));
            remaining -= skipped;
            return skipped;
        }
    }
    private final ConcurrentHashMap<String, ReadSession> readSessions = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, WriteSession> writeSessions = new ConcurrentHashMap<>();

    private static final class ReadSession {
        final InputStream stream;
        ReadSession(InputStream stream) { this.stream = stream; }
    }

    private static final class WriteSession {
        final Uri parentUri;
        final Uri tempUri;
        final String finalName;
        final String mimeType;
        final OutputStream stream;
        WriteSession(Uri parentUri, Uri tempUri, String finalName, String mimeType, OutputStream stream) {
            this.parentUri = parentUri;
            this.tempUri = tempUri;
            this.finalName = finalName;
            this.mimeType = mimeType;
            this.stream = stream;
        }
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, 0);
    }

    private Uri savedTreeUri() {
        String value = prefs().getString(PREF_TREE_URI, null);
        return value == null ? null : Uri.parse(value);
    }

    private Uri rootDocumentUri(Uri treeUri) {
        String rootId = DocumentsContract.getTreeDocumentId(treeUri);
        return DocumentsContract.buildDocumentUriUsingTree(treeUri, rootId);
    }

    private String queryName(Uri uri) {
        Cursor cursor = null;
        try {
            cursor = getContext().getContentResolver().query(
                uri,
                new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME},
                null, null, null
            );
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
                if (index >= 0) return cursor.getString(index);
            }
        } catch (Exception ignored) {
        } finally {
            if (cursor != null) cursor.close();
        }
        return "USB drive";
    }

    private JSObject rootResult(Uri treeUri) {
        JSObject result = new JSObject();
        Uri root = rootDocumentUri(treeUri);
        result.put("treeUri", treeUri.toString());
        result.put("uri", root.toString());
        result.put("name", queryName(root));
        result.put("kind", "directory");
        return result;
    }

    @PluginMethod
    public void selectDirectory(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
            | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        startActivityForResult(call, intent, "selectDirectoryResult");
    }

    @ActivityCallback
    private void selectDirectoryResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }
        Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            call.reject("Folder selection returned no storage location.", "PICKER_ERROR");
            return;
        }
        try {
            int requiredFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            int flags = result.getData().getFlags() & requiredFlags;
            if ((flags & requiredFlags) != requiredFlags) {
                throw new SecurityException("Android did not grant both read and write access to this folder. Select the USB folder again.");
            }
            ContentResolver resolver = getContext().getContentResolver();
            Uri previousTreeUri = savedTreeUri();
            resolver.takePersistableUriPermission(treeUri, flags);
            boolean persisted = false;
            for (android.content.UriPermission permission : resolver.getPersistedUriPermissions()) {
                if (treeUri.equals(permission.getUri()) && permission.isReadPermission() && permission.isWritePermission()) {
                    persisted = true;
                    break;
                }
            }
            if (!persisted) throw new SecurityException("Android could not persist read/write access to the selected folder.");
            // Commit the new grant first. Only then release the old directory
            // permission, so selecting a replacement can never strand the user.
            boolean saved = prefs().edit().putString(PREF_TREE_URI, treeUri.toString()).commit();
            if (!saved) throw new IOException("Android could not save the selected USB folder permission.");
            if (previousTreeUri != null && !previousTreeUri.equals(treeUri)) {
                try { resolver.releasePersistableUriPermission(previousTreeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); }
                catch (Exception ignored) {}
            }
            call.resolve(rootResult(treeUri));
        } catch (Exception e) {
            call.reject("Could not keep access to the selected folder: " + safeMessage(e), "PERMISSION_ERROR", e);
        }
    }

    /** Opens the Android document picker. The video bytes stay native and are not
     * serialized through the WebView bridge. */
    @PluginMethod
    public void pickVideoFiles(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("video/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "pickVideoFilesResult");
    }

    @ActivityCallback
    private void pickVideoFilesResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null) {
            call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        try {
            Intent data = result.getData();
            java.util.LinkedHashSet<String> uniqueUris = new java.util.LinkedHashSet<>();
            ClipData clip = data.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri uri = clip.getItemAt(i).getUri();
                    if (uri != null) uniqueUris.add(uri.toString());
                }
            } else if (data.getData() != null) {
                uniqueUris.add(data.getData().toString());
            }

            int readFlag = data.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION;
            org.json.JSONArray files = new org.json.JSONArray();
            for (String value : uniqueUris) {
                Uri uri = Uri.parse(value);
                if (readFlag != 0) {
                    try { getContext().getContentResolver().takePersistableUriPermission(uri, readFlag); }
                    catch (Exception ignored) { /* The transient picker grant remains valid for this import session. */ }
                }
                files.put(pickedFileInfo(uri));
            }
            JSObject response = new JSObject();
            response.put("cancelled", false);
            response.put("files", files);
            call.resolve(response);
        } catch (Exception error) {
            reject(call, error);
        }
    }

    private JSObject pickedFileInfo(Uri uri) {
        String name = queryOpenableName(uri);
        long size = queryOpenableSize(uri);
        String mime = getContext().getContentResolver().getType(uri);
        if (mime == null || mime.trim().isEmpty()) mime = guessMime(name);
        JSObject result = new JSObject();
        result.put("uri", uri.toString());
        result.put("name", name);
        result.put("size", Math.max(0L, size));
        result.put("type", mime);
        result.put("mimeType", mime);
        return result;
    }

    private String queryOpenableName(Uri uri) {
        Cursor cursor = null;
        try {
            cursor = getContext().getContentResolver().query(uri,
                new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int column = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (column >= 0) {
                    String value = cursor.getString(column);
                    if (value != null && !value.trim().isEmpty()) return value;
                }
            }
        } catch (Exception ignored) {
        } finally { if (cursor != null) cursor.close(); }
        String path = uri.getLastPathSegment();
        return path == null || path.trim().isEmpty() ? "video.mp4" : path;
    }

    private long queryOpenableSize(Uri uri) {
        Cursor cursor = null;
        try {
            cursor = getContext().getContentResolver().query(uri,
                new String[]{OpenableColumns.SIZE}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int column = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (column >= 0 && !cursor.isNull(column)) return Math.max(0L, cursor.getLong(column));
            }
        } catch (Exception ignored) {
        } finally { if (cursor != null) cursor.close(); }
        return 0L;
    }

    /**
     * Copies a selected content:// document directly to the SAF archive.
     * No Base64 conversion or multi-megabyte JavaScript allocations are involved.
     * The same staged-file/commit path used by normal writes protects the archive.
     */
    @PluginMethod
    public void copyContentUriToDrive(PluginCall call) {
        Uri temp = null;
        try {
            Uri source = requiredUri(call, "sourceUri");
            Uri parent = requiredUri(call, "parentUri");
            String name = requiredString(call, "name");
            String mime = call.getString("mimeType", guessMime(name));
            String transferId = call.getString("transferId", "");
            long expectedSize = Math.max(0L, call.getData().optLong("expectedSize", 0L));
            ContentResolver resolver = getContext().getContentResolver();

            temp = DocumentsContract.createDocument(resolver, parent, mime,
                ".archive-part-" + UUID.randomUUID() + "-" + name);
            if (temp == null) throw new IOException("Could not create a temporary file on the USB drive.");

            long copied = 0L;
            long lastReported = 0L;
            long lastReportAt = android.os.SystemClock.elapsedRealtime();
            try (
                InputStream rawInput = resolver.openInputStream(source);
                OutputStream rawOutput = resolver.openOutputStream(temp, "w")
            ) {
                if (rawInput == null) throw new IOException("Android could not read the selected video.");
                if (rawOutput == null) throw new IOException("The USB drive did not open a writable stream.");
                try (
                    BufferedInputStream input = new BufferedInputStream(rawInput, 1024 * 1024);
                    BufferedOutputStream output = new BufferedOutputStream(rawOutput, 1024 * 1024)
                ) {
                    byte[] buffer = new byte[1024 * 1024];
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        output.write(buffer, 0, count);
                        copied += count;
                        long now = android.os.SystemClock.elapsedRealtime();
                        if (copied - lastReported >= 4L * 1024L * 1024L || now - lastReportAt >= 350L) {
                            notifyNativeImportProgress(transferId, copied, expectedSize, name);
                            lastReported = copied;
                            lastReportAt = now;
                        }
                    }
                    output.flush();
                }
            }

            // Use the same safe commit/backup logic as chunked SAF writes.
            Uri committed = commitWrite(parent, temp, name, mime);
            temp = null;
            JSObject response;
            try {
                response = documentInfo(committed);
            } catch (Exception metadataError) {
                response = new JSObject();
                response.put("uri", committed.toString());
                response.put("name", name);
                response.put("kind", "file");
                response.put("mimeType", mime);
                response.put("size", copied);
                response.put("lastModified", System.currentTimeMillis());
            }
            response.put("bytesCopied", copied);
            response.put("expectedSize", expectedSize);
            notifyNativeImportProgress(transferId, copied, expectedSize > 0L ? expectedSize : copied, name);
            call.resolve(response);
        } catch (Exception error) {
            if (temp != null) {
                try { DocumentsContract.deleteDocument(getContext().getContentResolver(), temp); }
                catch (Exception cleanupError) { error.addSuppressed(cleanupError); }
            }
            reject(call, error);
        }
    }

    /**
     * Save one archived video into a folder selected by the user on the phone.
     * The USB source and the destination are both SAF document trees; media bytes
     * move directly between ContentResolver streams and never cross WebView.
     */
    @PluginMethod
    public void saveVideoToDevice(PluginCall call) {
        try {
            requiredString(call, "relativePath");
            String sourceKey = requiredString(call, "sourceKey");
            Uri sourceTree = savedTreeUri();
            if (sourceTree == null) {
                throw new IOException("دسترسی هارد آرشیو ثبت نشده است؛ ابتدا هارد را در برنامه متصل کن.");
            }
            boolean sourceGrant = false;
            for (android.content.UriPermission permission : getContext().getContentResolver().getPersistedUriPermissions()) {
                if (sourceTree.equals(permission.getUri()) && permission.isReadPermission()) {
                    sourceGrant = true;
                    break;
                }
            }
            if (!sourceGrant) throw new SecurityException("مجوز خواندن هارد منقضی شده است؛ هارد را دوباره متصل کن.");

            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
            intent.putExtra(Intent.EXTRA_TITLE, "انتخاب پوشهٔ ذخیرهٔ ویدئو در حافظهٔ گوشی");
            startActivityForResult(call, intent, "saveVideoToDeviceResult");
        } catch (Exception error) {
            reject(call, error);
        }
    }

    @ActivityCallback
    private void saveVideoToDeviceResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null) {
            call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        Uri destinationTree = result.getData().getData();
        if (destinationTree == null) {
            call.reject("پوشهٔ مقصد از فایل‌منیجر اندروید دریافت نشد.", "PICKER_ERROR");
            return;
        }
        int resultFlags = result.getData().getFlags();
        // SAF operations can take minutes for large USB files. Never run provider
        // queries or stream copying on the Activity/UI thread.
        getBridge().execute(() -> performSaveVideoToDevice(call, destinationTree, resultFlags));
    }

    private void performSaveVideoToDevice(PluginCall call, Uri destinationTree, int resultFlags) {
        boolean destinationGrantPersisted = false;
        boolean keepDestinationGrant = false;
        int persistedAccessFlags = 0;
        String transferId = call.getString("transferId", UUID.randomUUID().toString());
        String sourceKey = call.getString("sourceKey", "");
        try {
            int requiredFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            int accessFlags = resultFlags & requiredFlags;
            if ((accessFlags & requiredFlags) != requiredFlags) {
                throw new SecurityException("اندروید اجازهٔ خواندن و نوشتن پایدار در پوشهٔ انتخاب‌شده را نداد. پوشهٔ دیگری انتخاب کن.");
            }
            if ((resultFlags & Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) == 0) {
                throw new SecurityException("فایل‌منیجر اجازهٔ نگهداری دسترسی پوشه را نداد؛ برای مدیریت نسخهٔ گوشی، پوشه را دوباره انتخاب کن.");
            }
            Uri sourceTree = savedTreeUri();
            if (sourceTree == null) throw new IOException("اتصال هارد آرشیو در دسترس نیست.");
            if (sameStorageVolume(sourceTree, destinationTree)) {
                throw new IllegalArgumentException("پوشهٔ انتخابی روی همان هارد آرشیو قرار دارد. برای ذخیره در گوشی، حافظهٔ داخلی یا کارت حافظهٔ گوشی را انتخاب کن.");
            }

            ContentResolver resolver = getContext().getContentResolver();
            resolver.takePersistableUriPermission(destinationTree, accessFlags);
            persistedAccessFlags = accessFlags;
            destinationGrantPersisted = true;
            java.util.HashSet<String> grantUris = readLocalCopyGrantUris();
            grantUris.add(destinationTree.toString());
            if (!writeLocalCopyGrantUris(grantUris)) {
                throw new IOException("ثبت مجوز پوشهٔ مقصد در حافظهٔ برنامه ناموفق بود.");
            }

            Map<String, Map<String, Uri>> sourceChildrenCache = new HashMap<>();
            Uri sourceWorkspace = resolveArchiveWorkspace(sourceTree, sourceChildrenCache);
            String relativePath = requiredString(call, "relativePath");
            Uri sourceVideo = resolveRelativePath(sourceWorkspace, relativePath, sourceChildrenCache);
            JSObject sourceVideoInfo = documentInfo(sourceVideo);
            long videoSize = Math.max(0L, sourceVideoInfo.optLong("size", 0L));
            String videoName = safeDocumentName(call.getString("fileName", sourceVideoInfo.optString("name", "video.mp4")), "video.mp4");
            String videoMime = call.getString("mimeType", guessMime(videoName));
            if (videoMime == null || videoMime.trim().isEmpty()) videoMime = guessMime(videoName);

            String characterId = call.getString("characterId", "");
            String characterName = call.getString("characterName", "");
            String imageRelativePath = call.getString("imageRelativePath", "");
            boolean hasCharacter = characterId != null && !characterId.trim().isEmpty()
                && characterName != null && !characterName.trim().isEmpty();

            Uri destinationRoot = rootDocumentUri(destinationTree);
            Uri exportRoot = getOrCreateDirectory(destinationRoot, "VYRA Exports");
            Uri videoFolder;
            Uri characterFolder = null;
            Uri sourceImage = null;
            long imageSize = 0L;
            String imageMime = "image/jpeg";
            String imageFileName = "Profile.jpg";
            if (hasCharacter) {
                String safeCharacterName = safeDocumentName(characterName, "Character");
                String safeCharacterId = safeDocumentName(characterId, "id");
                String folderName = "Character - " + safeCharacterName + " - "
                    + safeCharacterId.substring(0, Math.min(8, safeCharacterId.length()));
                characterFolder = getOrCreateDirectory(exportRoot, folderName);
                videoFolder = getOrCreateDirectory(characterFolder, "Videos");
                if (imageRelativePath != null && !imageRelativePath.trim().isEmpty()) {
                    try {
                        sourceImage = resolveRelativePath(sourceWorkspace, imageRelativePath, sourceChildrenCache);
                        JSObject imageInfo = documentInfo(sourceImage);
                        imageSize = Math.max(0L, imageInfo.optLong("size", 0L));
                        String sourceImageName = imageInfo.optString("name", "Profile.jpg");
                        String extension = sourceImageName.lastIndexOf('.') >= 0
                            ? sourceImageName.substring(sourceImageName.lastIndexOf('.')) : ".jpg";
                        imageMime = imageInfo.optString("mimeType", guessMime(sourceImageName));
                        imageFileName = "Profile" + safeImageExtension(extension);
                    } catch (Exception imageLookupError) {
                        // The video remains useful even when an old profile image is absent.
                        sourceImage = null;
                    }
                }
            } else {
                videoFolder = getOrCreateDirectory(exportRoot, "Videos");
            }

            String outputVideoName = uniqueDocumentName(videoFolder, videoName);
            JSONObject recordMetadata = call.getData().optJSONObject("recordMetadata");
            if (recordMetadata == null) throw new IllegalArgumentException("اطلاعات شناسایی ویدئو برای ثبت نسخهٔ گوشی ارسال نشده است.");
            JSONObject characterMetadata = call.getData().optJSONObject("characterMetadata");
            String safeInfo = "";
            byte[] characterInfoBytes = new byte[0];
            if (hasCharacter) {
                safeInfo = "نام شخصیت: " + characterName + "\n"
                    + "شناسهٔ شخصیت: " + characterId + "\n"
                    + "تاریخ ذخیره: " + new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.ROOT).format(new java.util.Date()) + "\n"
                    + "ویدئوهای این شخصیت در پوشهٔ Videos قرار دارند.\n"
                    + "این فایل نسخهٔ محلیِ همان ویدئوی آرشیو است؛ فایل اصلی روی هارد باقی می‌ماند.\n";
                characterInfoBytes = safeInfo.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            }
            long totalBytes = videoSize + (sourceImage != null ? imageSize : 0L) + characterInfoBytes.length;
            if (totalBytes <= 0L) totalBytes = 1L;
            notifyNativeSaveProgress(transferId, 0L, totalBytes, videoName, "preparing");

            CopyResult videoCopy = copySafDocumentToDirectory(
                sourceVideo, videoFolder, outputVideoName, videoMime,
                transferId, totalBytes, 0L, "video"
            );
            long copied = videoCopy.bytes;
            boolean profilePhotoSaved = false;
            boolean characterInfoSaved = false;
            String warning = "";
            Uri profilePhotoUri = null;
            if (hasCharacter && characterFolder != null) {
                if (sourceImage != null) {
                    try {
                        CopyResult imageCopy = copySafDocumentToDirectory(
                            sourceImage, characterFolder, imageFileName, imageMime,
                            transferId, totalBytes, copied, "photo"
                        );
                        copied += imageCopy.bytes;
                        profilePhotoUri = imageCopy.uri;
                        profilePhotoSaved = true;
                    } catch (Exception imageCopyError) {
                        warning = "ویدئو ذخیره شد، اما عکس پروفایل کپی نشد: " + safeMessage(imageCopyError);
                    }
                } else {
                    warning = "ویدئو ذخیره شد، اما عکس پروفایل در آرشیو هارد پیدا نشد.";
                }
                try {
                    writeBytesDocument(characterFolder, "Character_Info.txt", "text/plain",
                        characterInfoBytes, transferId, totalBytes, copied, "info");
                    copied += characterInfoBytes.length;
                    characterInfoSaved = true;
                } catch (Exception infoError) {
                    if (warning.isEmpty()) warning = "ویدئو ذخیره شد، اما فایل مشخصات شخصیت ساخته نشد: " + safeMessage(infoError);
                }
            }

            String relativeOutputPath = "VYRA Exports/";
            if (hasCharacter) {
                String safeCharacterName = safeDocumentName(characterName, "Character");
                String safeCharacterId = safeDocumentName(characterId, "id");
                relativeOutputPath += "Character - " + safeCharacterName + " - "
                    + safeCharacterId.substring(0, Math.min(8, safeCharacterId.length())) + "/Videos/";
            } else relativeOutputPath += "Videos/";
            relativeOutputPath += outputVideoName;

            // Persist a stable mapping from the HDD archive identity to this SAF URI.
            // The grant is intentionally retained until the local file is deleted.
            JSONObject mapping = new JSONObject();
            mapping.put("sourceKey", sourceKey);
            mapping.put("scope", call.getString("scope", "character"));
            mapping.put("id", call.getString("videoId", ""));
            mapping.put("characterId", characterId == null ? "" : characterId);
            mapping.put("characterName", characterName == null ? "" : characterName);
            mapping.put("relativePath", relativePath);
            mapping.put("documentUri", videoCopy.uri.toString());
            mapping.put("treeUri", destinationTree.toString());
            mapping.put("videoName", outputVideoName);
            mapping.put("mimeType", videoMime);
            mapping.put("size", videoCopy.bytes);
            mapping.put("savedAt", System.currentTimeMillis());
            mapping.put("recordMetadata", recordMetadata);
            if (characterMetadata != null) mapping.put("characterMetadata", characterMetadata);
            if (profilePhotoUri != null) mapping.put("profilePhotoUri", profilePhotoUri.toString());
            mapping.put("profilePhotoMimeType", imageMime);
            mapping.put("profilePhotoName", imageFileName);
            mapping.put("profilePhotoSaved", profilePhotoSaved);
            mapping.put("characterInfoSaved", characterInfoSaved);
            mapping.put("exportRootUri", exportRoot.toString());
            mapping.put("characterFolderUri", characterFolder == null ? "" : characterFolder.toString());
            mapping.put("videoFolderUri", videoFolder.toString());

            JSONObject registry = readLocalVideoCopies();
            JSONObject previous = registry.optJSONObject(sourceKey);
            registry.put(sourceKey, mapping);
            if (!writeLocalVideoCopies(registry)) {
                // Do not delete the completed export. Report that the copy exists but
                // the app could not persist its shadow mapping.
                throw new IOException("ویدئو در گوشی کپی شد، اما ثبت ارتباط آن با آرشیو ناموفق بود. حافظهٔ برنامه را بررسی کن و دوباره تلاش کن.");
            }
            keepDestinationGrant = true;

            // A re-export replaces the managed local copy only after the new copy
            // and its mapping are both committed. Other untracked files are untouched.
            if (previous != null) {
                String oldUriValue = previous.optString("documentUri", "");
                if (!oldUriValue.isEmpty() && !oldUriValue.equals(videoCopy.uri.toString())) {
                    try { DocumentsContract.deleteDocument(resolver, Uri.parse(oldUriValue)); }
                    catch (Exception ignored) { /* Stale extra copy is harmless; mapping now points to the new one. */ }
                }
            }
            releaseUnusedLocalCopyGrants(registry);

            notifyNativeSaveProgress(transferId, totalBytes, totalBytes, videoName, "done");
            JSObject response = new JSObject();
            response.put("saved", true);
            response.put("cancelled", false);
            response.put("videoName", outputVideoName);
            response.put("relativePath", relativeOutputPath);
            response.put("characterSaved", hasCharacter);
            response.put("profilePhotoSaved", profilePhotoSaved);
            response.put("characterInfoSaved", characterInfoSaved);
            response.put("warning", warning);
            response.put("bytesCopied", copied);
            response.put("totalBytes", totalBytes);
            response.put("sourceKey", sourceKey);
            response.put("localUri", videoCopy.uri.toString());
            response.put("treeUri", destinationTree.toString());
            response.put("tracked", true);
            response.put("shadowedHddCopy", true);
            call.resolve(response);
        } catch (Exception error) {
            reject(call, error);
        } finally {
            if (destinationGrantPersisted && !keepDestinationGrant) {
                JSONObject stillSaved = readLocalVideoCopies();
                boolean stillUsed = false;
                java.util.Iterator<String> keys = stillSaved.keys();
                while (keys.hasNext()) {
                    JSONObject item = stillSaved.optJSONObject(keys.next());
                    if (item != null && destinationTree.toString().equals(item.optString("treeUri", ""))) { stillUsed = true; break; }
                }
                if (!stillUsed) {
                    try { getContext().getContentResolver().releasePersistableUriPermission(destinationTree, persistedAccessFlags); }
                    catch (Exception ignored) {}
                    java.util.HashSet<String> grantUris = readLocalCopyGrantUris();
                    grantUris.remove(destinationTree.toString());
                    writeLocalCopyGrantUris(grantUris);
                }
            }
        }
    }

    private boolean sameStorageVolume(Uri sourceTree, Uri destinationTree) {
        try {
            if (!String.valueOf(sourceTree.getAuthority()).equals(String.valueOf(destinationTree.getAuthority()))) return false;
            String sourceId = DocumentsContract.getTreeDocumentId(sourceTree);
            String destinationId = DocumentsContract.getTreeDocumentId(destinationTree);
            String sourceVolume = sourceId.contains(":") ? sourceId.substring(0, sourceId.indexOf(':')) : sourceId;
            String destinationVolume = destinationId.contains(":") ? destinationId.substring(0, destinationId.indexOf(':')) : destinationId;
            return !sourceVolume.isEmpty() && sourceVolume.equalsIgnoreCase(destinationVolume);
        } catch (Exception ignored) { return sourceTree.equals(destinationTree); }
    }

    private JSONObject readLocalVideoCopies() {
        try { return new JSONObject(prefs().getString(PREF_LOCAL_VIDEO_COPIES, "{}")); }
        catch (Exception ignored) { return new JSONObject(); }
    }

    private boolean writeLocalVideoCopies(JSONObject registry) {
        return prefs().edit().putString(PREF_LOCAL_VIDEO_COPIES, registry == null ? "{}" : registry.toString()).commit();
    }

    private java.util.HashSet<String> readLocalCopyGrantUris() {
        java.util.HashSet<String> values = new java.util.HashSet<>();
        try {
            org.json.JSONArray array = new org.json.JSONArray(prefs().getString(PREF_LOCAL_COPY_GRANTS, "[]"));
            for (int i = 0; i < array.length(); i++) {
                String value = array.optString(i, "");
                if (!value.isEmpty()) values.add(value);
            }
        } catch (Exception ignored) {}
        return values;
    }

    private boolean writeLocalCopyGrantUris(java.util.Set<String> values) {
        org.json.JSONArray array = new org.json.JSONArray();
        if (values != null) for (String value : values) if (value != null && !value.isEmpty()) array.put(value);
        return prefs().edit().putString(PREF_LOCAL_COPY_GRANTS, array.toString()).commit();
    }

    private void releaseUnusedLocalCopyGrants(JSONObject registry) {
        ContentResolver resolver = getContext().getContentResolver();
        java.util.HashSet<String> used = new java.util.HashSet<>();
        if (registry != null) {
            java.util.Iterator<String> keys = registry.keys();
            while (keys.hasNext()) {
                JSONObject item = registry.optJSONObject(keys.next());
                String tree = item == null ? "" : item.optString("treeUri", "");
                if (!tree.isEmpty()) used.add(tree);
            }
        }
        Uri archiveTree = savedTreeUri();
        java.util.HashSet<String> managed = readLocalCopyGrantUris();
        java.util.HashSet<String> stillManaged = new java.util.HashSet<>();
        for (String grantValue : managed) {
            Uri granted = Uri.parse(grantValue);
            if (used.contains(grantValue) || (archiveTree != null && archiveTree.equals(granted))) {
                stillManaged.add(grantValue);
                continue;
            }
            boolean found = false;
            for (android.content.UriPermission permission : resolver.getPersistedUriPermissions()) {
                if (!granted.equals(permission.getUri())) continue;
                found = true;
                try { resolver.releasePersistableUriPermission(granted,
                    (permission.isReadPermission() ? Intent.FLAG_GRANT_READ_URI_PERMISSION : 0)
                    | (permission.isWritePermission() ? Intent.FLAG_GRANT_WRITE_URI_PERMISSION : 0)); }
                catch (Exception ignored) { stillManaged.add(grantValue); }
                break;
            }
            // A grant already missing from Android is no longer ours to release.
            if (!found) { /* prune stale managed grant record */ }
        }
        writeLocalCopyGrantUris(stillManaged);
    }

    private Map<String, JSONObject> childDocumentEntries(Uri parentUri,
            Map<String, Map<String, JSONObject>> cache) throws Exception {
        String key = parentUri.toString();
        Map<String, JSONObject> cached = cache.get(key);
        if (cached != null) return cached;
        JSObject listing = listChildren(parentUri);
        JSONArray rows = listing.getJSONArray("items");
        Map<String, JSONObject> entries = new HashMap<>();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null) continue;
            String uriValue = row.optString("uri", "");
            if (uriValue.isEmpty()) continue;
            try {
                entries.put(DocumentsContract.getDocumentId(Uri.parse(uriValue)), row);
            } catch (Exception ignored) {
                // Ignore malformed provider rows, not provider failures.
            }
        }
        cache.put(key, entries);
        return entries;
    }

    /**
     * SAF providers can keep a stale document URI queryable briefly after a parent
     * folder was removed. Confirm membership in each parent listing as well as
     * querying the document itself. Return the provider's listing row so callers
     * can reuse its metadata instead of issuing another query for every saved file.
     * A listing failure remains an uncertainty; an authoritative successful
     * listing that omits the child is a real deletion.
     */
    private JSONObject requireListedChild(Uri parentUri, Uri childUri,
            Map<String, Map<String, JSONObject>> cache,
            java.util.Set<String> validatedDirectories, String label) throws Exception {
        String parentKey = parentUri.toString();
        if (!validatedDirectories.contains(parentKey)) {
            JSObject parentInfo = documentInfo(parentUri);
            if (!"directory".equals(parentInfo.optString("kind", ""))) {
                throw new NotFoundException(label + " parent folder no longer exists.");
            }
            validatedDirectories.add(parentKey);
        }
        String childId = DocumentsContract.getDocumentId(childUri);
        JSONObject child = childDocumentEntries(parentUri, cache).get(childId);
        if (child == null) {
            throw new NotFoundException(label + " was removed from its selected folder.");
        }
        return child;
    }

    @PluginMethod
    public void listLocalVideoCopies(PluginCall call) {
        getBridge().execute(() -> {
            JSONObject registry = readLocalVideoCopies();
            JSONObject reconciled = new JSONObject();
            org.json.JSONArray copies = new org.json.JSONArray();
            boolean registryChanged = false;
            int uncertainDocuments = 0;
            boolean forceValidation = call.getBoolean("force", false);
            long now = System.currentTimeMillis();
            // Reuse directory listings across all saved videos in this reconciliation
            // pass; many clips from one character share the same two parent folders.
            Map<String, Map<String, JSONObject>> parentChildrenCache = new HashMap<>();
            java.util.Set<String> validatedDirectoryUris = new java.util.HashSet<>();
            java.util.Iterator<String> keys = registry.keys();
            // Android's org.json.JSONObject.put methods throw checked JSONException.
            // Keep the entire reconciliation transaction guarded so a malformed or
            // unexpected JSON value never aborts the plugin task or destroys the
            // last durable local-copy snapshot.
            try {
                while (keys.hasNext()) {
                    String key = keys.next();
                    JSONObject original = registry.optJSONObject(key);
                    if (original == null) { registryChanged = true; continue; }
                    JSONObject item;
                    try { item = new JSONObject(original.toString()); }
                    catch (Exception cloneError) { item = original; }
                    String uriValue = item.optString("documentUri", "");
                    if (uriValue.isEmpty()) { registryChanged = true; continue; }
                    long lastValidatedAt = item.optLong("validatedAt", 0L);
                    boolean recentlyChecked = !forceValidation && lastValidatedAt > 0L && now - lastValidatedAt < 15000L;
                    if (recentlyChecked && "available".equals(item.optString("availability", ""))) {
                        reconciled.put(key, item);
                        copies.put(item);
                        continue;
                    }
                    Uri videoUri = Uri.parse(uriValue);
                    String exportRootValue = item.optString("exportRootUri", "");
                    String characterFolderValue = item.optString("characterFolderUri", "");
                    String videoFolderValue = item.optString("videoFolderUri", "");
                    try {
                        if (!exportRootValue.isEmpty() && !characterFolderValue.isEmpty()) {
                            requireListedChild(Uri.parse(exportRootValue), Uri.parse(characterFolderValue),
                                parentChildrenCache, validatedDirectoryUris, "Character folder");
                        }
                        if (!characterFolderValue.isEmpty() && !videoFolderValue.isEmpty()) {
                            requireListedChild(Uri.parse(characterFolderValue), Uri.parse(videoFolderValue),
                                parentChildrenCache, validatedDirectoryUris, "Video folder");
                        } else if (!exportRootValue.isEmpty() && !videoFolderValue.isEmpty()) {
                            requireListedChild(Uri.parse(exportRootValue), Uri.parse(videoFolderValue),
                                parentChildrenCache, validatedDirectoryUris, "Video folder");
                        }
                        JSONObject listedVideo = null;
                        if (!videoFolderValue.isEmpty()) {
                            listedVideo = requireListedChild(Uri.parse(videoFolderValue), videoUri,
                                parentChildrenCache, validatedDirectoryUris, "Saved video");
                        }
                        JSObject info;
                        if (listedVideo != null) {
                            // The cached parent listing already contains kind/name/size;
                            // avoid an additional ContentResolver query for every video.
                            info = new JSObject();
                            info.put("kind", listedVideo.optString("kind", "file"));
                            info.put("size", listedVideo.optLong("size", 0L));
                            info.put("name", listedVideo.optString("name", item.optString("videoName", "video.mp4")));
                        } else {
                            info = documentInfo(videoUri);
                        }
                        if (!"file".equals(info.optString("kind", "file"))) {
                            // A provider can temporarily return incomplete metadata.
                            // Keep the durable row; playback will verify the URI itself.
                            item.put("availability", "unknown");
                            item.put("validatedAt", now);
                            uncertainDocuments++;
                        } else {
                            item.put("availability", "available");
                            item.put("validatedAt", now);
                            item.put("currentSize", Math.max(0L, info.optLong("size", 0L)));
                            item.put("currentName", info.optString("name", item.optString("videoName", "video.mp4")));
                        }
                    } catch (Exception validationError) {
                        // Only a definitive missing document is pruned. SAF providers
                        // (especially removable storage providers) may transiently fail
                        // with IOException, IllegalStateException or SecurityException.
                        // Those errors must never erase the local snapshot or block the
                        // entire gallery; preserve the URI and let actual playback retry.
                        if (validationError instanceof NotFoundException
                                || validationError instanceof java.io.FileNotFoundException) {
                            registryChanged = true;
                            continue;
                        }
                        item.put("availability", "unknown");
                        item.put("validatedAt", now);
                        item.put("lastValidationError", safeMessage(validationError));
                        uncertainDocuments++;
                    }
                    String profileUriValue = item.optString("profilePhotoUri", "");
                    if (!profileUriValue.isEmpty()) {
                        try {
                            Uri photoUri = Uri.parse(profileUriValue);
                            JSONObject listedPhoto = null;
                            if (!characterFolderValue.isEmpty()) {
                                listedPhoto = requireListedChild(Uri.parse(characterFolderValue), photoUri,
                                    parentChildrenCache, validatedDirectoryUris, "Profile photo");
                            }
                            JSObject photoInfo;
                            if (listedPhoto != null) {
                                photoInfo = new JSObject().put("kind", listedPhoto.optString("kind", "file"));
                            } else {
                                photoInfo = documentInfo(photoUri);
                            }
                            if (!"file".equals(photoInfo.optString("kind", "file"))) {
                                item.put("profilePhotoAvailability", "unknown");
                            } else {
                                item.put("profilePhotoAvailability", "available");
                            }
                        } catch (Exception photoValidationError) {
                            if (photoValidationError instanceof NotFoundException
                                    || photoValidationError instanceof java.io.FileNotFoundException) {
                                item.remove("profilePhotoUri");
                                item.put("profilePhotoSaved", false);
                                item.put("profilePhotoAvailability", "missing");
                                registryChanged = true;
                            } else {
                                item.put("profilePhotoAvailability", "unknown");
                            }
                        }
                    }
                    reconciled.put(key, item);
                    copies.put(item);
                }
            } catch (org.json.JSONException reconciliationError) {
                android.util.Log.w(
                    "VYRA-ExternalDrive",
                    "Local-copy reconciliation failed; preserving the last durable registry snapshot.",
                    reconciliationError
                );
                // Roll back only the in-memory reconciliation attempt. Never write a
                // partially reconciled registry over the durable SharedPreferences.
                reconciled = registry;
                copies = new org.json.JSONArray();
                java.util.Iterator<String> fallbackKeys = registry.keys();
                while (fallbackKeys.hasNext()) {
                    JSONObject item = registry.optJSONObject(fallbackKeys.next());
                    if (item != null) copies.put(item);
                }
                registryChanged = false;
                uncertainDocuments = registry.length();
            }
            if (registryChanged || !reconciled.toString().equals(registry.toString())) {
                if (writeLocalVideoCopies(reconciled) && registryChanged) {
                    releaseUnusedLocalCopyGrants(reconciled);
                }
            }
            JSObject response = new JSObject();
            response.put("copies", copies);
            response.put("uncertainDocuments", uncertainDocuments);
            response.put("registryVersion", 2);
            call.resolve(response);
        });
    }

    @PluginMethod
    public void deleteLocalVideoCopy(PluginCall call) {
        getBridge().execute(() -> {
            String sourceKey = call.getString("sourceKey", "");
            if (sourceKey == null || sourceKey.trim().isEmpty()) {
                call.reject("شناسهٔ نسخهٔ محلی معتبر نیست.", "INVALID_SOURCE_KEY");
                return;
            }
            JSONObject registry = readLocalVideoCopies();
            JSONObject item = registry.optJSONObject(sourceKey);
            if (item == null) {
                call.resolve(new JSObject().put("deleted", false).put("tracked", false));
                return;
            }
            registry.remove(sourceKey);
            if (!writeLocalVideoCopies(registry)) {
                call.reject("ثبت حذف نسخهٔ محلی ناموفق بود.", "PREFERENCE_WRITE_FAILED");
                return;
            }
            boolean deleted = false;
            String warning = "";
            try {
                String uriValue = item.optString("documentUri", "");
                if (!uriValue.isEmpty()) deleted = DocumentsContract.deleteDocument(getContext().getContentResolver(), Uri.parse(uriValue));
            } catch (Exception error) {
                warning = safeMessage(error);
            }
            releaseUnusedLocalCopyGrants(registry);
            call.resolve(new JSObject().put("deleted", deleted).put("tracked", true).put("warning", warning));
        });
    }

    private Uri resolveArchiveWorkspace(Uri sourceTree, Map<String, Map<String, Uri>> childrenCache) throws Exception {
        Uri root = rootDocumentUri(sourceTree);
        Map<String, Uri> rootChildren = childUriMap(root, childrenCache);
        if (rootChildren.containsKey("Characters") || rootChildren.containsKey("Random")
                || rootChildren.containsKey("Archive_Index.json")) return root;
        Uri nested = rootChildren.get("Revayat_Character_Studio");
        if (nested != null) return nested;
        throw new IOException("ساختار آرشیو VYRA روی هارد پیدا نشد؛ اتصال هارد را بررسی کن.");
    }

    private Uri getOrCreateDirectory(Uri parent, String name) throws Exception {
        Uri existing = findChild(parent, name);
        if (existing != null) {
            if (!isDirectory(existing)) throw new IOException("در مسیر مقصد، فایلی با نام پوشهٔ موردنیاز وجود دارد: " + name);
            return existing;
        }
        Uri created = DocumentsContract.createDocument(
            getContext().getContentResolver(), parent,
            DocumentsContract.Document.MIME_TYPE_DIR, name
        );
        if (created == null) throw new IOException("ساخت پوشهٔ مقصد ممکن نشد: " + name);
        return created;
    }

    private String safeDocumentName(String value, String fallback) {
        String safe = value == null ? "" : value.trim();
        safe = safe.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").replaceAll("\\.{2,}", "_");
        safe = safe.replaceAll("^[. ]+|[. ]+$", "");
        if (safe.isEmpty()) safe = fallback;
        if (safe.length() > 100) safe = safe.substring(0, 100).trim();
        return safe.isEmpty() ? fallback : safe;
    }

    private String safeImageExtension(String extension) {
        String safe = extension == null ? ".jpg" : extension.toLowerCase(Locale.ROOT);
        if (!safe.matches("\\.(jpg|jpeg|png|webp|gif|avif|bmp)")) return ".jpg";
        return safe;
    }

    private String uniqueDocumentName(Uri parent, String requestedName) throws Exception {
        String safe = safeDocumentName(requestedName, "video.mp4");
        if (findChild(parent, safe) == null) return safe;
        int dot = safe.lastIndexOf('.');
        String stem = dot > 0 ? safe.substring(0, dot) : safe;
        String extension = dot > 0 ? safe.substring(dot) : "";
        for (int suffix = 2; suffix < 10000; suffix++) {
            String candidate = stem + " (" + suffix + ")" + extension;
            if (findChild(parent, candidate) == null) return candidate;
        }
        throw new IOException("نام‌های تکراری زیادی در پوشهٔ مقصد وجود دارد؛ پوشهٔ دیگری انتخاب کن.");
    }

    private CopyResult copySafDocumentToDirectory(Uri source, Uri destinationParent, String finalName,
                                            String mimeType, String transferId, long totalBytes,
                                            long baseBytes, String stage) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        String safeFinalName = safeDocumentName(finalName, "export.bin");
        String mime = mimeType == null || mimeType.trim().isEmpty() ? guessMime(safeFinalName) : mimeType;
        Uri temp = null;
        long copied = 0L;
        try {
            temp = DocumentsContract.createDocument(
                resolver, destinationParent, mime,
                ".vyra-export-part-" + UUID.randomUUID() + "-" + safeFinalName
            );
            if (temp == null) throw new IOException("ایجاد فایل موقت در پوشهٔ مقصد ممکن نشد.");
            long lastReported = 0L;
            long lastReportAt = android.os.SystemClock.elapsedRealtime();
            try (InputStream rawInput = resolver.openInputStream(source);
                 OutputStream rawOutput = resolver.openOutputStream(temp, "w")) {
                if (rawInput == null) throw new IOException("خواندن فایل از هارد ممکن نشد.");
                if (rawOutput == null) throw new IOException("نوشتن در پوشهٔ انتخابی گوشی ممکن نشد.");
                try (BufferedInputStream input = new BufferedInputStream(rawInput, 1024 * 1024);
                     BufferedOutputStream output = new BufferedOutputStream(rawOutput, 1024 * 1024)) {
                    byte[] buffer = new byte[1024 * 1024];
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        output.write(buffer, 0, count);
                        copied += count;
                        long now = android.os.SystemClock.elapsedRealtime();
                        if (copied - lastReported >= 4L * 1024L * 1024L || now - lastReportAt >= 300L) {
                            notifyNativeSaveProgress(transferId, baseBytes + copied, totalBytes, safeFinalName, stage);
                            lastReported = copied;
                            lastReportAt = now;
                        }
                    }
                    output.flush();
                }
            }
            Uri committed = commitWrite(destinationParent, temp, safeFinalName, mime);
            temp = null;
            notifyNativeSaveProgress(transferId, baseBytes + copied, totalBytes, safeFinalName, stage);
            return new CopyResult(committed, copied);
        } catch (Exception error) {
            if (temp != null) {
                try { DocumentsContract.deleteDocument(resolver, temp); }
                catch (Exception cleanupError) { error.addSuppressed(cleanupError); }
            }
            throw error;
        }
    }

    private void writeBytesDocument(Uri destinationParent, String finalName, String mimeType,
                                    byte[] bytes, String transferId, long totalBytes,
                                    long baseBytes, String stage) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        String safeFinalName = safeDocumentName(finalName, "Character_Info.txt");
        Uri temp = null;
        try {
            temp = DocumentsContract.createDocument(
                resolver, destinationParent, mimeType,
                ".vyra-export-part-" + UUID.randomUUID() + "-" + safeFinalName
            );
            if (temp == null) throw new IOException("ایجاد فایل مشخصات شخصیت ممکن نشد.");
            try (OutputStream raw = resolver.openOutputStream(temp, "w")) {
                if (raw == null) throw new IOException("نوشتن فایل مشخصات شخصیت ممکن نشد.");
                raw.write(bytes);
                raw.flush();
            }
            commitWrite(destinationParent, temp, safeFinalName, mimeType);
            temp = null;
            notifyNativeSaveProgress(transferId, baseBytes + bytes.length, totalBytes, safeFinalName, stage);
        } catch (Exception error) {
            if (temp != null) {
                try { DocumentsContract.deleteDocument(resolver, temp); }
                catch (Exception cleanupError) { error.addSuppressed(cleanupError); }
            }
            throw error;
        }
    }

    private void notifyNativeSaveProgress(String transferId, long copied, long total,
                                          String name, String stage) {
        if (transferId == null || transferId.isEmpty()) return;
        JSObject progress = new JSObject();
        progress.put("transferId", transferId);
        progress.put("bytesCopied", Math.max(0L, copied));
        progress.put("totalBytes", Math.max(0L, total));
        progress.put("name", name == null ? "" : name);
        progress.put("stage", stage == null ? "" : stage);
        notifyListeners("nativeSaveProgress", progress);
    }

    private void notifyNativeImportProgress(String transferId, long copied, long total, String name) {
        if (transferId == null || transferId.isEmpty()) return;
        JSObject progress = new JSObject();
        progress.put("transferId", transferId);
        progress.put("bytesCopied", copied);
        progress.put("totalBytes", Math.max(0L, total));
        progress.put("name", name == null ? "" : name);
        notifyListeners("nativeImportProgress", progress);
    }

    @PluginMethod
    public void getRoot(PluginCall call) {
        Uri treeUri = savedTreeUri();
        if (treeUri == null) {
            call.resolve(new JSObject().put("available", false));
            return;
        }
        try {
            JSObject result = rootResult(treeUri);
            result.put("available", true);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("The saved USB folder is no longer available: " + safeMessage(e), "DRIVE_OFFLINE", e);
        }
    }

    @PluginMethod
    public void persistRoot(PluginCall call) {
        String treeValue = call.getString("treeUri");
        if (treeValue == null || treeValue.trim().isEmpty()) {
            call.reject("Missing storage folder reference.");
            return;
        }
        if (!prefs().edit().putString(PREF_TREE_URI, treeValue).commit()) {
            call.reject("Android could not save the selected storage folder.", "PREFERENCE_WRITE_FAILED");
            return;
        }
        call.resolve(new JSObject().put("saved", true));
    }

    @PluginMethod
    public void clearRoot(PluginCall call) {
        Uri previousTreeUri = savedTreeUri();
        if (!prefs().edit().remove(PREF_TREE_URI).commit()) {
            call.reject("Android could not clear the saved storage folder.", "PREFERENCE_WRITE_FAILED");
            return;
        }
        if (previousTreeUri != null) {
            try {
                getContext().getContentResolver().releasePersistableUriPermission(
                    previousTreeUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                );
            } catch (Exception ignored) {}
        }
        call.resolve(new JSObject().put("cleared", true));
    }

    @PluginMethod
    public void hasAccess(PluginCall call) {
        Uri treeUri = savedTreeUri();
        if (treeUri == null) {
            call.resolve(new JSObject().put("granted", false));
            return;
        }
        try {
            boolean persisted = false;
            for (android.content.UriPermission permission : getContext().getContentResolver().getPersistedUriPermissions()) {
                if (treeUri.equals(permission.getUri()) && permission.isReadPermission() && permission.isWritePermission()) {
                    persisted = true;
                    break;
                }
            }
            if (persisted) {
                Uri root = rootDocumentUri(treeUri);
                try (Cursor cursor = getContext().getContentResolver().query(
                    root, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID}, null, null, null
                )) {
                    // A stored grant alone is not enough: removable media may have
                    // been unplugged or the provider may have revoked the document.
                    persisted = cursor != null && cursor.moveToFirst();
                }
            }
            call.resolve(new JSObject().put("granted", persisted));
        } catch (Exception e) {
            call.resolve(new JSObject().put("granted", false));
        }
    }

    @PluginMethod
    public void listChildren(PluginCall call) {
        try {
            Uri parent = requiredUri(call, "uri");
            call.resolve(listChildren(parent));
        } catch (Exception e) { reject(call, e); }
    }

    @PluginMethod
    public void getDirectory(PluginCall call) {
        try {
            Uri parent = requiredUri(call, "parentUri");
            String name = requiredString(call, "name");
            boolean create = call.getBoolean("create", false);
            Uri found = findChild(parent, name);
            if (found != null) {
                if (!isDirectory(found)) throw new IOException("A file already exists with the folder name: " + name);
                call.resolve(documentInfo(found));
                return;
            }
            if (!create) throw new NotFoundException("Folder not found: " + name);
            Uri created = DocumentsContract.createDocument(getContext().getContentResolver(), parent,
                DocumentsContract.Document.MIME_TYPE_DIR, name);
            if (created == null) throw new IOException("Android could not create the folder: " + name);
            call.resolve(documentInfo(created));
        } catch (Exception e) { reject(call, e); }
    }

    @PluginMethod
    public void getFile(PluginCall call) {
        try {
            Uri parent = requiredUri(call, "parentUri");
            String name = requiredString(call, "name");
            String mime = call.getString("mimeType", guessMime(name));
            boolean create = call.getBoolean("create", false);
            Uri found = findChild(parent, name);
            if (found != null) {
                if (isDirectory(found)) throw new IOException("A folder already exists with the file name: " + name);
                call.resolve(documentInfo(found));
                return;
            }
            if (!create) throw new NotFoundException("File not found: " + name);
            Uri created = DocumentsContract.createDocument(getContext().getContentResolver(), parent, mime, name);
            if (created == null) throw new IOException("Android could not create the file: " + name);
            call.resolve(documentInfo(created));
        } catch (Exception e) { reject(call, e); }
    }

    @PluginMethod
    public void removeEntry(PluginCall call) {
        try {
            Uri parent = requiredUri(call, "parentUri");
            String name = requiredString(call, "name");
            Uri child = findChild(parent, name);
            if (child == null) throw new NotFoundException("Entry not found: " + name);
            if (!DocumentsContract.deleteDocument(getContext().getContentResolver(), child)) {
                throw new IOException("Android could not delete: " + name);
            }
            call.resolve(new JSObject().put("removed", true));
        } catch (Exception e) { reject(call, e); }
    }

    @PluginMethod
    public void getFileInfo(PluginCall call) {
        try {
            Uri uri = requiredUri(call, "uri");
            call.resolve(documentInfo(uri));
        } catch (Exception e) { reject(call, e); }
    }

    @PluginMethod
    public void createVideoStream(PluginCall call) {
        try {
            Uri uri = requiredUri(call, "uri");
            JSObject info = documentInfo(uri);
            long size = Math.max(0L, info.optLong("size", 0L));
            if (size <= 0L) size = resolveAssetLength(uri);
            // Some USB DocumentsProviders do not report COLUMN_SIZE. Still allow
            // sequential playback in that case; byte-range seeking is enabled only
            // when a reliable length is available.

            String suppliedMime = call.getString("mimeType", "");
            String fileName = call.getString("name", info.optString("name", "video.mp4"));
            String mime = suppliedMime != null && suppliedMime.matches("(?i)^[a-z0-9.+-]+/[a-z0-9.+-]+$")
                ? suppliedMime
                : guessMime(fileName);
            if (mime == null || mime.trim().isEmpty() || "application/octet-stream".equals(mime)) {
                String providerMime = getContext().getContentResolver().getType(uri);
                mime = providerMime != null && !providerMime.trim().isEmpty()
                        ? providerMime : "application/octet-stream";
            }

            cleanupExpiredMediaStreams();
            String token = UUID.randomUUID().toString().replace("-", "");
            mediaStreams.put(token, new MediaStream(uri, mime));

            JSObject result = new JSObject();
            result.put("token", token);
            result.put("url", "https://" + MEDIA_HOST + MEDIA_PATH + token);
            result.put("mimeType", mime);
            result.put("size", size);
            call.resolve(result);
        } catch (Exception e) { reject(call, e); }
    }

    @PluginMethod
    public void releaseVideoStream(PluginCall call) {
        String token = call.getString("token", "");
        if (token != null && !token.isEmpty()) mediaStreams.remove(token);
        call.resolve(new JSObject().put("released", true));
    }

    private long resolveAssetLength(Uri uri) {
        try (AssetFileDescriptor descriptor = getContext().getContentResolver().openAssetFileDescriptor(uri, "r")) {
            if (descriptor == null) return 0L;
            long length = descriptor.getLength();
            if (length == AssetFileDescriptor.UNKNOWN_LENGTH) length = descriptor.getDeclaredLength();
            return Math.max(0L, length);
        } catch (Exception ignored) {
            return 0L;
        }
    }

    private static void cleanupExpiredMediaStreams() {
        long now = System.currentTimeMillis();
        for (Map.Entry<String, MediaStream> entry : mediaStreams.entrySet()) {
            if (now - entry.getValue().lastAccessAt > MEDIA_TOKEN_TTL_MS) {
                mediaStreams.remove(entry.getKey(), entry.getValue());
            }
        }
    }

    /**
     * Intercepts only the private VYRA media URL. All ordinary Capacitor assets
     * are passed back to BridgeWebViewClient. Each WebView Range request opens a
     * fresh SAF descriptor, so seeking never requires loading the whole video
     * into a JavaScript Blob or the WebView heap.
     */
    public static WebResourceResponse interceptMediaRequest(Context context, WebResourceRequest request) {
        if (context == null || request == null || request.getUrl() == null) return null;
        Uri requested = request.getUrl();
        String host = requested.getHost();
        String path = requested.getPath();
        if (!MEDIA_HOST.equalsIgnoreCase(host) || path == null || !path.startsWith(MEDIA_PATH)) return null;

        String token = path.substring(MEDIA_PATH.length()).replace("/", "").trim();
        MediaStream media = mediaStreams.get(token);
        if (media == null) return textResponse(404, "Not Found", "نشانی پخش منقضی شده است.");
        long now = System.currentTimeMillis();
        if (now - media.lastAccessAt > MEDIA_TOKEN_TTL_MS) {
            mediaStreams.remove(token, media);
            return textResponse(404, "Not Found", "نشانی پخش منقضی شده است.");
        }
        media.lastAccessAt = now;

        AssetFileDescriptor descriptor = null;
        try {
            String rangeHeader = getHeaderIgnoreCase(request.getRequestHeaders(), "Range");
            descriptor = context.getContentResolver().openAssetFileDescriptor(media.uri, "r");
            if (descriptor == null) throw new IOException("Android could not open the video from the USB drive.");

            // Only AssetFileDescriptor's actual declared length is safe for
            // HTTP Content-Length/Range. Some USB DocumentsProviders report a
            // stale COLUMN_SIZE; trusting that metadata can truncate playback.
            // Unknown-length providers still support sequential playback (200)
            // without byte seeking until the provider exposes a reliable length.
            long totalSize = descriptor.getLength() != AssetFileDescriptor.UNKNOWN_LENGTH
                ? descriptor.getLength() : -1L;

            ByteRange range = null;
            if (rangeHeader != null && totalSize > 0L) {
                try {
                    range = parseByteRange(rangeHeader, totalSize);
                } catch (IllegalArgumentException invalidRange) {
                    descriptor.close();
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Accept-Ranges", "bytes");
                    headers.put("Content-Range", "bytes */" + totalSize);
                    headers.put("Content-Length", "0");
                    return new WebResourceResponse(media.mimeType, null, 416, "Range Not Satisfiable", headers,
                        new ByteArrayInputStream(new byte[0]));
                }
            }

            long start = range == null ? 0L : range.start;
            long responseLength = totalSize > 0L
                ? (range == null ? totalSize : range.length())
                : -1L;
            Map<String, String> headers = new HashMap<>();
            headers.put("Accept-Ranges", totalSize > 0L ? "bytes" : "none");
            headers.put("Cache-Control", "no-store");
            headers.put("Content-Disposition", "inline");
            headers.put("X-Content-Type-Options", "nosniff");
            if (responseLength >= 0L) headers.put("Content-Length", String.valueOf(responseLength));
            if (range != null) headers.put("Content-Range", "bytes " + range.start + "-" + range.end + "/" + totalSize);

            String method = request.getMethod();
            if ("HEAD".equalsIgnoreCase(method)) {
                descriptor.close();
                return new WebResourceResponse(media.mimeType, null, range == null ? 200 : 206,
                    range == null ? "OK" : "Partial Content", headers, new ByteArrayInputStream(new byte[0]));
            }

            InputStream input = descriptor.createInputStream();
            if (start > 0L && !skipFully(input, start)) {
                input.close();
                return textResponse(416, "Range Not Satisfiable", "موقعیت درخواستی در فایل وجود ندارد.");
            }
            if (responseLength >= 0L) input = new LimitedInputStream(input, responseLength);
            return new WebResourceResponse(media.mimeType, null, range == null ? 200 : 206,
                range == null ? "OK" : "Partial Content", headers, input);
        } catch (Exception error) {
            if (descriptor != null) {
                try { descriptor.close(); } catch (Exception ignored) {}
            }
            return textResponse(503, "Service Unavailable", "خواندن ویدئو از هارد ناموفق بود: " + safeStaticMessage(error));
        }
    }

    private static String getHeaderIgnoreCase(Map<String, String> headers, String key) {
        if (headers == null) return null;
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            if (key.equalsIgnoreCase(entry.getKey())) return entry.getValue();
        }
        return null;
    }

    private static ByteRange parseByteRange(String header, long size) {
        if (header == null || !header.regionMatches(true, 0, "bytes=", 0, 6) || header.indexOf(',') >= 0 || size <= 0L) {
            throw new IllegalArgumentException("Unsupported byte range.");
        }
        String value = header.substring(6).trim();
        int dash = value.indexOf('-');
        if (dash < 0) throw new IllegalArgumentException("Malformed byte range.");
        String left = value.substring(0, dash).trim();
        String right = value.substring(dash + 1).trim();
        try {
            long start;
            long end;
            if (left.isEmpty()) {
                long suffix = Long.parseLong(right);
                if (suffix <= 0L) throw new IllegalArgumentException("Invalid suffix range.");
                start = Math.max(0L, size - suffix);
                end = size - 1L;
            } else {
                start = Long.parseLong(left);
                end = right.isEmpty() ? size - 1L : Long.parseLong(right);
                if (start < 0L || start >= size || end < start) throw new IllegalArgumentException("Range is outside the file.");
                end = Math.min(end, size - 1L);
            }
            return new ByteRange(start, end);
        } catch (NumberFormatException error) {
            throw new IllegalArgumentException("Malformed byte range.");
        }
    }

    private static boolean skipFully(InputStream input, long bytes) throws IOException {
        long remaining = bytes;
        byte[] discard = new byte[16 * 1024];
        while (remaining > 0L) {
            long skipped = input.skip(remaining);
            if (skipped > 0L) {
                remaining -= skipped;
                continue;
            }
            int read = input.read(discard, 0, (int) Math.min((long) discard.length, remaining));
            if (read < 0) return false;
            remaining -= read;
        }
        return true;
    }

    private static WebResourceResponse textResponse(int status, String reason, String message) {
        byte[] body = (message == null ? "" : message).getBytes(java.nio.charset.StandardCharsets.UTF_8);
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Length", String.valueOf(body.length));
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse("text/plain", "UTF-8", status, reason, headers, new ByteArrayInputStream(body));
    }

    private static String safeStaticMessage(Throwable error) {
        String message = error == null ? null : error.getLocalizedMessage();
        return message == null || message.trim().isEmpty() ? "Unknown storage error." : message;
    }

    @PluginMethod
    public void openNativeVideoPlayer(PluginCall call) {
        try {
            Uri uri = requiredUri(call, "uri");
            if (!"content".equalsIgnoreCase(uri.getScheme())) {
                throw new IllegalArgumentException("Native video playback requires an Android SAF content URI.");
            }
            String title = call.getString("title", "VYRA");
            android.app.Activity activity = getActivity();
            if (activity == null) throw new IOException("Android activity is not available.");

            JSONArray requestedPlaylist = call.getData().optJSONArray("playlist");
            int requestedIndex = call.getData().optInt("playlistIndex", 0);
            ResolvedPlaylist resolved = resolvePlaylistUris(uri, requestedPlaylist, requestedIndex);

            Intent intent = new Intent(activity, NativeVideoPlayerActivity.class);
            intent.setData(uri);
            intent.putExtra(NativeVideoPlayerActivity.EXTRA_URI, uri.toString());
            intent.putExtra(NativeVideoPlayerActivity.EXTRA_TITLE, title == null ? "VYRA" : title);
            intent.putExtra(NativeVideoPlayerActivity.EXTRA_PLAYLIST_JSON, resolved.items.toString());
            intent.putExtra(NativeVideoPlayerActivity.EXTRA_QUEUE_INDEX, resolved.currentIndex);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivity(intent);
            call.resolve(new JSObject().put("launched", true).put("queueSize", resolved.items.length()));
        } catch (Exception error) {
            reject(call, error);
        }
    }

    private static final class ResolvedPlaylist {
        final JSONArray items;
        final int currentIndex;
        ResolvedPlaylist(JSONArray items, int currentIndex) {
            this.items = items;
            this.currentIndex = currentIndex;
        }
    }

    /**
     * Resolve only SAF metadata/URIs; video bytes never cross the Capacitor bridge.
     * A per-parent child cache avoids repeatedly querying the same USB folders.
     */
    private ResolvedPlaylist resolvePlaylistUris(Uri currentUri, JSONArray requested, int requestedIndex) throws Exception {
        JSONArray output = new JSONArray();
        if (requested == null || requested.length() == 0) {
            output.put(new JSONObject().put("uri", currentUri.toString()).put("title", "VYRA"));
            return new ResolvedPlaylist(output, 0);
        }

        // A phone-only playlist consists entirely of persisted SAF content URIs and
        // must remain playable after the HDD is disconnected. Resolve the HDD tree
        // lazily only when an entry actually contains a relativePath.
        Uri treeUri = null;
        Uri workspace = null;
        Map<String, Map<String, Uri>> childrenCache = new HashMap<>();

        int safeRequestedIndex = Math.max(0, Math.min(requestedIndex, requested.length() - 1));
        int resolvedCurrentIndex = -1;
        int count = Math.min(requested.length(), 100);
        for (int i = 0; i < count; i++) {
            JSONObject item = requested.optJSONObject(i);
            if (item == null) continue;
            Uri itemUri = null;
            String rawUri = item.optString("uri", "");
            if (!rawUri.isEmpty()) {
                Uri candidate = Uri.parse(rawUri);
                if ("content".equalsIgnoreCase(candidate.getScheme())) itemUri = candidate;
            }
            String relativePath = item.optString("relativePath", "");
            if (!relativePath.isEmpty()) {
                try {
                    if (workspace == null) {
                        treeUri = savedTreeUri();
                        if (treeUri == null) throw new IOException("USB archive permission is not available for HDD playlist entries.");
                        Uri root = rootDocumentUri(treeUri);
                        Map<String, Uri> rootChildren = childUriMap(root, childrenCache);
                        workspace = root;
                        if (!rootChildren.containsKey("Characters") && !rootChildren.containsKey("Random")
                                && !rootChildren.containsKey("Archive_Index.json")) {
                            Uri nested = rootChildren.get("Revayat_Character_Studio");
                            if (nested != null) workspace = nested;
                        }
                    }
                    itemUri = resolveRelativePath(workspace, relativePath, childrenCache);
                } catch (Exception pathError) {
                    // The currently selected item is still available through its
                    // explicit URI. Unavailable adjacent entries are skipped.
                    if (i != safeRequestedIndex) continue;
                }
            }
            if (itemUri == null && i == safeRequestedIndex) itemUri = currentUri;
            if (itemUri == null) continue;
            if (!"content".equalsIgnoreCase(itemUri.getScheme())) continue;
            try {
                JSObject mediaInfo = documentInfo(itemUri);
                if (!"file".equals(mediaInfo.optString("kind", "file"))) {
                    throw new NotFoundException("Playlist entry is not an available video file.");
                }
            } catch (Exception unavailableEntry) {
                if (i == safeRequestedIndex) throw unavailableEntry;
                // Skip stale neighboring items so one removed file cannot break
                // playback of the selected clip or the rest of the queue.
                continue;
            }
            JSONObject resolved = new JSONObject();
            resolved.put("uri", itemUri.toString());
            resolved.put("title", item.optString("title", "VYRA"));
            resolved.put("id", item.optString("id", ""));
            output.put(resolved);
            if (i == safeRequestedIndex) resolvedCurrentIndex = output.length() - 1;
        }

        if (resolvedCurrentIndex < 0) {
            JSONObject fallback = new JSONObject();
            fallback.put("uri", currentUri.toString());
            fallback.put("title", "VYRA");
            output.put(fallback);
            resolvedCurrentIndex = output.length() - 1;
        }
        return new ResolvedPlaylist(output, resolvedCurrentIndex);
    }

    private Uri resolveRelativePath(Uri workspace, String relativePath,
                                   Map<String, Map<String, Uri>> cache) throws Exception {
        String normalized = relativePath.replace('\\', '/').replaceAll("^/+|/+$", "");
        if (normalized.isEmpty()) throw new IOException("Empty video path in playlist.");
        Uri current = workspace;
        String[] parts = normalized.split("/");
        for (String part : parts) {
            if (part.isEmpty() || ".".equals(part) || "..".equals(part)) {
                throw new IOException("Invalid path segment in playlist.");
            }
            Uri child = childUriMap(current, cache).get(part);
            if (child == null) throw new IOException("A playlist file is no longer available on the USB drive.");
            current = child;
        }
        return current;
    }

    private Map<String, Uri> childUriMap(Uri parent, Map<String, Map<String, Uri>> cache) throws Exception {
        String key = parent.toString();
        Map<String, Uri> cached = cache.get(key);
        if (cached != null) return cached;
        JSObject result = listChildren(parent);
        JSONArray items = result.getJSONArray("items");
        Map<String, Uri> children = new HashMap<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String name = item.optString("name", "");
            String value = item.optString("uri", "");
            if (!name.isEmpty() && !value.isEmpty()) children.put(name, Uri.parse(value));
        }
        cache.put(key, children);
        return children;
    }

    @PluginMethod
    public void getVideoMetadata(PluginCall call) {
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        Bitmap frame = null;
        try {
            Uri uri = requiredUri(call, "uri");
            retriever.setDataSource(getContext(), uri);
            String durationValue = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            double durationSeconds = 0;
            try { durationSeconds = Math.max(0, Long.parseLong(durationValue == null ? "0" : durationValue) / 1000.0); }
            catch (NumberFormatException ignored) {}
            frame = retriever.getFrameAtTime(1000000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
            if (frame == null) frame = retriever.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
            String thumbnail = "";
            if (frame != null) {
                Bitmap thumbnailBitmap = frame;
                int maxEdge = 640;
                int largest = Math.max(frame.getWidth(), frame.getHeight());
                if (largest > maxEdge) {
                    float scale = maxEdge / (float) largest;
                    thumbnailBitmap = Bitmap.createScaledBitmap(
                        frame,
                        Math.max(1, Math.round(frame.getWidth() * scale)),
                        Math.max(1, Math.round(frame.getHeight() * scale)),
                        true
                    );
                }
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                thumbnailBitmap.compress(Bitmap.CompressFormat.JPEG, 66, bytes);
                thumbnail = "data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
                bytes.close();
                if (thumbnailBitmap != frame && !thumbnailBitmap.isRecycled()) thumbnailBitmap.recycle();
            }
            JSObject result = new JSObject();
            result.put("duration", durationSeconds);
            result.put("thumbnail", thumbnail);
            call.resolve(result);
        } catch (Exception e) { reject(call, e); }
        finally {
            if (frame != null && !frame.isRecycled()) frame.recycle();
            try { retriever.release(); } catch (Exception ignored) {}
        }
    }

    @PluginMethod
    public void beginRead(PluginCall call) {
        try {
            Uri uri = requiredUri(call, "uri");
            InputStream input = getContext().getContentResolver().openInputStream(uri);
            if (input == null) throw new IOException("Android could not open this file for reading.");
            String id = UUID.randomUUID().toString();
            readSessions.put(id, new ReadSession(input));
            call.resolve(new JSObject().put("sessionId", id));
        } catch (Exception e) { reject(call, e); }
    }

    @PluginMethod
    public void readChunk(PluginCall call) {
        try {
            String id = requiredString(call, "sessionId");
            int length = call.getInt("length", DEFAULT_CHUNK);
            length = Math.max(1, Math.min(length, 2 * 1024 * 1024));
            ReadSession session = readSessions.get(id);
            if (session == null) throw new IOException("Read session is no longer available.");
            byte[] buffer = new byte[length];
            ByteArrayOutputStream output = new ByteArrayOutputStream(length);
            int read;
            while (output.size() < length && (read = session.stream.read(buffer, 0, Math.min(buffer.length, length - output.size()))) != -1) {
                if (read > 0) output.write(buffer, 0, read);
            }
            byte[] bytes = output.toByteArray();
            JSObject result = new JSObject();
            result.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
            result.put("bytesRead", bytes.length);
            result.put("eof", bytes.length == 0);
            call.resolve(result);
        } catch (Exception e) { reject(call, e); }
    }

    @PluginMethod
    public void endRead(PluginCall call) {
        String id = call.getString("sessionId", "");
        ReadSession session = readSessions.remove(id);
        if (session != null) {
            try { session.stream.close(); } catch (Exception ignored) {}
        }
        call.resolve(new JSObject().put("closed", true));
    }

    @PluginMethod
    public void beginWrite(PluginCall call) {
        Uri temp = null;
        OutputStream output = null;
        try {
            Uri parent = requiredUri(call, "parentUri");
            String name = requiredString(call, "name");
            String mime = call.getString("mimeType", guessMime(name));
            String tempName = ".archive-part-" + UUID.randomUUID() + "-" + name;
            temp = DocumentsContract.createDocument(getContext().getContentResolver(), parent, mime, tempName);
            if (temp == null) throw new IOException("Could not create a temporary file on the USB drive.");
            OutputStream rawOutput = getContext().getContentResolver().openOutputStream(temp, "w");
            if (rawOutput == null) throw new IOException("Could not open a writable stream on the USB drive.");
            output = new BufferedOutputStream(rawOutput, 1024 * 1024);
            String id = UUID.randomUUID().toString();
            writeSessions.put(id, new WriteSession(parent, temp, name, mime, output));
            call.resolve(new JSObject().put("sessionId", id));
        } catch (Exception e) {
            if (output != null) {
                try { output.close(); } catch (Exception closeError) { e.addSuppressed(closeError); }
            }
            if (temp != null) {
                try { DocumentsContract.deleteDocument(getContext().getContentResolver(), temp); }
                catch (Exception cleanupError) { e.addSuppressed(cleanupError); }
            }
            reject(call, e);
        }
    }

    @PluginMethod
    public void writeChunk(PluginCall call) {
        try {
            String id = requiredString(call, "sessionId");
            String encoded = requiredString(call, "data");
            WriteSession session = writeSessions.get(id);
            if (session == null) throw new IOException("Write session is no longer available.");
            byte[] bytes = Base64.decode(encoded, Base64.NO_WRAP);
            session.stream.write(bytes);
            call.resolve(new JSObject().put("bytesWritten", bytes.length));
        } catch (Exception e) { reject(call, e); }
    }

    @PluginMethod
    public void finishWrite(PluginCall call) {
        String id = call.getString("sessionId", "");
        WriteSession session = writeSessions.remove(id);
        if (session == null) {
            call.reject("Write session is no longer available.", "WRITE_SESSION_MISSING");
            return;
        }
        Exception writeError = null;
        try { session.stream.flush(); }
        catch (Exception error) { writeError = error; }
        try { session.stream.close(); }
        catch (Exception error) {
            if (writeError == null) writeError = error;
            else writeError.addSuppressed(error);
        }
        if (writeError != null) {
            try { DocumentsContract.deleteDocument(getContext().getContentResolver(), session.tempUri); } catch (Exception ignored) {}
            reject(call, writeError);
            return;
        }

        final Uri committed;
        try {
            committed = commitWrite(session);
        } catch (Exception commitError) {
            // commitWrite already restores an existing file when possible. Only
            // remove the still-temporary URI here; never delete a committed URI.
            try { DocumentsContract.deleteDocument(getContext().getContentResolver(), session.tempUri); } catch (Exception ignored) {}
            reject(call, commitError);
            return;
        }

        // A provider can successfully commit/rename a file but fail a subsequent
        // metadata query. That must not be reported as a failed write: callers
        // would otherwise remove a valid archive file during rollback.
        try {
            call.resolve(documentInfo(committed));
        } catch (Exception metadataError) {
            JSObject result = new JSObject();
            result.put("uri", committed.toString());
            result.put("name", session.finalName);
            result.put("kind", "file");
            result.put("mimeType", session.mimeType);
            result.put("size", resolveAssetLength(committed));
            result.put("lastModified", System.currentTimeMillis());
            call.resolve(result);
        }
    }

    @PluginMethod
    public void abortWrite(PluginCall call) {
        String id = call.getString("sessionId", "");
        WriteSession session = writeSessions.remove(id);
        if (session != null) {
            try { session.stream.close(); } catch (Exception ignored) {}
            try { DocumentsContract.deleteDocument(getContext().getContentResolver(), session.tempUri); } catch (Exception ignored) {}
        }
        call.resolve(new JSObject().put("aborted", true));
    }

    private Uri commitWrite(WriteSession session) throws Exception {
        return commitWrite(session.parentUri, session.tempUri, session.finalName, session.mimeType);
    }

    private Uri commitWrite(Uri parentUri, Uri tempUri, String finalName, String mimeType) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        Uri existing = findChild(parentUri, finalName);
        Uri backup = null;

        if (existing != null) {
            String backupName = ".archive-backup-" + UUID.randomUUID() + "-" + finalName;
            // Prefer a same-folder rename (fast and atomic on providers that support it).
            try { backup = DocumentsContract.renameDocument(resolver, existing, backupName); }
            catch (Exception ignored) { backup = null; }

            if (backup == null) {
                // SAF providers are not required to support rename. In that case,
                // copy the previous file to a hidden backup before touching it.
                backup = DocumentsContract.createDocument(resolver, parentUri, mimeType, backupName);
                if (backup == null) throw new IOException("Could not create a safety copy of the existing archive file. The original was preserved.");
                boolean backupReady = false;
                try {
                    copyDocument(existing, backup);
                    backupReady = true;
                    copyDocument(tempUri, existing);
                    // Final bytes are now committed to the existing document.
                    // A provider refusing to delete the temporary source must
                    // not trigger restoration of the older data over the new file.
                    try { DocumentsContract.deleteDocument(resolver, tempUri); } catch (Exception ignored) {}
                    try { DocumentsContract.deleteDocument(resolver, backup); } catch (Exception ignored) {}
                    return existing;
                } catch (Exception writeError) {
                    if (backupReady) {
                        try { copyDocument(backup, existing); }
                        catch (Exception restoreError) { writeError.addSuppressed(restoreError); }
                    }
                    try { DocumentsContract.deleteDocument(resolver, tempUri); } catch (Exception ignored) {}
                    throw new IOException("The file could not be replaced. The app tried to restore the previous version; check the hidden .archive-backup file if the provider interrupted the restore.", writeError);
                }
            }
        }

        Uri finalUri = null;
        Exception renameFailure = null;
        try { finalUri = DocumentsContract.renameDocument(resolver, tempUri, finalName); }
        catch (Exception e) { renameFailure = e; }
        if (finalUri == null) {
            try {
                finalUri = DocumentsContract.createDocument(resolver, parentUri, mimeType, finalName);
                if (finalUri == null) throw new IOException("Could not create the final archive file.");
                copyDocument(tempUri, finalUri);
                // Once the final copy exists, temp cleanup is best-effort only.
                // Never delete a valid final file because deleting its source
                // staging document failed on an inconsistent SAF provider.
                try { DocumentsContract.deleteDocument(resolver, tempUri); } catch (Exception ignored) {}
            } catch (Exception copyError) {
                if (finalUri != null) {
                    try { DocumentsContract.deleteDocument(resolver, finalUri); } catch (Exception ignored) {}
                }
                if (backup != null) {
                    try { DocumentsContract.renameDocument(resolver, backup, finalName); } catch (Exception ignored) {}
                }
                if (renameFailure != null) copyError.addSuppressed(renameFailure);
                throw copyError;
            }
        }
        if (backup != null) {
            try { DocumentsContract.deleteDocument(resolver, backup); }
            catch (Exception cleanupError) { /* New file is committed; a hidden backup may remain. */ }
        }
        return finalUri;
    }

    private void copyDocument(Uri source, Uri target) throws IOException {
        try (
            InputStream rawIn = getContext().getContentResolver().openInputStream(source);
            OutputStream rawOut = getContext().getContentResolver().openOutputStream(target, "wt")
        ) {
            if (rawIn == null || rawOut == null) throw new IOException("Could not copy the completed temporary file into place.");
            try (BufferedInputStream in = new BufferedInputStream(rawIn, 1024 * 1024);
                 BufferedOutputStream out = new BufferedOutputStream(rawOut, 1024 * 1024)) {
                byte[] buffer = new byte[1024 * 1024];
                int count;
                while ((count = in.read(buffer)) != -1) out.write(buffer, 0, count);
                out.flush();
            }
        }
    }

    private JSObject listChildren(Uri parent) throws Exception {
        String parentId = DocumentsContract.getDocumentId(parent);
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(parent, parentId);
        String[] projection = new String[]{
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED
        };
        JSObject items = new JSObject();
        org.json.JSONArray array = new org.json.JSONArray();
        Cursor cursor = getContext().getContentResolver().query(childrenUri, projection, null, null, null);
        if (cursor == null) throw new IOException("The USB storage provider did not return a folder listing.");
        try {
            int idCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
            int nameCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
            int mimeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
            int sizeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE);
            int modifiedCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
            Uri treeUri = treeUriFrom(parent);
            while (cursor.moveToNext()) {
                String id = idCol >= 0 ? cursor.getString(idCol) : "";
                Uri childUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, id);
                String mime = mimeCol >= 0 ? cursor.getString(mimeCol) : "application/octet-stream";
                JSObject item = new JSObject();
                item.put("uri", childUri.toString());
                item.put("name", nameCol >= 0 ? cursor.getString(nameCol) : "");
                item.put("kind", DocumentsContract.Document.MIME_TYPE_DIR.equals(mime) ? "directory" : "file");
                item.put("mimeType", mime);
                item.put("size", sizeCol >= 0 && !cursor.isNull(sizeCol) ? cursor.getLong(sizeCol) : 0);
                item.put("lastModified", modifiedCol >= 0 && !cursor.isNull(modifiedCol) ? cursor.getLong(modifiedCol) : 0);
                array.put(item);
            }
        } finally { cursor.close(); }
        items.put("items", array);
        return items;
    }

    private Uri findChild(Uri parent, String name) throws Exception {
        JSObject result = listChildren(parent);
        org.json.JSONArray items = result.getJSONArray("items");
        for (int i = 0; i < items.length(); i++) {
            org.json.JSONObject item = items.getJSONObject(i);
            if (name.equals(item.optString("name"))) return Uri.parse(item.getString("uri"));
        }
        return null;
    }

    private boolean isDirectory(Uri uri) throws Exception {
        Cursor cursor = null;
        try {
            cursor = getContext().getContentResolver().query(uri,
                new String[]{DocumentsContract.Document.COLUMN_MIME_TYPE}, null, null, null);
            if (cursor == null || !cursor.moveToFirst()) throw new NotFoundException("Storage entry no longer exists.");
            int index = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
            return index >= 0 && DocumentsContract.Document.MIME_TYPE_DIR.equals(cursor.getString(index));
        } finally { if (cursor != null) cursor.close(); }
    }

    private JSObject documentInfo(Uri uri) throws Exception {
        Cursor cursor = null;
        try {
            cursor = getContext().getContentResolver().query(uri,
                new String[]{
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE,
                    DocumentsContract.Document.COLUMN_SIZE,
                    DocumentsContract.Document.COLUMN_LAST_MODIFIED
                }, null, null, null);
            if (cursor == null || !cursor.moveToFirst()) throw new NotFoundException("Storage entry no longer exists.");
            int nameCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
            int mimeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
            int sizeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE);
            int modifiedCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
            String name = nameCol >= 0 ? cursor.getString(nameCol) : "";
            String mime = mimeCol >= 0 ? cursor.getString(mimeCol) : "application/octet-stream";
            JSObject result = new JSObject();
            result.put("uri", uri.toString());
            result.put("name", name);
            result.put("kind", DocumentsContract.Document.MIME_TYPE_DIR.equals(mime) ? "directory" : "file");
            result.put("mimeType", mime);
            result.put("size", sizeCol >= 0 && !cursor.isNull(sizeCol) ? cursor.getLong(sizeCol) : 0);
            result.put("lastModified", modifiedCol >= 0 && !cursor.isNull(modifiedCol) ? cursor.getLong(modifiedCol) : 0);
            return result;
        } finally { if (cursor != null) cursor.close(); }
    }

    private Uri treeUriFrom(Uri uri) {
        String treeId = DocumentsContract.getTreeDocumentId(uri);
        return DocumentsContract.buildTreeDocumentUri(uri.getAuthority(), treeId);
    }

    @Override
    protected void handleOnDestroy() {
        for (Map.Entry<String, ReadSession> entry : readSessions.entrySet()) {
            ReadSession session = readSessions.remove(entry.getKey());
            if (session != null) {
                try { session.stream.close(); } catch (Exception ignored) {}
            }
        }
        ContentResolver resolver = getContext() != null ? getContext().getContentResolver() : null;
        for (Map.Entry<String, WriteSession> entry : writeSessions.entrySet()) {
            WriteSession session = writeSessions.remove(entry.getKey());
            if (session == null) continue;
            try { session.stream.close(); } catch (Exception ignored) {}
            if (resolver != null) {
                try { DocumentsContract.deleteDocument(resolver, session.tempUri); } catch (Exception ignored) {}
            }
        }
        super.handleOnDestroy();
    }

    private Uri requiredUri(PluginCall call, String key) {
        String value = call.getString(key);
        if (value == null || value.trim().isEmpty()) throw new IllegalArgumentException("Missing " + key + ".");
        return Uri.parse(value);
    }

    private String requiredString(PluginCall call, String key) {
        String value = call.getString(key);
        if (value == null || value.trim().isEmpty()) throw new IllegalArgumentException("Missing " + key + ".");
        return value;
    }

    private String guessMime(String name) {
        String lower = name == null ? "" : name.toLowerCase(Locale.ROOT);
        int dot = lower.lastIndexOf('.');
        String extension = dot >= 0 ? lower.substring(dot + 1) : "";
        switch (extension) {
            case "mp4": case "m4v": return "video/mp4";
            case "mov": return "video/quicktime";
            case "webm": return "video/webm";
            case "mkv": return "video/x-matroska";
            case "avi": return "video/x-msvideo";
            case "3gp": return "video/3gpp";
            case "3g2": return "video/3gpp2";
            case "mpg": case "mpeg": case "mpe": case "mpv": case "m2v": case "vob": return "video/mpeg";
            case "ts": case "mts": case "m2ts": return "video/mp2t";
            case "wmv": return "video/x-ms-wmv";
            case "flv": case "f4v": return "video/x-flv";
            case "ogv": return "video/ogg";
            case "asf": return "video/x-ms-asf";
            case "divx": return "video/x-msvideo";
            case "hevc": case "h265": case "265": return "video/hevc";
            default:
                String mime = URLConnection.guessContentTypeFromName(name);
                return mime == null ? "application/octet-stream" : mime;
        }
    }

    private void reject(PluginCall call, Exception error) {
        String message = safeMessage(error);
        if (error instanceof NotFoundException) call.reject(message, "NOT_FOUND", error);
        else call.reject(message, "DRIVE_IO", error);
    }

    private String safeMessage(Throwable error) {
        String message = error == null ? null : error.getLocalizedMessage();
        return message == null || message.trim().isEmpty() ? "Unknown storage error." : message;
    }

    private static final class NotFoundException extends IOException {
        NotFoundException(String message) { super(message); }
    }
}
