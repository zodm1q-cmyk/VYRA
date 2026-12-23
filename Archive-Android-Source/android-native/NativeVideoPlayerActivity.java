package com.vyra.archive;

import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;

import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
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

/** Native dual-engine player: Media3 first, LibVLC fallback for unsupported media. */
@UnstableApi
public final class NativeVideoPlayerActivity extends AppCompatActivity {
    public static final String EXTRA_URI = "com.vyra.archive.extra.MEDIA_URI";
    public static final String EXTRA_TITLE = "com.vyra.archive.extra.MEDIA_TITLE";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private PlayerView playerView;
    private TextView errorView;
    private TextView titleView;
    private ExoPlayer media3Player;
    private LibVLC libVLC;
    private MediaPlayer vlcPlayer;
    private VLCVideoLayout vlcVideoLayout;
    private LinearLayout vlcControls;
    private Button vlcPlayButton;
    private SeekBar vlcSeekBar;
    private TextView vlcCurrentTime;
    private TextView vlcDuration;
    private Uri mediaUri;
    private String mediaTitle;
    private boolean vlcFallbackAttempted;
    private boolean userSeeking;
    private long media3ResumePosition;

    private final Runnable vlcProgressUpdater = new Runnable() {
        @Override public void run() {
            updateVlcProgress();
            if (vlcPlayer != null && !isFinishing()) mainHandler.postDelayed(this, 500L);
        }
    };

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.BLACK);
        getWindow().setNavigationBarColor(Color.BLACK);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        String uriValue = getIntent().getStringExtra(EXTRA_URI);
        mediaTitle = getIntent().getStringExtra(EXTRA_TITLE);
        if (uriValue == null || uriValue.trim().isEmpty()) {
            showFatalScreen("نشانی فایل ویدئو معتبر نیست.");
            return;
        }
        mediaUri = Uri.parse(uriValue);
        if (!"content".equalsIgnoreCase(mediaUri.getScheme())) {
            showFatalScreen("فایل هارد با نشانی SAF معتبر در دسترس نیست.");
            return;
        }
        if (mediaTitle == null || mediaTitle.trim().isEmpty()) mediaTitle = "VYRA";

        buildBaseUi();
        startMedia3();
    }

    private void buildBaseUi() {
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        playerView = new PlayerView(this);
        playerView.setUseController(true);
        playerView.setControllerAutoShow(true);
        playerView.setControllerShowTimeoutMs(3500);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS);
        playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        root.addView(playerView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        Button backButton = new Button(this);
        backButton.setText("×");
        backButton.setTextSize(24);
        backButton.setTextColor(Color.WHITE);
        backButton.setAllCaps(false);
        backButton.setBackground(roundBackground(0x99000000, dp(24)));
        backButton.setOnClickListener(v -> finish());
        FrameLayout.LayoutParams backParams = new FrameLayout.LayoutParams(dp(48), dp(48), Gravity.TOP | Gravity.START);
        backParams.setMargins(dp(12), dp(12), dp(8), dp(8));
        root.addView(backButton, backParams);

        titleView = new TextView(this);
        titleView.setText(mediaTitle);
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(14);
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        titleView.setGravity(Gravity.CENTER_VERTICAL);
        titleView.setPadding(dp(12), dp(8), dp(12), dp(8));
        titleView.setBackground(roundBackground(0x99000000, dp(12)));
        FrameLayout.LayoutParams titleParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, dp(40), Gravity.TOP);
        titleParams.setMargins(dp(68), dp(16), dp(16), 0);
        root.addView(titleView, titleParams);

        errorView = new TextView(this);
        errorView.setTextColor(Color.WHITE);
        errorView.setTextSize(14);
        errorView.setGravity(Gravity.CENTER);
        errorView.setPadding(dp(20), dp(16), dp(20), dp(16));
        errorView.setBackground(roundBackground(0xDD171717, dp(16)));
        errorView.setVisibility(View.GONE);
        FrameLayout.LayoutParams errorParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        errorParams.setMargins(dp(24), dp(70), dp(24), dp(90));
        root.addView(errorView, errorParams);
        setContentView(root);
    }

    private void startMedia3() {
        try {
            DefaultRenderersFactory renderersFactory = new DefaultRenderersFactory(this)
                    .setEnableDecoderFallback(true);
            media3Player = new ExoPlayer.Builder(this, renderersFactory).build();
            playerView.setPlayer(media3Player);
            media3Player.addListener(new Player.Listener() {
                @Override public void onPlayerError(PlaybackException error) {
                    startVlcFallback(safeMessage(error));
                }
                @Override public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_READY) errorView.setVisibility(View.GONE);
                }
            });
            MediaMetadata metadata = new MediaMetadata.Builder().setTitle(mediaTitle).build();
            media3Player.setMediaItem(new MediaItem.Builder().setUri(mediaUri).setMediaMetadata(metadata).build());
            media3Player.prepare();
            media3Player.play();
        } catch (Exception error) {
            startVlcFallback("راه‌اندازی Media3 ناموفق بود: " + safeMessage(error));
        }
    }

    private void startVlcFallback(String media3Error) {
        if (vlcFallbackAttempted || isFinishing()) return;
        vlcFallbackAttempted = true;
        if (media3Player != null) {
            media3ResumePosition = Math.max(0L, media3Player.getCurrentPosition());
            media3Player.release();
            media3Player = null;
        }
        playerView.setPlayer(null);
        playerView.setVisibility(View.GONE);
        errorView.setText("رمزگشای اصلی این فایل را نپذیرفت؛ موتور سازگارتر در حال امتحان است…");
        errorView.setVisibility(View.VISIBLE);
        try {
            vlcVideoLayout = new VLCVideoLayout(this);
            root.addView(vlcVideoLayout, 0, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            buildVlcControls();

            ArrayList<String> options = new ArrayList<>(Arrays.asList(
                    "--avcodec-hw=any",
                    "--file-caching=1200",
                    "--network-caching=1200"
            ));
            libVLC = new LibVLC(getApplicationContext(), options);
            vlcPlayer = new MediaPlayer(libVLC);
            vlcPlayer.attachViews(vlcVideoLayout, null, true, false);
            vlcPlayer.setEventListener(event -> runOnUiThread(() -> handleVlcEvent(event.type, media3Error)));
            Media media = new Media(libVLC, mediaUri);
            vlcPlayer.setMedia(media);
            media.release();
            vlcPlayer.play();
            if (media3ResumePosition > 0L) {
                mainHandler.postDelayed(() -> {
                    if (vlcPlayer != null && vlcPlayer.isSeekable()) vlcPlayer.setTime(media3ResumePosition);
                }, 900L);
            }
            mainHandler.removeCallbacks(vlcProgressUpdater);
            mainHandler.post(vlcProgressUpdater);
        } catch (Exception vlcError) {
            showBothEnginesFailed(media3Error, safeMessage(vlcError));
        }
    }

    private void handleVlcEvent(int eventType, String media3Error) {
        if (vlcPlayer == null || isFinishing()) return;
        if (eventType == MediaPlayer.Event.Playing) {
            errorView.setVisibility(View.GONE);
            updateVlcPlayButton();
        } else if (eventType == MediaPlayer.Event.Paused) {
            updateVlcPlayButton();
        } else if (eventType == MediaPlayer.Event.EncounteredError) {
            showBothEnginesFailed(media3Error, "LibVLC نیز نتوانست این فایل را رمزگشایی کند.");
        } else if (eventType == MediaPlayer.Event.EndReached) {
            updateVlcPlayButton();
        }
    }

    private void buildVlcControls() {
        vlcControls = new LinearLayout(this);
        vlcControls.setOrientation(LinearLayout.VERTICAL);
        vlcControls.setPadding(dp(14), dp(10), dp(14), dp(10));
        vlcControls.setBackground(roundBackground(0xDD101010, dp(14)));

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        vlcPlayButton = new Button(this);
        vlcPlayButton.setText("پخش");
        vlcPlayButton.setAllCaps(false);
        vlcPlayButton.setTextColor(Color.WHITE);
        vlcPlayButton.setBackground(roundBackground(0xFF303030, dp(10)));
        vlcPlayButton.setOnClickListener(v -> {
            if (vlcPlayer == null) return;
            if (vlcPlayer.isPlaying()) vlcPlayer.pause(); else vlcPlayer.play();
            updateVlcPlayButton();
        });
        row.addView(vlcPlayButton, new LinearLayout.LayoutParams(dp(76), dp(42)));
        vlcCurrentTime = timeLabel();
        row.addView(vlcCurrentTime, new LinearLayout.LayoutParams(dp(62), dp(42)));
        vlcSeekBar = new SeekBar(this);
        vlcSeekBar.setMax(1000);
        row.addView(vlcSeekBar, new LinearLayout.LayoutParams(0, dp(42), 1f));
        vlcDuration = timeLabel();
        row.addView(vlcDuration, new LinearLayout.LayoutParams(dp(62), dp(42)));
        vlcSeekBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                if (fromUser && vlcCurrentTime != null) {
                    long duration = vlcPlayer == null ? 0L : Math.max(0L, vlcPlayer.getLength());
                    vlcCurrentTime.setText(formatTime(duration * progress / 1000L));
                }
            }
            @Override public void onStartTrackingTouch(SeekBar bar) { userSeeking = true; }
            @Override public void onStopTrackingTouch(SeekBar bar) {
                userSeeking = false;
                if (vlcPlayer != null && vlcPlayer.isSeekable()) {
                    long duration = Math.max(0L, vlcPlayer.getLength());
                    vlcPlayer.setTime(duration * bar.getProgress() / 1000L);
                }
            }
        });
        vlcControls.addView(row);
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        params.setMargins(dp(14), 0, dp(14), dp(18));
        root.addView(vlcControls, params);
    }

    private TextView timeLabel() {
        TextView label = new TextView(this);
        label.setTextColor(Color.WHITE);
        label.setTextSize(11);
        label.setGravity(Gravity.CENTER);
        label.setText("00:00");
        return label;
    }

    private void updateVlcProgress() {
        if (vlcPlayer == null || vlcSeekBar == null) return;
        long duration = Math.max(0L, vlcPlayer.getLength());
        long position = Math.max(0L, vlcPlayer.getTime());
        if (vlcDuration != null) vlcDuration.setText(formatTime(duration));
        if (vlcCurrentTime != null && !userSeeking) vlcCurrentTime.setText(formatTime(position));
        if (!userSeeking && duration > 0L) {
            vlcSeekBar.setProgress((int) Math.min(1000L, position * 1000L / duration));
        }
        updateVlcPlayButton();
    }

    private void updateVlcPlayButton() {
        if (vlcPlayButton != null) vlcPlayButton.setText(vlcPlayer != null && vlcPlayer.isPlaying() ? "مکث" : "پخش");
    }

    private void showBothEnginesFailed(String media3Error, String vlcError) {
        errorView.setText("پخش این فایل با هر دو موتور ناموفق بود.\n\nMedia3: " + media3Error + "\n\nLibVLC: " + vlcError
                + "\n\nممکن است کدک/پروفایل فایل توسط دستگاه پشتیبانی نشود یا فایل آسیب دیده باشد.");
        errorView.setVisibility(View.VISIBLE);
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

    private String safeMessage(Throwable error) {
        String message = error == null ? null : error.getLocalizedMessage();
        return message == null || message.trim().isEmpty() ? "خطای نامشخص" : message;
    }

    private String formatTime(long milliseconds) {
        long seconds = Math.max(0L, milliseconds / 1000L);
        long hours = seconds / 3600L;
        long minutes = (seconds % 3600L) / 60L;
        long remainder = seconds % 60L;
        return hours > 0L ? String.format(java.util.Locale.ROOT, "%d:%02d:%02d", hours, minutes, remainder)
                : String.format(java.util.Locale.ROOT, "%02d:%02d", minutes, remainder);
    }

    private GradientDrawable roundBackground(int color, float radius) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(radius);
        return drawable;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override protected void onStop() {
        if (media3Player != null) media3Player.pause();
        if (vlcPlayer != null && vlcPlayer.isPlaying()) vlcPlayer.pause();
        super.onStop();
    }

    @Override protected void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        if (media3Player != null) {
            playerView.setPlayer(null);
            media3Player.release();
            media3Player = null;
        }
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
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        super.onDestroy();
    }
}
