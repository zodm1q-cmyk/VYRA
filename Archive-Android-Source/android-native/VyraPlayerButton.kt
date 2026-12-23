/*
 * VYRA adaptation of NextPlayer's PlayerButton composable.
 * Upstream: https://github.com/anilbeesetti/nextplayer
 * License: GPL-3.0; see third_party/nextplayer/LICENSE-GPL-3.0.txt.
 * The interaction-source long-press handling and compact circular button
 * composition are adapted from feature/player/buttons/PlayerButton.kt.
 */
package com.vyra.archive

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest

@Composable
internal fun VyraPlayerButton(
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    onClick: () -> Unit,
    onLongClick: (() -> Unit)? = null,
    containerColor: Color = Color(0x33000000),
    contentPadding: PaddingValues = PaddingValues(10.dp),
    content: @Composable BoxScope.() -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    val viewConfiguration = LocalViewConfiguration.current
    val haptics = LocalHapticFeedback.current
    val latestOnClick = rememberUpdatedState(onClick)
    val latestOnLongClick = rememberUpdatedState(onLongClick)
    val latestHaptics = rememberUpdatedState(haptics)
    val longPressTimeout = viewConfiguration.longPressTimeoutMillis

    // Keep the collector alive while playback state refreshes. The player sends
    // snapshots several times per second; restarting this effect per recomposition
    // could cancel a finger press halfway through.
    LaunchedEffect(interactionSource) {
        var longPressHandled = false
        interactionSource.interactions.collectLatest { interaction ->
            when (interaction) {
                is PressInteraction.Press -> {
                    longPressHandled = false
                    if (latestOnLongClick.value != null) {
                        delay(longPressTimeout)
                        longPressHandled = true
                        latestHaptics.value.performHapticFeedback(HapticFeedbackType.LongPress)
                        latestOnLongClick.value?.invoke()
                    }
                }
                is PressInteraction.Release -> if (!longPressHandled) latestOnClick.value()
                is PressInteraction.Cancel -> longPressHandled = true
            }
        }
    }

    CompositionLocalProvider(
        LocalContentColor provides if (enabled) Color.White else Color.White.copy(alpha = 0.35f),
    ) {
        Box(
            modifier = modifier
                .clip(CircleShape)
                .background(containerColor)
                .clickable(
                    interactionSource = interactionSource,
                    indication = null,
                    enabled = enabled,
                    onClick = {},
                )
                .padding(contentPadding),
            contentAlignment = Alignment.Center,
            content = content,
        )
    }
}
