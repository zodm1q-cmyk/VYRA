# NextPlayer source notice

VYRA's native player UI adaptation is based on source code and interaction patterns from **NextPlayer** by Anil Beeesetti:

- Upstream: https://github.com/anilbeesetti/nextplayer
- License: GNU General Public License, version 3 (GPL-3.0)
- Source areas used as the basis for the adaptation: `feature/player/MediaPlayerScreen.kt`, `feature/player/PlayerControls.kt`, `feature/player/ui/controls/ControlsTopView.kt`, `ControlsMiddleView.kt`, `ControlsBottomView.kt`, `PlayerSeekbar.kt`, `feature/player/buttons/PlayerButton.kt`, and `feature/player/ui/PlayerGestures.kt`.

The VYRA integration adapts the layout, controls, speed selector, touch interaction model, and player-state handling to VYRA's existing Media3/LibVLC activity. It does not import NextPlayer's application, repositories, service, or separate playback engine.

The complete upstream GPL-3.0 license text is included in `LICENSE-GPL-3.0.txt`. Any distribution of this combined derivative must comply with GPL-3.0, including corresponding-source and license-notice requirements. This notice is informational and is not legal advice.
