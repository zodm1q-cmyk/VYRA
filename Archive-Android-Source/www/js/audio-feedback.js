/* =====================================================================
   Liquid Crystal Procedural Web Audio Engine (0 KB assets, <1ms latency)
   Synthesizes silky frosted-glass micro-sounds in D-major pentatonic.
   Auto-unlocks on first gesture, rate-limited, silenced during video.
   ===================================================================== */
(() => {
  "use strict";
  const STORAGE_KEY = "archive:sfx";
  let ctx = null;
  let master = null;
  let filter = null;
  let noiseBuf = null;
  let enabled = true;
  const lastPlayed = Object.create(null);

  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "0") enabled = false;
  } catch (_) {}

  const updateToggleUI = () => {
    const btn = document.getElementById("soundToggleBtn");
    const lbl = document.getElementById("soundToggleLabel");
    if (!btn) return;
    btn.classList.toggle("is-muted", !enabled);
    btn.setAttribute("aria-pressed", String(enabled));
    btn.setAttribute("aria-label", enabled ? "قطع کردن افکت صدا" : "فعال کردن افکت صدا");
    if (lbl) lbl.textContent = enabled ? "صدا" : "بی‌صدا";
  };

  const ensureContext = () => {
    if (ctx) {
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      return ctx;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      ctx = new Ctx({ latencyHint: "interactive" });
      filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 5400;
      filter.Q.value = 0.7;

      master = ctx.createGain();
      master.gain.value = 0.22;

      filter.connect(master);
      master.connect(ctx.destination);

      // Pre-build a tiny 90ms white-noise buffer once for airy glass transients
      const len = Math.floor(ctx.sampleRate * 0.09);
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.35));
      }
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      return ctx;
    } catch (_) {
      return null;
    }
  };

  const canPlay = (name, minGapMs = 48) => {
    if (!enabled) return false;
    // Never clash with active video playback
    const playerModal = document.getElementById("playerModal");
    const playerVideo = document.getElementById("playerVideo");
    if (playerModal && !playerModal.hidden && playerVideo && !playerVideo.paused && name !== "player") {
      return false;
    }
    const nowMs = performance.now();
    if (nowMs - (lastPlayed[name] || 0) < minGapMs) return false;
    lastPlayed[name] = nowMs;
    return true;
  };

  // Micro-jitter so repeated interactions feel organic rather than robotic
  const jitter = (freq, amount = 0.015) => freq * (1 + (Math.random() * 2 - 1) * amount);

  const tone = (ac, freq, { type = "sine", delay = 0, attack = 0.004, decay = 0.14, peak = 0.25, slideTo = null } = {}) => {
    const t0 = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), t0 + decay);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
    osc.connect(g);
    g.connect(filter);
    osc.start(t0);
    osc.stop(t0 + attack + decay + 0.02);
  };

  const airBurst = (ac, centerFreq = 2600, { delay = 0, duration = 0.055, peak = 0.075, Q = 2.2 } = {}) => {
    if (!noiseBuf) return;
    const t0 = ac.currentTime + delay;
    const src = ac.createBufferSource();
    src.buffer = noiseBuf;
    const bp = ac.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(centerFreq, t0);
    bp.Q.value = Q;
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    src.connect(bp);
    bp.connect(g);
    g.connect(filter);
    src.start(t0);
    src.stop(t0 + duration + 0.01);
  };

  const play = (name, opts = {}) => {
    if (!canPlay(name, opts.minGapMs ?? 48)) return;
    const ac = ensureContext();
    if (!ac) return;

    switch (name) {
      case "tab": {
        // Pitch-differentiated frosted-glass tap for each dock tab
        const map = { characters: 587.33, random: 659.25, studio: 880.0 }; // D5, E5, A5
        const f = jitter(map[opts.tab] || 659.25, 0.012);
        airBurst(ac, 3200, { duration: 0.04, peak: 0.06, Q: 3.0 });
        tone(ac, f, { type: "sine", attack: 0.003, decay: 0.11, peak: 0.22, slideTo: f * 0.96 });
        tone(ac, f * 2.0, { type: "triangle", attack: 0.003, decay: 0.065, peak: 0.07 });
        break;
      }
      case "card": {
        // Ascending crystalline bloom when entering a character
        const base = jitter(587.33, 0.01); // D5
        airBurst(ac, 2800, { duration: 0.05, peak: 0.055, Q: 2.5 });
        tone(ac, base, { type: "sine", attack: 0.005, decay: 0.18, peak: 0.20, slideTo: base * 1.02 });
        tone(ac, base * 1.5, { type: "sine", delay: 0.045, attack: 0.005, decay: 0.24, peak: 0.17 }); // A5
        tone(ac, base * 2.0, { type: "triangle", delay: 0.065, attack: 0.004, decay: 0.19, peak: 0.06 });
        break;
      }
      case "back": {
        // Gentle descending glass settle returning home
        const f = jitter(659.25, 0.01);
        tone(ac, f, { type: "sine", attack: 0.004, decay: 0.12, peak: 0.16, slideTo: 523.25 });
        tone(ac, 440, { type: "sine", delay: 0.035, attack: 0.004, decay: 0.15, peak: 0.13 });
        break;
      }
      case "plus": {
        // Crisp luminous crystal pluck for central + action
        const f = jitter(783.99, 0.015); // G5
        airBurst(ac, 3600, { duration: 0.036, peak: 0.065, Q: 3.4 });
        tone(ac, f, { type: "sine", attack: 0.003, decay: 0.13, peak: 0.24, slideTo: f * 1.04 });
        tone(ac, f * 2.0, { type: "sine", delay: 0.012, attack: 0.003, decay: 0.09, peak: 0.09 });
        break;
      }
      case "sort":
      case "toggle": {
        // Feather-light water-glass tick
        const f = jitter(987.77, 0.02); // B5
        airBurst(ac, 3900, { duration: 0.028, peak: 0.045, Q: 4.0 });
        tone(ac, f, { type: "sine", attack: 0.002, decay: 0.065, peak: 0.14, slideTo: f * 0.88 });
        break;
      }
      case "theme": {
        // Dark -> Light: bright morning shimmer | Light -> Dark: velvety dusk settle
        if (opts.toDark) {
          tone(ac, 783.99, { type: "sine", attack: 0.008, decay: 0.22, peak: 0.15 });
          tone(ac, 587.33, { type: "sine", delay: 0.055, attack: 0.01, decay: 0.28, peak: 0.16 });
          tone(ac, 392.0,  { type: "triangle", delay: 0.09, attack: 0.012, decay: 0.34, peak: 0.10 });
        } else {
          tone(ac, 587.33, { type: "sine", attack: 0.006, decay: 0.20, peak: 0.14 });
          tone(ac, 880.0,  { type: "sine", delay: 0.05, attack: 0.006, decay: 0.26, peak: 0.16 });
          tone(ac, 1174.66,{ type: "triangle", delay: 0.085, attack: 0.005, decay: 0.30, peak: 0.08 });
        }
        break;
      }
      case "open": {
        // Soft breathy glass reveal
        airBurst(ac, 2400, { duration: 0.065, peak: 0.055, Q: 1.8 });
        tone(ac, 440, { type: "sine", attack: 0.005, decay: 0.13, peak: 0.13, slideTo: 620 });
        break;
      }
      case "close": {
        // Soft muted glass dismiss
        airBurst(ac, 1600, { duration: 0.05, peak: 0.04, Q: 1.8 });
        tone(ac, 540, { type: "sine", attack: 0.004, decay: 0.10, peak: 0.11, slideTo: 360 });
        break;
      }
      case "success": {
        // Warm D-major crystal confirmation chime (D6 -> A6)
        tone(ac, 1174.66, { type: "sine", attack: 0.004, decay: 0.22, peak: 0.18 });
        tone(ac, 1760.0,  { type: "sine", delay: 0.065, attack: 0.004, decay: 0.32, peak: 0.16 });
        tone(ac, 2349.32, { type: "triangle", delay: 0.08, attack: 0.004, decay: 0.22, peak: 0.05 });
        break;
      }
      case "error": {
        // Soft, restrained low-mid bump (never harsh)
        tone(ac, 240, { type: "triangle", attack: 0.005, decay: 0.16, peak: 0.20, slideTo: 155 });
        tone(ac, 190, { type: "sine", delay: 0.07, attack: 0.005, decay: 0.18, peak: 0.15, slideTo: 130 });
        break;
      }
      case "player": {
        const f = jitter(523.25, 0.015);
        tone(ac, f, { type: "sine", attack: 0.003, decay: 0.085, peak: 0.14 });
        break;
      }
    }
  };

  // Expose API globally so core handlers stay decoupled
  window.ArchiveSfx = {
    play,
    get enabled() { return enabled; },
    toggle() {
      enabled = !enabled;
      try { localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0"); } catch (_) {}
      updateToggleUI();
      if (enabled) play("toggle", { minGapMs: 0 });
    }
  };

  updateToggleUI();

  // First-gesture AudioContext unlock (Chrome Android autoplay compliance)
  const unlock = () => {
    if (enabled) ensureContext();
    window.removeEventListener("pointerdown", unlock, true);
    window.removeEventListener("keydown", unlock, true);
  };
  window.addEventListener("pointerdown", unlock, { capture: true, passive: true, once: true });
  window.addEventListener("keydown", unlock, { capture: true, passive: true, once: true });

  // Wire header Sound Toggle
  document.getElementById("soundToggleBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    window.ArchiveSfx.toggle();
  });

  // Smart delegated listeners (zero mutation to core storage/ZIP/WebGL logic)
  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!t || !t.closest) return;

    if (t.closest("#charactersTabBtn")) return play("tab", { tab: "characters" });
    if (t.closest("#randomVideosTabBtn")) return play("tab", { tab: "random" });
    if (t.closest("#studioTabBtn")) return play("tab", { tab: "studio" });
    if (t.closest("#dockPlusBtn")) return play("plus");
    if (t.closest("#backHome")) return play("back");
    if (t.closest("#themeToggleBtn")) {
      const goingDark = document.documentElement.dataset.theme !== "dark";
      return play("theme", { toDark: goingDark, minGapMs: 120 });
    }
    if (t.closest("[data-character-sort]")) return play("sort");
    if (t.closest("#toggleRandomVideoSortBtn")) return play("sort");
    if (t.closest("[data-character-id]")) return play("card", { minGapMs: 120 });
    if (t.closest("[data-play-video]")) return play("player", { minGapMs: 120 });
    if (t.closest("#closePlayer")) return play("close");
    if (t.closest("[data-close]")) return play("close");
    if (t.closest("#characterMoreBtn, #randomVideoMoreBtn, [data-video-menu-trigger], #speedBtn")) {
      return play("open", { minGapMs: 80 });
    }
    if (t.closest("#confirmVideoDeleteBtn")) return play("error", { minGapMs: 120 });
    if (t.closest("#archiveDisclosure > summary")) return play("open", { minGapMs: 90 });
    if (t.closest("#refreshArchiveStatsBtn")) return play("sort", { minGapMs: 120 });
    if (t.closest("#topbarAddVideo, #exportArchiveBtn, #exportCharacterVideosMenuBtn, #connectExternalDriveBtn")) {
      return play("plus", { minGapMs: 100 });
    }
  }, { passive: true });

  // Subtle toast-driven acoustic feedback (auto-classifies Persian success vs error)
  const toastEl = document.getElementById("toast");
  if (toastEl && typeof MutationObserver === "function") {
    let wasShown = false;
    new MutationObserver(() => {
      const isShown = toastEl.classList.contains("show");
      if (isShown && !wasShown) {
        const msg = toastEl.textContent || "";
        if (/ناموفق|خطا|جدا|قطع|پیدا نشد|معتبر نیست|لغو|پر شده/.test(msg)) play("error", { minGapMs: 220 });
        else if (/موفق|ذخیره شد|وصل شد|آماده شد|تغییر کرد|بازیابی شد|روشن شد/.test(msg)) play("success", { minGapMs: 220 });
      }
      wasShown = isShown;
    }).observe(toastEl, { attributes: true, attributeFilter: ["class"] });
  }
})();
