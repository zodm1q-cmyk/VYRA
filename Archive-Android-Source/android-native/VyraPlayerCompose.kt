/*
 * VYRA's Compose player surface, adapted from the UI architecture and interaction
 * patterns in NextPlayer (https://github.com/anilbeesetti/nextplayer).
 * Upstream license: GPL-3.0. See third_party/nextplayer/NOTICE.md and
 * third_party/nextplayer/LICENSE-GPL-3.0.txt.
 *
 * This file intentionally talks only to VyraPlayerActions. Media3/LibVLC remain
 * owned by NativeVideoPlayerActivity, so the same UI survives engine fallback.
 */
package com.vyra.archive

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.AspectRatio
import androidx.compose.material.icons.filled.AudioFile
import androidx.compose.material.icons.filled.Brightness6
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.FitScreen
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.LockOpen
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PictureInPictureAlt
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.QueueMusic
import androidx.compose.material.icons.filled.Repeat
import androidx.compose.material.icons.filled.Replay10
import androidx.compose.material.icons.filled.Shuffle
import androidx.compose.material.icons.filled.ScreenRotation
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.SkipPrevious
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.Subtitles
import androidx.compose.material.icons.filled.VolumeUp
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.platform.ComposeView
import android.widget.FrameLayout
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

private val VyraAccent = Color(0xFFB7C7FF)
private val VyraGlass = Color(0xB91B2029)
private val VyraGlassLight = Color(0x4DFFFFFF)
private val VyraText = Color(0xFFF6F8FC)
private val VyraMuted = Color(0xFFC1CAD6)

/** Snapshot supplied by the existing Java playback activity. */
data class VyraPlayerUiState(
    val title: String = "VYRA",
    val engineLabel: String = "در حال آماده‌سازی پخش‌کننده",
    val positionMs: Long = 0L,
    val durationMs: Long = 0L,
    val isPlaying: Boolean = false,
    val isBuffering: Boolean = true,
    val speed: Float = 1.0f,
    val seekable: Boolean = false,
    val canPrevious: Boolean = false,
    val canNext: Boolean = false,
    val repeatEnabled: Boolean = false,
    val shuffleEnabled: Boolean = false,
    val controlsVisible: Boolean = true,
    val controlsLocked: Boolean = false,
    val pipSupported: Boolean = false,
    val volumePercent: Int = 50,
    val brightnessPercent: Int = 65,
    val playlistTitles: List<String> = emptyList(),
    val currentQueueIndex: Int = 0,
)

/** The small port between the NextPlayer-style UI and VYRA's existing engines. */
interface VyraPlayerActions {
    fun onBackFromPlayer()
    fun onTogglePlayback()
    fun onSeekTo(positionMs: Long)
    fun onSetPlaybackSpeed(speed: Float)
    fun onSelectDecoder()
    fun onSelectAudioTrack()
    fun onSelectSubtitleTrack()
    fun onToggleAspectMode()
    fun onToggleRotation()
    fun onShowPlaybackInfo()
    fun onControlsVisibilityChanged(visible: Boolean)
    fun onSetControlsLocked(locked: Boolean)
    fun onSetVolumePercent(percent: Int)
    fun onSetBrightnessPercent(percent: Int)
    fun onVideoTransform(scale: Float, offsetX: Float, offsetY: Float)
    fun onResetVideoTransform()
    fun onPictureInPicture()
    fun onPreviousVideo()
    fun onNextVideo()
    fun onSelectQueueItem(index: Int)
    fun onSetRepeatEnabled(enabled: Boolean)
    fun onSetShuffleEnabled(enabled: Boolean)
}

/** Transparent native overlay; the video surface remains below this view. */
class VyraPlayerOverlayView(
    context: Context,
    private val actions: VyraPlayerActions,
) : FrameLayout(context) {
    private val state = mutableStateOf(VyraPlayerUiState())
    private val composeView = ComposeView(context)

    init {
        setBackgroundColor(android.graphics.Color.TRANSPARENT)
        composeView.setBackgroundColor(android.graphics.Color.TRANSPARENT)
        composeView.setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnViewTreeLifecycleDestroyed)
        addView(
            composeView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )
        composeView.setContent {
            MaterialTheme(
                colorScheme = darkColorScheme(
                    primary = VyraAccent,
                    onPrimary = Color(0xFF101722),
                    surface = Color(0xFF151A22),
                    onSurface = VyraText,
                    secondary = Color(0xFF9BAAC2),
                ),
            ) {
                VyraPlayerScreen(state = state.value, actions = actions)
            }
        }
    }

    fun updateTitle(title: String) {
        state.value = state.value.copy(title = title.ifBlank { "VYRA" })
    }

    fun updatePlayback(
        positionMs: Long,
        durationMs: Long,
        isPlaying: Boolean,
        isBuffering: Boolean,
        engineLabel: String,
        speed: Float,
        seekable: Boolean,
        canPrevious: Boolean,
        canNext: Boolean,
        repeatEnabled: Boolean,
        shuffleEnabled: Boolean,
        pipSupported: Boolean,
        volumePercent: Int,
        brightnessPercent: Int,
        playlistTitles: List<String>,
        currentQueueIndex: Int,
    ) {
        val old = state.value
        val stableTitles = if (old.playlistTitles == playlistTitles) old.playlistTitles else playlistTitles.toList()
        state.value = old.copy(
            positionMs = positionMs.coerceAtLeast(0L),
            durationMs = durationMs.coerceAtLeast(0L),
            isPlaying = isPlaying,
            isBuffering = isBuffering,
            engineLabel = engineLabel,
            speed = speed.coerceIn(0.25f, 8.0f),
            seekable = seekable,
            canPrevious = canPrevious,
            canNext = canNext,
            repeatEnabled = repeatEnabled,
            shuffleEnabled = shuffleEnabled,
            pipSupported = pipSupported,
            volumePercent = volumePercent.coerceIn(0, 100),
            brightnessPercent = brightnessPercent.coerceIn(1, 100),
            playlistTitles = stableTitles,
            currentQueueIndex = currentQueueIndex.coerceAtLeast(0),
        )
    }

    fun setControlsVisible(visible: Boolean) {
        state.value = state.value.copy(controlsVisible = visible)
    }

    fun setControlsLocked(locked: Boolean) {
        state.value = state.value.copy(controlsLocked = locked)
    }
}

private enum class PlayerSheet { NONE, MORE, SPEED, PLAYLIST }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun VyraPlayerScreen(
    state: VyraPlayerUiState,
    actions: VyraPlayerActions,
) {
    var sheet by remember { mutableStateOf(PlayerSheet.NONE) }
    var remainingTime by remember { mutableStateOf(false) }
    var seekPreview by remember { mutableLongStateOf(-1L) }
    var seekFeedback by remember { mutableStateOf("") }
    var volumeFeedback by remember { mutableIntStateOf(-1) }
    var brightnessFeedback by remember { mutableIntStateOf(-1) }
    var locked by remember { mutableStateOf(state.controlsLocked) }
    var transformResetKey by remember { mutableIntStateOf(0) }
    var speedBeforeLongPress by remember { mutableFloatStateOf(state.speed) }
    var longPressActive by remember { mutableStateOf(false) }

    LaunchedEffect(state.controlsLocked) { locked = state.controlsLocked }
    LaunchedEffect(seekFeedback) {
        if (seekFeedback.isNotEmpty()) {
            delay(850L)
            seekFeedback = ""
        }
    }
    LaunchedEffect(volumeFeedback, brightnessFeedback) {
        if (volumeFeedback >= 0 || brightnessFeedback >= 0) {
            delay(900L)
            volumeFeedback = -1
            brightnessFeedback = -1
        }
    }

    BackHandler(enabled = sheet != PlayerSheet.NONE) { sheet = PlayerSheet.NONE }

    Box(modifier = Modifier.fillMaxSize()) {
        PlayerGestureSurface(
            modifier = Modifier.fillMaxSize(),
            locked = locked,
            state = state,
            onTap = {
                if (!locked) actions.onControlsVisibilityChanged(!state.controlsVisible)
            },
            onDoubleTap = { x, width ->
                if (!locked && state.seekable) {
                    val delta = if (x < width / 2f) -10_000L else 10_000L
                    actions.onSeekTo((state.positionMs + delta).coerceIn(0L, max(0L, state.durationMs)))
                    seekFeedback = if (delta < 0L) "۱۰− ثانیه" else "۱۰+ ثانیه"
                    actions.onControlsVisibilityChanged(true)
                }
            },
            onLongPress = {
                if (!locked && state.isPlaying && !longPressActive) {
                    speedBeforeLongPress = state.speed
                    longPressActive = true
                    actions.onSetPlaybackSpeed(max(2.0f, state.speed))
                }
            },
            onLongPressRelease = {
                if (longPressActive) {
                    longPressActive = false
                    actions.onSetPlaybackSpeed(speedBeforeLongPress)
                }
            },
            onSeekPreview = { preview -> seekPreview = preview },
            transformResetKey = transformResetKey,
            onSeekCommit = { position ->
                seekPreview = -1L
                actions.onSeekTo(position)
                actions.onControlsVisibilityChanged(true)
            },
            onVerticalGesture = { leftSide, percent ->
                if (leftSide) {
                    brightnessFeedback = percent
                    volumeFeedback = -1
                    actions.onSetBrightnessPercent(percent)
                } else {
                    volumeFeedback = percent
                    brightnessFeedback = -1
                    actions.onSetVolumePercent(percent)
                }
            },
            onTransform = { scale, x, y -> actions.onVideoTransform(scale, x, y) },
        )

        if (state.isBuffering) {
            CircularProgressIndicator(
                modifier = Modifier.align(Alignment.Center).size(42.dp),
                color = VyraAccent,
                strokeWidth = 3.dp,
            )
        }

        AnimatedVisibility(
            visible = state.controlsVisible && !locked,
            modifier = Modifier.align(Alignment.TopCenter),
            enter = fadeIn(tween(160)) + slideInVertically(tween(180, easing = FastOutSlowInEasing)) { -it / 2 },
            exit = fadeOut(tween(160)) + slideOutVertically(tween(180, easing = FastOutSlowInEasing)) { -it / 2 },
        ) {
            TopControls(
                state = state,
                onBack = actions::onBackFromPlayer,
                onPlaylist = { sheet = PlayerSheet.PLAYLIST },
                onDecoder = actions::onSelectDecoder,
                onAudio = actions::onSelectAudioTrack,
                onSubtitle = actions::onSelectSubtitleTrack,
                onMore = { sheet = PlayerSheet.MORE },
            )
        }

        AnimatedVisibility(
            visible = state.controlsVisible && !locked,
            modifier = Modifier.align(Alignment.Center),
            enter = fadeIn(tween(130)),
            exit = fadeOut(tween(130)),
        ) {
            MiddleControls(
                canPrevious = state.canPrevious,
                canNext = state.canNext,
                isPlaying = state.isPlaying,
                onPrevious = actions::onPreviousVideo,
                onToggle = actions::onTogglePlayback,
                onNext = actions::onNextVideo,
            )
        }

        AnimatedVisibility(
            visible = state.controlsVisible && !locked,
            modifier = Modifier.align(Alignment.BottomCenter),
            enter = fadeIn(tween(160)) + slideInVertically(tween(180, easing = FastOutSlowInEasing)) { it / 2 },
            exit = fadeOut(tween(160)) + slideOutVertically(tween(180, easing = FastOutSlowInEasing)) { it / 2 },
        ) {
            BottomControls(
                state = state,
                displayedPosition = seekPreview.takeIf { it >= 0L } ?: state.positionMs,
                remainingTime = remainingTime,
                onToggleTime = { remainingTime = !remainingTime },
                onSeek = { seekPreview = it },
                onSeekFinished = {
                    if (seekPreview >= 0L) actions.onSeekTo(seekPreview)
                    seekPreview = -1L
                },
                onLock = {
                    locked = true
                    actions.onSetControlsLocked(true)
                    actions.onControlsVisibilityChanged(false)
                },
                onScale = actions::onToggleAspectMode,
                onRotate = actions::onToggleRotation,
                onSpeed = { sheet = PlayerSheet.SPEED },
                onRepeat = { actions.onSetRepeatEnabled(!state.repeatEnabled) },
                onShuffle = { actions.onSetShuffleEnabled(!state.shuffleEnabled) },
                onPip = actions::onPictureInPicture,
                onResetZoom = {
                    transformResetKey++
                    actions.onResetVideoTransform()
                },
            )
        }

        if (locked) {
            VyraPlayerButton(
                modifier = Modifier.align(Alignment.TopCenter).padding(top = 18.dp),
                onClick = {
                    locked = false
                    actions.onSetControlsLocked(false)
                    actions.onControlsVisibilityChanged(true)
                },
                containerColor = VyraGlass,
            ) {
                Icon(Icons.Default.Lock, contentDescription = "بازکردن قفل", modifier = Modifier.size(24.dp))
            }
        }

        AnimatedVisibility(
            visible = seekFeedback.isNotEmpty(),
            modifier = Modifier.align(Alignment.Center),
            enter = fadeIn(), exit = fadeOut(),
        ) {
            FeedbackPill(text = seekFeedback)
        }
        AnimatedVisibility(
            visible = volumeFeedback >= 0,
            modifier = Modifier.align(Alignment.CenterEnd).padding(end = 22.dp),
            enter = fadeIn(), exit = fadeOut(),
        ) {
            VerticalFeedback(icon = Icons.Default.VolumeUp, value = volumeFeedback)
        }
        AnimatedVisibility(
            visible = brightnessFeedback >= 0,
            modifier = Modifier.align(Alignment.CenterStart).padding(start = 22.dp),
            enter = fadeIn(), exit = fadeOut(),
        ) {
            VerticalFeedback(icon = Icons.Default.Brightness6, value = brightnessFeedback)
        }

        if (sheet != PlayerSheet.NONE) {
            ModalBottomSheet(
                onDismissRequest = { sheet = PlayerSheet.NONE },
                containerColor = Color(0xFF171D27),
                contentColor = VyraText,
                scrimColor = Color.Black.copy(alpha = 0.62f),
                dragHandle = { Surface(Modifier.padding(top = 8.dp).size(width = 36.dp, height = 4.dp), shape = CircleShape, color = Color.White.copy(alpha = 0.35f)) {} },
                contentWindowInsets = { WindowInsets.navigationBars },
            ) {
                when (sheet) {
                    PlayerSheet.MORE -> MoreOptionsSheet(
                        state = state,
                        onDecoder = { sheet = PlayerSheet.NONE; actions.onSelectDecoder() },
                        onSpeed = { sheet = PlayerSheet.SPEED },
                        onAudio = { sheet = PlayerSheet.NONE; actions.onSelectAudioTrack() },
                        onSubtitle = { sheet = PlayerSheet.NONE; actions.onSelectSubtitleTrack() },
                        onInfo = { sheet = PlayerSheet.NONE; actions.onShowPlaybackInfo() },
                        onScale = { sheet = PlayerSheet.NONE; actions.onToggleAspectMode() },
                        onPip = { sheet = PlayerSheet.NONE; actions.onPictureInPicture() },
                        onLock = {
                            sheet = PlayerSheet.NONE
                            locked = true
                            actions.onSetControlsLocked(true)
                            actions.onControlsVisibilityChanged(false)
                        },
                        onResetZoom = {
                            sheet = PlayerSheet.NONE
                            transformResetKey++
                            actions.onResetVideoTransform()
                        },
                    )
                    PlayerSheet.SPEED -> SpeedSheet(
                        currentSpeed = state.speed,
                        onSpeedChange = actions::onSetPlaybackSpeed,
                        onClose = { sheet = PlayerSheet.NONE },
                    )
                    PlayerSheet.PLAYLIST -> PlaylistSheet(
                        titles = state.playlistTitles,
                        currentIndex = state.currentQueueIndex,
                        onSelect = { index -> sheet = PlayerSheet.NONE; actions.onSelectQueueItem(index) },
                    )
                    PlayerSheet.NONE -> Unit
                }
            }
        }
    }
}

@Composable
private fun TopControls(
    state: VyraPlayerUiState,
    onBack: () -> Unit,
    onPlaylist: () -> Unit,
    onDecoder: () -> Unit,
    onAudio: () -> Unit,
    onSubtitle: () -> Unit,
    onMore: () -> Unit,
) {
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxWidth()
            .background(
                Brush.verticalGradient(
                    colors = listOf(Color.Black.copy(alpha = 0.76f), Color.Black.copy(alpha = 0.0f)),
                ),
            )
            .padding(start = 14.dp, end = 14.dp, top = 14.dp, bottom = 34.dp),
    ) {
        val compact = maxWidth < 560.dp
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(if (compact) 7.dp else 12.dp),
        ) {
            VyraPlayerButton(onClick = onBack, contentPadding = androidx.compose.foundation.layout.PaddingValues(9.dp)) {
                Icon(Icons.Default.ArrowBack, contentDescription = "بازگشت", modifier = Modifier.size(25.dp))
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.Center) {
                Text(
                    text = state.title,
                    color = VyraText,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!compact) {
                    Text(
                        text = state.engineLabel,
                        color = VyraMuted,
                        fontSize = 10.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (state.playlistTitles.size > 1) {
                VyraPlayerButton(onClick = onPlaylist) {
                    Icon(Icons.Default.QueueMusic, contentDescription = "فهرست پخش", modifier = Modifier.size(23.dp))
                }
            }
            if (!compact) {
                VyraPlayerButton(
                    onClick = onDecoder,
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 8.dp, vertical = 7.dp),
                ) {
                    val decoderLabel = when {
                        state.engineLabel.contains("Media3", ignoreCase = true) -> "Media3"
                        state.engineLabel.contains("نرم‌افزاری") -> "SW"
                        state.engineLabel.contains("سخت‌افزاری") -> "HW"
                        state.engineLabel.contains("LibVLC", ignoreCase = true) -> "VLC"
                        else -> "AUTO"
                    }
                    Text(decoderLabel, color = VyraText, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                }
                VyraPlayerButton(onClick = onAudio) {
                    Icon(Icons.Default.AudioFile, contentDescription = "ترک صدا", modifier = Modifier.size(23.dp))
                }
                VyraPlayerButton(onClick = onSubtitle) {
                    Icon(Icons.Default.Subtitles, contentDescription = "زیرنویس", modifier = Modifier.size(23.dp))
                }
            }
            VyraPlayerButton(onClick = onMore) {
                Icon(Icons.Default.MoreVert, contentDescription = "امکانات بیشتر", modifier = Modifier.size(24.dp))
            }
        }
    }
}

@Composable
private fun MiddleControls(
    canPrevious: Boolean,
    canNext: Boolean,
    isPlaying: Boolean,
    onPrevious: () -> Unit,
    onToggle: () -> Unit,
    onNext: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        VyraPlayerButton(
            enabled = canPrevious,
            onClick = onPrevious,
            containerColor = Color(0x24000000),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(12.dp),
        ) {
            Icon(Icons.Default.SkipPrevious, contentDescription = "ویدئوی قبلی", modifier = Modifier.size(34.dp))
        }
        Spacer(Modifier.width(30.dp))
        VyraPlayerButton(
            onClick = onToggle,
            containerColor = Color(0x52000000),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(15.dp),
        ) {
            Icon(
                if (isPlaying) Icons.Default.Pause else Icons.Default.PlayArrow,
                contentDescription = if (isPlaying) "مکث" else "پخش",
                modifier = Modifier.size(40.dp),
            )
        }
        Spacer(Modifier.width(30.dp))
        VyraPlayerButton(
            enabled = canNext,
            onClick = onNext,
            containerColor = Color(0x24000000),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(12.dp),
        ) {
            Icon(Icons.Default.SkipNext, contentDescription = "ویدئوی بعدی", modifier = Modifier.size(34.dp))
        }
    }
}

@Composable
private fun BottomControls(
    state: VyraPlayerUiState,
    displayedPosition: Long,
    remainingTime: Boolean,
    onToggleTime: () -> Unit,
    onSeek: (Long) -> Unit,
    onSeekFinished: () -> Unit,
    onLock: () -> Unit,
    onScale: () -> Unit,
    onRotate: () -> Unit,
    onSpeed: () -> Unit,
    onRepeat: () -> Unit,
    onShuffle: () -> Unit,
    onPip: () -> Unit,
    onResetZoom: () -> Unit,
) {
    val duration = state.durationMs.coerceAtLeast(0L)
    val safePosition = displayedPosition.coerceIn(0L, duration.takeIf { it > 0L } ?: Long.MAX_VALUE)
    val progress = if (duration > 0L) (safePosition.toFloat() / duration.toFloat()).coerceIn(0f, 1f) else 0f

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(
                Brush.verticalGradient(
                    colors = listOf(Color.Black.copy(alpha = 0.0f), Color.Black.copy(alpha = 0.68f), Color.Black.copy(alpha = 0.82f)),
                ),
            )
            .padding(start = 18.dp, end = 18.dp, top = 32.dp, bottom = 14.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            VyraPlayerButton(
                onClick = onToggleTime,
                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 7.dp, vertical = 3.dp),
                containerColor = Color.Transparent,
            ) {
                val positionLabel = if (remainingTime && duration > 0L) {
                    "−${formatPlayerTime((duration - safePosition).coerceAtLeast(0L))}"
                } else {
                    formatPlayerTime(safePosition)
                }
                Text(
                    text = "$positionLabel  /  ${formatPlayerTime(duration)}",
                    color = VyraText,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
            Spacer(Modifier.weight(1f))
            Text(
                text = if (state.speed == 1f) "" else "${formatSpeed(state.speed)}×",
                color = VyraAccent,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
            )
        }

        Slider(
            value = progress,
            onValueChange = { fraction ->
                if (duration > 0L && state.seekable) {
                    onSeek((fraction * duration).toLong())
                }
            },
            onValueChangeFinished = onSeekFinished,
            enabled = duration > 0L && state.seekable,
            valueRange = 0f..1f,
            modifier = Modifier.fillMaxWidth().height(28.dp),
            colors = SliderDefaults.colors(
                thumbColor = Color.White,
                activeTrackColor = VyraAccent,
                inactiveTrackColor = Color.White.copy(alpha = 0.52f),
                disabledThumbColor = Color.Gray,
                disabledActiveTrackColor = Color.Gray,
            ),
        )

        Row(
            modifier = Modifier.fillMaxWidth().padding(top = 2.dp).horizontalScroll(rememberScrollState()),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            VyraPlayerButton(onClick = onLock) {
                Icon(Icons.Default.Lock, contentDescription = "قفل کنترل‌ها", modifier = Modifier.size(23.dp))
            }
            VyraPlayerButton(onClick = onScale, onLongClick = onResetZoom) {
                Icon(Icons.Default.FitScreen, contentDescription = "اندازه تصویر؛ لمس طولانی برای بازنشانی زوم", modifier = Modifier.size(23.dp))
            }
            if (state.pipSupported) {
                VyraPlayerButton(onClick = onPip) {
                    Icon(Icons.Default.PictureInPictureAlt, contentDescription = "تصویر در تصویر", modifier = Modifier.size(22.dp))
                }
            }
            VyraPlayerButton(onClick = onRepeat, containerColor = if (state.repeatEnabled) Color(0x554F7FE0) else Color.Transparent) {
                Icon(Icons.Default.Repeat, contentDescription = "تکرار", modifier = Modifier.size(22.dp), tint = if (state.repeatEnabled) VyraAccent else VyraText)
            }
            VyraPlayerButton(onClick = onShuffle, containerColor = if (state.shuffleEnabled) Color(0x554F7FE0) else Color.Transparent) {
                Icon(Icons.Default.Shuffle, contentDescription = "پخش تصادفی", modifier = Modifier.size(22.dp), tint = if (state.shuffleEnabled) VyraAccent else VyraText)
            }
            VyraPlayerButton(onClick = onSpeed) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    Icon(Icons.Default.Speed, contentDescription = "سرعت پخش", modifier = Modifier.size(21.dp))
                    Text(formatSpeed(state.speed), fontSize = 11.sp, color = VyraText)
                }
            }
            VyraPlayerButton(onClick = onRotate) {
                Icon(Icons.Default.ScreenRotation, contentDescription = "چرخش صفحه", modifier = Modifier.size(23.dp))
            }
        }
    }
}

@Composable
private fun MoreOptionsSheet(
    state: VyraPlayerUiState,
    onDecoder: () -> Unit,
    onSpeed: () -> Unit,
    onAudio: () -> Unit,
    onSubtitle: () -> Unit,
    onInfo: () -> Unit,
    onScale: () -> Unit,
    onPip: () -> Unit,
    onLock: () -> Unit,
    onResetZoom: () -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 22.dp).padding(bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("امکانات پخش", fontSize = 19.sp, fontWeight = FontWeight.SemiBold, color = VyraText)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OptionTile("سرعت پخش", Icons.Default.Speed, onSpeed, Modifier.weight(1f))
            OptionTile("ترک صدا", Icons.Default.AudioFile, onAudio, Modifier.weight(1f))
            OptionTile("زیرنویس", Icons.Default.Subtitles, onSubtitle, Modifier.weight(1f))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OptionTile("موتور پخش", Icons.Default.Speed, onDecoder, Modifier.weight(1f))
            OptionTile("اندازه تصویر", Icons.Default.FitScreen, onScale, Modifier.weight(1f))
            OptionTile("اطلاعات پخش", Icons.Default.Info, onInfo, Modifier.weight(1f))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OptionTile("قفل کنترل", Icons.Default.Lock, onLock, Modifier.weight(1f))
            if (state.pipSupported) OptionTile("تصویر در تصویر", Icons.Default.PictureInPictureAlt, onPip, Modifier.weight(1f))
            OptionTile("بازنشانی زوم", Icons.Default.AspectRatio, onResetZoom, Modifier.weight(1f))
        }
        Text(
            text = state.engineLabel,
            color = VyraMuted,
            fontSize = 11.sp,
            modifier = Modifier.padding(top = 5.dp),
        )
    }
}

@Composable
private fun OptionTile(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.height(76.dp),
        onClick = onClick,
        color = VyraGlass,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, VyraGlassLight),
    ) {
        Column(
            modifier = Modifier.fillMaxSize().padding(8.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Icon(icon, contentDescription = null, tint = VyraAccent, modifier = Modifier.size(23.dp))
            Spacer(Modifier.height(5.dp))
            Text(label, color = VyraText, fontSize = 10.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun SpeedSheet(
    currentSpeed: Float,
    onSpeedChange: (Float) -> Unit,
    onClose: () -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp).padding(bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("سرعت پخش", color = VyraText, fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.weight(1f))
            Text("${formatSpeed(currentSpeed)}×", color = VyraAccent, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        }
        Slider(
            value = currentSpeed.coerceIn(0.25f, 8f),
            onValueChange = onSpeedChange,
            valueRange = 0.25f..8f,
            steps = 30,
            colors = SliderDefaults.colors(thumbColor = VyraAccent, activeTrackColor = VyraAccent),
        )
        val presets = listOf(0.25f, 0.5f, 0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f, 2.5f, 3f, 4f, 6f, 8f)
        presets.chunked(5).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                row.forEach { speed ->
                    Surface(
                        modifier = Modifier.weight(1f).height(42.dp),
                        onClick = { onSpeedChange(speed) },
                        color = if (abs(currentSpeed - speed) < 0.01f) Color(0x665B78C5) else VyraGlass,
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, if (abs(currentSpeed - speed) < 0.01f) VyraAccent else VyraGlassLight),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text("${formatSpeed(speed)}×", color = VyraText, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                        }
                    }
                }
                repeat(5 - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
        Surface(
            modifier = Modifier.fillMaxWidth().height(44.dp),
            onClick = { onSpeedChange(1f); onClose() },
            color = VyraGlass,
            shape = RoundedCornerShape(14.dp),
        ) {
            Row(horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.Check, contentDescription = null, tint = VyraAccent, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("بازگشت به سرعت عادی", color = VyraText, fontSize = 12.sp)
            }
        }
    }
}

@Composable
private fun PlaylistSheet(
    titles: List<String>,
    currentIndex: Int,
    onSelect: (Int) -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth().heightInForQueue().padding(horizontal = 20.dp).padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("فهرست پخش", color = VyraText, fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
        LazyColumn(verticalArrangement = Arrangement.spacedBy(5.dp)) {
            itemsIndexed(titles) { index, title ->
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { onSelect(index) },
                    color = if (index == currentIndex) Color(0x665B78C5) else Color.Transparent,
                    shape = RoundedCornerShape(12.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("${index + 1}", color = VyraMuted, fontSize = 11.sp, modifier = Modifier.width(28.dp))
                        Text(title, color = VyraText, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        if (index == currentIndex) Icon(Icons.Default.PlayArrow, contentDescription = "در حال پخش", tint = VyraAccent, modifier = Modifier.size(20.dp))
                    }
                }
            }
        }
    }
}

private fun Modifier.heightInForQueue(): Modifier = this.height(360.dp)

@Composable
private fun FeedbackPill(text: String) {
    Surface(
        color = Color(0xB9000000),
        shape = RoundedCornerShape(20.dp),
        border = BorderStroke(1.dp, Color.White.copy(alpha = 0.14f)),
    ) {
        Text(text, color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 22.dp, vertical = 14.dp))
    }
}

@Composable
private fun VerticalFeedback(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    value: Int,
) {
    Surface(color = Color(0xB9000000), shape = RoundedCornerShape(18.dp), border = BorderStroke(1.dp, Color.White.copy(alpha = 0.12f))) {
        Column(
            modifier = Modifier.padding(horizontal = 15.dp, vertical = 18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(icon, contentDescription = null, tint = VyraAccent, modifier = Modifier.size(25.dp))
            Text("$value٪", color = VyraText, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            Box(Modifier.width(4.dp).height(70.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.20f))) {
                Box(Modifier.fillMaxWidth().fillMaxHeight(value.coerceIn(0, 100) / 100f).align(Alignment.BottomCenter).background(VyraAccent))
            }
        }
    }
}

private class PlayerTransformState {
    var zoom: Float = 1f
    var offsetX: Float = 0f
    var offsetY: Float = 0f

    fun reset() {
        zoom = 1f
        offsetX = 0f
        offsetY = 0f
    }
}

@Composable
private fun PlayerGestureSurface(
    modifier: Modifier,
    locked: Boolean,
    state: VyraPlayerUiState,
    onTap: () -> Unit,
    onDoubleTap: (Float, Float) -> Unit,
    onLongPress: () -> Unit,
    onLongPressRelease: () -> Unit,
    onSeekPreview: (Long) -> Unit,
    transformResetKey: Int,
    onSeekCommit: (Long) -> Unit,
    onVerticalGesture: (leftSide: Boolean, percent: Int) -> Unit,
    onTransform: (Float, Float, Float) -> Unit,
) {
    // These are plain remembered values, not Compose state: pointer movement can
    // arrive faster than the display refresh rate and must not recompose the screen.
    val transform = remember { PlayerTransformState() }
    val currentState by rememberUpdatedState(state)
    val currentTap by rememberUpdatedState(onTap)
    val currentDoubleTap by rememberUpdatedState(onDoubleTap)
    val currentLongPress by rememberUpdatedState(onLongPress)
    val currentLongPressRelease by rememberUpdatedState(onLongPressRelease)
    val currentSeekPreview by rememberUpdatedState(onSeekPreview)
    val currentSeekCommit by rememberUpdatedState(onSeekCommit)
    val currentVertical by rememberUpdatedState(onVerticalGesture)
    val currentTransform by rememberUpdatedState(onTransform)
    val touchSlop = LocalViewConfiguration.current.touchSlop
    val density = LocalDensity.current
    val topControlsExclusionPx = with(density) { 92.dp.toPx() }
    val bottomControlsExclusionPx = with(density) { 148.dp.toPx() }

    LaunchedEffect(transformResetKey) { transform.reset() }

    Box(
        modifier = modifier
            // The Initial pass observes drags before child click handlers. It only
            // consumes after touch slop, allowing ordinary taps and buttons through.
            .pointerInput(locked, state.isPlaying, transformResetKey) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                    // The NextPlayer-style control chrome owns its own touch area.
                    // Do not let the full-screen gesture layer steal drags from the
                    // seekbar or taps/drags from the top action row.
                    if (currentState.controlsVisible && !locked &&
                        (down.position.y < topControlsExclusionPx ||
                            down.position.y > size.height - bottomControlsExclusionPx)
                    ) {
                        return@awaitEachGesture
                    }
                    var dragMode = GestureMode.NONE
                    var seekStart = currentState.positionMs
                    var seekTarget = seekStart
                    var startVolume = currentState.volumePercent
                    var startBrightness = currentState.brightnessPercent
                    val gestureStart = down.position
                    var previousPoint = down.position
                    var previousDistance = 0f
                    val gestureSize = size

                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        val pressed = event.changes.filter { it.pressed }
                        if (pressed.isEmpty()) break

                        if (pressed.size >= 2) {
                            dragMode = GestureMode.PINCH
                            val p1 = pressed[0].position
                            val p2 = pressed[1].position
                            val distance = hypot((p2.x - p1.x).toDouble(), (p2.y - p1.y).toDouble()).toFloat()
                            val centerX = (p1.x + p2.x) / 2f
                            val centerY = (p1.y + p2.y) / 2f
                            if (previousDistance > 0f && distance > 0f) {
                                val ratio = distance / previousDistance
                                transform.zoom = (transform.zoom * ratio).coerceIn(1f, 4f)
                                val panX = centerX - previousPoint.x
                                val panY = centerY - previousPoint.y
                                val maxX = ((transform.zoom - 1f) * gestureSize.width / 2f).coerceAtLeast(0f)
                                val maxY = ((transform.zoom - 1f) * gestureSize.height / 2f).coerceAtLeast(0f)
                                transform.offsetX = (transform.offsetX + panX).coerceIn(-maxX, maxX)
                                transform.offsetY = (transform.offsetY + panY).coerceIn(-maxY, maxY)
                                currentTransform(transform.zoom, transform.offsetX, transform.offsetY)
                            }
                            previousDistance = distance
                            previousPoint = Offset(centerX, centerY)
                            pressed.forEach { it.consume() }
                        } else {
                            val change = pressed.first()
                            val dx = change.position.x - gestureStart.x
                            val dy = change.position.y - gestureStart.y
                            val totalDistance = hypot(dx.toDouble(), dy.toDouble()).toFloat()
                            if (dragMode == GestureMode.NONE && totalDistance > touchSlop) {
                                val horizontalMagnitude: Float = kotlin.math.abs(dx)
                                val verticalMagnitude: Float = kotlin.math.abs(dy)
                                dragMode = when {
                                    transform.zoom > 1.02f -> GestureMode.PAN
                                    horizontalMagnitude >= verticalMagnitude -> GestureMode.SEEK
                                    else -> GestureMode.VOLUME_BRIGHTNESS
                                }
                            }
                            when (dragMode) {
                                GestureMode.SEEK -> {
                                    if (!locked && currentState.seekable && currentState.durationMs > 0L) {
                                        val deltaMs = (dx * 50f).toLong()
                                        seekTarget = (seekStart + deltaMs).coerceIn(0L, currentState.durationMs)
                                        currentSeekPreview(seekTarget)
                                    }
                                    change.consume()
                                }
                                GestureMode.VOLUME_BRIGHTNESS -> {
                                    if (!locked) {
                                        val isLeft = gestureStart.x < gestureSize.width / 2f
                                        val rawDelta = (-dy / gestureSize.height.coerceAtLeast(1)) * 100f * 1.35f
                                        val base = if (isLeft) startBrightness else startVolume
                                        val value = (base + rawDelta).roundToInt().coerceIn(0, 100)
                                        currentVertical(isLeft, if (isLeft) value.coerceAtLeast(1) else value)
                                    }
                                    change.consume()
                                }
                                GestureMode.PAN -> {
                                    if (!locked && transform.zoom > 1.02f) {
                                        val delta = change.position - previousPoint
                                        val maxX = ((transform.zoom - 1f) * gestureSize.width / 2f).coerceAtLeast(0f)
                                        val maxY = ((transform.zoom - 1f) * gestureSize.height / 2f).coerceAtLeast(0f)
                                        transform.offsetX = (transform.offsetX + delta.x).coerceIn(-maxX, maxX)
                                        transform.offsetY = (transform.offsetY + delta.y).coerceIn(-maxY, maxY)
                                        currentTransform(transform.zoom, transform.offsetX, transform.offsetY)
                                    }
                                    change.consume()
                                }
                                GestureMode.NONE, GestureMode.PINCH -> Unit
                            }
                            previousPoint = change.position
                        }
                    }

                    if (dragMode == GestureMode.SEEK && seekTarget != seekStart) {
                        currentSeekCommit(seekTarget)
                    }
                }
            }
            .pointerInput(locked, state.isPlaying) {
                detectTapGestures(
                    onTap = { if (!locked) currentTap() },
                    onDoubleTap = { if (!locked) currentDoubleTap(it.x, size.width.toFloat()) },
                    onLongPress = { if (!locked && currentState.isPlaying) currentLongPress() },
                    onPress = {
                        try {
                            tryAwaitRelease()
                        } finally {
                            currentLongPressRelease()
                        }
                    },
                )
            },
    )
}

private enum class GestureMode { NONE, SEEK, VOLUME_BRIGHTNESS, PAN, PINCH }

private fun formatPlayerTime(milliseconds: Long): String {
    if (milliseconds <= 0L) return "00:00"
    val seconds = milliseconds / 1000L
    val hours = seconds / 3600L
    val minutes = (seconds % 3600L) / 60L
    val remainder = seconds % 60L
    return if (hours > 0L) {
        String.format(java.util.Locale.ROOT, "%d:%02d:%02d", hours, minutes, remainder)
    } else {
        String.format(java.util.Locale.ROOT, "%02d:%02d", minutes, remainder)
    }
}

private fun formatSpeed(speed: Float): String =
    if (abs(speed - speed.roundToInt()) < 0.001f) speed.roundToInt().toString()
    else String.format(java.util.Locale.ROOT, "%.2f", speed).trimEnd('0').trimEnd('.')
