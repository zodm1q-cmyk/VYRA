package com.vyra.archive;

import android.content.res.AssetFileDescriptor;
import android.app.PictureInPictureParams;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.media.AudioManager;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.provider.Settings;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.Rational;
import android.view.Gravity;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.PopupMenu;
import android.widget.ProgressBar;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.Tracks;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;

import org.videolan.libvlc.LibVLC;
import org.videolan.libvlc.Media;
import org.videolan.libvlc.MediaPlayer;
import org.videolan.libvlc.util.VLCVideoLayout;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Locale;
import java.util.Random;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * VYRA native player.
 *
 * Playback order:
 * 1) Android Media3/platform decoders.
 * 2) LibVLC with automatic hardware decoder selection.
 * 3) LibVLC with software decoding (slower, but handles more profiles).
 *
 * One custom VYRA control surface is shared by Media3 and LibVLC so the UI does
 * not change when the decoder changes.
 */
@UnstableApi
public final class NativeVideoPlayerActivity extends AppCompatActivity {
    public static final String EXTRA_URI = "com.vyra.archive.extra.MEDIA_URI";
    public static final String EXTRA_TITLE = "com.vyra.archive.extra.MEDIA_TITLE";
    public static final String EXTRA_PLAYLIST_JSON = "com.vyra.archive.extra.PLAYLIST_JSON";
    public static final String EXTRA_QUEUE_INDEX = "com.vyra.archive.extra.QUEUE_INDEX";

    private static final int COLOR_ACCENT = 0xFF4F7FE0;
    private static final int COLOR_GLASS = 0xD91B2029;
    private static final int COLOR_GLASS_BORDER = 0x42FFFFFF;
    private static final long CONTROL_HIDE_DELAY_MS = 4200L;
    private static final long PROGRESS_UPDATE_MS = 250L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private FrameLayout root;
    private FrameLayout touchLayer;
    private PlayerView playerView;
    private VLCVideoLayout vlcVideoLayout;
    private View topBar;
    private LinearLayout bottomPanel;
    private TextView titleView;
    private TextView engineView;
    private TextView playButton;
    private TextView currentTimeView;
    private TextView durationView;
    private TextView speedButton;
    private TextView aspectButton;
    private SeekBar seekBar;
    private TextView errorView;
    private ProgressBar loadingIndicator;
    private VyraPlayerOverlayView playerOverlay;

    private ExoPlayer media3Player;
    private DefaultTrackSelector trackSelector;
    private LibVLC libVLC;
    private MediaPlayer vlcPlayer;
    private AssetFileDescriptor vlcAssetDescriptor;
    private Uri mediaUri;
    private String mediaTitle;
    private String engineLabel = "در حال آماده‌سازی پخش‌کننده";
    private final ArrayList<QueueEntry> playbackQueue = new ArrayList<>();
    private final ArrayList<String> playbackQueueTitles = new ArrayList<>();
    private int currentQueueIndex = 0;
    private boolean repeatEnabled = false;
    private boolean shuffleEnabled = false;
    private boolean buffering = true;
    private int currentVolumePercent = 50;
    private int currentBrightnessPercent = 65;

    private boolean controlsVisible = true;
    private boolean controlsLocked = false;
    private boolean userSeeking;
    private boolean vlcFallbackStarted;
    private boolean pauseVlcWhenReady;
    private boolean startMedia3PlayWhenReady = true;
    private boolean finishing;
    private boolean resumeAfterPause;
    private boolean zoomed;
    private boolean forcedLandscape;
    private int vlcAttempt;
    private long media3ResumePosition;
    private String media3Error = "خطای نامشخص";
    private String vlcHardwareError = "";
    private String vlcSoftwareError = "";
    private float playbackSpeed = 1.0f;
    private GestureDetector gestureDetector;

    private static final class QueueEntry {
        final Uri uri;
        final String title;
        final String id;

        QueueEntry(Uri uri, String title, String id) {
            this.uri = uri;
            this.title = title == null || title.trim().isEmpty() ? "VYRA" : title;
            this.id = id == null ? "" : id;
        }
    }

    private final Runnable hideControlsRunnable = () -> {
        if (isActivelyPlaying() && errorView.getVisibility() != View.VISIBLE) setControlsVisible(false);
    };

    private final Runnable progressRunnable = new Runnable() {
        @Override public void run() {
            updateProgressUi();
            if (!finishing && !isFinishing()) mainHandler.postDelayed(this, PROGRESS_UPDATE_MS);
        }
    };

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.BLACK);
        getWindow().setNavigationBarColor(Color.BLACK);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        initializeSystemControlLevels();

        String uriValue = getIntent().getStringExtra(EXTRA_URI);
        mediaTitle = getIntent().getStringExtra(EXTRA_TITLE);
        if (uriValue == null || uriValue.trim().isEmpty()) {
            showFatalScreen("نشانی فایل ویدئو معتبر نیست.");
            return;
        }
        mediaUri = Uri.parse(uriValue);
        if (!"content".equalsIgnoreCase(mediaUri.getScheme())) {
            showFatalScreen("فایل آرشیو با نشانی SAF معتبر در دسترس نیست.");
            return;
        }
        if (mediaTitle == null || mediaTitle.trim().isEmpty()) mediaTitle = "VYRA";
        readQueueFromIntent(getIntent());

        buildPlayerUi();
        startMedia3();
        mainHandler.post(progressRunnable);
    }

    private void initializeSystemControlLevels() {
        AudioManager audio = (AudioManager) getSystemService(AUDIO_SERVICE);
        if (audio != null) {
            int maximum = Math.max(1, audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
            currentVolumePercent = Math.round(
                    audio.getStreamVolume(AudioManager.STREAM_MUSIC) * 100f / maximum
            );
        }
        try {
            int systemBrightness = Settings.System.getInt(
                    getContentResolver(), Settings.System.SCREEN_BRIGHTNESS
            );
            currentBrightnessPercent = Math.max(1, Math.min(100,
                    Math.round(systemBrightness * 100f / 255f)));
        } catch (Settings.SettingNotFoundException ignored) {
            // Some OEMs do not expose the current system brightness value.
            currentBrightnessPercent = 65;
        } catch (RuntimeException ignored) {
            currentBrightnessPercent = 65;
        }
    }

    private void readQueueFromIntent(Intent intent) {
        playbackQueue.clear();
        String playlistJson = intent == null ? null : intent.getStringExtra(EXTRA_PLAYLIST_JSON);
        if (playlistJson != null && !playlistJson.trim().isEmpty()) {
            try {
                JSONArray array = new JSONArray(playlistJson);
                int limit = Math.min(array.length(), 100);
                for (int i = 0; i < limit; i++) {
                    JSONObject item = array.optJSONObject(i);
                    if (item == null) continue;
                    String uriValue = item.optString("uri", "");
                    if (uriValue.isEmpty()) continue;
                    Uri uri = Uri.parse(uriValue);
                    if (!"content".equalsIgnoreCase(uri.getScheme())) continue;
                    playbackQueue.add(new QueueEntry(uri, item.optString("title", "VYRA"), item.optString("id", "")));
                }
            } catch (Exception error) {
                android.util.Log.w("VYRA.Player", "Ignoring invalid playlist metadata", error);
            }
        }
        currentQueueIndex = intent == null ? 0 : intent.getIntExtra(EXTRA_QUEUE_INDEX, 0);
        if (playbackQueue.isEmpty()) {
            playbackQueue.add(new QueueEntry(mediaUri, mediaTitle, ""));
            currentQueueIndex = 0;
        } else {
            currentQueueIndex = Math.max(0, Math.min(currentQueueIndex, playbackQueue.size() - 1));
            QueueEntry current = playbackQueue.get(currentQueueIndex);
            if (!current.uri.equals(mediaUri)) {
                int matching = -1;
                for (int i = 0; i < playbackQueue.size(); i++) {
                    if (playbackQueue.get(i).uri.equals(mediaUri)) { matching = i; break; }
                }
                if (matching >= 0) currentQueueIndex = matching;
                else {
                    playbackQueue.add(0, new QueueEntry(mediaUri, mediaTitle, ""));
                    currentQueueIndex = 0;
                }
            }
        }
        QueueEntry selected = playbackQueue.get(currentQueueIndex);
        mediaUri = selected.uri;
        mediaTitle = selected.title;
        playbackQueueTitles.clear();
        for (QueueEntry entry : playbackQueue) playbackQueueTitles.add(entry.title);
    }

    private void buildPlayerUi() {
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        playerView = new PlayerView(this);
        playerView.setUseController(false);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_NEVER);
        playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        root.addView(playerView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        buildErrorPanel();
        loadingIndicator = new ProgressBar(this);
        loadingIndicator.setIndeterminateTintList(ColorStateList.valueOf(COLOR_ACCENT));
        loadingIndicator.setVisibility(View.GONE); // Compose owns the single buffering indicator.
        FrameLayout.LayoutParams loadingParams = new FrameLayout.LayoutParams(dp(42), dp(42), Gravity.CENTER);
        root.addView(loadingIndicator, loadingParams);

        playerOverlay = new VyraPlayerOverlayView(this, new PlayerActionBridge());
        playerOverlay.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_YES);
        root.addView(playerOverlay, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        playerOverlay.updateTitle(mediaTitle);

        setContentView(root);
        setControlsVisible(true);
        updatePlaybackUi();
    }

    private void buildTopBar() {
        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(dp(9), dp(7), dp(13), dp(7));
        top.setBackground(glassBackground(COLOR_GLASS, dp(22)));

        TextView back = controlText("‹", 32, "بازگشت");
        back.setGravity(Gravity.CENTER);
        back.setBackground(roundBackground(0x33FFFFFF, dp(16), COLOR_GLASS_BORDER));
        back.setOnClickListener(v -> finish());
        top.addView(back, new LinearLayout.LayoutParams(dp(42), dp(42)));

        LinearLayout titleColumn = new LinearLayout(this);
        titleColumn.setOrientation(LinearLayout.VERTICAL);
        titleColumn.setGravity(Gravity.CENTER_VERTICAL);
        titleColumn.setPadding(dp(10), 0, dp(6), 0);

        titleView = new TextView(this);
        titleView.setText(mediaTitle);
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(13.5f);
        titleView.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        titleColumn.addView(titleView, new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        engineView = new TextView(this);
        engineView.setText("در حال آماده‌سازی پخش‌کننده");
        engineView.setTextColor(0xFFB8C2CE);
        engineView.setTextSize(10.5f);
        LinearLayout.LayoutParams engineParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        engineParams.topMargin = dp(2);
        titleColumn.addView(engineView, engineParams);

        top.addView(titleColumn, new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        FrameLayout.LayoutParams topParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        topParams.setMargins(dp(14), dp(12), dp(14), 0);
        topBar = top;
        root.addView(top, topParams);
    }

    private void buildBottomControls() {
        bottomPanel = new LinearLayout(this);
        bottomPanel.setOrientation(LinearLayout.VERTICAL);
        bottomPanel.setPadding(dp(15), dp(12), dp(15), dp(11));
        bottomPanel.setBackground(glassBackground(COLOR_GLASS, dp(24)));

        seekBar = new SeekBar(this);
        seekBar.setMax(1000);
        seekBar.setProgressTintList(ColorStateList.valueOf(COLOR_ACCENT));
        seekBar.setThumbTintList(ColorStateList.valueOf(COLOR_ACCENT));
        seekBar.setProgressBackgroundTintList(ColorStateList.valueOf(0x55FFFFFF));
        seekBar.setPadding(dp(1), 0, dp(1), 0);
        bottomPanel.addView(seekBar, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(32)));
        seekBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                if (fromUser) {
                    long duration = getDurationMs();
                    currentTimeView.setText(formatTime(duration * progress / 1000L));
                }
            }
            @Override public void onStartTrackingTouch(SeekBar bar) {
                userSeeking = true;
                mainHandler.removeCallbacks(hideControlsRunnable);
            }
            @Override public void onStopTrackingTouch(SeekBar bar) {
                userSeeking = false;
                seekTo(getDurationMs() * bar.getProgress() / 1000L);
                scheduleHideControls();
            }
        });

        LinearLayout timeRow = new LinearLayout(this);
        timeRow.setOrientation(LinearLayout.HORIZONTAL);
        timeRow.setGravity(Gravity.CENTER_VERTICAL);
        currentTimeView = timeLabel("00:00");
        durationView = timeLabel("00:00");
        timeRow.addView(currentTimeView, new LinearLayout.LayoutParams(0, dp(22), 1f));
        TextView separator = timeLabel("/");
        separator.setTextColor(0xFF8995A3);
        separator.setGravity(Gravity.CENTER);
        timeRow.addView(separator, new LinearLayout.LayoutParams(dp(20), dp(22)));
        durationView.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        timeRow.addView(durationView, new LinearLayout.LayoutParams(0, dp(22), 1f));
        bottomPanel.addView(timeRow);

        LinearLayout mainControls = new LinearLayout(this);
        mainControls.setOrientation(LinearLayout.HORIZONTAL);
        mainControls.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams controlsParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(58));
        controlsParams.topMargin = dp(3);
        bottomPanel.addView(mainControls, controlsParams);

        TextView back10 = controlText("↶ ۱۰", 15, "۱۰ ثانیه عقب");
        back10.setOnClickListener(v -> seekBy(-10_000L));
        mainControls.addView(back10, new LinearLayout.LayoutParams(0, dp(46), 1f));

        playButton = controlText("▶", 22, "پخش یا مکث");
        playButton.setTextColor(0xFF101820);
        playButton.setBackground(roundBackground(COLOR_ACCENT, dp(23), 0x66FFFFFF));
        playButton.setOnClickListener(v -> togglePlayback());
        LinearLayout.LayoutParams playParams = new LinearLayout.LayoutParams(dp(62), dp(48));
        playParams.setMargins(dp(10), 0, dp(10), 0);
        mainControls.addView(playButton, playParams);

        TextView forward10 = controlText("۱۰ ↷", 15, "۱۰ ثانیه جلو");
        forward10.setOnClickListener(v -> seekBy(10_000L));
        mainControls.addView(forward10, new LinearLayout.LayoutParams(0, dp(46), 1f));

        LinearLayout actionRow = new LinearLayout(this);
        actionRow.setOrientation(LinearLayout.HORIZONTAL);
        actionRow.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams actionParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(38));
        actionParams.topMargin = dp(1);
        bottomPanel.addView(actionRow, actionParams);

        speedButton = smallAction("سرعت · ۱×");
        speedButton.setOnClickListener(this::showSpeedMenu);
        actionRow.addView(speedButton, new LinearLayout.LayoutParams(0, dp(34), 1f));

        TextView subtitleHint = smallAction("صدا و زیرنویس");
        subtitleHint.setOnClickListener(v -> showTrackInfo());
        actionRow.addView(subtitleHint, new LinearLayout.LayoutParams(0, dp(34), 1f));

        aspectButton = smallAction("اندازه · فیت");
        aspectButton.setOnClickListener(v -> toggleAspectMode());
        actionRow.addView(aspectButton, new LinearLayout.LayoutParams(0, dp(34), 1f));

        FrameLayout.LayoutParams bottomParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        bottomParams.setMargins(dp(14), 0, dp(14), dp(14));
        root.addView(bottomPanel, bottomParams);
    }

    private void buildErrorPanel() {
        errorView = new TextView(this);
        errorView.setTextColor(Color.WHITE);
        errorView.setTextSize(13);
        errorView.setLineSpacing(dp(3), 1f);
        errorView.setGravity(Gravity.CENTER);
        errorView.setPadding(dp(20), dp(18), dp(20), dp(18));
        errorView.setBackground(glassBackground(0xF01B2029, dp(22)));
        errorView.setVisibility(View.GONE);
        FrameLayout.LayoutParams errorParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        errorParams.setMargins(dp(22), dp(92), dp(22), dp(125));
        root.addView(errorView, errorParams);
    }

    private void configureGestures() {
        gestureDetector = new GestureDetector(this, new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent event) { return true; }
            @Override public boolean onSingleTapConfirmed(MotionEvent event) {
                setControlsVisible(!controlsVisible);
                return true;
            }
            @Override public boolean onDoubleTap(MotionEvent event) {
                float midpoint = touchLayer.getWidth() / 2f;
                seekBy(event.getX() < midpoint ? -10_000L : 10_000L);
                setControlsVisible(true);
                scheduleHideControls();
                return true;
            }
        });
        touchLayer.setOnTouchListener((view, event) -> gestureDetector.onTouchEvent(event));
    }

    private void startMedia3() {
        try {
            DefaultRenderersFactory renderersFactory = new DefaultRenderersFactory(this)
                    .setEnableDecoderFallback(true);
            trackSelector = new DefaultTrackSelector(this);
            media3Player = new ExoPlayer.Builder(this, renderersFactory)
                    .setTrackSelector(trackSelector)
                    .build();
            playerView.setVisibility(View.VISIBLE);
            playerView.setPlayer(media3Player);
            media3Player.addListener(new Player.Listener() {
                @Override public void onPlayerError(PlaybackException error) {
                    media3Error = describeMedia3Error(error);
                    startVlcFallback(media3Error);
                }
                @Override public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_READY) {
                        errorView.setVisibility(View.GONE);
                        loadingIndicator.setVisibility(View.GONE);
                        setEngineLabel("پخش‌کننده · Media3");
                        buffering = false;
                        updatePlaybackUi();
                        scheduleHideControls();
                    } else if (state == Player.STATE_BUFFERING) {
                        buffering = true;
                        loadingIndicator.setVisibility(View.GONE);
                        updatePlaybackUi();
                    } else if (state == Player.STATE_ENDED) {
                        buffering = false;
                        setControlsVisible(true);
                        updatePlaybackUi();
                    }
                }
                @Override public void onIsPlayingChanged(boolean isPlaying) {
                    updatePlaybackUi();
                    if (isPlaying) scheduleHideControls(); else setControlsVisible(true);
                }
            });
            media3Player.addListener(new Player.Listener() {
                @Override public void onMediaItemTransition(@Nullable MediaItem mediaItem, int reason) {
                    currentQueueIndex = Math.max(0, media3Player.getCurrentMediaItemIndex());
                    if (currentQueueIndex < playbackQueue.size()) {
                        QueueEntry entry = playbackQueue.get(currentQueueIndex);
                        mediaUri = entry.uri;
                        mediaTitle = entry.title;
                        if (playerOverlay != null) playerOverlay.updateTitle(mediaTitle);
                    }
                    updatePlaybackUi();
                }
            });
            ArrayList<MediaItem> mediaItems = new ArrayList<>();
            for (QueueEntry entry : playbackQueue) {
                MediaMetadata metadata = new MediaMetadata.Builder().setTitle(entry.title).build();
                mediaItems.add(new MediaItem.Builder().setUri(entry.uri).setMediaMetadata(metadata).build());
            }
            if (mediaItems.isEmpty()) {
                MediaMetadata metadata = new MediaMetadata.Builder().setTitle(mediaTitle).build();
                mediaItems.add(new MediaItem.Builder().setUri(mediaUri).setMediaMetadata(metadata).build());
            }
            media3Player.setRepeatMode(repeatEnabled ? Player.REPEAT_MODE_ALL : Player.REPEAT_MODE_OFF);
            media3Player.setShuffleModeEnabled(shuffleEnabled);
            currentQueueIndex = Math.min(currentQueueIndex, mediaItems.size() - 1);
            media3Player.setMediaItems(mediaItems, currentQueueIndex, Math.max(0L, media3ResumePosition));
            media3Player.setPlaybackParameters(new PlaybackParameters(playbackSpeed));
            media3Player.setPlayWhenReady(startMedia3PlayWhenReady);
            media3Player.prepare();
            media3ResumePosition = 0L;
            startMedia3PlayWhenReady = true;
        } catch (Exception error) {
            media3Error = "راه‌اندازی Media3: " + safeMessage(error);
            startVlcFallback(media3Error);
        }
    }

    private void startVlcFallback(String sourceError) {
        if (vlcFallbackStarted || isFinishing()) return;
        vlcFallbackStarted = true;
        if (media3Player != null) {
            media3ResumePosition = Math.max(0L, media3Player.getCurrentPosition());
            try { playerView.setPlayer(null); } catch (Exception ignored) {}
            media3Player.release();
            media3Player = null;
        }
        playerView.setVisibility(View.GONE);
        setEngineLabel("در حال تغییر موتور رمزگشایی…");
        buffering = true;
        loadingIndicator.setVisibility(View.GONE);
        vlcHardwareError = "";
        vlcSoftwareError = "";
        initializeVlc(1, sourceError);
    }

    /**
     * LibVLC fallback matrix:
     * 1. hardware decode + Android file descriptor
     * 2. hardware decode + content URI
     * 3. software decode + Android file descriptor
     * 4. software decode + content URI
     * This separates source-provider failures from codec/decoder failures.
     */
    private void initializeVlc(int attempt, String sourceError) {
        if (isFinishing()) return;
        releaseVlcEngine();
        vlcAttempt = attempt;
        boolean softwareOnly = attempt >= 3;
        boolean useContentUri = attempt == 2 || attempt == 4;
        try {
            vlcVideoLayout = new VLCVideoLayout(this);
            root.addView(vlcVideoLayout, 0, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            ArrayList<String> options = new ArrayList<>(Arrays.asList(
                    softwareOnly ? "--avcodec-hw=none" : "--avcodec-hw=any",
                    "--file-caching=1400",
                    "--network-caching=1400",
                    "--no-video-title-show"
            ));
            libVLC = new LibVLC(getApplicationContext(), options);
            vlcPlayer = new MediaPlayer(libVLC);
            vlcPlayer.attachViews(vlcVideoLayout, null, true, false);
            vlcPlayer.setEventListener(event -> runOnUiThread(() -> handleVlcEvent(event.type, sourceError)));

            Media media;
            if (useContentUri) {
                media = new Media(libVLC, mediaUri);
            } else {
                // ContentResolver exposes a descriptor for many SAF DocumentsProviders
                // that VLC cannot reliably reopen from a content:// string itself.
                vlcAssetDescriptor = getContentResolver().openAssetFileDescriptor(mediaUri, "r");
                if (vlcAssetDescriptor == null) throw new IllegalStateException("Android نتوانست فایل هارد را به‌صورت FileDescriptor باز کند.");
                media = new Media(libVLC, vlcAssetDescriptor.getFileDescriptor());
            }
            vlcPlayer.setMedia(media);
            media.release();
            vlcPlayer.play();
            if (Math.abs(playbackSpeed - 1.0f) > 0.001f && !trySetVlcPlaybackRate(playbackSpeed)) {
                playbackSpeed = 1.0f;
                trySetVlcPlaybackRate(1.0f);
                showToast("اعمال سرعت در LibVLC ناموفق بود؛ سرعت عادی انتخاب شد.");
            }
            String sourceMode = useContentUri ? "URI" : "FileDescriptor";
            String decoderMode = softwareOnly ? "نرم‌افزاری" : "سخت‌افزاری";
            setEngineLabel("پخش‌کننده · LibVLC " + decoderMode + " · " + sourceMode);
            buffering = true;
            loadingIndicator.setVisibility(View.GONE);
            setControlsVisible(true);
            if (media3ResumePosition > 0L) {
                final long resume = media3ResumePosition;
                mainHandler.postDelayed(() -> {
                    if (vlcPlayer != null && vlcPlayer.isSeekable()) vlcPlayer.setTime(resume);
                }, 1100L);
            }
        } catch (Exception error) {
            onVlcAttemptFailed(sourceError, "راه‌اندازی LibVLC: " + safeMessage(error));
        }
    }

    private void onVlcAttemptFailed(String sourceError, String error) {
        if (vlcAttempt <= 2) {
            vlcHardwareError = appendDiagnostic(vlcHardwareError, "تلاش " + vlcAttempt + ": " + error);
            if (vlcAttempt < 2) initializeVlc(2, sourceError);
            else initializeVlc(3, sourceError);
        } else {
            vlcSoftwareError = appendDiagnostic(vlcSoftwareError, "تلاش " + (vlcAttempt - 2) + ": " + error);
            if (vlcAttempt < 4) initializeVlc(4, sourceError);
            else showBothEnginesFailed(sourceError, vlcHardwareError, vlcSoftwareError);
        }
    }

    private String appendDiagnostic(String current, String next) {
        return current == null || current.isEmpty() ? next : current + "\n" + next;
    }

    private void handleVlcEvent(int eventType, String sourceError) {
        if (vlcPlayer == null || isFinishing()) return;
        if (eventType == MediaPlayer.Event.Playing) {
            loadingIndicator.setVisibility(View.GONE);
            buffering = false;
            errorView.setVisibility(View.GONE);
            String decoderMode = vlcAttempt >= 3 ? "نرم‌افزاری" : "سخت‌افزاری";
            String sourceMode = (vlcAttempt == 2 || vlcAttempt == 4) ? "URI" : "FileDescriptor";
            setEngineLabel("پخش‌کننده · LibVLC " + decoderMode + " · " + sourceMode);
            updatePlaybackUi();
            if (pauseVlcWhenReady) {
                pauseVlcWhenReady = false;
                vlcPlayer.pause();
            } else {
                scheduleHideControls();
            }
        } else if (eventType == MediaPlayer.Event.Paused) {
            buffering = false;
            updatePlaybackUi();
            setControlsVisible(true);
        } else if (eventType == MediaPlayer.Event.Buffering) {
            buffering = true;
            loadingIndicator.setVisibility(View.GONE);
            updatePlaybackUi();
        } else if (eventType == MediaPlayer.Event.EncounteredError) {
            buffering = false;
            loadingIndicator.setVisibility(View.GONE);
            String error = "LibVLC نتوانست جریان رسانه را بخواند یا رمزگشایی کند.";
            onVlcAttemptFailed(sourceError, error);
        } else if (eventType == MediaPlayer.Event.EndReached) {
            buffering = false;
            if (playbackQueue.size() > 1 || repeatEnabled) navigateQueueNext();
            else { updatePlaybackUi(); setControlsVisible(true); }
        }
    }

    private void showBothEnginesFailed(String sourceError, String hardwareError, String softwareError) {
        loadingIndicator.setVisibility(View.GONE);
        errorView.setText(
                "پخش این فایل کامل نشد.\n\n" +
                "Media3: " + sourceError + "\n\n" +
                "LibVLC (رمزگشای سخت‌افزاری): " + hardwareError + "\n\n" +
                "LibVLC (رمزگشای نرم‌افزاری): " + softwareError + "\n\n" +
                "این خطا می‌تواند از دسترسی به فایل، ساختار کانتینر، کدک/پروفایل یا آسیب‌دیدگی فایل باشد. نسخه اصلی فایل تغییری نکرده است."
        );
        errorView.setVisibility(View.VISIBLE);
        setControlsVisible(true);
    }

    private void showFatalScreen(String message) {
        TextView view = new TextView(this);
        view.setText(message);
        view.setTextColor(Color.WHITE);
        view.setTextSize(16);
        view.setGravity(Gravity.CENTER);
        view.setPadding(dp(24), dp(24), dp(24), dp(24));
        view.setBackgroundColor(Color.BLACK);
        setContentView(view);
    }

    private void showSpeedMenu(View anchor) {
        PopupMenu menu = new PopupMenu(this, anchor);
        float[] speeds = new float[]{0.5f, 0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f};
        for (float speed : speeds) {
            String label = String.format(Locale.ROOT, "%.2f×", speed).replaceAll("0+$", "").replaceAll("\\.$", "");
            menu.getMenu().add(label).setOnMenuItemClickListener(item -> {
                setPlaybackSpeed(speed);
                return true;
            });
        }
        menu.show();
    }

    /**
     * The Android LibVLC Java binding exposes MediaPlayer.setRate(float) as void,
     * even though the underlying native libVLC C function has an integer status.
     * Treat a completed Java call as success and only report failure if the JNI
     * call itself throws; never use setRate(...) as a boolean expression.
     */
    private boolean trySetVlcPlaybackRate(float speed) {
        MediaPlayer player = vlcPlayer;
        if (player == null) return false;
        try {
            player.setRate(speed);
            return true;
        } catch (RuntimeException error) {
            android.util.Log.w("VYRA", "LibVLC setRate call failed for " + speed, error);
            return false;
        }
    }

    private void setPlaybackSpeed(float speed) {
        float safeSpeed = Math.max(0.25f, Math.min(8.0f, speed));
        playbackSpeed = safeSpeed;
        if (media3Player != null) media3Player.setPlaybackParameters(new PlaybackParameters(safeSpeed));
        if (vlcPlayer != null && !trySetVlcPlaybackRate(safeSpeed)) {
            playbackSpeed = 1.0f;
            trySetVlcPlaybackRate(1.0f);
            showToast("اعمال سرعت در LibVLC ناموفق بود؛ سرعت عادی انتخاب شد.");
        }
        if (speedButton != null) speedButton.setText("سرعت · " + formatSpeedLabel(playbackSpeed));
        updatePlaybackUi();
    }

    private void toggleAspectMode() {
        zoomed = !zoomed;
        if (playerView != null) {
            playerView.setResizeMode(zoomed
                    ? AspectRatioFrameLayout.RESIZE_MODE_ZOOM
                    : AspectRatioFrameLayout.RESIZE_MODE_FIT);
        }
        if (vlcPlayer != null) {
            // VLC's zero scale preserves the full frame; a slightly larger scale
            // provides a center-crop equivalent for the zoom mode.
            vlcPlayer.setAspectRatio(null);
            vlcPlayer.setScale(zoomed ? 1.12f : 0f);
        }
        if (aspectButton != null) aspectButton.setText(zoomed ? "اندازه · زوم" : "اندازه · فیت");
    }

    private void showTrackInfo() {
        if (media3Player == null && vlcPlayer == null) {
            showInfoDialog("ترک‌های رسانه", "پخش‌کننده هنوز آماده نیست. پس از شروع پخش دوباره تلاش کن.");
            return;
        }
        new androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle("صدا و زیرنویس")
                .setItems(new String[]{"انتخاب ترک صدا", "انتخاب زیرنویس"}, (dialog, which) -> {
                    int type = which == 0 ? C.TRACK_TYPE_AUDIO : C.TRACK_TYPE_TEXT;
                    if (media3Player != null) showMedia3TrackSelector(type);
                    else showVlcTrackSelector(which == 0);
                })
                .setNegativeButton("بستن", null)
                .show();
    }

    private void showMedia3TrackSelector(int trackType) {
        if (media3Player == null) return;
        ArrayList<Media3TrackChoice> choices = new ArrayList<>();
        ArrayList<String> labels = new ArrayList<>();
        boolean subtitle = trackType == C.TRACK_TYPE_TEXT;
        if (subtitle) labels.add("بدون زیرنویس");

        for (Tracks.Group group : media3Player.getCurrentTracks().getGroups()) {
            if (group.getType() != trackType) continue;
            for (int index = 0; index < group.length; index++) {
                if (!group.isTrackSupported(index)) continue;
                Format format = group.getTrackFormat(index);
                String label = format.label;
                if (label == null || label.trim().isEmpty()) label = format.language;
                if (label == null || label.trim().isEmpty()) label = subtitle ? "زیرنویس" : "ترک صدا";
                if (format.channelCount > 0 && !subtitle) label += " · " + format.channelCount + " کانال";
                if (group.isTrackSelected(index)) label = "✓ " + label;
                choices.add(new Media3TrackChoice(group.getMediaTrackGroup(), index));
                labels.add(label);
            }
        }

        if (labels.size() == (subtitle ? 1 : 0)) {
            showInfoDialog(subtitle ? "زیرنویس" : "ترک صدا",
                    subtitle ? "این فایل ترک زیرنویس قابل انتخابی ندارد." : "این فایل ترک صدای قابل انتخابی ندارد.");
            return;
        }

        new androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle(subtitle ? "زیرنویس" : "ترک صدا")
                .setItems(labels.toArray(new String[0]), (dialog, selected) -> {
                    androidx.media3.common.TrackSelectionParameters.Builder builder = media3Player
                            .getTrackSelectionParameters().buildUpon().setTrackTypeDisabled(trackType, false);
                    if (subtitle && selected == 0) {
                        builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true);
                    } else {
                        int choiceIndex = subtitle ? selected - 1 : selected;
                        Media3TrackChoice choice = choices.get(choiceIndex);
                        builder.setOverrideForType(new TrackSelectionOverride(choice.group, choice.trackIndex));
                    }
                    media3Player.setTrackSelectionParameters(builder.build());
                    showToast(subtitle && selected == 0 ? "زیرنویس خاموش شد." : "ترک انتخاب شد.");
                })
                .setNegativeButton("بستن", null)
                .show();
    }

    private void showVlcTrackSelector(boolean audio) {
        if (vlcPlayer == null) return;
        MediaPlayer.TrackDescription[] tracks = audio ? vlcPlayer.getAudioTracks() : vlcPlayer.getSpuTracks();
        ArrayList<Integer> ids = new ArrayList<>();
        ArrayList<String> labels = new ArrayList<>();
        if (!audio) {
            ids.add(-1);
            labels.add(vlcPlayer.getSpuTrack() == -1 ? "✓ بدون زیرنویس" : "بدون زیرنویس");
        }
        if (tracks != null) {
            int selectedId = audio ? vlcPlayer.getAudioTrack() : vlcPlayer.getSpuTrack();
            for (MediaPlayer.TrackDescription track : tracks) {
                if (track == null) continue;
                // LibVLC may include the disabled subtitle track itself.
                if (!audio && track.id == -1) continue;
                String label = track.name == null || track.name.trim().isEmpty()
                        ? (audio ? "ترک صدا" : "زیرنویس") + " " + (ids.size() + 1)
                        : track.name;
                if (track.id == selectedId) label = "✓ " + label;
                ids.add(track.id);
                labels.add(label);
            }
        }
        if (labels.size() == (audio ? 0 : 1)) {
            showInfoDialog(audio ? "ترک صدا" : "زیرنویس",
                    audio ? "این فایل ترک صدای قابل انتخابی ندارد." : "این فایل ترک زیرنویس دیگری ندارد.");
            return;
        }
        new androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle(audio ? "ترک صدا" : "زیرنویس")
                .setItems(labels.toArray(new String[0]), (dialog, selected) -> {
                    int id = ids.get(selected);
                    boolean changed = audio ? vlcPlayer.setAudioTrack(id) : vlcPlayer.setSpuTrack(id);
                    showToast(changed ? "ترک انتخاب شد." : "تغییر ترک توسط فایل‌خوان ممکن نشد.");
                })
                .setNegativeButton("بستن", null)
                .show();
    }

    /**
     * Shows short foreground feedback without assuming the caller is already
     * on Android's main thread. The application context avoids retaining this
     * Activity in a queued callback, and lifecycle checks prevent stale UI work.
     */
    private void showToast(String message) {
        if (TextUtils.isEmpty(message) || finishing || isFinishing() || isDestroyed()) return;

        Runnable display = () -> {
            if (finishing || isFinishing() || isDestroyed()) return;
            Toast.makeText(getApplicationContext(), message, Toast.LENGTH_SHORT).show();
        };

        if (Looper.myLooper() == Looper.getMainLooper()) {
            display.run();
        } else {
            mainHandler.post(display);
        }
    }

    private void showInfoDialog(String title, String message) {
        new androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle(title)
                .setMessage(message)
                .setPositiveButton("باشه", null)
                .show();
    }

    private final class PlayerActionBridge implements VyraPlayerActions {
        @Override public void onBackFromPlayer() { finish(); }
        @Override public void onTogglePlayback() { togglePlayback(); }
        @Override public void onSeekTo(long positionMs) { seekTo(positionMs); setControlsVisible(true); scheduleHideControls(); }
        @Override public void onSetPlaybackSpeed(float speed) { setPlaybackSpeed(speed); }
        @Override public void onSelectDecoder() { showPlaybackEngineMenu(); }
        @Override public void onSelectAudioTrack() {
            if (media3Player != null) showMedia3TrackSelector(C.TRACK_TYPE_AUDIO);
            else showVlcTrackSelector(true);
        }
        @Override public void onSelectSubtitleTrack() {
            if (media3Player != null) showMedia3TrackSelector(C.TRACK_TYPE_TEXT);
            else showVlcTrackSelector(false);
        }
        @Override public void onToggleAspectMode() { toggleAspectMode(); }
        @Override public void onToggleRotation() { toggleRotation(); }
        @Override public void onShowPlaybackInfo() { showPlaybackInfoDialog(); }
        @Override public void onControlsVisibilityChanged(boolean visible) { setControlsVisible(visible); }
        @Override public void onSetControlsLocked(boolean locked) {
            controlsLocked = locked;
            if (playerOverlay != null) playerOverlay.setControlsLocked(locked);
        }
        @Override public void onSetVolumePercent(int percent) { setVolumePercent(percent); }
        @Override public void onSetBrightnessPercent(int percent) { setBrightnessPercent(percent); }
        @Override public void onVideoTransform(float scale, float offsetX, float offsetY) { applyVideoTransform(scale, offsetX, offsetY); }
        @Override public void onResetVideoTransform() { resetVideoTransform(); }
        @Override public void onPictureInPicture() { enterPictureInPicture(); }
        @Override public void onPreviousVideo() { navigateQueuePrevious(); }
        @Override public void onNextVideo() { navigateQueueNext(); }
        @Override public void onSelectQueueItem(int index) { playQueueItem(index); }
        @Override public void onSetRepeatEnabled(boolean enabled) {
            repeatEnabled = enabled;
            if (media3Player != null) media3Player.setRepeatMode(enabled ? Player.REPEAT_MODE_ALL : Player.REPEAT_MODE_OFF);
            updatePlaybackUi();
        }
        @Override public void onSetShuffleEnabled(boolean enabled) {
            shuffleEnabled = enabled;
            if (media3Player != null) media3Player.setShuffleModeEnabled(enabled);
            updatePlaybackUi();
        }
    }

    private void toggleRotation() {
        forcedLandscape = !forcedLandscape;
        setRequestedOrientation(forcedLandscape
                ? ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        setControlsVisible(true);
    }

    private void setVolumePercent(int percent) {
        int target = Math.max(0, Math.min(100, percent));
        AudioManager audio = (AudioManager) getSystemService(AUDIO_SERVICE);
        if (audio == null) return;
        int max = Math.max(1, audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
        int value = Math.max(0, Math.min(max, Math.round(max * target / 100f)));
        try {
            audio.setStreamVolume(AudioManager.STREAM_MUSIC, value, 0);
            currentVolumePercent = target;
        } catch (SecurityException error) {
            showToast("تغییر صدای دستگاه توسط Android محدود شده است.");
        }
        updatePlaybackUi();
    }

    private void setBrightnessPercent(int percent) {
        currentBrightnessPercent = Math.max(1, Math.min(100, percent));
        WindowManager.LayoutParams params = getWindow().getAttributes();
        params.screenBrightness = currentBrightnessPercent / 100f;
        getWindow().setAttributes(params);
        updatePlaybackUi();
    }

    private void applyVideoTransform(float scale, float offsetX, float offsetY) {
        float safeScale = Math.max(1f, Math.min(4f, scale));
        if (playerView != null) {
            playerView.setPivotX(playerView.getWidth() / 2f);
            playerView.setPivotY(playerView.getHeight() / 2f);
            playerView.setScaleX(safeScale);
            playerView.setScaleY(safeScale);
            playerView.setTranslationX(offsetX);
            playerView.setTranslationY(offsetY);
        }
        if (vlcVideoLayout != null) {
            vlcVideoLayout.setPivotX(vlcVideoLayout.getWidth() / 2f);
            vlcVideoLayout.setPivotY(vlcVideoLayout.getHeight() / 2f);
            vlcVideoLayout.setScaleX(safeScale);
            vlcVideoLayout.setScaleY(safeScale);
            vlcVideoLayout.setTranslationX(offsetX);
            vlcVideoLayout.setTranslationY(offsetY);
        }
    }

    private void resetVideoTransform() {
        applyVideoTransform(1f, 0f, 0f);
        zoomed = false;
        if (playerView != null) playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        if (vlcPlayer != null) {
            vlcPlayer.setAspectRatio(null);
            vlcPlayer.setScale(0f);
        }
        if (aspectButton != null) aspectButton.setText("اندازه · فیت");
    }

    private void enterPictureInPicture() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            showToast("تصویر در تصویر در این نسخهٔ Android پشتیبانی نمی‌شود.");
            return;
        }
        try {
            PictureInPictureParams params = new PictureInPictureParams.Builder()
                    .setAspectRatio(new Rational(16, 9))
                    .build();
            enterPictureInPictureMode(params);
        } catch (Exception error) {
            showToast("ورود به حالت تصویر در تصویر ممکن نشد: " + safeMessage(error));
        }
    }

    private void showPlaybackEngineMenu() {
        final boolean media3Active = media3Player != null;
        final boolean vlcActive = vlcPlayer != null;
        if (!media3Active && !vlcActive) {
            showInfoDialog("موتور پخش", "هیچ موتور فعالی برای تغییر وجود ندارد. پس از پایان تلاش فعلی دوباره امتحان کن.");
            return;
        }
        String active = media3Active ? "Media3 (فعال)" : "LibVLC (فعال)";
        String alternative = media3Active ? "تغییر به LibVLC" : "تلاش دوباره با Media3";
        new androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle("موتور پخش")
                .setMessage("موتور فعال: " + active + "\n\nدر صورت ناسازگاری فایل می‌توانی موتور دیگر را امتحان کنی.")
                .setPositiveButton(alternative, (dialog, which) -> {
                    if (media3Active) switchToLibVlcManually(); else switchToMedia3Manually();
                })
                .setNegativeButton("بستن", null)
                .show();
    }

    private void switchToLibVlcManually() {
        if (media3Player == null || isFinishing()) return;
        boolean wasPlaying = media3Player.isPlaying();
        media3ResumePosition = Math.max(0L, media3Player.getCurrentPosition());
        pauseVlcWhenReady = !wasPlaying;
        startVlcFallback("تغییر دستی موتور پخش توسط کاربر");
    }

    private void switchToMedia3Manually() {
        if (media3Player != null || isFinishing()) return;
        boolean wasPlaying = vlcPlayer != null && vlcPlayer.isPlaying();
        media3ResumePosition = Math.max(0L, getCurrentPositionMs());
        releaseVlcEngine();
        if (playerView != null) playerView.setVisibility(View.VISIBLE);
        vlcFallbackStarted = false;
        pauseVlcWhenReady = false;
        startMedia3PlayWhenReady = wasPlaying;
        buffering = true;
        errorView.setVisibility(View.GONE);
        setEngineLabel("در حال تغییر به Media3…");
        setControlsVisible(true);
        startMedia3();
    }

    private void showPlaybackInfoDialog() {
        StringBuilder details = new StringBuilder();
        details.append("موتور: ").append(engineLabel).append("\n")
                .append("مدت: ").append(formatTime(getDurationMs())).append("\n")
                .append("موقعیت: ").append(formatTime(getCurrentPositionMs())).append("\n")
                .append("سرعت: ").append(formatSpeedLabel(playbackSpeed)).append("\n")
                .append("صف پخش: ").append(currentQueueIndex + 1).append(" از ").append(playbackQueue.size());
        if (media3Player != null) {
            details.append("\n\nترک‌های شناسایی‌شده:\n");
            for (Tracks.Group group : media3Player.getCurrentTracks().getGroups()) {
                for (int i = 0; i < group.length; i++) {
                    if (!group.isTrackSupported(i)) continue;
                    Format format = group.getTrackFormat(i);
                    String kind = group.getType() == C.TRACK_TYPE_VIDEO ? "ویدئو"
                            : group.getType() == C.TRACK_TYPE_AUDIO ? "صدا"
                            : group.getType() == C.TRACK_TYPE_TEXT ? "زیرنویس" : "رسانه";
                    details.append("• ").append(kind);
                    if (!TextUtils.isEmpty(format.label)) details.append(": ").append(format.label);
                    if (format.width > 0 && format.height > 0) details.append(" · ").append(format.width).append("×").append(format.height);
                    if (format.frameRate > 0) details.append(" · ").append(String.format(Locale.ROOT, "%.2f fps", format.frameRate));
                    details.append(group.isTrackSelected(i) ? " · فعال" : "").append("\n");
                }
            }
        }
        showInfoDialog("اطلاعات پخش", details.toString());
    }

    private void playQueueItem(int index) {
        if (index < 0 || index >= playbackQueue.size()) return;
        currentQueueIndex = index;
        QueueEntry entry = playbackQueue.get(index);
        mediaUri = entry.uri;
        mediaTitle = entry.title;
        media3ResumePosition = 0L;
        if (playerOverlay != null) playerOverlay.updateTitle(mediaTitle);
        if (media3Player != null) {
            media3Player.seekTo(index, 0L);
            media3Player.play();
        } else {
            buffering = true;
            updatePlaybackUi();
            releaseVlcEngine();
            initializeVlc(1, media3Error);
        }
        setControlsVisible(true);
        scheduleHideControls();
        updatePlaybackUi();
    }

    private void navigateQueueNext() {
        if (playbackQueue.size() <= 1) {
            if (repeatEnabled && !playbackQueue.isEmpty()) playQueueItem(0);
            else setControlsVisible(true);
            return;
        }
        if (media3Player != null) {
            if (media3Player.hasNextMediaItem() || repeatEnabled) {
                media3Player.seekToNextMediaItem();
                media3Player.play();
            } else setControlsVisible(true);
            return;
        }
        int next;
        if (shuffleEnabled) {
            next = currentQueueIndex;
            if (playbackQueue.size() > 1) {
                Random random = new Random();
                while (next == currentQueueIndex) next = random.nextInt(playbackQueue.size());
            }
        } else if (currentQueueIndex + 1 < playbackQueue.size()) {
            next = currentQueueIndex + 1;
        } else if (repeatEnabled) {
            next = 0;
        } else {
            setControlsVisible(true);
            return;
        }
        playQueueItem(next);
    }

    private void navigateQueuePrevious() {
        if (getCurrentPositionMs() > 3000L) {
            seekTo(0L);
            return;
        }
        if (playbackQueue.size() <= 1) return;
        if (media3Player != null) {
            if (media3Player.hasPreviousMediaItem() || repeatEnabled) {
                media3Player.seekToPreviousMediaItem();
                media3Player.play();
            }
            return;
        }
        int previous = currentQueueIndex > 0 ? currentQueueIndex - 1 : (repeatEnabled ? playbackQueue.size() - 1 : -1);
        if (previous >= 0) playQueueItem(previous);
    }

    private static final class Media3TrackChoice {
        final androidx.media3.common.TrackGroup group;
        final int trackIndex;
        Media3TrackChoice(androidx.media3.common.TrackGroup group, int trackIndex) {
            this.group = group;
            this.trackIndex = trackIndex;
        }
    }

    private void togglePlayback() {
        if (media3Player != null) {
            if (media3Player.isPlaying()) media3Player.pause(); else media3Player.play();
        } else if (vlcPlayer != null) {
            if (vlcPlayer.isPlaying()) vlcPlayer.pause(); else vlcPlayer.play();
            updatePlaybackUi();
        }
        setControlsVisible(true);
        scheduleHideControls();
    }

    private void seekBy(long deltaMs) {
        seekTo(Math.max(0L, getCurrentPositionMs() + deltaMs));
    }

    private void seekTo(long positionMs) {
        long duration = getDurationMs();
        long bounded = duration > 0L ? Math.max(0L, Math.min(duration, positionMs)) : Math.max(0L, positionMs);
        if (media3Player != null) media3Player.seekTo(bounded);
        else if (vlcPlayer != null && vlcPlayer.isSeekable()) vlcPlayer.setTime(bounded);
        updateProgressUi();
    }

    private long getCurrentPositionMs() {
        if (media3Player != null) return Math.max(0L, media3Player.getCurrentPosition());
        if (vlcPlayer != null) return Math.max(0L, vlcPlayer.getTime());
        return 0L;
    }

    private long getDurationMs() {
        if (media3Player != null) return Math.max(0L, media3Player.getDuration());
        if (vlcPlayer != null) return Math.max(0L, vlcPlayer.getLength());
        return 0L;
    }

    private boolean isActivelyPlaying() {
        return media3Player != null ? media3Player.isPlaying() : (vlcPlayer != null && vlcPlayer.isPlaying());
    }

    private void updateProgressUi() {
        updatePlaybackUi();
    }

    private void updatePlaybackUi() {
        refreshPlayerOverlay();
    }

    private void refreshPlayerOverlay() {
        if (playerOverlay == null || finishing || isFinishing()) return;
        long position = getCurrentPositionMs();
        long duration = getDurationMs();
        boolean seekable = media3Player != null
                ? media3Player.isCurrentMediaItemSeekable()
                : vlcPlayer != null && vlcPlayer.isSeekable();
        AudioManager audio = (AudioManager) getSystemService(AUDIO_SERVICE);
        int maxVolume = audio == null ? 1 : Math.max(1, audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
        int volume = audio == null ? currentVolumePercent
                : Math.round(audio.getStreamVolume(AudioManager.STREAM_MUSIC) * 100f / maxVolume);
        android.view.WindowManager.LayoutParams windowParams = getWindow().getAttributes();
        int brightness = windowParams.screenBrightness < 0f
                ? currentBrightnessPercent
                : Math.round(windowParams.screenBrightness * 100f);
        boolean canPrevious = playbackQueue.size() > 1 && (media3Player != null
                ? (media3Player.hasPreviousMediaItem() || repeatEnabled)
                : (currentQueueIndex > 0 || repeatEnabled || shuffleEnabled));
        boolean canNext = playbackQueue.size() > 1 && (media3Player != null
                ? (media3Player.hasNextMediaItem() || repeatEnabled)
                : (currentQueueIndex < playbackQueue.size() - 1 || repeatEnabled || shuffleEnabled));
        playerOverlay.updatePlayback(
                position, duration, isActivelyPlaying(), buffering, engineLabel,
                playbackSpeed, seekable, canPrevious, canNext,
                repeatEnabled, shuffleEnabled,
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.O,
                volume, brightness, playbackQueueTitles, currentQueueIndex
        );
    }

    private void setEngineLabel(String label) {
        engineLabel = label == null ? "VYRA Player" : label;
        if (engineView != null) engineView.setText(engineLabel);
        updatePlaybackUi();
    }

    private String formatSpeedLabel(float speed) {
        return String.format(Locale.ROOT, "%.2f", speed).replaceAll("0+$", "").replaceAll("\\.$", "") + "×";
    }

    private void setControlsVisible(boolean visible) {
        controlsVisible = visible;
        if (playerOverlay != null) playerOverlay.setControlsVisible(visible);
        if (topBar != null) topBar.setVisibility(visible ? View.VISIBLE : View.GONE);
        if (bottomPanel != null) bottomPanel.setVisibility(visible ? View.VISIBLE : View.GONE);
        syncSystemBars(visible);
        if (visible) {
            mainHandler.removeCallbacks(hideControlsRunnable);
            scheduleHideControls();
        } else {
            mainHandler.removeCallbacks(hideControlsRunnable);
        }
    }

    private void syncSystemBars(boolean visible) {
        View decor = getWindow().getDecorView();
        int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE;
        if (!visible) {
            flags |= View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
        }
        decor.setSystemUiVisibility(flags);
    }

    private void scheduleHideControls() {
        mainHandler.removeCallbacks(hideControlsRunnable);
        if (isActivelyPlaying()) mainHandler.postDelayed(hideControlsRunnable, CONTROL_HIDE_DELAY_MS);
    }

    private TextView controlText(String text, int sizeSp, String description) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextColor(Color.WHITE);
        view.setTextSize(sizeSp);
        view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        view.setGravity(Gravity.CENTER);
        view.setContentDescription(description);
        view.setBackground(roundBackground(0x2AFFFFFF, dp(17), 0x26FFFFFF));
        view.setClickable(true);
        view.setFocusable(true);
        return view;
    }

    private TextView smallAction(String text) {
        TextView view = controlText(text, 11, text);
        view.setTextColor(0xFFE7EEF5);
        view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        view.setBackground(roundBackground(0x24FFFFFF, dp(12), 0x24FFFFFF));
        return view;
    }

    private TextView timeLabel(String text) {
        TextView label = new TextView(this);
        label.setText(text);
        label.setTextColor(0xFFE7EDF4);
        label.setTextSize(11);
        label.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
        label.setTypeface(Typeface.MONOSPACE);
        return label;
    }

    private GradientDrawable glassBackground(int color, float radius) {
        return roundBackground(color, radius, COLOR_GLASS_BORDER);
    }

    private GradientDrawable roundBackground(int color, float radius, int strokeColor) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(radius);
        drawable.setStroke(dp(1), strokeColor);
        return drawable;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private String formatTime(long milliseconds) {
        long seconds = Math.max(0L, milliseconds / 1000L);
        long hours = seconds / 3600L;
        long minutes = (seconds % 3600L) / 60L;
        long remainder = seconds % 60L;
        return hours > 0L
                ? String.format(Locale.ROOT, "%d:%02d:%02d", hours, minutes, remainder)
                : String.format(Locale.ROOT, "%02d:%02d", minutes, remainder);
    }

    private String describeMedia3Error(PlaybackException error) {
        if (error == null) return "Media3 خطای نامشخص گزارش کرد.";
        String message = safeMessage(error);
        return "کد " + error.errorCode + " · " + message;
    }

    private String safeMessage(Throwable error) {
        String message = error == null ? null : error.getLocalizedMessage();
        return message == null || message.trim().isEmpty() ? "خطای نامشخص" : message;
    }

    private void releaseVlcEngine() {
        if (vlcPlayer != null) {
            try { vlcPlayer.setEventListener(null); } catch (Exception ignored) {}
            try { vlcPlayer.detachViews(); } catch (Exception ignored) {}
            vlcPlayer.release();
            vlcPlayer = null;
        }
        if (libVLC != null) {
            libVLC.release();
            libVLC = null;
        }
        if (vlcAssetDescriptor != null) {
            try { vlcAssetDescriptor.close(); } catch (Exception ignored) {}
            vlcAssetDescriptor = null;
        }
        if (vlcVideoLayout != null) {
            root.removeView(vlcVideoLayout);
            vlcVideoLayout = null;
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        if (isInPictureInPictureMode) {
            mainHandler.removeCallbacks(hideControlsRunnable);
            if (playerOverlay != null) playerOverlay.setControlsVisible(false);
            syncSystemBars(false);
        } else if (playerOverlay != null && !finishing) {
            setControlsVisible(true);
        }
    }

    @Override protected void onPause() {
        boolean inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode();
        resumeAfterPause = !inPip && isActivelyPlaying();
        if (!inPip && media3Player != null) media3Player.pause();
        if (!inPip && vlcPlayer != null && vlcPlayer.isPlaying()) vlcPlayer.pause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        // Resume only when playback was active before Android paused this Activity.
        // A user-paused video must remain paused after returning from another screen.
        if (resumeAfterPause) {
            if (media3Player != null && media3Player.getPlaybackState() == Player.STATE_READY) {
                media3Player.play();
            } else if (vlcPlayer != null) {
                vlcPlayer.play();
            }
        }
        resumeAfterPause = false;
        updatePlaybackUi();
    }

    @Override protected void onDestroy() {
        finishing = true;
        mainHandler.removeCallbacksAndMessages(null);
        if (media3Player != null) {
            try { playerView.setPlayer(null); } catch (Exception ignored) {}
            media3Player.release();
            media3Player = null;
        }
        releaseVlcEngine();
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        super.onDestroy();
    }
}
