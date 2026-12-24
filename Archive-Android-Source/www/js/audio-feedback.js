/* =====================================================================
   VYRA procedural UI audio engine.
   The AudioContext is created/resumed from a real user gesture and every
   sound is scheduled only after the context is actually running. This avoids
   the silent-first-interaction race seen in Android WebView implementations.
   ===================================================================== */
(() => {
  "use strict";

  const STORAGE_KEY = "archive:sfx";
  const MASTER_LEVEL = 0.42;
  let ctx = null;
  let master = null;
  let filter = null;
  let compressor = null;
  let noiseBuf = null;
  let enabled = true;
  let contextGeneration = 0;
  const lastPlayed = Object.create(null);

  try {
    enabled = localStorage.getItem(STORAGE_KEY) !== "0";
  } catch (_) {}

  const updateToggleUI = () => {
    const btn = document.getElementById("soundToggleBtn");
    const lbl = document.getElementById("soundToggleLabel");
    if (!btn) return;
    btn.classList.toggle("is-muted", !enabled);
    btn.setAttribute("aria-pressed", String(enabled));
    btn.setAttribute("aria-label", enabled ? "قطع کردن افکت صدا" : "فعال کردن افکت صدا");
    btn.setAttribute("aria-checked", String(enabled));
    if (lbl) lbl.textContent = enabled ? "صدا" : "بی‌صدا";
  };

  function setMasterLevel(level) {
    if (!master || !ctx || ctx.state === "closed") return;
    const now = ctx.currentTime;
    try {
      master.gain.cancelScheduledValues(now);
      master.gain.setTargetAtTime(Math.max(0, Math.min(0.7, level)), now, 0.018);
    } catch (_) {
      master.gain.value = Math.max(0, Math.min(0.7, level));
    }
  }

  function ensureContext() {
    if (ctx && ctx.state !== "closed") return ctx;
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (typeof AudioContextCtor !== "function") return null;

    try {
      const next = new AudioContextCtor({ latencyHint: "interactive" });
      const nextFilter = next.createBiquadFilter();
      nextFilter.type = "lowpass";
      nextFilter.frequency.value = 5600;
      nextFilter.Q.value = 0.65;

      const nextCompressor = typeof next.createDynamicsCompressor === "function"
        ? next.createDynamicsCompressor()
        : null;
      if (nextCompressor) {
        nextCompressor.threshold.value = -20;
        nextCompressor.knee.value = 16;
        nextCompressor.ratio.value = 3;
        nextCompressor.attack.value = 0.004;
        nextCompressor.release.value = 0.12;
      }

      const nextMaster = next.createGain();
      nextMaster.gain.value = enabled ? MASTER_LEVEL : 0;
      if (nextCompressor) {
        nextFilter.connect(nextCompressor);
        nextCompressor.connect(nextMaster);
      } else {
        nextFilter.connect(nextMaster);
      }
      nextMaster.connect(next.destination);

      // One small buffer is reused by all airy transients; no per-click noise
      // buffer allocation or large audio asset is required.
      const length = Math.max(1, Math.floor(next.sampleRate * 0.075));
      const buffer = next.createBuffer(1, length, next.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        samples[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.32));
      }

      ctx = next;
      filter = nextFilter;
      compressor = nextCompressor;
      master = nextMaster;
      noiseBuf = buffer;
      contextGeneration++;
      next.addEventListener?.("statechange", () => {
        // The operating system may suspend Web Audio while VYRA is backgrounded.
        // The next user gesture resumes it; we never spin a retry loop.
        if (next.state === "closed" && ctx === next) {
          ctx = null;
          master = null;
          filter = null;
          compressor = null;
          noiseBuf = null;
        }
      });
      return next;
    } catch (error) {
      console.info("VYRA UI audio is unavailable on this WebView:", error);
      return null;
    }
  }

  function resumeFromGesture() {
    if (!enabled) return;
    const audio = ensureContext();
    if (!audio || audio.state === "running" || audio.state === "closed") return;
    try {
      const resumeResult = audio.resume();
      if (resumeResult && typeof resumeResult.catch === "function") {
        resumeResult.catch(error => console.info("VYRA audio resume was blocked; it will retry on the next gesture:", error));
      }
    } catch (error) {
      console.info("VYRA audio resume was unavailable:", error);
    }
  }

  function canPlay(name, minGapMs = 48) {
    if (!enabled) return false;
    // Do not layer UI clicks over audible web-video playback. Android's native
    // player lives in its own Activity, so this guard does not mute its UI.
    const playerModal = document.getElementById("playerModal");
    const playerVideo = document.getElementById("playerVideo");
    if (playerModal && !playerModal.hidden && playerVideo && !playerVideo.paused && name !== "player") return false;
    const now = (window.performance?.now?.() ?? Date.now());
    if (now - (lastPlayed[name] || 0) < minGapMs) return false;
    lastPlayed[name] = now;
    return true;
  }

  const jitter = (frequency, amount = 0.012) => frequency * (1 + (Math.random() * 2 - 1) * amount);

  function tone(audio, frequency, {
    type = "sine", delay = 0, attack = 0.004, decay = 0.14,
    peak = 0.2, slideTo = null
  } = {}) {
    const startAt = audio.currentTime + Math.max(0, delay);
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(Math.max(20, frequency), startAt);
    if (slideTo) oscillator.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), startAt + Math.max(0.01, decay));
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), startAt + Math.max(0.002, attack));
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + Math.max(0.002, attack) + Math.max(0.01, decay));
    oscillator.connect(gain);
    gain.connect(filter);
    oscillator.onended = () => {
      try { oscillator.disconnect(); } catch (_) {}
      try { gain.disconnect(); } catch (_) {}
    };
    oscillator.start(startAt);
    oscillator.stop(startAt + Math.max(0.002, attack) + Math.max(0.01, decay) + 0.025);
  }

  function airBurst(audio, centerFrequency = 2600, {
    delay = 0, duration = 0.05, peak = 0.06, Q = 2.2
  } = {}) {
    if (!noiseBuf) return;
    const startAt = audio.currentTime + Math.max(0, delay);
    const source = audio.createBufferSource();
    const bandPass = audio.createBiquadFilter();
    const gain = audio.createGain();
    source.buffer = noiseBuf;
    bandPass.type = "bandpass";
    bandPass.frequency.setValueAtTime(centerFrequency, startAt);
    bandPass.Q.value = Q;
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), startAt + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + Math.max(0.012, duration));
    source.connect(bandPass);
    bandPass.connect(gain);
    gain.connect(filter);
    source.onended = () => {
      try { source.disconnect(); } catch (_) {}
      try { bandPass.disconnect(); } catch (_) {}
      try { gain.disconnect(); } catch (_) {}
    };
    source.start(startAt);
    source.stop(startAt + Math.max(0.012, duration) + 0.02);
  }

  function scheduleSound(audio, name, options = {}) {
    if (!enabled || audio !== ctx || audio.state !== "running" || !filter) return false;
    try {
      switch (name) {
        case "tab": {
          const notes = { characters: 587.33, random: 659.25, studio: 880.0 };
          const f = jitter(notes[options.tab] || 659.25);
          airBurst(audio, 3200, { duration: 0.04, peak: 0.06, Q: 3.0 });
          tone(audio, f, { decay: 0.11, peak: 0.22, slideTo: f * 0.96 });
          tone(audio, f * 2, { type: "triangle", decay: 0.065, peak: 0.07 });
          break;
        }
        case "card": {
          const f = jitter(587.33, 0.01);
          airBurst(audio, 2800, { duration: 0.05, peak: 0.055, Q: 2.5 });
          tone(audio, f, { attack: 0.005, decay: 0.18, peak: 0.20, slideTo: f * 1.02 });
          tone(audio, f * 1.5, { delay: 0.045, attack: 0.005, decay: 0.24, peak: 0.17 });
          tone(audio, f * 2, { type: "triangle", delay: 0.065, attack: 0.004, decay: 0.19, peak: 0.06 });
          break;
        }
        case "back": {
          const f = jitter(659.25, 0.01);
          tone(audio, f, { decay: 0.12, peak: 0.16, slideTo: 523.25 });
          tone(audio, 440, { delay: 0.035, decay: 0.15, peak: 0.13 });
          break;
        }
        case "plus": {
          const f = jitter(783.99, 0.015);
          airBurst(audio, 3600, { duration: 0.036, peak: 0.065, Q: 3.4 });
          tone(audio, f, { decay: 0.13, peak: 0.24, slideTo: f * 1.04 });
          tone(audio, f * 2, { delay: 0.012, decay: 0.09, peak: 0.09 });
          break;
        }
        case "sort":
        case "toggle": {
          const f = jitter(987.77, 0.02);
          airBurst(audio, 3900, { duration: 0.028, peak: 0.045, Q: 4.0 });
          tone(audio, f, { attack: 0.002, decay: 0.065, peak: 0.14, slideTo: f * 0.88 });
          break;
        }
        case "theme": {
          if (options.toDark) {
            tone(audio, 783.99, { decay: 0.22, peak: 0.15 });
            tone(audio, 587.33, { delay: 0.055, decay: 0.28, peak: 0.16 });
            tone(audio, 392, { type: "triangle", delay: 0.09, decay: 0.34, peak: 0.10 });
          } else {
            tone(audio, 587.33, { decay: 0.20, peak: 0.14 });
            tone(audio, 880, { delay: 0.05, decay: 0.26, peak: 0.16 });
            tone(audio, 1174.66, { type: "triangle", delay: 0.085, decay: 0.30, peak: 0.08 });
          }
          break;
        }
        case "open":
          airBurst(audio, 2400, { duration: 0.065, peak: 0.055, Q: 1.8 });
          tone(audio, 440, { decay: 0.13, peak: 0.13, slideTo: 620 });
          break;
        case "close":
          airBurst(audio, 1600, { duration: 0.05, peak: 0.04, Q: 1.8 });
          tone(audio, 540, { decay: 0.10, peak: 0.11, slideTo: 360 });
          break;
        case "success":
          tone(audio, 1174.66, { decay: 0.22, peak: 0.18 });
          tone(audio, 1760, { delay: 0.065, decay: 0.32, peak: 0.16 });
          tone(audio, 2349.32, { type: "triangle", delay: 0.08, decay: 0.22, peak: 0.05 });
          break;
        case "error":
          tone(audio, 240, { type: "triangle", decay: 0.16, peak: 0.20, slideTo: 155 });
          tone(audio, 190, { delay: 0.07, decay: 0.18, peak: 0.15, slideTo: 130 });
          break;
        case "player":
          tone(audio, jitter(523.25, 0.015), { decay: 0.085, peak: 0.14 });
          break;
        default:
          return false;
      }
      return true;
    } catch (error) {
      console.info("VYRA UI sound could not be scheduled:", error);
      return false;
    }
  }

  function play(name, options = {}) {
    if (!canPlay(name, options.minGapMs ?? 48)) return false;
    const audio = ensureContext();
    if (!audio) return false;
    const generation = contextGeneration;
    const schedule = () => {
      if (!enabled || audio !== ctx || generation !== contextGeneration || audio.state !== "running") return;
      scheduleSound(audio, name, options);
    };
    if (audio.state === "running") {
      schedule();
      return true;
    }
    // Crucial: do not enqueue oscillators against a suspended AudioContext.
    // Resume first, then compute start times from the advancing audio clock.
    try {
      Promise.resolve(audio.resume()).then(schedule).catch(error => {
        console.info("VYRA UI sound remains suspended; next interaction will retry:", error);
      });
      return true;
    } catch (error) {
      console.info("VYRA UI sound resume failed:", error);
      return false;
    }
  }

  window.ArchiveSfx = {
    play,
    get enabled() { return enabled; },
    get state() { return ctx?.state || "unavailable"; },
    toggle() {
      enabled = !enabled;
      try { localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0"); } catch (_) {}
      updateToggleUI();
      if (enabled) {
        const audio = ensureContext();
        if (audio) setMasterLevel(MASTER_LEVEL);
        play("toggle", { minGapMs: 0 });
      } else {
        setMasterLevel(0);
      }
    }
  };

  updateToggleUI();

  // Keep the context unlockable after Android pauses the WebView in background.
  // Resuming is attempted only inside user input, satisfying autoplay policy.
  document.addEventListener("pointerdown", resumeFromGesture, { capture: true, passive: true });
  document.addEventListener("keydown", resumeFromGesture, { capture: true, passive: true });

  document.getElementById("soundToggleBtn")?.addEventListener("click", event => {
    event.stopPropagation();
    window.ArchiveSfx.toggle();
  });

  document.addEventListener("click", event => {
    const target = event.target;
    if (!target || typeof target.closest !== "function") return;

    if (target.closest("#charactersTabBtn")) return play("tab", { tab: "characters" });
    if (target.closest("#randomVideosTabBtn")) return play("tab", { tab: "random" });
    if (target.closest("#studioTabBtn")) return play("tab", { tab: "studio" });
    if (target.closest("#dockPlusBtn")) return play("plus");
    if (target.closest("#backHome")) return play("back");
    if (target.closest("#themeToggleBtn")) {
      return play("theme", { toDark: document.documentElement.dataset.theme !== "dark", minGapMs: 120 });
    }
    if (target.closest("[data-character-sort], #toggleRandomVideoSortBtn")) return play("sort");
    if (target.closest("[data-character-id]")) return play("card", { minGapMs: 120 });
    if (target.closest("[data-play-video]")) return play("player", { minGapMs: 120 });
    if (target.closest("#closePlayer, [data-close]")) return play("close");
    if (target.closest("#characterMoreBtn, #randomVideoMoreBtn, [data-video-menu-trigger], #speedBtn")) {
      return play("open", { minGapMs: 80 });
    }
    if (target.closest("#confirmVideoDeleteBtn")) return play("error", { minGapMs: 120 });
    if (target.closest("#archiveDisclosure > summary")) return play("open", { minGapMs: 90 });
    if (target.closest("#refreshArchiveStatsBtn")) return play("sort", { minGapMs: 120 });
    if (target.closest("#topbarAddVideo, #exportArchiveBtn, #exportCharacterVideosMenuBtn, #connectExternalDriveBtn")) {
      return play("plus", { minGapMs: 100 });
    }
  }, { passive: true });

  const toast = document.getElementById("toast");
  if (toast && typeof MutationObserver === "function") {
    let wasShown = false;
    new MutationObserver(() => {
      const isShown = toast.classList.contains("show");
      if (isShown && !wasShown) {
        const message = toast.textContent || "";
        if (/ناموفق|خطا|جدا|قطع|پیدا نشد|معتبر نیست|لغو|پر شده/.test(message)) play("error", { minGapMs: 220 });
        else if (/موفق|ذخیره شد|وصل شد|آماده شد|تغییر کرد|بازیابی شد|روشن شد/.test(message)) play("success", { minGapMs: 220 });
      }
      wasShown = isShown;
    }).observe(toast, { attributes: true, attributeFilter: ["class"] });
  }
})();
