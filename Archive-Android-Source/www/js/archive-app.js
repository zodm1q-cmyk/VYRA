(() => {
      'use strict';

      const DB_NAME = 'revayat-character-studio';
      // v5 is a non-destructive schema upgrade. Older installations may still
      // have useful local records that need to remain available for recovery.
      const DB_VERSION = 5;
      const DRIVE_MANIFEST_FILE = 'Archive_Index.json';
      const MAX_IMAGE_SIZE = 35 * 1024 * 1024;
      const MAX_VIDEO_COUNT_PER_ADD = 30;
      const MOBILE_PREVIEW_SETTING_KEY = 'mobileAutoVideoPreview';
      const LOCAL_SETTINGS_KEY = 'revayat:settings';
      const THEME_STORAGE_KEY = 'archive:theme';
      const APP_LOCATION_KEY = 'revayat:app-location';
      let activeTheme = 'light';
      let mobileAutoVideoPreviewEnabled = true;
      let db = null;
      let dbOpenPromise = null;
      let storageMode = 'uninitialized';
      let storageError = null;
      const EXTERNAL_DRIVE_HANDLE_KEY = 'revayat:external-drive-handle';
      const EXTERNAL_DRIVE_FOLDER_NAME = 'Revayat_Character_Studio';
      const EXTERNAL_DRIVE_PROBE_FILE = '.revayat-drive-check';
      let externalDriveHandle = null;
      let externalDriveWorkspaceRoot = null;
      let externalDriveWorkspaceHandle = null;
      let driveManifest = null;
      let driveManifestHandle = null;
      let driveManifestLoadPromise = null;
      let driveManifestWriteChain = Promise.resolve();
      let externalDriveState = 'disconnected';
      let externalDriveBusy = false;
      let externalDriveMonitorTimer = null;
      let externalDriveProbeInFlight = false;
      let externalDriveProbePromise = null;
      let characterSaveInProgress = false;
      let lastDriveReconnectProbeAt = 0;
      const memoryStore = { settings: Object.create(null) };
      let activeCharacterId = null;
      let activeCharacterRecord = null;
      let activeHomeTab = 'characters';
      let homeTabSwitchSequence = 0;
      let suspendedDetailScrollY = 0;
      // Each visible tab owns its own document scroll offset. Detail views are
      // keyed by character ID so their position never leaks into another tab.
      let tabScrollPositions = { home: { characters: 0, random: 0, studio: 0 }, details: Object.create(null) };
      let locationSaveTimer = null;
      let restoringAppLocation = false;
      let charactersCache = null;
      let charactersCachePromise = null;
      let charactersCacheRevision = 0;
      let characterImageObserver = null;
      const characterVideosCache = new Map();
      const characterVideosCachePromises = new Map();
      let characterVideosCacheRevision = 0;
      const characterImageHydrationPromises = new Map();
      let characterOpenSequence = 0;
      let videoRenderSequence = 0;
      let archiveMetricsCache = null;
      let archiveMetricsPromise = null;
      let archiveMetricsVersion = 0;
      const thumbnailGenerationInFlight = new Set();
      let randomVideosCache = null;
      let randomVideosCachePromise = null;
      let randomVideosCacheRevision = 0;
      // A local SAF copy shadows (but never replaces) the HDD manifest record.
      // This index is device-local and is revalidated whenever archive views refresh.
      let localVideoCopyIndex = new Map();
      let localVideoCopyIndexUpdatedAt = 0;
      let localVideoCopyIndexPromise = null;
      let localVideoCopyIndexPromiseForce = false;
      let localVideoCopyIndexRevision = 0;
      let localVideoCopyWatchdogTimer = null;
      let localVideoCopyWatchdogBusy = false;
      let homeRenderSequence = 0;
      let randomRenderSequence = 0;
      let randomVideoSort = 'newest';
      let characterSortMode = 'newest';
      let videoAddTarget = 'character';
      let editingVideoAction = null;
      let pendingVideoDelete = null;
      let activePlayerUrl = null;
      let activePlayerStreamToken = null;
      let activePlayerRecord = null;
      let toastTimer = null;
      let homeSearchTimer = null;
      let randomSearchTimer = null;
      let selectedImage = null;
      let selectedImageSnapshotPromise = null;
      let selectedImageSnapshotError = null;
      let imageSelectionRevision = 0;
      let editingCharacterId = null;
      let existingCharacterImage = null;
      let previewUrl = null;
      let speedIndex = 2;
      let playerControlsTimer = null;
      let revealOnlyNextStageTap = false;
      let playerScrubbing = false;
      let addingVideos = false;
      let archiveExportRunning = false;
      let characterExportRunning = false;
      let characterExportSnapshot = null;
      let videoSaveRunning = false;
      const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
      const imageUrls = new Map();
      let zipCrcWorker = null;
      let zipCrcWorkerUrl = null;
      let zipCrcJobSequence = 0;
      const zipCrcJobs = new Map();
      const $ = id => document.getElementById(id);
      const nativeAndroidArchive = Boolean(window.__nativeArchiveDrive?.available);
      // Detect the Android host independently of plugin readiness. If the bridge
      // is temporarily unavailable, Android must still never expose the legacy web player.
      const androidNativePlaybackRequired = nativeAndroidArchive ||
        window.Capacitor?.getPlatform?.() === 'android';

      // Optional, zero-cost-by-default navigation diagnostics. Open the file
      // with ?perf=1 to log navigation-to-render timings and long main-thread tasks.
      const ARCHIVE_PERF_DEBUG = (() => {
        try { return new URLSearchParams(window.location.search).get('perf') === '1'; }
        catch (_) { return false; }
      })();
      let archivePerfSequence = 0;
      let activeNavigationPerfMark = null;
      function beginArchiveNavigationMeasure(label) {
        if (!ARCHIVE_PERF_DEBUG || !window.performance?.mark) return null;
        if (activeNavigationPerfMark) {
          performance.clearMarks(`${activeNavigationPerfMark.id}-start`);
          activeNavigationPerfMark = null;
        }
        const mark = {id:`archive-nav-${++archivePerfSequence}`, label:String(label || 'navigation')};
        activeNavigationPerfMark = mark;
        performance.mark(`${mark.id}-start`);
        return mark;
      }
      function finishArchiveNavigationMeasure(mark) {
        if (!mark || activeNavigationPerfMark !== mark) return;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (activeNavigationPerfMark !== mark) return;
          const endMark = `${mark.id}-paint`;
          const measureName = `${mark.label} (${mark.id})`;
          try {
            performance.mark(endMark);
            performance.measure(measureName, `${mark.id}-start`, endMark);
            const entries = performance.getEntriesByName(measureName, 'measure');
            const result = entries[entries.length - 1];
            if (result) console.info(`[Archive Perf] ${mark.label}: ${result.duration.toFixed(1)} ms (through two animation frames)`);
          } catch (error) { console.info('[Archive Perf] Measurement unavailable:', error); }
          performance.clearMarks(`${mark.id}-start`);
          performance.clearMarks(endMark);
          performance.clearMeasures(measureName);
          if (activeNavigationPerfMark === mark) activeNavigationPerfMark = null;
        }));
      }
      if (ARCHIVE_PERF_DEBUG && 'PerformanceObserver' in window) {
        try {
          const longTaskObserver = new PerformanceObserver(entries => {
            for (const entry of entries.getEntries()) {
              console.warn(`[Archive Perf] Long main-thread task: ${entry.duration.toFixed(1)} ms`, entry);
            }
          });
          longTaskObserver.observe({entryTypes:['longtask']});
        } catch (error) { console.info('[Archive Perf] Long-task observation unavailable:', error); }
      }

      // Versioned cache invalidation prevents an older in-flight HDD/IndexedDB
      // read from repopulating a cache after a newer manifest mutation.
      function invalidateArchiveDataCaches() {
        charactersCacheRevision++;
        randomVideosCacheRevision++;
        characterVideosCacheRevision++;
        charactersCache = null;
        randomVideosCache = null;
        characterVideosCache.clear();
        charactersCachePromise = null;
        randomVideosCachePromise = null;
        characterVideosCachePromises.clear();
      }

      const icons = {
        film: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m10 9 5 3-5 3V9Z"/></svg>',
        arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
        trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6m4 4v6m6-6v6"/></svg>'
      };

      let themeDockRefreshTimer = 0;
      let themeTransitionBusy = false;
      let activeThemeTarget = null;
      let queuedThemeTarget = null;

      function scheduleThemeDockRefresh() {
        window.clearTimeout(themeDockRefreshTimer);
        // The WebGL dock rebuilds screen-sized textures. Never run that work
        // during the theme snapshot animation; refresh once the visual commit settles.
        themeDockRefreshTimer = window.setTimeout(() => {
          const refresh = () => {
            if (document.hidden) return;
            window.ArchiveRefractiveDock?.refresh();
          };
          if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(refresh, { timeout: 650 });
          } else {
            window.requestAnimationFrame(refresh);
          }
        }, 150);
      }

      function applyTheme(theme, persist = false, refreshDock = false) {
        activeTheme = theme === 'dark' ? 'dark' : 'light';
        document.documentElement.dataset.theme = activeTheme;
        document.documentElement.style.colorScheme = activeTheme;
        const dark = activeTheme === 'dark';
        const toggle = $('themeToggleBtn');
        if (toggle) {
          toggle.setAttribute('aria-pressed', String(dark));
          toggle.setAttribute('aria-label', dark ? 'فعال کردن تم روشن' : 'فعال کردن تم تاریک');
          const label = $('themeToggleLabel');
          if (label) label.textContent = dark ? 'روشن' : 'تاریک';
        }
        const themeColor = document.querySelector('meta[name="theme-color"]');
        if (themeColor) themeColor.setAttribute('content', dark ? '#0c111a' : '#f4f6f8');
        if (persist) {
          try { window.localStorage.setItem(THEME_STORAGE_KEY, activeTheme); }
          catch (error) { console.warn('Theme preference could not be saved:', error); }
        }
        if (refreshDock) scheduleThemeDockRefresh();
      }

      function finishThemeTransition(target) {
        // A failed/aborted browser transition must never leave the selected
        // theme half-applied.
        if (activeTheme !== target) applyTheme(target, true, false);
        document.documentElement.style.removeProperty('--vt-x');
        document.documentElement.style.removeProperty('--vt-y');
        themeTransitionBusy = false;
        activeThemeTarget = null;

        const queued = queuedThemeTarget;
        queuedThemeTarget = null;
        if (queued && queued !== activeTheme) {
          runThemeTransition(queued, null);
          return;
        }
        scheduleThemeDockRefresh();
      }

      function runThemeTransition(target, event) {
        themeTransitionBusy = true;
        activeThemeTarget = target;
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const btn = $('themeToggleBtn');
        const rect = btn?.getBoundingClientRect?.();
        const x = rect ? Math.round(rect.left + rect.width / 2) : (event?.clientX || window.innerWidth / 2);
        const y = rect ? Math.round(rect.top + rect.height / 2) : (event?.clientY || window.innerHeight - 40);

        if (!reduced && typeof document.startViewTransition === 'function') {
          document.documentElement.style.setProperty('--vt-x', `${x}px`);
          document.documentElement.style.setProperty('--vt-y', `${y}px`);
          try {
            const transition = document.startViewTransition(() => applyTheme(target, true, false));
            // Handle both successful and skipped/aborted transitions without
            // creating an unhandled rejected promise from .finally().
            transition.finished.then(
              () => finishThemeTransition(target),
              () => finishThemeTransition(target)
            );
            return;
          } catch (error) {
            console.warn('Theme view transition unavailable; using instant theme update:', error);
          }
        }

        applyTheme(target, true, false);
        if (!reduced && btn && typeof btn.animate === 'function') {
          const animation = btn.animate([
            { transform: 'scale(1) rotate(0deg)' },
            { transform: 'scale(.92) rotate(-8deg)', offset: .38 },
            { transform: 'scale(1.045) rotate(4deg)', offset: .72 },
            { transform: 'scale(1) rotate(0deg)' }
          ], { duration: 300, easing: 'cubic-bezier(.18,.82,.22,1)' });
          animation.finished.then(() => finishThemeTransition(target), () => finishThemeTransition(target));
        } else {
          finishThemeTransition(target);
        }
      }

      function initializeTheme() {
        let savedTheme = 'light';
        try { savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY) || 'light'; }
        catch (_) { savedTheme = 'light'; }
        // The dock initializes after this bootstrap; it does not need a costly
        // resize/texture rebuild here.
        applyTheme(savedTheme, false, false);
      }

      function toggleTheme(event) {
        const base = queuedThemeTarget || activeThemeTarget || activeTheme;
        const nextTheme = base === 'dark' ? 'light' : 'dark';
        if (themeTransitionBusy) {
          queuedThemeTarget = nextTheme;
          return;
        }
        runThemeTransition(nextTheme, event);
      }
      function initializeArchiveDisclosure() {
        const disclosure = $('archiveDisclosure');
        if (!disclosure) return;
        try { disclosure.open = window.localStorage.getItem('revayat.archiveDisclosure.open') === '1'; }
        catch (_) { disclosure.open = false; }
        disclosure.addEventListener('toggle', () => {
          try { window.localStorage.setItem('revayat.archiveDisclosure.open', disclosure.open ? '1' : '0'); }
          catch (_) {}
        });
      }
      function makeId() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
        return `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
      }
      function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
      }
      function faNumber(value) { return Number(value || 0).toLocaleString('fa-IR'); }
      function sanitizeTabScrollPositions(raw) {
        const clean = { home: { characters: 0, random: 0, studio: 0 }, details: Object.create(null) };
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clean;
        for (const tab of ['characters', 'random', 'studio']) {
          const value = Number(raw.home?.[tab]);
          if (Number.isFinite(value) && value >= 0) clean.home[tab] = Math.min(10000000, Math.round(value));
        }
        if (raw.details && typeof raw.details === 'object' && !Array.isArray(raw.details)) {
          for (const [id, value] of Object.entries(raw.details).slice(-160)) {
            const y = Number(value);
            if (id && id.length <= 160 && Number.isFinite(y) && y >= 0) clean.details[id] = Math.min(10000000, Math.round(y));
          }
        }
        return clean;
      }
      function getVisibleScrollContext() {
        const detail = $('detailView');
        if (detail && !detail.classList.contains('hidden-view') && activeCharacterId != null) {
          return { type: 'detail', id: String(activeCharacterId) };
        }
        const pane = [...document.querySelectorAll('.home-pane')].find(item => !item.hidden && !item.inert);
        const paneTabs = { charactersPane: 'characters', randomVideosPane: 'random', studioPane: 'studio' };
        return { type: 'home', tab: paneTabs[pane?.id] || activeHomeTab || 'characters' };
      }
      function setTabScrollPosition(context, value) {
        if (!context) return;
        const y = Math.max(0, Math.min(10000000, Math.round(Number(value) || 0)));
        if (context.type === 'detail' && context.id != null) {
          tabScrollPositions.details[String(context.id)] = y;
          const ids = Object.keys(tabScrollPositions.details);
          if (ids.length > 160) delete tabScrollPositions.details[ids[0]];
          if (String(context.id) === String(activeCharacterId)) suspendedDetailScrollY = y;
        } else if (context.type === 'home' && ['characters', 'random', 'studio'].includes(context.tab)) {
          tabScrollPositions.home[context.tab] = y;
        }
      }
      function getTabScrollPosition(context, fallback = 0) {
        if (!context) return Math.max(0, Number(fallback) || 0);
        const value = context.type === 'detail'
          ? tabScrollPositions.details[String(context.id)]
          : tabScrollPositions.home[context.tab];
        return Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : Math.max(0, Number(fallback) || 0);
      }
      const HOME_SCROLL_HOSTS = Object.freeze({
        characters: 'charactersPane',
        random: 'randomVideosPane',
        studio: 'studioPane'
      });
      function getScrollHost(context = getVisibleScrollContext()) {
        if (!context) return null;
        if (context.type === 'detail') return $('detailView');
        const id = HOME_SCROLL_HOSTS[context.tab];
        return id ? $(id) : null;
      }
      function getScrollOffset(context = getVisibleScrollContext()) {
        const host = getScrollHost(context);
        return Math.max(0, Number(host?.scrollTop) || 0);
      }
      function setScrollOffset(context, value) {
        const host = getScrollHost(context);
        if (!host) return 0;
        const wanted = Math.max(0, Math.round(Number(value) || 0));
        const max = Math.max(0, host.scrollHeight - host.clientHeight);
        host.scrollTop = Math.min(wanted, max);
        return host.scrollTop;
      }
      function captureTabScrollPosition(context = getVisibleScrollContext(), value = getScrollOffset(context)) {
        setTabScrollPosition(context, value);
      }
      function restoreTabScrollPosition(context, fallback = 0, isCurrent = () => true, afterRestore = null) {
        const target = getTabScrollPosition(context, fallback);
        requestAnimationFrame(() => {
          if (!isCurrent()) return;
          setScrollOffset(context, target);
          captureTabScrollPosition(context, getScrollOffset(context));
          if (typeof afterRestore === 'function') afterRestore();
        });
      }
      function restoreDeferredTabScroll(context, target, isCurrent = () => true) {
        const wanted = Math.max(0, Math.round(Number(target) || 0));
        if (!wanted) return;
        // A cold tab can initially have too little content to reach its saved
        // offset. Restore only after its list grows, and only if the user has
        // not started scrolling manually in the meantime.
        requestAnimationFrame(() => {
          if (!isCurrent()) return;
          const host = getScrollHost(context);
          if (!host) return;
          const committedTop = host.scrollTop;
          const maxTop = Math.max(0, host.scrollHeight - host.clientHeight);
          if (maxTop <= committedTop + 1 || wanted <= committedTop + 1) return;
          requestAnimationFrame(() => {
            if (!isCurrent() || Math.abs(host.scrollTop - committedTop) > 1) return;
            setScrollOffset(context, wanted);
            captureTabScrollPosition(context, getScrollOffset(context));
          });
        });
      }
      let tabScrollCommitSequence = 0;
      function prepareTabScrollForCommit(context, fallback = 0) {
        const target = getTabScrollPosition(context, fallback);
        const token = ++tabScrollCommitSequence;
        // The destination pane is made visible immediately before this commit.
        // Set its own scrollTop in the same JavaScript task, before the next paint.
        return (isCurrent = () => true, afterRestore = null) => {
          if (token !== tabScrollCommitSequence || !isCurrent()) return;
          setScrollOffset(context, target);
          captureTabScrollPosition(context, getScrollOffset(context));
          requestAnimationFrame(() => {
            if (token !== tabScrollCommitSequence || !isCurrent()) return;
            if (typeof afterRestore === 'function') afterRestore();
          });
        };
      }
      function snapshotTabScrollPositions() {
        return sanitizeTabScrollPositions(tabScrollPositions);
      }
      function readAppLocation() {
        try {
          const parsed = JSON.parse(window.localStorage.getItem(APP_LOCATION_KEY) || '{}');
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
          const tab = ['characters','random','studio'].includes(parsed.tab) ? parsed.tab : 'characters';
          return {
            view: parsed.view === 'detail' ? 'detail' : 'home',
            tab,
            characterId: parsed.characterId == null ? null : String(parsed.characterId),
            scrollY: Math.max(0, Number(parsed.scrollY) || 0),
            detailScrollY: Math.max(0, Number(parsed.detailScrollY) || 0),
            scrollPositions: parsed.scrollPositions && typeof parsed.scrollPositions === 'object' ? sanitizeTabScrollPositions(parsed.scrollPositions) : null
          };
        } catch (_) { return null; }
      }
      function persistAppLocation() {
        if (restoringAppLocation) return;
        try {
          const context = getVisibleScrollContext();
          const currentOffset = getScrollOffset(context);
          captureTabScrollPosition(context, currentOffset);
          const isDetail = context.type === 'detail' && Boolean(activeCharacterId);
          const location = {
            view: isDetail ? 'detail' : 'home',
            tab: context.type === 'home' ? context.tab : activeHomeTab,
            characterId: activeCharacterId == null ? null : String(activeCharacterId),
            scrollY: Math.max(0, Math.round(currentOffset)),
            detailScrollY: isDetail ? Math.max(0, Math.round(currentOffset)) : Math.max(0, Math.round(suspendedDetailScrollY || 0)),
            scrollPositions: snapshotTabScrollPositions(),
            savedAt: Date.now()
          };
          window.localStorage.setItem(APP_LOCATION_KEY, JSON.stringify(location));
        } catch (error) { console.info('App location could not be saved:', error); }
      }
      function scheduleAppLocationSave() {
        if (restoringAppLocation) return;
        clearTimeout(locationSaveTimer);
        locationSaveTimer = setTimeout(persistAppLocation, 180);
      }
      function restoreScrollPosition(scrollY, context = getVisibleScrollContext()) {
        const target = Math.max(0, Number(scrollY) || 0);
        setTabScrollPosition(context, target);
        // Restored views are already active at this point; apply before a paint.
        setScrollOffset(context, target);
        requestAnimationFrame(() => {
          captureTabScrollPosition(context, getScrollOffset(context));
          restoringAppLocation = false;
          persistAppLocation();
        });
      }
      function normalizeSearchText(value) {
        return String(value ?? '').normalize('NFKC').toLocaleLowerCase('fa')
          .replace(/[\u064A\u0649ئ]/g, 'ی').replace(/[\u0643]/g, 'ک').replace(/[ۀة]/g, 'ه')
          .replace(/[أإآٱ]/g, 'ا').replace(/ؤ/g, 'و')
          .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
          .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
          .replace(/\u0640/g, '').replace(/[\u064B-\u065F\u0670]/g, '').replace(/[\u200c\u200f\u200e]/g, ' ')
          .replace(/\s+/g, ' ').trim();
      }
      function formatDuration(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
        const s = Math.floor(seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
        return h ? `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(r).padStart(2,'0')}` : `${String(m).padStart(2,'0')}:${String(r).padStart(2,'0')}`;
      }
      function formatSize(bytes) {
        if (!Number.isFinite(Number(bytes)) || Number(bytes) <= 0) return 'نامشخص';
        const value = Number(bytes);
        const units = ['B','KB','MB','GB'];
        const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), 3);
        return `${faNumber((value / Math.pow(1024, index)).toFixed(index ? 1 : 0))} ${units[index]}`;
      }
      function formatTransferBytes(bytes) {
        const value = Math.max(0, Number(bytes) || 0);
        if (value < 1024) return `${faNumber(Math.round(value))} B`;
        return formatSize(value);
      }
      function formatTransferSpeed(bytesPerSecond) {
        const speed = Number(bytesPerSecond) || 0;
        return speed > 0 ? `${formatTransferBytes(speed)}/s` : '—';
      }
      function formatTransferEta(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0 || seconds > 99 * 3600) return '—';
        if (seconds < 1) return 'کمتر از ۱ ثانیه';
        return formatDuration(seconds);
      }
      function createTransferReporter(prefix, totalBytes, initialTitle = '') {
        const total = Math.max(0, Number(totalBytes) || 0);
        let lastDone = 0;
        let lastAt = performance.now();
        let smoothedSpeed = 0;
        const ids = {
          bar: `${prefix}Bar`, percent: prefix === 'videoProgress' ? 'videoProgressPercent' : 'archiveExportPercent',
          bytes: prefix === 'videoProgress' ? 'videoProgressBytes' : 'archiveExportBytes',
          speed: prefix === 'videoProgress' ? 'videoProgressSpeed' : 'archiveExportSpeed',
          eta: prefix === 'videoProgress' ? 'videoProgressEta' : 'archiveExportEta',
          title: prefix === 'videoProgress' ? 'videoProgressTitle' : 'archiveExportProgressTitle',
          file: prefix === 'videoProgress' ? 'videoProgressFile' : 'archiveExportProgressFile',
          label: prefix === 'videoProgress' ? 'videoProgressLabel' : 'archiveExportProgressLabel'
        };
        const setText = (id, value) => { const node = $(id); if (node) node.textContent = value; };
        setText(ids.title, initialTitle || 'در حال پردازش');
        return (doneBytes, label = '', title = '') => {
          const done = Math.max(0, Math.min(total || Number(doneBytes) || 0, Number(doneBytes) || 0));
          const now = performance.now();
          const elapsed = Math.max(0.001, (now - lastAt) / 1000);
          const delta = Math.max(0, done - lastDone);
          if (delta > 0) {
            const instant = delta / elapsed;
            smoothedSpeed = smoothedSpeed > 0 ? (smoothedSpeed * 0.68 + instant * 0.32) : instant;
            lastDone = done;
            lastAt = now;
          }
          const percent = total > 0 ? Math.max(0, Math.min(100, (done / total) * 100)) : 100;
          const eta = smoothedSpeed > 0 ? (total - done) / smoothedSpeed : NaN;
          const bar = $(ids.bar);
          if (bar) bar.style.width = `${percent.toFixed(2)}%`;
          setText(ids.percent, `${faNumber(percent.toFixed(percent >= 10 ? 1 : 2))}٪`);
          setText(ids.bytes, `${formatTransferBytes(done)} / ${formatTransferBytes(total)}`);
          setText(ids.speed, formatTransferSpeed(smoothedSpeed));
          setText(ids.eta, percent >= 100 ? 'تمام شد' : formatTransferEta(eta));
          if (label) setText(ids.file, label);
          if (title) setText(ids.title, title);
          return {percent, speed:smoothedSpeed, eta};
        };
      }
      function resetTransferProgress(prefix) {
        const isVideo = prefix === 'videoProgress';
        const ids = isVideo
          ? ['videoProgressBar','videoProgressPercent','videoProgressBytes','videoProgressSpeed','videoProgressEta','videoProgressTitle','videoProgressFile','videoProgressLabel']
          : ['archiveExportProgressBar','archiveExportPercent','archiveExportBytes','archiveExportSpeed','archiveExportEta','archiveExportProgressTitle','archiveExportProgressFile','archiveExportProgressLabel'];
        for (const id of ids) { const node = $(id); if (!node) continue; if (id.endsWith('Bar')) node.style.width = '0%'; }
        if (isVideo) {
          $('videoProgressPercent').textContent = '۰٪'; $('videoProgressBytes').textContent = '۰ B / ۰ B'; $('videoProgressSpeed').textContent = '—'; $('videoProgressEta').textContent = '—';
          $('videoProgressTitle').textContent = 'کپی مستقیم روی هارد'; $('videoProgressFile').textContent = 'در انتظار شروع انتقال…'; $('videoProgressLabel').textContent = 'فایل مستقیماً از منبع به هارد نوشته می‌شود.';
        } else {
          $('archiveExportPercent').textContent = '۰٪'; $('archiveExportBytes').textContent = '۰ B / ۰ B'; $('archiveExportSpeed').textContent = '—'; $('archiveExportEta').textContent = '—';
          $('archiveExportProgressTitle').textContent = 'ساخت آرشیو ZIP'; $('archiveExportProgressFile').textContent = 'در حال آماده‌سازی…'; $('archiveExportProgressLabel').textContent = 'در حال بررسی فایل‌های آرشیو…';
        }
      }

      function formatDate(timestamp) {
        try { return new Date(timestamp).toLocaleDateString('fa-IR', {year:'numeric',month:'short',day:'numeric'}); }
        catch (_) { return ''; }
      }
      function explainError(error) {
        const name = error && error.name;
        const msg = String(error?.message || '');
        if (name === 'QuotaExceededError') return 'فضای ذخیره‌سازی دستگاه پر شده؛ کمی فضا خالی کن و دوباره امتحان کن.';
        if (name === 'SourceImageReadError') return msg || 'خواندن عکس از گالری کامل نشد؛ عکس را دوباره انتخاب کن.';
        if (name === 'NotReadableError' || /requested file could not be read/i.test(msg)) return 'مرورگر هنگام دسترسی به فایل روی هارد با خطای خواندن مواجه شد. اتصال هارد را از تب هارد دوباره بررسی کن؛ اگر خطا تکرار شد، Chrome یا برنامهٔ مدیریت فایل دیگری را که هم‌زمان به همان هارد دسترسی دارد ببند و عکس را دوباره انتخاب کن.';
        if (name === 'SecurityError' || name === 'NotAllowedError') return 'اجازهٔ نوشتن روی هارد در دسترس نیست. از تب هارد، «اتصال مجدد» را بزن و دوباره اجازهٔ دسترسی بده.';
        if (name === 'DataCloneError' || /InvalidBlob|Failed to write blobs/i.test(name + ' ' + msg)) return 'فایل انتخاب‌شده به‌صورت خام در حافظه قابل نوشتن نبود؛ تصویر یا ویدئو را دوباره انتخاب کن تا به‌صورت امن ذخیره شود.';
        if (name === 'VersionError' || name === 'InvalidStateError') return 'پایگاه داده در نسخهٔ دیگری باز مانده است. زبانه‌های قبلی برنامه را ببند و صفحه را دوباره باز کن.';
        if (name === 'AbortError') return 'عملیات ذخیره‌سازی لغو شد؛ دوباره تلاش کن.';
        return error?.message || 'ذخیره با خطا مواجه شد و هیچ اطلاعاتی پاک نشد.';
      }
      function showToast(message, duration = 3000) {
        const toast = $('toast'); toast.textContent = message; toast.classList.add('show');
        clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('show'), duration);
      }

      // ذخیرهٔ Blob/File بدون خواندن کامل فایل در RAM.
      // arrayBuffer/FileReader برای ویدئوهای بزرگ می‌توانست چند کپی صدها مگابایتی بسازد و Chrome را ببندد.
      async function normalizeBlobForStorage(blob, fallbackMime = 'application/octet-stream') {
        if (!blob) return null;
        if (typeof Blob === 'undefined' || !(blob instanceof Blob)) {
          throw new Error('فایل انتخاب‌شده از نوع Blob معتبر نیست. فایل را دوباره از حافظه انتخاب کن.');
        }
        const mime = (typeof blob.type === 'string' && blob.type.trim()) ? blob.type.trim() : fallbackMime;
        try {
          // Blob.slice داده را در یک Blob جدید بدون کپی کامل در حافظه نگه می‌دارد.
          return blob.slice(0, blob.size, mime);
        } catch (_) {
          return blob;
        }
      }

      // Android file pickers may return a File/Blob backed by a temporary content
      // provider reference. slice() alone can keep that backing reference alive;
      // a byte snapshot makes the selected profile image independent before the
      // later HDD write begins. Profile images are capped at MAX_IMAGE_SIZE.
      async function materializeImageBlob(source, fallbackMime = 'image/jpeg') {
        if (!(source instanceof Blob)) throw new TypeError('فایل عکس انتخاب‌شده معتبر نیست.');
        if (!source.size) throw new Error('فایل عکس خالی است؛ عکس دیگری انتخاب کن.');
        if (source.size > MAX_IMAGE_SIZE) throw new Error('حجم عکس انتخاب‌شده زیاد است؛ عکس کم‌حجم‌تری انتخاب کن.');
        const mime = (typeof source.type === 'string' && source.type.trim()) ? source.type.trim() : fallbackMime;
        let bytes;
        try {
          bytes = await source.arrayBuffer();
        } catch (cause) {
          const error = new Error('خواندن عکس از منبع انتخاب‌شده کامل نشد. عکس را دوباره از گالری انتخاب کن و تا پایان آماده‌سازی آن صبر کن.');
          error.name = 'SourceImageReadError';
          error.cause = cause;
          throw error;
        }
        if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== source.size) {
          const error = new Error('دادهٔ عکس کامل دریافت نشد. لطفاً عکس را دوباره انتخاب کن.');
          error.name = 'SourceImageReadError';
          throw error;
        }
        // This Blob owns a stable byte snapshot; it no longer depends on the
        // temporary File object returned by the Android picker.
        return new Blob([bytes], {type:mime});
      }

      function openDatabase() {
        if (db) return Promise.resolve(db);
        if (dbOpenPromise) return dbOpenPromise;
        dbOpenPromise = new Promise((resolve, reject) => {
          let request;
          let settled = false;
          let openTimer = null;
          const clearOpenTimer = () => { if (openTimer !== null) { clearTimeout(openTimer); openTimer = null; } };
          const fail = error => {
            if (settled) return;
            settled = true;
            clearOpenTimer();
            reject(error || new Error('باز کردن پایگاه داده ناموفق بود.'));
          };
          try {
            if (!window.indexedDB) throw new Error('IndexedDB در این محیط در دسترس نیست.');
            request = window.indexedDB.open(DB_NAME, DB_VERSION);
          } catch (error) { fail(error); return; }
          openTimer = setTimeout(() => {
            fail(new Error('اتصال به حافظه بیش از حد طول کشید. برنامه را در Chrome معمولی باز کن و زبانه‌های قدیمی همین برنامه را ببند.'));
          }, 6500);
          request.onupgradeneeded = event => {
            const database = request.result;
            // Never delete an existing object store during an upgrade. Even though
            // the current archive is HDD-first, old phone-side records may be the
            // only recoverable copy for a user migrating from an earlier release.
            if (!database.objectStoreNames.contains('settings')) {
              database.createObjectStore('settings', {keyPath:'key'});
            }
          };
          request.onsuccess = () => {
            const opened = request.result;
            if (settled) { try { opened.close(); } catch (_) {} return; }
            settled = true;
            clearOpenTimer();
            db = opened;
            db.onversionchange = () => {
              try { db.close(); } catch (_) {}
              db = null;
              dbOpenPromise = null;
              storageMode = 'uninitialized';
              const status = $('storageStatus');
              if (status) status.textContent = 'اتصال دوباره به حافظه…';
            };
            db.onclose = () => { db = null; dbOpenPromise = null; };
            resolve(db);
          };
          request.onerror = () => fail(request.error || new Error('باز کردن پایگاه داده ناموفق بود.'));
          request.onblocked = () => {
            fail(new Error('اتصال حافظه توسط زبانهٔ دیگری مسدود شده است. زبانه‌های قبلی برنامه را ببند و دوباره تلاش کن.'));
          };
        }).catch(error => {
          dbOpenPromise = null;
          throw error;
        });
        return dbOpenPromise;
      }

      async function ensureStorage() {
        if (storageMode === 'indexeddb' && db) return storageMode;
        if (storageMode === 'indexeddb' && !db) storageMode = 'uninitialized';
        if (storageMode !== 'uninitialized') return storageMode;
        try {
          await openDatabase();
          storageMode = 'indexeddb';
          const status = $('storageStatus');
          if (status) {
            status.textContent = 'محتوای آرشیو فقط روی هارد ذخیره می‌شود';
            status.title = 'IndexedDB فقط برای نگهداری مجوز اتصال هارد و تنظیمات سبک استفاده می‌شود.';
          }
          return storageMode;
        } catch (idbError) {
          storageError = idbError;
          storageMode = 'memory';
          const status = $('storageStatus');
          if (status) {
            status.textContent = 'ذخیرهٔ پایدار مجوز هارد در دسترس نیست';
            status.title = 'برای حفظ دسترسی هارد بعد از رفرش، Chrome با IndexedDB فعال لازم است.';
          }
          console.warn('IndexedDB is unavailable; archive content remains HDD-only:', idbError);
          return storageMode;
        }
      }
      function purgeLegacyDeviceContent() {
        // Compatibility hook retained for older initialization code. Do not purge
        // legacy localStorage data automatically: an earlier release may have left
        // the only remaining copy of a character or media record on this device.
        // Migration/cleanup must be explicit and performed only after verification.
        return false;
      }
      function requireIndexedDbForVideos() {
        if (storageMode !== 'indexeddb' || !db) {
          throw new Error('برای نگهداری دسترسی هارد پس از رفرش، Chrome باید IndexedDB را فعال داشته باشد. هیچ عکس یا ویدئویی روی حافظهٔ گوشی ذخیره نمی‌شود.');
        }
      }
      function requestStore(storeName, mode, action) {
        return new Promise((resolve, reject) => {
          if (!db) return reject(new Error('اتصال به حافظهٔ اصلی قطع شده است. یک بار صفحه را تازه‌سازی کن و دوباره تلاش کن.'));
          let transaction, request, result, settled = false;
          const fail = error => { if (!settled) { settled = true; reject(error || new Error('عملیات پایگاه داده ناموفق بود.')); } };
          try {
            transaction = db.transaction(storeName, mode);
            transaction.oncomplete = () => { if (!settled) { settled = true; resolve(result); } };
            transaction.onerror = () => fail(transaction.error);
            transaction.onabort = () => fail(transaction.error || new Error('تراکنش ذخیره‌سازی لغو شد.'));
            request = action(transaction.objectStore(storeName));
            if (request && typeof request === 'object' && 'onsuccess' in request) {
              request.onsuccess = () => { result = request.result; };
              request.onerror = () => fail(request.error);
            } else result = request;
          } catch (error) {
            try { transaction?.abort(); } catch (_) {}
            fail(error);
          }
        });
      }
      function setExternalDriveUI(state, detail = '', refreshViews = true) {
        const previousState = externalDriveState;
        externalDriveState = state;
        const panel = $('externalDrivePanel');
        if (!panel) return;
        panel.dataset.state = state;
        const status = $('externalDriveStatus');
        const description = $('externalDriveDescription');
        const button = $('connectExternalDriveBtn');
        const detailChip = $('detailExternalDriveStatus');
        if (detailChip) {
          detailChip.dataset.state = state;
          detailChip.textContent = state === 'connected'
            ? 'هارد وصل است · عکس و ویدئوهای جدید روی هارد ذخیره می‌شوند'
            : state === 'unsupported'
              ? 'دسترسی مستقیم به هارد در این مرورگر فعال نیست'
              : 'هارد جداست · عکس‌ها و ویدئوهای هارد آفلاین‌اند';
        }
        if (state === 'connected') {
          status.textContent = externalDriveHandle?.name ? `وصل · ${externalDriveHandle.name}` : 'هارد متصل است';
          if (description) description.textContent = detail || ''; 
          button.querySelector('span').textContent = 'اتصال مجدد / تغییر';
        } else if (state === 'unsupported') {
          status.textContent = 'مرورگر پشتیبانی نمی‌کند';
          if (description) description.textContent = detail || ''; 
          button.querySelector('span').textContent = 'راهنمای اتصال';
        } else {
          status.textContent = externalDriveHandle ? 'هارد جدا یا نیازمند اجازه' : 'در انتظار اتصال';
          if (description) description.textContent = detail || ''; 
          button.querySelector('span').textContent = externalDriveHandle ? 'اتصال مجدد هارد' : 'اتصال هارد';
        }
        if (previousState === 'connected' && state !== 'connected') {
          clearExternalCharacterImageCache();
          driveManifest = null; driveManifestHandle = null; driveManifestLoadPromise = null;
          invalidateArchiveDataCaches();
          invalidateRenderedTab('characters'); invalidateRenderedTab('random');
          invalidateArchiveMetrics();
          if (refreshViews) void refreshExternalDriveListViews();
        } else if (previousState !== 'connected' && state === 'connected') {
          if (driveManifestHandle !== externalDriveHandle) {
            driveManifest = null; driveManifestHandle = null; driveManifestLoadPromise = null;
          }
          if (refreshViews) void refreshExternalDriveListViews();
        }
        syncStudioMetrics();
      }
      function clearExternalCharacterImageCache() {
        const candidates = [...(charactersCache || [])];
        if (activeCharacterRecord) candidates.push(activeCharacterRecord);
        const visited = new Set();
        for (const character of candidates) {
          if (!character || character.imageStorageLocation !== 'external') continue;
          const key = String(character.id);
          if (visited.has(key)) continue;
          visited.add(key);
          delete character.image;
          releaseImageUrl(character.id);
        }
        if (activeCharacterRecord?.imageStorageLocation === 'external') {
          updateCharacterDetailHeader(activeCharacterRecord, activeCharacterRecord.videoCount || 0);
        }
      }
      async function persistExternalDriveHandle(handle) {
        await ensureStorage();
        if (window.__nativeArchiveDrive?.available) {
          await window.__nativeArchiveDrive.persistRoot(handle);
          return;
        }
        requireIndexedDbForVideos();
        await requestStore('settings', 'readwrite', store => store.put({key:EXTERNAL_DRIVE_HANDLE_KEY, handle, updatedAt:Date.now()}));
      }
      async function loadExternalDriveHandle() {
        await ensureStorage();
        if (window.__nativeArchiveDrive?.available) return window.__nativeArchiveDrive.loadRoot();
        if (storageMode !== 'indexeddb' || !db || !db.objectStoreNames.contains('settings')) return null;
        const record = await requestStore('settings', 'readonly', store => store.get(EXTERNAL_DRIVE_HANDLE_KEY));
        return record?.handle && record.handle.kind === 'directory' ? record.handle : null;
      }
      async function getExternalDriveWorkspace(create = false) {
        if (!externalDriveHandle) throw new Error('هارد انتخاب نشده است. ابتدا از تب هارد آن را وصل کن.');
        let permission = 'granted';
        try { permission = await externalDriveHandle.queryPermission({mode:'readwrite'}); }
        catch (_) { permission = 'prompt'; }
        if (permission !== 'granted') throw new Error('اجازهٔ نوشتن روی هارد در دسترس نیست؛ دکمهٔ اتصال مجدد هارد را بزن و دوباره اجازه بده.');

        // The previous release wrote to <selected-root>/Revayat_Character_Studio,
        // but some users selected that archive folder itself. Detect both layouts
        // before creating anything; never create a second, empty nested archive.
        if (externalDriveWorkspaceRoot === externalDriveHandle && externalDriveWorkspaceHandle) {
          return externalDriveWorkspaceHandle;
        }
        const hasDirectory = async (parent, name) => {
          try { await parent.getDirectoryHandle(name, {create:false}); return true; }
          catch (error) { if (error?.name === 'NotFoundError') return false; throw error; }
        };
        const directCharacters = await hasDirectory(externalDriveHandle, 'Characters');
        const directRandom = await hasDirectory(externalDriveHandle, 'Random');
        const directManifest = await (async () => {
          try { await externalDriveHandle.getFileHandle(DRIVE_MANIFEST_FILE, {create:false}); return true; }
          catch (error) { if (error?.name === 'NotFoundError') return false; throw error; }
        })();
        const selectWorkspace = handle => {
          externalDriveWorkspaceRoot = externalDriveHandle;
          externalDriveWorkspaceHandle = handle;
          return handle;
        };
        // A direct Characters folder is the strongest signal that the user
        // selected the archive itself. Prefer an existing nested archive over
        // an unrelated Random folder at the root of a large USB disk.
        if (directCharacters || externalDriveHandle.name === EXTERNAL_DRIVE_FOLDER_NAME) {
          return selectWorkspace(externalDriveHandle);
        }
        try {
          const nested = await externalDriveHandle.getDirectoryHandle(EXTERNAL_DRIVE_FOLDER_NAME, {create:false});
          const nestedCharacters = await hasDirectory(nested, 'Characters');
          const nestedRandom = await hasDirectory(nested, 'Random');
          let nestedManifest = false;
          try { await nested.getFileHandle(DRIVE_MANIFEST_FILE, {create:false}); nestedManifest = true; }
          catch (error) { if (error?.name !== 'NotFoundError') throw error; }
          if (nestedCharacters || nestedRandom || nestedManifest) return selectWorkspace(nested);
          if (!create) throw new DOMException('آرشیو معتبر در پوشهٔ انتخاب‌شده پیدا نشد.', 'NotFoundError');
        } catch (error) {
          if (error?.name !== 'NotFoundError' || !create) {
            if (error?.name !== 'NotFoundError') throw error;
          }
        }
        if (directRandom || directManifest) return selectWorkspace(externalDriveHandle);
        if (!create) throw new DOMException('پوشهٔ آرشیو روی هارد پیدا نشد.', 'NotFoundError');
        const nested = await externalDriveHandle.getDirectoryHandle(EXTERNAL_DRIVE_FOLDER_NAME, {create:true});
        return selectWorkspace(nested);
      }
      const emptyDriveManifest = () => ({
        format:'Revayat HDD Archive', version:1, createdAt:Date.now(), updatedAt:Date.now(),
        legacyLayoutScanVersion:0, characters:[], videos:[], randomVideos:[]
      });
      function normalizeDriveManifest(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('فهرست آرشیو روی هارد معتبر نیست؛ فایل Archive_Index.json را بررسی کن.');
        if (value.format && value.format !== 'Revayat HDD Archive' && value.format !== 'Revayat Character Studio Archive') {
          throw new Error('این فایل فهرست متعلق به آرشیو دیگری است. برای جلوگیری از نمایش یا تغییر اطلاعات اشتباه، بارگذاری متوقف شد.');
        }
        const cleanList = items => (Array.isArray(items) ? items : []).filter(item => item && typeof item === 'object' && item.id != null).map(item => {
          const record = {...item};
          delete record.blob; delete record.image; delete record.imageData;
          return record;
        });
        const normalized = {
          format:'Revayat HDD Archive', version:1,
          createdAt:Number(value.createdAt) || Date.now(), updatedAt:Number(value.updatedAt) || Date.now(),
          legacyLayoutScanVersion:Number(value.legacyLayoutScanVersion) || 0,
          characters:cleanList(value.characters),
          videos:cleanList(value.videos || value.characterVideos),
          randomVideos:cleanList(value.randomVideos)
        };
        // A manifest is metadata-only. Media bytes must be separate files on the HDD.
        for (const character of normalized.characters) {
          if (character.imageStorageLocation !== 'external' || !character.imageRelativePath) {
            character.imageStorageLocation = 'missing';
            character.imageRelativePath = '';
          }
        }
        for (const video of [...normalized.videos, ...normalized.randomVideos]) {
          if (video.storageLocation !== 'external' || !video.relativePath) {
            video.storageLocation = 'missing';
            video.relativePath = '';
          }
        }
        return normalized;
      }
      const LEGACY_IMAGE_FILE_RE = /\.(?:jpe?g|png|webp|gif|avif|bmp)$/i;
      const LEGACY_VIDEO_FILE_RE = /\.(?:mp4|mov|m4v|webm|mkv|avi|3gp|mpeg|mpg|mts|m2ts|ts|wmv|flv)$/i;
      function legacyMimeFromName(name, kind = 'video') {
        const ext = String(name || '').split('.').pop().toLowerCase();
        const video = {mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm',mkv:'video/x-matroska',avi:'video/x-msvideo','3gp':'video/3gpp',mpeg:'video/mpeg',mpg:'video/mpeg',mts:'video/mp2t',m2ts:'video/mp2t',ts:'video/mp2t',wmv:'video/x-ms-wmv',flv:'video/x-flv'};
        const image = {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',avif:'image/avif',bmp:'image/bmp'};
        return (kind === 'image' ? image : video)[ext] || (kind === 'image' ? 'image/jpeg' : 'application/octet-stream');
      }
      function stableLegacyId(value, prefix = 'legacy') {
        let hash = 2166136261;
        const input = String(value || '');
        for (let i = 0; i < input.length; i++) { hash ^= input.charCodeAt(i); hash = Math.imul(hash, 16777619); }
        return `${prefix}-${(hash >>> 0).toString(16).padStart(8, '0')}`;
      }
      function parseLegacyCharacterFolder(folderName) {
        const name = String(folderName || '').trim();
        const split = name.lastIndexOf('_');
        if (split > 0 && split < name.length - 1) {
          const possibleId = name.slice(split + 1);
          // The old application used UUID ids (or timestamp-random ids) after
          // the final underscore. Preserve the exact suffix to keep video links.
          if (possibleId.length >= 8 && /^[a-z0-9-]+$/i.test(possibleId)) {
            return {id:possibleId, name:name.slice(0, split) || 'شخصیت بدون نام'};
          }
        }
        return {id:stableLegacyId(name, 'legacy-character'), name:name || 'شخصیت بازیابی‌شده'};
      }
      function parseLegacyVideoFilename(fileName, relativePath) {
        const name = String(fileName || 'video');
        const split = name.indexOf('_');
        const hasOldIdPrefix = split > 0 && split < name.length - 1;
        const id = hasOldIdPrefix ? name.slice(0, split) : stableLegacyId(relativePath, 'legacy-video');
        const originalName = hasOldIdPrefix ? name.slice(split + 1) : name;
        return {id, name:originalName || name};
      }
      async function legacyDirectoryOrNull(parent, names) {
        for (const name of names) {
          try { return {handle:await parent.getDirectoryHandle(name, {create:false}), name}; }
          catch (error) { if (error?.name !== 'NotFoundError') throw error; }
        }
        return null;
      }
      async function mapWithConcurrency(items, concurrency, mapper) {
        const source = Array.from(items || []);
        if (!source.length) return [];
        const results = new Array(source.length);
        let cursor = 0;
        const workerCount = Math.max(1, Math.min(source.length, Math.floor(concurrency) || 1));
        await Promise.all(Array.from({length:workerCount}, async () => {
          while (true) {
            const index = cursor++;
            if (index >= source.length) break;
            try { results[index] = await mapper(source[index], index); }
            catch (error) { console.info('A legacy HDD folder could not be indexed:', error); results[index] = null; }
          }
        }));
        return results.filter(value => value != null);
      }
      async function scanLegacyVideoDirectory(directory, relativeDirectory, scope, characterId = null) {
        if (!directory) return [];
        const entries = [];
        for await (const [fileName, entry] of directory.handle.entries()) {
          if (entry.kind === 'file' && LEGACY_VIDEO_FILE_RE.test(fileName) && !fileName.startsWith('.')) entries.push([fileName, entry]);
        }
        // Metadata-only stat calls run in a small bounded pool. No video bytes are
        // loaded into RAM, while the USB drive is not forced through serial awaits.
        return mapWithConcurrency(entries, 6, async ([fileName, entry]) => {
          const relativePath = `${relativeDirectory}/${fileName}`;
          try {
            const file = typeof entry.getMetadata === 'function' ? await entry.getMetadata() : await entry.getFile();
            const parsed = parseLegacyVideoFilename(fileName, relativePath);
            const record = {
              id:parsed.id, name:parsed.name, size:Number(file.size) || 0,
              duration:0, thumbnail:'', createdAt:Number(file.lastModified) || Date.now(),
              type:file.type || legacyMimeFromName(fileName),
              storageLocation:'external', relativePath
            };
            if (scope === 'random') record.scope = 'random';
            else record.characterId = String(characterId);
            return record;
          } catch (error) {
            console.info('A legacy HDD video entry could not be indexed:', relativePath, error);
            return null;
          }
        });
      }
      async function scanLegacyCharacterFolder(folderName, folderHandle, charactersDirectoryName) {
        const parsed = parseLegacyCharacterFolder(folderName);
        const folderPath = `${charactersDirectoryName}/${folderName}`;
        const imagesDirectory = await legacyDirectoryOrNull(folderHandle, ['Images', 'images', 'Pictures', 'pictures']);
        let imageRelativePath = '';
        let imageLastModified = 0;
        let imageCount = 0;
        const imageSource = imagesDirectory || {handle:folderHandle, name:''};
        {
          const imageEntries = [];
          for await (const [imageName, imageHandle] of imageSource.handle.entries()) {
            if (imageHandle.kind === 'file' && LEGACY_IMAGE_FILE_RE.test(imageName)) imageEntries.push([imageName, imageHandle]);
          }
          const images = await mapWithConcurrency(imageEntries, 6, async ([imageName, imageHandle]) => {
            try {
              const file = typeof imageHandle.getMetadata === 'function' ? await imageHandle.getMetadata() : await imageHandle.getFile();
              return {name:imageName, size:Number(file.size)||0, lastModified:Number(file.lastModified)||0};
            } catch (_) { return null; }
          });
          images.sort((a,b) => {
            const aProfile = /^profile_/i.test(a.name) ? 1 : 0;
            const bProfile = /^profile_/i.test(b.name) ? 1 : 0;
            return bProfile - aProfile || b.lastModified - a.lastModified;
          });
          imageCount = images.length;
          if (images.length) {
            imageRelativePath = `${folderPath}/${imagesDirectory ? imagesDirectory.name + '/' : ''}${images[0].name}`;
            imageLastModified = images[0].lastModified;
          }
        }
        // Some early builds placed videos directly in the character folder;
        // the standard layout uses Character/Videos.
        const videoDirectory = await legacyDirectoryOrNull(folderHandle, ['Videos', 'videos', 'Video', 'video']);
        // Scan both the character folder itself and its conventional Videos child.
        // This keeps files from early mixed-layout releases visible as well.
        const directVideos = await scanLegacyVideoDirectory({handle:folderHandle}, folderPath, 'character', parsed.id);
        const nestedVideos = videoDirectory
          ? await scanLegacyVideoDirectory(videoDirectory, `${folderPath}/${videoDirectory.name}`, 'character', parsed.id)
          : [];
        const videos = [...directVideos, ...nestedVideos];
        if (!imageRelativePath && !videos.length) return null;
        const timestamps = videos.map(v => Number(v.createdAt)||0).filter(Boolean);
        const createdAt = timestamps.length ? Math.min(...timestamps) : (imageLastModified || Date.now());
        const updatedAt = timestamps.length ? Math.max(...timestamps) : (imageLastModified || createdAt);
        return {
          character:{
            id:parsed.id, name:parsed.name, createdAt, updatedAt, videoCount:videos.length,
            imageStorageLocation:imageRelativePath ? 'external' : 'missing', imageRelativePath
          },
          videos, scannedFiles:imageCount + videos.length
        };
      }
      async function scanLegacyDriveArchive(workspace) {
        const recovered = emptyDriveManifest();
        let scannedFiles = 0;
        const charactersDirectory = await legacyDirectoryOrNull(workspace, ['Characters', 'characters']);
        if (charactersDirectory) {
          const folders = [];
          for await (const [folderName, folderHandle] of charactersDirectory.handle.entries()) {
            if (folderHandle.kind === 'directory' && !folderName.startsWith('.')) folders.push([folderName, folderHandle]);
          }
          const characterResults = await mapWithConcurrency(folders, 4, ([folderName, folderHandle]) =>
            scanLegacyCharacterFolder(folderName, folderHandle, charactersDirectory.name));
          for (const result of characterResults) {
            recovered.characters.push(result.character);
            recovered.videos.push(...result.videos);
            scannedFiles += result.scannedFiles;
          }
        }
        const randomDirectory = await legacyDirectoryOrNull(workspace, ['Random', 'random']);
        if (randomDirectory) {
          const directRandomFiles = await scanLegacyVideoDirectory(randomDirectory, randomDirectory.name, 'random');
          const nestedVideos = await legacyDirectoryOrNull(randomDirectory.handle, ['Videos', 'videos']);
          const nestedRandomFiles = nestedVideos
            ? await scanLegacyVideoDirectory(nestedVideos, `${randomDirectory.name}/${nestedVideos.name}`, 'random')
            : [];
          recovered.randomVideos.push(...directRandomFiles, ...nestedRandomFiles);
          scannedFiles += directRandomFiles.length + nestedRandomFiles.length;
        }
        recovered.updatedAt = Date.now();
        return {manifest:recovered, scannedFiles, recognizedLayout:Boolean(charactersDirectory || randomDirectory)};
      }
      function mergeLegacyDriveManifest(current, recovered) {
        const merged = {
          ...current,
          characters:Array.isArray(current.characters) ? current.characters.slice() : [],
          videos:Array.isArray(current.videos) ? current.videos.slice() : [],
          randomVideos:Array.isArray(current.randomVideos) ? current.randomVideos.slice() : []
        };
        let addedCharacters = 0, addedVideos = 0, addedRandomVideos = 0, repaired = 0;
        const characterById = new Map(merged.characters.map((item,index) => [String(item.id), index]));
        for (const item of recovered.characters) {
          const index = characterById.get(String(item.id));
          if (index == null) { characterById.set(String(item.id), merged.characters.length); merged.characters.push(item); addedCharacters++; }
          else {
            const old = merged.characters[index];
            let changed = false;
            if ((!old.imageRelativePath || old.imageStorageLocation !== 'external') && item.imageRelativePath) { old.imageRelativePath = item.imageRelativePath; old.imageStorageLocation = 'external'; changed = true; }
            if (!Number(old.videoCount) && item.videoCount) { old.videoCount = item.videoCount; changed = true; }
            if (!old.name && item.name) { old.name = item.name; changed = true; }
            if (changed) repaired++;
          }
        }
        const mergeVideos = (existing, incoming, random) => {
          const byId = new Map(existing.map((item,index) => [String(item.id), index]));
          const byPath = new Map(existing.map((item,index) => [String(item.relativePath||'').toLowerCase(), index]).filter(([key]) => key));
          let added = 0;
          for (const item of incoming) {
            const index = byPath.get(String(item.relativePath||'').toLowerCase()) ?? byId.get(String(item.id));
            if (index == null) {
              const nextIndex = existing.length;
              existing.push(item);
              byId.set(String(item.id), nextIndex);
              if (item.relativePath) byPath.set(String(item.relativePath).toLowerCase(), nextIndex);
              added++;
            }
            else {
              const old = existing[index];
              if ((!old.relativePath || old.storageLocation !== 'external') && item.relativePath) { Object.assign(old, item); repaired++; }
              else if (!Number(old.size) && item.size) { old.size = item.size; repaired++; }
            }
          }
          return added;
        };
        addedVideos = mergeVideos(merged.videos, recovered.videos, false);
        addedRandomVideos = mergeVideos(merged.randomVideos, recovered.randomVideos, true);
        return {manifest:merged, addedCharacters, addedVideos, addedRandomVideos, repaired, totalRecoveredFiles:recovered.videos.length + recovered.randomVideos.length};
      }
      async function writeDriveManifestSnapshot(manifest) {
        const workspace = await getExternalDriveWorkspace(false);
        const fileHandle = await workspace.getFileHandle(DRIVE_MANIFEST_FILE, {create:true});
        const writable = await fileHandle.createWritable({keepExistingData:false});
        try {
          await writable.write(new Blob([JSON.stringify(manifest)], {type:'application/json;charset=utf-8'}));
          await writable.close();
        } catch (error) {
          try { await writable.abort(); } catch (_) {}
          throw error;
        }
      }
      async function loadDriveManifest(force = false) {
        if (!externalDriveHandle) throw new Error('ابتدا هارد را وصل کن.');
        if (!force && driveManifest && driveManifestHandle === externalDriveHandle) return driveManifest;
        if (driveManifestLoadPromise && driveManifestHandle === externalDriveHandle) return driveManifestLoadPromise;
        const handle = externalDriveHandle;
        driveManifestHandle = handle;
        driveManifestLoadPromise = (async () => {
          const workspace = await getExternalDriveWorkspace(false);
          let loaded = null;
          let manifestMissing = false;
          let manifestParseError = null;
          try {
            const manifestHandle = await workspace.getFileHandle(DRIVE_MANIFEST_FILE, {create:false});
            const file = await manifestHandle.getFile();
            const text = await file.text();
            if (!text.trim()) {
              manifestParseError = new SyntaxError('Archive_Index.json is empty.');
              loaded = emptyDriveManifest();
            } else {
              try { loaded = normalizeDriveManifest(JSON.parse(text)); }
              catch (error) {
                if (error instanceof SyntaxError) { manifestParseError = error; loaded = emptyDriveManifest(); }
                else throw error;
              }
            }
          } catch (error) {
            if (error?.name === 'NotFoundError') { manifestMissing = true; loaded = emptyDriveManifest(); }
            else if (error instanceof SyntaxError) { manifestParseError = error; loaded = emptyDriveManifest(); }
            else throw error;
          }

          // Recover the original folder-based archive from older releases once.
          // This also repairs an empty Archive_Index.json accidentally created by
          // the HDD-only migration. Existing media files are indexed, never moved.
          // After a recognized legacy layout is migrated, the marker avoids a full
          // HDD directory walk on every later reconnect.
          let legacy = {manifest:emptyDriveManifest(), scannedFiles:0, recognizedLayout:false};
          let merged = {manifest:loaded, addedCharacters:0, addedVideos:0, addedRandomVideos:0, repaired:0};
          const needsLegacyScan = Number(loaded.legacyLayoutScanVersion || 0) < 1;
          if (needsLegacyScan) {
            legacy = await scanLegacyDriveArchive(workspace);
            merged = mergeLegacyDriveManifest(loaded, legacy.manifest);
            loaded = merged.manifest;
            if (legacy.recognizedLayout) loaded.legacyLayoutScanVersion = 1;
          }
          const recoveredAny = merged.addedCharacters + merged.addedVideos + merged.addedRandomVideos + merged.repaired > 0;
          if (manifestParseError && !legacy.scannedFiles) throw new Error('فهرست آرشیو خراب است و فایل قدیمی قابل بازیابی هم پیدا نشد؛ برای جلوگیری از پاک شدن اطلاعات، هیچ تغییری انجام نشد.');
          const migratedLegacyLayout = needsLegacyScan && legacy.recognizedLayout;
          if (manifestMissing || recoveredAny || manifestParseError || migratedLegacyLayout) {
            loaded.updatedAt = Date.now();
            await writeDriveManifestSnapshot(loaded);
          }
          if (externalDriveHandle !== handle) throw new Error('هارد در زمان خواندن فهرست تغییر کرد؛ دوباره تلاش کن.');
          driveManifest = loaded;
          if (recoveredAny) {
            window.__revayatRecoverySummary = {
              characters:merged.addedCharacters, videos:merged.addedVideos,
              randomVideos:merged.addedRandomVideos, repaired:merged.repaired
            };
            console.info('Legacy HDD archive restored:', window.__revayatRecoverySummary);
          }
          return driveManifest;
        })().finally(() => { driveManifestLoadPromise = null; });
        return driveManifestLoadPromise;
      }
      async function mutateDriveManifest(mutator) {
        await loadDriveManifest();
        const task = driveManifestWriteChain.catch(() => {}).then(async () => {
          if (!driveManifest || driveManifestHandle !== externalDriveHandle) await loadDriveManifest(true);
          const next = JSON.parse(JSON.stringify(driveManifest || emptyDriveManifest()));
          const result = mutator(next);
          next.updatedAt = Date.now();
          await writeDriveManifestSnapshot(next);
          if (driveManifestHandle === externalDriveHandle) driveManifest = next;
          // The manifest is already durable at this point. Cache/UI invalidation
          // must never turn a committed write into an apparent failure: callers
          // may otherwise roll back a new photo/video that the index references.
          for (const [label, invalidate] of [
            ['metrics', invalidateArchiveMetrics],
            ['data caches', invalidateArchiveDataCaches],
            ['character tab', () => invalidateRenderedTab('characters')],
            ['random tab', () => invalidateRenderedTab('random')]
          ]) {
            try { invalidate(); }
            catch (cacheError) { console.warn(`Archive ${label} invalidation failed after a successful manifest commit:`, cacheError); }
          }
          return result;
        });
        driveManifestWriteChain = task.then(() => undefined, () => undefined);
        return task;
      }
      const driveArchiveReady = () => externalDriveState === 'connected' && Boolean(externalDriveHandle);
      async function ensureExternalDriveProbe() {
        const workspace = await getExternalDriveWorkspace(true);
        const probeHandle = await workspace.getFileHandle(EXTERNAL_DRIVE_PROBE_FILE, {create:true});
        const existing = await probeHandle.getFile();
        if (existing.size !== 1) {
          const writable = await probeHandle.createWritable();
          await writable.write(new Blob(['R'], {type:'text/plain'}));
          await writable.close();
        }
        return true;
      }
      async function probeExternalDriveFast() {
        if (!externalDriveHandle || (!window.showDirectoryPicker && !window.__nativeArchiveDrive?.available)) return false;
        // A six-second monitor tick and an explicit user action must never probe
        // the same removable provider concurrently (notably on Android USB/SAF).
        if (externalDriveProbePromise) return externalDriveProbePromise;
        const probeRoot = externalDriveHandle;
        const task = (async () => {
          try {
            const permission = await probeRoot.queryPermission({mode:'readwrite'});
            if (permission !== 'granted') throw new Error('permission');
            const workspace = await getExternalDriveWorkspace(false);
            let probeHandle;
            try { probeHandle = await workspace.getFileHandle(EXTERNAL_DRIVE_PROBE_FILE, {create:false}); }
            catch (error) {
              if (error?.name !== 'NotFoundError') throw error;
              probeHandle = await workspace.getFileHandle(EXTERNAL_DRIVE_PROBE_FILE, {create:true});
              const writable = await probeHandle.createWritable();
              try { await writable.write(new Blob(['R'], {type:'text/plain'})); await writable.close(); }
              catch (writeError) { try { await writable.abort(); } catch (_) {} throw writeError; }
            }
            await probeHandle.getFile();
            return externalDriveHandle === probeRoot;
          } catch (_) { return false; }
        })();
        externalDriveProbePromise = task;
        try { return await task; }
        finally { if (externalDriveProbePromise === task) externalDriveProbePromise = null; }
      }
      function startExternalDriveMonitor() {
        if (externalDriveMonitorTimer) clearInterval(externalDriveMonitorTimer);
        externalDriveMonitorTimer = setInterval(async () => {
          if (document.hidden || externalDriveProbeInFlight || externalDriveBusy || characterSaveInProgress || addingVideos || archiveExportRunning || !externalDriveHandle) return;
          const now = Date.now();
          // در حالت جدا بودن، بررسی سبک‌تر انجام می‌شود تا هم اتصال مجدد تشخیص داده شود
          // و هم بررسی پس‌زمینه بی‌دلیل باتری و هارد را درگیر نکند.
          if (externalDriveState !== 'connected' && now - lastDriveReconnectProbeAt < 12000) return;
          if (externalDriveState !== 'connected') lastDriveReconnectProbeAt = now;
          externalDriveProbeInFlight = true;
          try {
            const available = await probeExternalDriveFast();
            if (available && externalDriveState !== 'connected') {
              setExternalDriveUI('connected', `هارد «${externalDriveHandle.name || 'انتخاب‌شده'}» دوباره شناسایی شد؛ آرشیو زنده به‌روزرسانی شد.`);
            } else if (!available && externalDriveState === 'connected') {
              setExternalDriveUI('disconnected', 'اتصال هارد قطع شد؛ وضعیت و عکس‌های هارد به‌صورت خودکار آفلاین شدند.');
            }
          } finally { externalDriveProbeInFlight = false; }
        }, 6000);
      }
      async function initializeExternalDrive() {
        if ((!window.isSecureContext || typeof window.showDirectoryPicker !== 'function') && !window.__nativeArchiveDrive?.available) {
          setExternalDriveUI('unsupported');
          return false;
        }
        try {
          externalDriveHandle = await loadExternalDriveHandle();
          if (!externalDriveHandle) {
            setExternalDriveUI('disconnected');
            return false;
          }
          const permission = await externalDriveHandle.queryPermission({mode:'readwrite'});
          if (permission !== 'granted') {
            setExternalDriveUI('disconnected', 'هارد انتخاب‌شده حفظ شده است؛ برای تأیید دوبارهٔ دسترسی مرورگر، دکمهٔ اتصال را بزن.');
            return false;
          }
            externalDriveWorkspaceRoot = null; externalDriveWorkspaceHandle = null;
          // Detect both a selected drive root and a directly selected archive folder.
          await getExternalDriveWorkspace(false);
          driveManifest = null; driveManifestHandle = null; driveManifestLoadPromise = null;
          await loadDriveManifest(true);
          externalDriveState = 'connected';
          setExternalDriveUI('connected', '', false);
          return true;
        } catch (error) {
          console.info('External drive is not currently available:', error);
          setExternalDriveUI('disconnected');
          return false;
        }
      }
      async function verifyExternalDrive() {
        if (!externalDriveHandle || (!window.showDirectoryPicker && !window.__nativeArchiveDrive?.available)) return false;
        try {
          const connected = await probeExternalDriveFast();
          if (!connected) throw new Error('drive-offline');
          if (externalDriveState !== 'connected') setExternalDriveUI('connected');
          return true;
        } catch (_) {
          if (externalDriveState !== 'disconnected') setExternalDriveUI('disconnected');
          return false;
        }
      }
      async function connectExternalDrive() {
        if (externalDriveBusy) return;
        if ((!window.isSecureContext || typeof window.showDirectoryPicker !== 'function') && !window.__nativeArchiveDrive?.available) {
          setExternalDriveUI('unsupported');
          showToast('برای اتصال هارد، برنامه را در محیط پشتیبانی‌شده باز کن.', 6000);
          return;
        }
        externalDriveBusy = true;
        const button = $('connectExternalDriveBtn');
        button.disabled = true;
        try {
          await ensureStorage();
          // Browser File System Access handles are persisted in IndexedDB. Native
          // Android handles are persisted by the SAF plugin in SharedPreferences,
          // so an IndexedDB failure must not block a valid OTG connection.
          if (!window.__nativeArchiveDrive?.available) requireIndexedDbForVideos();
          const previousDriveHandle = externalDriveHandle;
          let handle = externalDriveHandle || await loadExternalDriveHandle();
          let granted = false;
          if (handle) {
            try {
              let permission = await handle.queryPermission({mode:'readwrite'});
              if (permission !== 'granted') permission = await handle.requestPermission({mode:'readwrite'});
              if (permission === 'granted') {
                externalDriveHandle = handle;
                externalDriveWorkspaceRoot = null; externalDriveWorkspaceHandle = null;
                try { await getExternalDriveWorkspace(false); }
                catch (missingArchive) { await getExternalDriveWorkspace(true); }
                granted = true;
              }
            } catch (error) { console.info('Stored drive handle needs to be selected again:', error); }
          }
          if (!granted) {
            handle = await window.showDirectoryPicker({id:'revayat-external-drive', mode:'readwrite'});
            let permission = await handle.queryPermission({mode:'readwrite'});
            if (permission !== 'granted') permission = await handle.requestPermission({mode:'readwrite'});
            if (permission !== 'granted') throw new Error('اجازهٔ نوشتن روی پوشهٔ انتخاب‌شده داده نشد.');
            externalDriveHandle = handle;
            externalDriveWorkspaceRoot = null; externalDriveWorkspaceHandle = null;
            await getExternalDriveWorkspace(true);
            await persistExternalDriveHandle(handle);
          } else {
            externalDriveHandle = handle;
            await persistExternalDriveHandle(handle);
          }

          const workspace = await getExternalDriveWorkspace(true);
          await workspace.getDirectoryHandle('Characters', {create:true});
          await workspace.getDirectoryHandle('Random', {create:true});
          driveManifest = null; driveManifestHandle = null; driveManifestLoadPromise = null;
          await loadDriveManifest(true);
          if (previousDriveHandle && previousDriveHandle !== externalDriveHandle) {
            activeCharacterId = null; activeCharacterRecord = null; suspendedDetailScrollY = 0;
          }
          invalidateArchiveDataCaches();
          invalidateRenderedTab('characters'); invalidateRenderedTab('random');
          invalidateArchiveMetrics();
          setExternalDriveUI('connected', `آرشیو هارد «${externalDriveHandle.name || 'انتخاب‌شده'}» آماده است.`, false);
          await refreshExternalDriveListViews();
          if (activeHomeTab === 'studio') await refreshArchiveMetrics(true);
          persistAppLocation();
          const recovered = window.__revayatRecoverySummary;
          if (recovered && (recovered.characters || recovered.videos || recovered.randomVideos)) {
            showToast(`آرشیو قبلی بازیابی شد: ${faNumber(recovered.characters)} شخصیت، ${faNumber(recovered.videos)} ویدئو و ${faNumber(recovered.randomVideos)} ویدئوی رندوم.`, 6500);
            window.__revayatRecoverySummary = null;
          } else {
            showToast('هارد وصل شد؛ اطلاعات از ساختار اصلی پوشه‌های آرشیو خوانده می‌شود.');
          }
        } catch (error) {
          if (error?.name === 'AbortError') showToast('انتخاب هارد لغو شد.');
          else {
            console.error('connectExternalDrive failed:', error);
            setExternalDriveUI('disconnected');
            showToast(error?.message || explainError(error), 5500);
          }
        } finally {
          externalDriveBusy = false;
          button.disabled = false;
        }
      }
      async function getExternalVideoFileHandle(record) {
        const relative = String(record?.relativePath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        const parts = relative.split('/').filter(Boolean);
        if (!parts.length) throw new Error('مسیر ویدئو در اطلاعات آرشیو ثبت نشده است.');
        let directory = await getExternalDriveWorkspace(false);
        for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part, {create:false});
        return {directory, fileHandle:await directory.getFileHandle(parts[parts.length - 1], {create:false})};
      }
      async function readExternalVideoBlob(record, alreadyVerified = false) {
        if (record?.storageLocation === 'local' && record?.hddStorageLocation === 'external') record = {...record, storageLocation:'external'};
        if (!record || record.storageLocation !== 'external') return record?.blob instanceof Blob ? record.blob : null;
        if (!alreadyVerified && !(await verifyExternalDrive())) throw new Error('هارد جدا شده یا دسترسی آن قطع شده است. هارد را وصل کن و «اتصال مجدد هارد» را بزن.');
        try {
          const {fileHandle} = await getExternalVideoFileHandle(record);
          const file = await fileHandle.getFile();
          setExternalDriveUI('connected');
          return file;
        } catch (error) {
          const driveStillAvailable = await probeExternalDriveFast();
          if (driveStillAvailable) setExternalDriveUI('connected');
          else setExternalDriveUI('disconnected', 'اتصال هارد هنگام خواندن آرشیو قطع شد؛ فایل‌های آن آفلاین شدند.');
          if (driveStillAvailable && error?.name === 'NotFoundError') {
            throw new Error('فایل ویدئو روی هارد پیدا نشد؛ مسیر یا نام پوشه را در File Manager بررسی کن.');
          }
          throw new Error('هارد جدا شده یا دسترسی آن قطع شده است. هارد را وصل کن و «اتصال مجدد هارد» را بزن.');
        }
      }
      async function writeBlobToExternalHandle(blob, fileHandle, onProgress = () => {}) {
        // FileSystemWritableFileStream.write accepts Blob directly. This avoids
        // materializing every chunk as a second ArrayBuffer in the JS heap.
        const isCompactDevice = Boolean(
          (navigator.deviceMemory && navigator.deviceMemory <= 4) ||
          (window.matchMedia && window.matchMedia('(pointer:coarse)').matches)
        );
        const chunkSize = window.__nativeArchiveDrive?.available
          ? 4 * 1024 * 1024
          : (isCompactDevice ? 8 * 1024 * 1024 : 16 * 1024 * 1024);
        let writable;
        try {
          writable = await fileHandle.createWritable({keepExistingData:false, mode:'exclusive'});
        } catch (error) {
          // `mode` is a Chromium extension; retain the empty-file behavior on
          // browsers that implement createWritable() but not exclusive locks.
          if (error?.name !== 'TypeError' && error?.name !== 'NotSupportedError') throw error;
          writable = await fileHandle.createWritable({keepExistingData:false});
        }
        let offset = 0;
        const startedAt = performance.now();
        let previousAt = startedAt;
        let previousBytes = 0;
        let smoothedSpeed = 0;
        try {
          while (offset < blob.size) {
            const nextOffset = Math.min(blob.size, offset + chunkSize);
            const chunk = blob.slice(offset, nextOffset);
            // Pass the Blob slice straight to the native writable stream.
            // Larger writes reduce per-write filesystem overhead on external drives.
            await writable.write(chunk);
            offset = nextOffset;
            const now = performance.now();
            const elapsed = Math.max(0.001, (now - previousAt) / 1000);
            const delta = offset - previousBytes;
            if (delta > 0) {
              const instant = delta / elapsed;
              smoothedSpeed = smoothedSpeed ? smoothedSpeed * .72 + instant * .28 : instant;
              previousAt = now;
              previousBytes = offset;
            }
            onProgress(Math.min(offset, Math.max(0, blob.size - 1)), blob.size, smoothedSpeed);
          }
          // FileSystem Access commits the temporary file when close() resolves.
          await writable.close();
          const elapsedTotal = Math.max(.001, (performance.now() - startedAt) / 1000);
          const averageSpeed = offset / elapsedTotal;
          onProgress(blob.size, blob.size, averageSpeed || smoothedSpeed);
          if (!blob.size) onProgress(0, 0, 0);
          return {bytesWritten:offset, averageSpeed};
        } catch (error) {
          try { await writable.abort(); } catch (_) {}
          throw error;
        }
      }
      async function writeExternalVideoFile(file, recordId, target, character, onProgress = () => {}) {
        const workspace = await getExternalDriveWorkspace(false);
        const idPart = safeArchiveSegment(recordId, 'video');
        const originalName = safeVideoFileName(file.name || 'video.mp4');
        const fileName = `${idPart}_${originalName}`;
        let segments;
        if (target === 'random') segments = ['Random'];
        else {
          const characterFolder = `${safeArchiveSegment(character?.name, 'Character')}_${safeArchiveSegment(character?.id, 'id')}`;
          segments = ['Characters', characterFolder, 'Videos'];
        }
        let directory = workspace;
        for (const segment of segments) directory = await directory.getDirectoryHandle(segment, {create:true});
        const fileHandle = await directory.getFileHandle(fileName, {create:true});
        try {
          await writeBlobToExternalHandle(file, fileHandle, onProgress);
        } catch (error) {
          try { await directory.removeEntry(fileName); } catch (_) {}
          throw error;
        }
        setExternalDriveUI('connected');
        return [...segments, fileName].join('/');
      }
      async function writeExternalCharacterImage(blob, characterId, characterName) {
        const workspace = await getExternalDriveWorkspace(false);
        const folder = `${safeArchiveSegment(characterName, 'Character')}_${safeArchiveSegment(characterId, 'id')}`;
        let directory = await workspace.getDirectoryHandle('Characters', {create:true});
        directory = await directory.getDirectoryHandle(folder, {create:true});
        directory = await directory.getDirectoryHandle('Images', {create:true});
        const extension = blobExtension(blob, '.jpg');
        // Never overwrite the currently referenced photo in place. A unique
        // versioned name makes the update transactional: write new -> commit
        // manifest -> remove old image. It also avoids stale writer locks.
        const imageVersion = `${Date.now()}_${safeArchiveSegment(makeId().slice(0, 8), 'v')}`;
        const fileName = `Profile_${safeArchiveSegment(characterId, 'id')}_${imageVersion}${extension}`;
        const fileHandle = await directory.getFileHandle(fileName, {create:true});
        try {
          await writeBlobToExternalHandle(blob, fileHandle);
        } catch (error) {
          try { await directory.removeEntry(fileName); } catch (_) {}
          console.error('Profile image HDD write failed:', {name:error?.name, message:error?.message, fileName}, error);
          throw error;
        }
        setExternalDriveUI('connected');
        return ['Characters', folder, 'Images', fileName].join('/');
      }
      async function getExternalCharacterImageBlob(character, alreadyVerified = false) {
        if (!character || character.imageStorageLocation !== 'external') return character?.image instanceof Blob ? character.image : null;
        if (!alreadyVerified && !(await verifyExternalDrive())) throw new Error('هارد جدا شده است؛ برای نمایش عکس این شخصیت دوباره آن را وصل کن.');
        const relative = String(character.imageRelativePath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        const parts = relative.split('/').filter(Boolean);
        if (!parts.length) throw new Error('مسیر عکس شخصیت در اطلاعات آرشیو ثبت نشده است.');
        try {
          let directory = await getExternalDriveWorkspace(false);
          for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part, {create:false});
          const handle = await directory.getFileHandle(parts[parts.length - 1], {create:false});
          const file = await handle.getFile();
          character.image = file;
          return file;
        } catch (error) {
          const driveStillAvailable = await probeExternalDriveFast();
          if (driveStillAvailable) setExternalDriveUI('connected');
          else setExternalDriveUI('disconnected', 'دسترسی به هارد قطع شده است؛ عکس‌های جدید تا اتصال مجدد آفلاین می‌مانند.');
          throw new Error(driveStillAvailable && error?.name === 'NotFoundError'
            ? 'عکس این شخصیت روی هارد پیدا نشد؛ پوشهٔ Images را بررسی کن.'
            : 'هارد جدا شده یا دسترسی به آن قطع شده است.');
        }
      }
      async function hydrateCharacterImage(character) {
        if (!character) return character;
        if (character.image instanceof Blob || character.localProfilePhotoUrl) return character;
        const key = String(character.id ?? '');
        if (!key) return character;
        if (character.localProfilePhotoUri && !character.localProfilePhotoUriUnavailable &&
            typeof window.__nativeArchiveDrive?.createVideoStream === 'function') {
          let pending = characterImageHydrationPromises.get(`local:${key}`);
          if (!pending) {
            pending = window.__nativeArchiveDrive.createVideoStream(
              character.localProfilePhotoUri,
              character.localProfilePhotoMimeType || 'image/jpeg',
              character.localProfilePhotoName || 'Profile.jpg'
            ).then(stream => {
              character.localProfilePhotoUrl = stream?.url || '';
              return character.localProfilePhotoUrl;
            }).catch(error => {
              character.localProfilePhotoUriUnavailable = true;
              console.info('Saved local profile image is unavailable; HDD fallback will be attempted:', error);
              return '';
            }).finally(() => {
              if (characterImageHydrationPromises.get(`local:${key}`) === pending) characterImageHydrationPromises.delete(`local:${key}`);
            });
            characterImageHydrationPromises.set(`local:${key}`, pending);
          }
          const localUrl = await pending;
          if (localUrl) return character;
        }
        const hddImagePath = character.hddImageRelativePath || character.imageRelativePath || '';
        const hddImageAvailable = character.hddImageStorageLocation === 'external' || character.imageStorageLocation === 'external';
        if (!hddImageAvailable || !hddImagePath || externalDriveState !== 'connected') return character;
        let pending = characterImageHydrationPromises.get(key);
        if (!pending) {
          const hddCharacter = {
            ...character,
            imageStorageLocation:'external',
            imageRelativePath:hddImagePath
          };
          pending = getExternalCharacterImageBlob(hddCharacter, true)
            .catch(error => { console.info('External character image is unavailable:', error); return null; })
            .finally(() => { if (characterImageHydrationPromises.get(key) === pending) characterImageHydrationPromises.delete(key); });
          characterImageHydrationPromises.set(key, pending);
        }
        const image = await pending;
        if (image instanceof Blob) {
          character.image = image;
          character.imageStorageLocation = 'external';
          character.localProfilePhotoUrl = '';
        }
        return character;
      }
      async function removeExternalCharacterImage(character) {
        if (character?.imageStorageLocation !== 'external' || !character.imageRelativePath) return;
        if (!(await verifyExternalDrive())) throw new Error('برای حذف عکس این شخصیت، ابتدا هارد را وصل کن.');
        try {
          const parts = String(character.imageRelativePath).replace(/\\/g, '/').split('/').filter(Boolean);
          let directory = await getExternalDriveWorkspace(false);
          for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part, {create:false});
          await directory.removeEntry(parts[parts.length - 1]);
        } catch (error) {
          const driveStillAvailable = await probeExternalDriveFast();
          if (driveStillAvailable && error?.name === 'NotFoundError') return;
          if (!driveStillAvailable) setExternalDriveUI('disconnected');
          throw new Error(!driveStillAvailable ? 'هنگام حذف عکس، اتصال هارد قطع شد؛ شخصیت حذف نشد.' : (error?.message || 'حذف عکس از هارد ناموفق بود.'));
        }
      }
      async function removeExternalVideoFile(record) {
        if (record?.storageLocation === 'local' && record?.hddStorageLocation === 'external') record = {...record, storageLocation:'external'};
        if (record?.storageLocation !== 'external') return;
        if (!(await verifyExternalDrive())) throw new Error('برای حذف امن این ویدئو، ابتدا هاردی را که فایل روی آن ذخیره شده وصل کن.');
        try {
          const {directory, fileHandle} = await getExternalVideoFileHandle(record);
          void fileHandle;
          const parts = String(record.relativePath).split('/').filter(Boolean);
          await directory.removeEntry(parts[parts.length - 1]);
        } catch (error) {
          const driveStillAvailable = await probeExternalDriveFast().catch(() => false);
          if (driveStillAvailable && error?.name === 'NotFoundError') return;
          if (!driveStillAvailable) {
            setExternalDriveUI('disconnected');
            throw new Error('اتصال هارد هنگام حذف ویدئو قطع شده است؛ فایل فهرست حذف شد اما پاک‌سازی فایل فیزیکی به اتصال مجدد نیاز دارد.');
          }
          throw new Error(`حذف فایل از هارد ناموفق بود: ${error?.message || 'خطای نامشخص'}`);
        }
      }
      async function resolveVideoBlob(record) {
        if (record?.blob instanceof Blob) return record.blob;
        return readExternalVideoBlob(record);
      }
      async function refreshExternalDriveListViews(localCopiesAlreadyReconciled = false) {
        // Re-check SAF document URIs on resume/reconnect. If a user deleted a
        // phone copy in Files, its HDD manifest record must become visible again.
        const previousLocalRevision = localVideoCopyIndexRevision;
        if (!localCopiesAlreadyReconciled) {
          await refreshLocalVideoCopyIndex(true).catch(error => console.info('Local video copy reconciliation skipped:', error));
        }
        if (localVideoCopyIndexRevision !== previousLocalRevision) invalidateArchiveDataCaches();
        if (activeCharacterId && !$('detailView').classList.contains('hidden-view')) {
          const requestedCharacterId = String(activeCharacterId);
          let character = await getCharacter(requestedCharacterId);
          // If the HDD is connected, distinguish a genuinely deleted character
          // from a transient manifest read failure before clearing the detail view.
          if (!character && externalDriveState === 'connected') {
            try {
              const manifest = await loadDriveManifest();
              const hddRecord = manifest.characters.find(item => String(item.id) === requestedCharacterId);
              if (hddRecord) character = {...hddRecord, image:null};
            } catch (manifestRetryError) {
              console.info('Character refresh deferred because the connected HDD manifest is temporarily unavailable:', manifestRetryError);
              return;
            }
          }
          if (!character) {
            // No local video snapshot and no HDD record remain. Do not leave a
            // stale character/header visible from an older in-memory cache.
            invalidateArchiveDataCaches();
            showHome();
            await renderHome(true);
            showToast('نسخهٔ ذخیره‌شدهٔ این شخصیت پیدا نشد؛ از فهرست حذف شد.');
            return;
          }
          // Re-hydrate the portrait on reconnect/resume: a local copy may have
          // disappeared while Files was open, in which case hydrateCharacterImage
          // falls back to the original HDD image path before the header is redrawn.
          await hydrateCharacterImage(character);
          if (String(activeCharacterId) === String(character.id)) {
            activeCharacterRecord = character;
            updateCharacterDetailHeader(character, character.videoCount || 0);
          }
          await renderVideos(true);
        }
        if (!$('homeView').classList.contains('hidden-view') && activeHomeTab === 'characters') await renderHome(true);
        if (!$('homeView').classList.contains('hidden-view') && activeHomeTab === 'random') await renderRandomVideos(true);
      }

      const refreshExternalVideoListViews = refreshExternalDriveListViews;

      function readLocalSettings() {
        try {
          const parsed = JSON.parse(window.localStorage.getItem(LOCAL_SETTINGS_KEY) || '{}');
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch (_) { return {}; }
      }
      async function loadMobilePreviewPreference() {
        let savedValue;
        try {
          await ensureStorage();
          if (storageMode === 'indexeddb' && db && db.objectStoreNames.contains('settings')) {
            const record = await requestStore('settings', 'readonly', store => store.get(MOBILE_PREVIEW_SETTING_KEY));
            if (typeof record?.value === 'boolean') savedValue = record.value;
          }
        } catch (error) {
          console.info('Could not read the mobile preview preference from IndexedDB:', error);
        }
        if (typeof savedValue !== 'boolean') {
          const localSettings = readLocalSettings();
          if (typeof localSettings[MOBILE_PREVIEW_SETTING_KEY] === 'boolean') {
            savedValue = localSettings[MOBILE_PREVIEW_SETTING_KEY];
            memoryStore.settings[MOBILE_PREVIEW_SETTING_KEY] = savedValue;
          }
        }
        if (typeof savedValue !== 'boolean' && typeof memoryStore.settings[MOBILE_PREVIEW_SETTING_KEY] === 'boolean') {
          savedValue = memoryStore.settings[MOBILE_PREVIEW_SETTING_KEY];
        }
        mobileAutoVideoPreviewEnabled = typeof savedValue === 'boolean' ? savedValue : true;
        updateMobilePreviewToggleUI();
        return mobileAutoVideoPreviewEnabled;
      }
      async function saveMobilePreviewPreference(value) {
        const normalized = Boolean(value);
        memoryStore.settings[MOBILE_PREVIEW_SETTING_KEY] = normalized;
        try {
          await ensureStorage();
          if (storageMode === 'indexeddb' && db && db.objectStoreNames.contains('settings')) {
            await requestStore('settings', 'readwrite', store => store.put({key:MOBILE_PREVIEW_SETTING_KEY, value:normalized, updatedAt:Date.now()}));
            return 'indexeddb';
          }
        } catch (error) {
          console.info('Could not save the mobile preview preference in IndexedDB; trying localStorage:', error);
        }
        try {
          const settings = readLocalSettings();
          settings[MOBILE_PREVIEW_SETTING_KEY] = normalized;
          window.localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(settings));
          return 'localstorage';
        } catch (error) {
          console.info('Could not save the mobile preview preference in localStorage; keeping it in memory:', error);
        }
        return 'memory';
      }
      function localVideoSourceKey(video, scope = 'character') {
        const normalizedScope = scope === 'random' ? 'random' : 'character';
        const characterId = normalizedScope === 'random' ? '' : String(video?.characterId ?? '');
        const videoId = String(video?.id ?? '');
        return `${normalizedScope}|${characterId}|${videoId}`;
      }
      function localVideoCopyIndexesEqual(left, right) {
        if (!(left instanceof Map) || !(right instanceof Map) || left.size !== right.size) return false;
        const fields = [
          'documentUri', 'treeUri', 'availability', 'profilePhotoUri',
          'profilePhotoAvailability', 'characterId', 'scope', 'currentSize',
          'currentName', 'savedAt', 'characterFolderUri', 'videoFolderUri'
        ];
        for (const [key, item] of left) {
          const other = right.get(key);
          if (!other) return false;
          for (const field of fields) {
            if (String(item?.[field] ?? '') !== String(other?.[field] ?? '')) return false;
          }
        }
        return true;
      }
      function startLocalVideoCopyWatchdog() {
        if (!nativeAndroidArchive || localVideoCopyWatchdogTimer || typeof window.setInterval !== 'function') return;
        localVideoCopyWatchdogTimer = window.setInterval(async () => {
          if (document.hidden || document.visibilityState === 'hidden' || localVideoCopyWatchdogBusy || localVideoCopyIndex.size === 0) return;
          localVideoCopyWatchdogBusy = true;
          const previousRevision = localVideoCopyIndexRevision;
          try {
            await refreshLocalVideoCopyIndex(true);
            if (localVideoCopyIndexRevision !== previousRevision) {
              invalidateArchiveDataCaches();
              await refreshExternalDriveListViews(true);
            }
          } catch (error) {
            console.info('Live local-copy reconciliation was deferred:', error);
          } finally {
            localVideoCopyWatchdogBusy = false;
          }
        }, 12000);
      }
      async function refreshLocalVideoCopyIndex(force = false) {
        const nativeDrive = window.__nativeArchiveDrive;
        if (!nativeAndroidArchive || typeof nativeDrive?.listLocalVideoCopies !== 'function') return localVideoCopyIndex;
        if (!force && Date.now() - localVideoCopyIndexUpdatedAt < 2200) return localVideoCopyIndex;
        if (localVideoCopyIndexPromise) {
          const pending = localVideoCopyIndexPromise;
          if (!force || localVideoCopyIndexPromiseForce) return pending;
          // A forced playback/detail check must not inherit an older throttled
          // refresh that started without force. Wait for it, then run a real
          // forced pass against the current provider listing.
          await pending.catch(() => {});
          if (localVideoCopyIndexPromise) return refreshLocalVideoCopyIndex(true);
        }
        const requestForce = Boolean(force || localVideoCopyIndexUpdatedAt === 0);
        const task = (async () => {
          try {
            const response = await nativeDrive.listLocalVideoCopies(requestForce);
            const next = new Map();
            for (const copy of response?.copies || []) {
              if (!copy || typeof copy.sourceKey !== 'string' || typeof copy.documentUri !== 'string' || !copy.documentUri) continue;
              next.set(copy.sourceKey, copy);
            }
            // Replace the index only after a complete registry response. Compare
            // stable identity and availability so a removed phone folder invalidates
            // the character/video caches immediately, without redrawing on every poll.
            const changed = !localVideoCopyIndexesEqual(localVideoCopyIndex, next);
            localVideoCopyIndex = next;
            if (changed) localVideoCopyIndexRevision++;
            localVideoCopyIndexUpdatedAt = Date.now();
            if (localVideoCopyIndex.size) startLocalVideoCopyWatchdog();
          } catch (error) {
            localVideoCopyIndexUpdatedAt = Date.now();
            console.info('Local video registry refresh was deferred; the last durable snapshot remains active:', error);
          }
          return localVideoCopyIndex;
        })();
        let trackedTask;
        trackedTask = task.finally(() => {
          if (localVideoCopyIndexPromise === trackedTask) {
            localVideoCopyIndexPromise = null;
            localVideoCopyIndexPromiseForce = false;
          }
        });
        localVideoCopyIndexPromise = trackedTask;
        localVideoCopyIndexPromiseForce = requestForce;
        return trackedTask;
      }
      function applyLocalVideoCopy(video, scope = 'character') {
        if (!video || video.storageLocation !== 'external') return video;
        const sourceKey = localVideoSourceKey(video, scope);
        const copy = localVideoCopyIndex.get(sourceKey);
        // Only a fully checked SAF document may shadow the HDD manifest. An
        // uncertain or stale URI must never be sent to the player as a valid copy.
        if (!copy || copy.availability !== 'available') return video;
        return {
          ...video,
          storageLocation:'local',
          hddStorageLocation:'external',
          localUri:copy.documentUri,
          localTreeUri:copy.treeUri || '',
          localSourceKey:sourceKey,
          localVideoName:copy.videoName || copy.currentName || video.name || 'video.mp4',
          localCopySavedAt:Number(copy.savedAt) || 0,
          localProfilePhotoUri:copy.profilePhotoUri || '',
          localProfilePhotoMimeType:copy.profilePhotoMimeType || 'image/jpeg',
          localProfilePhotoName:copy.profilePhotoName || 'Profile.jpg',
          localProfilePhotoSaved:Boolean(copy.profilePhotoSaved),
          localCharacterInfoSaved:Boolean(copy.characterInfoSaved)
        };
      }
      function localVideoRecordFromCopy(copy) {
        if (!copy || copy.availability !== 'available') return null;
        const metadata = copy?.recordMetadata && typeof copy.recordMetadata === 'object' ? copy.recordMetadata : {};
        const id = copy?.id ?? metadata.id;
        if (id == null || String(id) === '') return null;
        return {
          ...metadata,
          id:String(id),
          name:metadata.name || copy.videoName || copy.currentName || 'video.mp4',
          characterId:copy.characterId || metadata.characterId || null,
          scope:copy.scope === 'random' ? 'random' : 'character',
          relativePath:metadata.relativePath || copy.relativePath || '',
          type:metadata.type || copy.mimeType || 'application/octet-stream',
          size:Number(copy.currentSize ?? copy.size ?? metadata.size) || 0,
          storageLocation:'local',
          hddStorageLocation:'external',
          localUri:copy.documentUri,
          localTreeUri:copy.treeUri || '',
          localSourceKey:copy.sourceKey,
          localVideoName:copy.videoName || copy.currentName || metadata.name || 'video.mp4',
          localCopySavedAt:Number(copy.savedAt) || 0,
          localProfilePhotoUri:copy.profilePhotoUri || '',
          localProfilePhotoMimeType:copy.profilePhotoMimeType || 'image/jpeg',
          localProfilePhotoSaved:Boolean(copy.profilePhotoSaved),
          localCharacterInfoSaved:Boolean(copy.characterInfoSaved),
          localAvailability:copy.availability || 'unknown'
        };
      }
      function localCopiesForCharacter(characterId) {
        return [...localVideoCopyIndex.values()].filter(copy =>
          copy?.availability === 'available' &&
          String(copy?.characterId ?? copy?.recordMetadata?.characterId ?? '') === String(characterId) &&
          String(copy?.scope || 'character') !== 'random'
        ).sort((a,b) => (Number(b.savedAt)||0) - (Number(a.savedAt)||0));
      }
      function mergeLocalCharacterSnapshot(character, copies) {
        const items = Array.isArray(copies) ? copies : [];
        if (!items.length) return character ? {...character, image:null} : undefined;
        const preferred = items.find(copy => copy?.characterMetadata && typeof copy.characterMetadata === 'object') || items[0];
        const metadata = preferred?.characterMetadata && typeof preferred.characterMetadata === 'object' ? preferred.characterMetadata : {};
        const profile = items.find(copy => copy?.profilePhotoUri);
        const id = character?.id ?? preferred?.characterId ?? metadata.id;
        if (id == null || String(id) === '') return character ? {...character, image:null} : undefined;
        const localVideoCount = new Set(items.map(copy => String(copy.id ?? copy.recordMetadata?.id ?? '')).filter(Boolean)).size;
        const merged = {
          ...(metadata || {}),
          ...(character || {}),
          id,
          name:character?.name || metadata.name || preferred?.characterName || 'شخصیت ذخیره‌شده',
          videoCount:character ? Number(character.videoCount ?? metadata.videoCount ?? localVideoCount) : localVideoCount,
          image:null
        };
        if (profile?.profilePhotoUri) {
          merged.localProfilePhotoUri = profile.profilePhotoUri;
          merged.localProfilePhotoMimeType = profile.profilePhotoMimeType || 'image/jpeg';
          merged.localProfilePhotoName = profile.profilePhotoName || 'Profile.jpg';
          merged.localProfilePhotoSaved = true;
          // Preserve the original HDD image descriptor before preferring the
          // local copy. If the export folder is later removed, the portrait can
          // seamlessly fall back to the HDD instead of becoming permanently blank.
          // Prefer an already-preserved HDD descriptor. A character can be saved
          // more than once after its portrait is local; in that case imageStorageLocation
          // is "local" but hddImageStorageLocation still points at the original HDD file.
          merged.hddImageStorageLocation =
            (merged.hddImageStorageLocation === 'external' || metadata.hddImageStorageLocation === 'external' ||
             merged.imageStorageLocation === 'external' || metadata.imageStorageLocation === 'external')
              ? 'external' : '';
          merged.hddImageRelativePath = merged.hddImageRelativePath || metadata.hddImageRelativePath ||
            (merged.imageStorageLocation === 'external' ? merged.imageRelativePath : '') ||
            (metadata.imageStorageLocation === 'external' ? metadata.imageRelativePath : '');
          merged.imageStorageLocation = 'local';
        }
        return merged;
      }
      async function applyLocalVideoCopies(videos, scope = 'character') {
        await refreshLocalVideoCopyIndex();
        const source = Array.isArray(videos) ? videos : [];
        const result = source.map(video => applyLocalVideoCopy(video, scope));
        const seen = new Set(source.map(video => String(video?.id ?? '')));
        for (const copy of localVideoCopyIndex.values()) {
          if (String(copy?.scope || 'character') !== (scope === 'random' ? 'random' : 'character')) continue;
          const record = localVideoRecordFromCopy(copy);
          if (!record || seen.has(String(record.id))) continue;
          result.push(record);
          seen.add(String(record.id));
        }
        return result;
      }

      async function loadDriveManifestForRead(context = 'archive read') {
        if (!driveArchiveReady()) return null;
        try {
          return await loadDriveManifest();
        } catch (error) {
          // HDD reads are opportunistic for browsing. A transient USB/SAF error
          // must not hide the durable phone-only character and video snapshots.
          console.warn(`HDD manifest read was deferred during ${context}; local archive data remains available:`, error);
          return null;
        }
      }
      const getAllCharacters = async () => {
        await refreshLocalVideoCopyIndex();
        let records = [];
        const manifest = await loadDriveManifestForRead('character list');
        if (manifest) records = manifest.characters.map(character => ({...character, image:null}));
        const byId = new Map(records.map(character => [String(character.id), character]));
        const localIds = new Set([...localVideoCopyIndex.values()]
          .filter(copy => copy?.availability === 'available' && String(copy?.scope || 'character') !== 'random')
          .map(copy => String(copy?.characterId ?? copy?.characterMetadata?.id ?? ''))
          .filter(Boolean));
        for (const id of localIds) {
          const merged = mergeLocalCharacterSnapshot(byId.get(id), localCopiesForCharacter(id));
          if (merged) byId.set(id, merged);
        }
        return [...byId.values()];
      };
      const getCharacter = async id => {
        await refreshLocalVideoCopyIndex();
        let record;
        const manifest = await loadDriveManifestForRead('character detail');
        if (manifest) record = manifest.characters.find(item => String(item.id) === String(id));
        return mergeLocalCharacterSnapshot(record ? {...record, image:null} : undefined, localCopiesForCharacter(id));
      };
      const saveCharacter = async value => {
        if (!driveArchiveReady()) throw new Error('ابتدا هارد را وصل کن؛ اطلاعات شخصیت فقط روی هارد ذخیره می‌شود.');
        if (value?.imageStorageLocation !== 'external' || !value?.imageRelativePath) {
          throw new Error('عکس شخصیت باید ابتدا روی هارد ذخیره شود؛ ذخیرهٔ محلی روی گوشی غیرفعال است.');
        }
        const prepared = {...value};
        delete prepared.image; delete prepared.blob; delete prepared.imageData;
        await mutateDriveManifest(manifest => {
          const index = manifest.characters.findIndex(item => String(item.id) === String(prepared.id));
          if (index >= 0) manifest.characters[index] = prepared;
          else manifest.characters.push(prepared);
        });
        return prepared.id;
      };
      const deleteCharacter = async id => mutateDriveManifest(manifest => {
        manifest.characters = manifest.characters.filter(item => String(item.id) !== String(id));
      });
      const getCharacterVideos = async characterId => {
        let records = [];
        const manifest = await loadDriveManifestForRead('character videos');
        if (manifest) records = manifest.videos.filter(video => video.scope !== 'random' && String(video.characterId) === String(characterId));
        await refreshLocalVideoCopyIndex();
        const byId = new Map(records.map(video => [String(video.id), applyLocalVideoCopy(video, 'character')]));
        for (const copy of localCopiesForCharacter(characterId)) {
          const local = localVideoRecordFromCopy(copy);
          if (local) byId.set(String(local.id), local);
        }
        return [...byId.values()];
      };
      const getRandomVideos = async () => {
        let records = [];
        const manifest = await loadDriveManifestForRead('random video list');
        if (manifest) records = manifest.randomVideos.slice();
        return applyLocalVideoCopies(records, 'random');
      };
      async function countRandomVideosWithoutLoadingBlobs() {
        if (!driveArchiveReady()) {
          await refreshLocalVideoCopyIndex();
          return [...localVideoCopyIndex.values()].filter(copy => copy?.scope === 'random').length;
        }
        const manifest = await loadDriveManifestForRead('random video count');
        if (manifest) return manifest.randomVideos.length;
        await refreshLocalVideoCopyIndex();
        return [...localVideoCopyIndex.values()].filter(copy => copy?.scope === 'random').length;
      }
      const getVideo = async (id, scope = 'character') => {
        await refreshLocalVideoCopyIndex();
        const manifest = await loadDriveManifestForRead('single video lookup');
        if (manifest) {
          const source = scope === 'random' ? manifest.randomVideos : manifest.videos;
          const record = source.find(item => String(item.id) === String(id));
          if (record) return {...applyLocalVideoCopy(record, scope)};
        }
        const copy = [...localVideoCopyIndex.values()].find(item =>
          String(item?.id ?? item?.recordMetadata?.id ?? '') === String(id) &&
          String(item?.scope || 'character') === (scope === 'random' ? 'random' : 'character')
        );
        return localVideoRecordFromCopy(copy);
      };
      const saveVideo = async (value, scope = 'character') => {
        if (!driveArchiveReady()) throw new Error('ابتدا هارد را وصل کن؛ ویدئو فقط روی هارد ذخیره می‌شود.');
        if ((value?.storageLocation !== 'external' && !(value?.storageLocation === 'local' && value?.hddStorageLocation === 'external')) || !value?.relativePath) {
          throw new Error('مسیر فایل ویدئو روی هارد ثبت نشده است؛ ذخیره در حافظهٔ گوشی مجاز نیست.');
        }
        const stored = {...value, scope:scope === 'random' ? 'random' : 'character', storageLocation:'external'};
        if (scope === 'random') stored.characterId = null;
        delete stored.blob; delete stored.file;
        delete stored.hddStorageLocation; delete stored.localUri; delete stored.localTreeUri;
        delete stored.localSourceKey; delete stored.localVideoName; delete stored.localCopySavedAt;
        delete stored.localProfilePhotoUri; delete stored.localProfilePhotoSaved; delete stored.localCharacterInfoSaved;
        await mutateDriveManifest(manifest => {
          const list = scope === 'random' ? manifest.randomVideos : manifest.videos;
          const index = list.findIndex(item => String(item.id) === String(stored.id));
          if (index >= 0) list[index] = stored; else list.push(stored);
        });
        invalidateArchiveDataCaches();
        return stored.id;
      };
      const deleteVideo = async (id, scope = 'character') => {
        const existing = await getVideo(id, scope);
        // Commit the index change first. If the USB drive disappears during file
        // cleanup, the app must not retain a manifest entry for a missing file.
        await mutateDriveManifest(manifest => {
          if (scope === 'random') manifest.randomVideos = manifest.randomVideos.filter(item => String(item.id) !== String(id));
          else manifest.videos = manifest.videos.filter(item => String(item.id) !== String(id));
        });
        if (scope === 'random' && randomVideosCache) randomVideosCache = randomVideosCache.filter(item => String(item.id) !== String(id));
        if (scope !== 'random') for (const [characterId, items] of characterVideosCache) characterVideosCache.set(characterId, items.filter(item => String(item.id) !== String(id)));
        let fileCleanupError = null;
        let localCopyCleanupError = null;
        const hddRecord = existing?.hddStorageLocation === 'external'
          ? {...existing, storageLocation:'external'} : existing;
        if (hddRecord?.storageLocation === 'external') {
          try { await removeExternalVideoFile(hddRecord); }
          catch (error) {
            fileCleanupError = error;
            console.warn('Video was removed from the archive index, but the HDD file could not be deleted:', hddRecord.relativePath, error);
          }
        }
        if (existing?.localSourceKey && typeof window.__nativeArchiveDrive?.deleteLocalVideoCopy === 'function') {
          try { await window.__nativeArchiveDrive.deleteLocalVideoCopy(existing.localSourceKey); }
          catch (error) { localCopyCleanupError = error; console.warn('Managed phone copy could not be deleted:', error); }
        }
        if (existing?.localSourceKey) {
          localVideoCopyIndex.delete(existing.localSourceKey);
          localVideoCopyIndexUpdatedAt = Date.now();
        }
        return {record:existing, fileCleanupError, localCopyCleanupError};
      };
      const getAllVideos = async () => {
        let records = [];
        const manifest = await loadDriveManifestForRead('all video list');
        if (manifest) records = manifest.videos.slice();
        return applyLocalVideoCopies(records, 'character');
      };
      async function getCachedCharacters(force = false) {
        if (!force && Array.isArray(charactersCache)) return charactersCache;
        const revision = charactersCacheRevision;
        if (!charactersCachePromise || charactersCachePromise.revision !== revision) {
          const entry = {revision, promise: null};
          entry.promise = getAllCharacters().then(records => {
            const result = Array.isArray(records) ? records : [];
            if (revision === charactersCacheRevision) charactersCache = result;
            return result;
          }).finally(() => {
            if (charactersCachePromise === entry) charactersCachePromise = null;
          });
          charactersCachePromise = entry;
        }
        return charactersCachePromise.promise;
      }
      async function getCachedCharacterVideos(characterId, force = false) {
        const cacheKey = String(characterId);
        if (!force && characterVideosCache.has(cacheKey)) return characterVideosCache.get(cacheKey) || [];
        const revision = characterVideosCacheRevision;
        let entry = characterVideosCachePromises.get(cacheKey);
        if (!entry || entry.revision !== revision) {
          entry = {revision, promise: null};
          entry.promise = getCharacterVideos(cacheKey).then(records => {
            const result = Array.isArray(records) ? records : [];
            if (revision === characterVideosCacheRevision) characterVideosCache.set(cacheKey, result);
            return result;
          }).finally(() => {
            if (characterVideosCachePromises.get(cacheKey) === entry) characterVideosCachePromises.delete(cacheKey);
          });
          characterVideosCachePromises.set(cacheKey, entry);
        }
        return entry.promise;
      }
      async function getCachedRandomVideos(force = false) {
        if (!force && Array.isArray(randomVideosCache)) return randomVideosCache;
        const revision = randomVideosCacheRevision;
        if (!randomVideosCachePromise || randomVideosCachePromise.revision !== revision) {
          const entry = {revision, promise: null};
          entry.promise = getRandomVideos().then(records => {
            const result = Array.isArray(records) ? records : [];
            if (revision === randomVideosCacheRevision) randomVideosCache = result;
            return result;
          }).finally(() => {
            if (randomVideosCachePromise === entry) randomVideosCachePromise = null;
          });
          randomVideosCachePromise = entry;
        }
        return randomVideosCachePromise.promise;
      }
      async function deleteCharacterArchive(character) {
        const characterId = String(character?.id || '');
        if (!characterId) throw new Error('شناسهٔ شخصیت معتبر نیست.');
        const existingVideos = await getCharacterVideos(characterId);
        // Update the character and video indexes in one manifest commit. Only
        // after that durable commit do slower physical deletes start; interruption
        // can leave harmless orphan files, never references to files already gone.
        await mutateDriveManifest(manifest => {
          manifest.videos = manifest.videos.filter(item => String(item.characterId) !== characterId);
          manifest.characters = manifest.characters.filter(item => String(item.id) !== characterId);
        });
        characterVideosCache.delete(characterId);
        characterVideosCachePromises.delete(characterId);
        releaseImageUrl(characterId);

        const cleanupErrors = [];
        for (const video of existingVideos) {
          const hddRecord = video?.hddStorageLocation === 'external' ? {...video, storageLocation:'external'} : video;
          if (hddRecord?.storageLocation === 'external') {
            try { await removeExternalVideoFile(hddRecord); }
            catch (error) { cleanupErrors.push({path:video.relativePath, error}); }
          }
          if (video?.localSourceKey && typeof window.__nativeArchiveDrive?.deleteLocalVideoCopy === 'function') {
            try { await window.__nativeArchiveDrive.deleteLocalVideoCopy(video.localSourceKey); }
            catch (error) { cleanupErrors.push({path:video.localVideoName || video.name, error}); }
            localVideoCopyIndex.delete(video.localSourceKey);
          }
        }
        localVideoCopyIndexUpdatedAt = Date.now();
        if (character.imageStorageLocation === 'external' && character.imageRelativePath) {
          try { await removeExternalCharacterImage(character); }
          catch (error) { cleanupErrors.push({path:character.imageRelativePath, error}); }
        }
        if (cleanupErrors.length) console.warn('Character archive has unindexed files awaiting cleanup:', cleanupErrors);
        return {videoCount:existingVideos.length, cleanupErrors};
      }
      async function enablePersistentStorage() {
        try {
          if (!navigator.storage) return;
          let persisted = false;
          if (typeof navigator.storage.persisted === 'function') persisted = await navigator.storage.persisted();
          if (!persisted && typeof navigator.storage.persist === 'function') persisted = await navigator.storage.persist();
          if (persisted) $('storageStatus').textContent = 'حفظ تنظیم اتصال هارد در مرورگر فعال است';
        } catch (error) { console.info('Persistent storage request was not granted:', error); }
      }
      function imageUrl(character) {
        if (character?.localProfilePhotoUrl) return character.localProfilePhotoUrl;
        if (!character?.image) return '';
        if (!imageUrls.has(character.id)) imageUrls.set(character.id, URL.createObjectURL(character.image));
        return imageUrls.get(character.id);
      }
      function releaseImageUrl(id) {
        const url = imageUrls.get(id);
        if (url) { URL.revokeObjectURL(url); imageUrls.delete(id); }
      }
      function clearPreviewUrl() {
        if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
      }
      function showModal(id) { closeAllMenus(); stopVideoPreview(); $(id).hidden = false; document.body.style.overflow = 'hidden'; }
      function hideModal(id) {
        if (id === 'archiveExportModal' && archiveExportRunning) { showToast('ساخت فایل ZIP هنوز در حال انجام است؛ صفحه را نبند.'); return; }
        if (id === 'characterExportModal' && characterExportRunning) { showToast('استخراج ویدئوها هنوز در حال انجام است؛ صفحه را نبند.'); return; }
        if (id === 'videoSaveModal' && videoSaveRunning) { showToast('ذخیرهٔ ویدئو هنوز در حال انجام است؛ تا پایان انتقال صفحه را نبند.'); return; }
        if (id === 'characterModal') imageSelectionRevision++;
        $(id).hidden = true;
        if (id === 'videoDeleteConfirmModal') pendingVideoDelete = null;
        if (id === 'characterExportModal') characterExportSnapshot = null;
        const anyModalOpen = ['characterModal','videoModal','videoRenameModal','videoDeleteConfirmModal','archiveExportModal','characterExportModal','videoSaveModal','playerModal'].some(modalId => !$(modalId).hidden);
        if (!anyModalOpen) {
          document.body.style.overflow = '';
          setTimeout(resumeVisibleVideoPreview, 180);
        }
      }
      function closeRandomVideoMenu() {
        const menu = $('randomVideoMoreMenu'); const button = $('randomVideoMoreBtn');
        if (menu) menu.hidden = true;
        if (button) button.setAttribute('aria-expanded', 'false');
      }
      function closeVideoCardMenus(root = document) {
        root.querySelectorAll?.('.video-card-action-menu:not([hidden])').forEach(menu => { menu.hidden = true; });
        root.querySelectorAll?.('[data-video-menu-trigger][aria-expanded="true"]').forEach(button => button.setAttribute('aria-expanded', 'false'));
      }
      function closeAllMenus() { closeCharacterMenu(); closeRandomVideoMenu(); closeVideoCardMenus(); }
      function toggleRandomVideoMenu() {
        const menu = $('randomVideoMoreMenu'); const button = $('randomVideoMoreBtn');
        if (!menu || !button) return;
        closeCharacterMenu(); closeVideoCardMenus(); updateMobilePreviewToggleUI();
        menu.hidden = !menu.hidden;
        button.setAttribute('aria-expanded', String(!menu.hidden));
      }
      async function toggleRandomVideoSort() {
        randomVideoSort = randomVideoSort === 'newest' ? 'oldest' : 'newest';
        $('randomVideoSortLabel').textContent = `مرتب‌سازی: ${randomVideoSort === 'newest' ? 'جدیدترین' : 'قدیمی‌ترین'}`;
        closeRandomVideoMenu();
        await renderRandomVideos();
      }
      function parseFaCount(text) {
        const map = {'۰':'0','۱':'1','۲':'2','۳':'3','۴':'4','۵':'5','۶':'6','۷':'7','۸':'8','۹':'9'};
        const raw = String(text || '').replace(/[۰-۹]/g, digit => map[digit] || digit).replace(/[^\d.-]/g, '');
        const value = Number(raw);
        return Number.isFinite(value) ? value : 0;
      }
      function formatArchiveBytes(bytes) {
        const value = Math.max(0, Number(bytes) || 0);
        return value > 0 ? formatSize(value) : '۰ B';
      }
      function invalidateArchiveMetrics() { archiveMetricsCache = null; archiveMetricsVersion++; }
      async function collectArchiveMetrics() {
        const metrics = {characters:0, photos:0, characterVideos:0, randomVideos:0, unassignedVideos:0, totalVideos:0, imageBytes:0, videoBytes:0, totalBytes:0};
        if (!driveArchiveReady()) return metrics;
        const manifest = await loadDriveManifest();
        metrics.characters = manifest.characters.length;
        for (const character of manifest.characters) {
          if (character.imageStorageLocation === 'external' && character.imageRelativePath) metrics.photos++;
          metrics.imageBytes += Math.max(0, Number(character.imageSize) || 0);
        }
        metrics.characterVideos = manifest.videos.filter(video => video.scope !== 'random' && video.characterId != null).length;
        metrics.unassignedVideos = manifest.videos.filter(video => video.scope !== 'random' && video.characterId == null).length;
        metrics.randomVideos = manifest.randomVideos.length;
        metrics.totalVideos = metrics.characterVideos + metrics.unassignedVideos + metrics.randomVideos;
        for (const video of [...manifest.videos, ...manifest.randomVideos]) {
          metrics.videoBytes += Math.max(0, Number(video.size ?? video.fileSize) || 0);
        }
        metrics.totalBytes = metrics.imageBytes + metrics.videoBytes;
        return metrics;
      }
      function paintArchiveMetrics(metrics) {
        const put = (id, value) => { const node = $(id); if (node) node.textContent = value; };
        put('archiveStatTotalSize', formatArchiveBytes(metrics.totalBytes));
        put('archiveStatTotalSub', `${faNumber(metrics.photos)} عکس · ${faNumber(metrics.totalVideos)} ویدئو`);
        put('archiveStatCharacters', faNumber(metrics.characters));
        put('archiveStatPhotos', `${faNumber(metrics.photos)} عکس ذخیره‌شده`);
        put('archiveStatVideos', faNumber(metrics.totalVideos));
        put('archiveStatCharacterVideos', faNumber(metrics.characterVideos));
        put('archiveStatRandomVideos', faNumber(metrics.randomVideos));
        put('archiveStatVideoSize', formatArchiveBytes(metrics.videoBytes));
        put('archiveStatImageSize', formatArchiveBytes(metrics.imageBytes));
        put('archiveDisclosureSummary', `${faNumber(metrics.characters)} شخصیت · ${faNumber(metrics.totalVideos)} ویدئو · ${formatArchiveBytes(metrics.totalBytes)}`);
        put('archiveVideoShareSize', formatArchiveBytes(metrics.videoBytes));
        put('archiveImageShareSize', formatArchiveBytes(metrics.imageBytes));
        const ratio = metrics.totalBytes > 0 ? Math.max(0, Math.min(1, metrics.videoBytes / metrics.totalBytes)) : 0;
        const ring = $('archiveStorageRing');
        if (ring) ring.style.setProperty('--video-angle', `${ratio * 360}deg`);
        put('archiveVideoShare', `${faNumber(Math.round(ratio * 100))}٪`);
        const updated = $('archiveStatsUpdatedAt');
        if (updated) updated.textContent = `به‌روزرسانی ${new Date().toLocaleTimeString('fa-IR', {hour:'2-digit',minute:'2-digit'})}`;
        const fill = $('compositionFill');
        if (fill) fill.style.transform = `scaleX(${metrics.totalVideos ? metrics.randomVideos / metrics.totalVideos : 0})`;
      }
      async function refreshArchiveMetrics(force = false) {
        if (!$('archiveStatTotalSize')) return null;
        if (!force && archiveMetricsCache && Date.now() - archiveMetricsCache.at < 12000) {
          paintArchiveMetrics(archiveMetricsCache.value);
          return archiveMetricsCache.value;
        }
        if (archiveMetricsPromise) return archiveMetricsPromise;
        const button = $('refreshArchiveStatsBtn');
        button?.classList.add('is-loading');
        for (const id of ['archiveStatTotalSize','archiveStatCharacters','archiveStatVideos','archiveStatCharacterVideos','archiveStatRandomVideos','archiveStatVideoSize','archiveStatImageSize']) $(id)?.parentElement?.classList.add('is-loading');
        const requestedVersion = archiveMetricsVersion;
        archiveMetricsPromise = collectArchiveMetrics().then(metrics => {
          if (requestedVersion === archiveMetricsVersion) {
            archiveMetricsCache = {value:metrics, at:Date.now()};
            paintArchiveMetrics(metrics);
          }
          return metrics;
        }).catch(error => {
          console.warn('Archive metrics could not be refreshed:', error);
          const updated = $('archiveStatsUpdatedAt');
          if (updated) updated.textContent = 'خواندن آمار با مشکل روبه‌رو شد؛ دوباره تلاش کن.';
          return null;
        }).finally(() => {
          button?.classList.remove('is-loading');
          for (const id of ['archiveStatTotalSize','archiveStatCharacters','archiveStatVideos','archiveStatCharacterVideos','archiveStatRandomVideos','archiveStatVideoSize','archiveStatImageSize']) $(id)?.parentElement?.classList.remove('is-loading');
          archiveMetricsPromise = null;
          if (requestedVersion !== archiveMetricsVersion && activeHomeTab === 'studio') {
            setTimeout(() => { if (!archiveMetricsPromise && activeHomeTab === 'studio') void refreshArchiveMetrics(true); }, 0);
          }
        });
        return archiveMetricsPromise;
      }
      function syncStudioMetrics() {
        if (archiveMetricsCache) paintArchiveMetrics(archiveMetricsCache.value);
        else if (activeHomeTab === 'studio') void refreshArchiveMetrics();
      }
      function syncPageChrome() {
        const title = $('pageTitle');
        if (!title || !$('detailView').classList.contains('hidden-view')) return;
        const nextTitle = activeHomeTab === 'random' ? 'ویدئوها' : (activeHomeTab === 'studio' ? 'هارد' : 'شخصیت‌ها');
        if (title.textContent !== nextTitle) {
          title.textContent = nextTitle;
          title.classList.remove('is-title-swap');
          requestAnimationFrame(() => title.classList.add('is-title-swap'));
        }
      }
      function syncDockIndicator() {
        const dock = $('liquidDock');
        const indicator = $('dockIndicator');
        const active = dock?.querySelector('.home-tab.is-active');
        if (!dock || !indicator || !active) return;
        // When WebGL is drawing the refractive lens, the CSS indicator is fully
        // hidden. Avoid forced layout reads/writes on every tab selection.
        if (dock.classList.contains('drawn')) return;
        const dockRect = dock.getBoundingClientRect();
        const activeRect = active.getBoundingClientRect();
        indicator.style.width = activeRect.width + 'px';
        indicator.style.height = activeRect.height + 'px';
        indicator.style.transform = 'translate(' + (activeRect.left - dockRect.left) + 'px,' + (activeRect.top - dockRect.top) + 'px)';
      }
      function setCachedViewVisible(view, visible) {
        if (!view) return;
        view.classList.toggle('hidden-view', !visible);
        view.toggleAttribute('inert', !visible);
        view.setAttribute('aria-hidden', String(!visible));
      }
      function setCachedPaneVisible(pane, visible) {
        if (!pane) return;
        pane.hidden = !visible;
        pane.toggleAttribute('inert', !visible);
        pane.setAttribute('aria-hidden', String(!visible));
      }
      function invalidateRenderedTab(tab) {
        if (tab === 'characters') $('characterGrid')?.setAttribute('data-render-ready', '0');
        if (tab === 'random') $('randomVideoGrid')?.setAttribute('data-render-ready', '0');
      }
      function updateHomeTabsUI(preserveVisiblePane = false, deferPageChrome = false, skipDockSync = false) {
        const charactersActive = activeHomeTab === 'characters';
        const randomActive = activeHomeTab === 'random';
        const studioActive = activeHomeTab === 'studio';
        // During async preparation, leave the outgoing pane on screen. The
        // destination is swapped in only after its data/DOM is ready.
        if (!preserveVisiblePane) {
          setCachedPaneVisible($('charactersPane'), charactersActive);
          setCachedPaneVisible($('randomVideosPane'), randomActive);
          setCachedPaneVisible($('studioPane'), studioActive);
        }
        $('charactersTabBtn').classList.toggle('is-active', charactersActive);
        $('randomVideosTabBtn').classList.toggle('is-active', randomActive);
        $('charactersTabBtn').setAttribute('aria-selected', String(charactersActive));
        $('randomVideosTabBtn').setAttribute('aria-selected', String(randomActive));
        const studioBtn = $('studioTabBtn');
        if (studioBtn) {
          studioBtn.classList.toggle('is-active', studioActive);
          studioBtn.setAttribute('aria-selected', String(studioActive));
        }
        if (!deferPageChrome) {
          const shell = document.querySelector('.app-shell');
          if (shell) shell.dataset.nav = activeHomeTab || 'characters';
          syncPageChrome();
        }
        if (!skipDockSync) {
          syncDockIndicator();
          window.ArchiveRefractiveDock?.select(activeHomeTab);
        }
      }
      const pageGlassAnimations = new WeakMap();
      let activePageGlassTransition = null;

      function stopGlassPageTransition(target, state) {
        if (!state || state.cleaned) return;
        state.cleaned = true;
        for (const animation of state.animations || []) {
          try { animation?.cancel(); } catch (_) {}
        }
        for (const node of state.nodes || []) node?.remove();
        if (state.surface?.isConnected) {
          state.surface.style.willChange = state.previousWillChange;
          state.surface.classList.remove('page-glass-surface-active');
        }
        if (target && pageGlassAnimations.get(target) === state) pageGlassAnimations.delete(target);
        if (activePageGlassTransition === state) activePageGlassTransition = null;
      }

      function playGlassPageTransition(target) {
        if (!target || !target.isConnected || target.hidden || target.classList.contains('hidden-view')) return;
        if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
        if (typeof Element.prototype.animate !== 'function') return;

        if (activePageGlassTransition) {
          stopGlassPageTransition(activePageGlassTransition.target, activePageGlassTransition);
        }

        // Read geometry once, before any writes. The animation is restricted to
        // the compact visible header/toolbar surface, never the full scrollport.
        const candidate = target.querySelector(':scope > .toolbar, :scope > .drive-panel, :scope > .detail-topbar, :scope > .character-detail-header');
        const rect = candidate?.getBoundingClientRect?.();
        const surface = candidate && rect && rect.width > 0 && rect.bottom > 0 && rect.top < (window.innerHeight || 800) ? candidate : null;
        if (!surface) return;

        const constrained = document.documentElement.classList.contains('performance-mode') || document.documentElement.classList.contains('native-hdd-mode');
        const durationScale = constrained ? 0.90 : 1;
        const state = {
          target,
          surface,
          previousWillChange: surface.style.willChange || '',
          animations: [],
          nodes: [],
          cleaned: false
        };

        surface.classList.add('page-glass-surface-active');
        surface.style.willChange = 'transform';

        // Primary optical settle: the same subtle glass lift and depth response.
        const main = surface.animate([
          { transform: 'translate3d(0,8px,0) scale(.992)' },
          { transform: 'translate3d(0,-1px,0) scale(1.001)', offset: .68 },
          { transform: 'translate3d(0,0,0) scale(1)' }
        ], {
          duration: 330 * durationScale,
          easing: 'cubic-bezier(.18,.82,.22,1)',
          fill: 'both'
        });
        state.animations.push(main);

        // Keep the original four optical details. They are temporary DOM layers,
        // animated exclusively with transform/opacity and removed together.
        const createLayer = (className) => {
          const node = document.createElement('span');
          node.className = className;
          node.setAttribute('aria-hidden', 'true');
          node.style.willChange = 'transform, opacity';
          state.nodes.push(node);
          return node;
        };
        const chromaNode = createLayer('page-glass-chroma');
        const sweepNode = createLayer('page-glass-sweep');
        const prismNode = createLayer('page-glass-prism');
        const glintNode = createLayer('page-glass-glint');
        const fragment = document.createDocumentFragment();
        fragment.append(chromaNode, sweepNode, prismNode, glintNode);
        surface.appendChild(fragment);

        state.animations.push(
          chromaNode.animate([
            { opacity: 0, transform: 'translate3d(185%,0,0) skewX(-20deg)' },
            { opacity: .65, offset: .28 },
            { opacity: .22, offset: .74 },
            { opacity: 0, transform: 'translate3d(-380%,0,0) skewX(-20deg)' }
          ], {
            duration: 520 * durationScale,
            delay: 14,
            easing: 'cubic-bezier(.16,.78,.24,1)',
            fill: 'both'
          }),
          sweepNode.animate([
            { opacity: 0, transform: 'translate3d(170%,0,0) skewX(-20deg)' },
            { opacity: .82, offset: .25 },
            { opacity: .32, offset: .72 },
            { opacity: 0, transform: 'translate3d(-360%,0,0) skewX(-20deg)' }
          ], {
            duration: 475 * durationScale,
            easing: 'cubic-bezier(.18,.78,.24,1)',
            fill: 'both'
          }),
          prismNode.animate([
            { opacity: 0, transform: 'translate3d(195%,0,0) skewX(-20deg)' },
            { opacity: .72, offset: .30 },
            { opacity: .24, offset: .70 },
            { opacity: 0, transform: 'translate3d(-430%,0,0) skewX(-20deg)' }
          ], {
            duration: 420 * durationScale,
            delay: 28,
            easing: 'cubic-bezier(.18,.78,.24,1)',
            fill: 'both'
          }),
          glintNode.animate([
            { opacity: 0, transform: 'scaleX(.08)' },
            { opacity: .95, transform: 'scaleX(.82)', offset: .35 },
            { opacity: .45, transform: 'scaleX(1)', offset: .75 },
            { opacity: 0, transform: 'scaleX(1)' }
          ], {
            duration: 445 * durationScale,
            easing: 'cubic-bezier(.2,.8,.25,1)',
            fill: 'both'
          })
        );

        // Keep the original micro-stagger only on devices with enough headroom.
        // It is capped to two cards so it cannot create a burst of extra layers.
        if (!constrained) {
          const children = target.querySelectorAll(
            ':scope > .archive-disclosure, :scope > .studio-board, :scope > .character-detail-header, :scope > .character-grid > .character-card:nth-child(-n+2), :scope > .video-list > .video-card:nth-child(-n+2)'
          );
          let added = 0;
          for (const element of children) {
            if (element === surface || added >= 2) continue;
            state.animations.push(element.animate([
              { transform: 'translate3d(0,7px,0) scale(.994)' },
              { transform: 'translate3d(0,0,0) scale(1)' }
            ], {
              duration: 250,
              delay: 22 + added * 24,
              easing: 'cubic-bezier(.2,.85,.25,1)',
              fill: 'backwards'
            }));
            added++;
          }
        }

        pageGlassAnimations.set(target, state);
        activePageGlassTransition = state;
        // One lifecycle completion path avoids per-layer finish bookkeeping.
        Promise.all(state.animations.map(animation => animation.finished.catch(() => null)))
          .then(() => stopGlassPageTransition(target, state));
      }

      function setHomeTab(tab) {
        if (tab !== 'characters' && tab !== 'random' && tab !== 'studio') return;
        const detailView = $('detailView');
        const homeView = $('homeView');
        const wasDetailVisible = !detailView.classList.contains('hidden-view');

        // Selecting the already-visible tab must never rebuild its DOM.
        if (!wasDetailVisible && tab === activeHomeTab) return;
        if (wasDetailVisible && tab === 'characters') return;

        const switchSequence = ++homeTabSwitchSequence;
        const navigationPerfMark = beginArchiveNavigationMeasure(`tab:${tab}`);
        if (tab !== 'characters') homeRenderSequence++;
        if (tab !== 'random') randomRenderSequence++;
        cancelVideoCardListRender();
        const outgoingScrollContext = getVisibleScrollContext();
        captureTabScrollPosition(outgoingScrollContext, getScrollOffset(outgoingScrollContext));
        stopVideoPreview();
        disconnectVideoPreviewObserver();
        clearTimeout(previewScrollTimer);
        previewIsScrolling = false;
        closeAllMenus();
        $('liquidDock')?.classList.remove('is-condensed');
        if (wasDetailVisible) suspendedDetailScrollY = getScrollOffset(outgoingScrollContext);

        const destinationScrollContext = {type: 'home', tab};
        const desiredDestinationScroll = getTabScrollPosition(destinationScrollContext, 0);
        const destinationPane = tab === 'characters' ? $('charactersPane')
          : tab === 'random' ? $('randomVideosPane') : $('studioPane');
        const destinationGrid = tab === 'characters' ? $('characterGrid')
          : tab === 'random' ? $('randomVideoGrid') : null;

        // Update the dock immediately, but do not wait for storage reads,
        // metrics collection, thumbnails, or any other non-critical work.
        activeHomeTab = tab;
        updateHomeTabsUI(true, true);
        const finishTabScrollCommit = prepareTabScrollForCommit(destinationScrollContext, 0);

        setCachedViewVisible(detailView, false);
        setCachedViewVisible(homeView, true);
        updateHomeTabsUI(false, false, true);

        if (tab === 'studio') {
          if (archiveMetricsCache) paintArchiveMetrics(archiveMetricsCache.value);
        } else if (destinationGrid) {
          const hasUsableDOM = destinationGrid.children.length > 0;
          const isReady = destinationGrid.dataset.renderReady === '1';
          const hasDataCache = tab === 'characters'
            ? Array.isArray(charactersCache)
            : Array.isArray(randomVideosCache);

          // Preserve and reveal the existing DOM immediately, even when it is
          // stale. A cold/invalidated tab refreshes after the first paint.
          if (!hasUsableDOM && tab === 'random') renderVideoLoadingState(destinationGrid);
          if (!isReady || !hasDataCache) {
            requestAnimationFrame(() => {
              if (switchSequence !== homeTabSwitchSequence || activeHomeTab !== tab || homeView.classList.contains('hidden-view')) return;
              const refreshPromise = tab === 'characters' ? renderHome() : renderRandomVideos();
              void refreshPromise.then(() => {
                restoreDeferredTabScroll(destinationScrollContext, desiredDestinationScroll,
                  () => switchSequence === homeTabSwitchSequence && activeHomeTab === tab && !homeView.classList.contains('hidden-view'));
              });
            });
          }
        }

        finishTabScrollCommit(
          () => switchSequence === homeTabSwitchSequence,
          () => {
            finishArchiveNavigationMeasure(navigationPerfMark);
            if (!homeView.classList.contains('hidden-view') && !destinationPane.hidden) {
              playGlassPageTransition(destinationPane);
            }
            if (tab === 'studio') {
              // Metrics are deliberately started after the destination is visible.
              const cachedAt = archiveMetricsCache?.at || 0;
              if (!archiveMetricsCache || Date.now() - cachedAt > 12000) {
                if (typeof window.requestIdleCallback === 'function') {
                  window.requestIdleCallback(() => {
                    if (switchSequence === homeTabSwitchSequence && activeHomeTab === 'studio') void refreshArchiveMetrics();
                  }, {timeout: 700});
                } else {
                  setTimeout(() => {
                    if (switchSequence === homeTabSwitchSequence && activeHomeTab === 'studio') void refreshArchiveMetrics();
                  }, 80);
                }
              }
            }
            if (typeof window.requestIdleCallback === 'function') {
              window.requestIdleCallback(() => persistAppLocation(), {timeout: 600});
            } else {
              setTimeout(persistAppLocation, 400);
            }
          }
        );
      }
      function showHome() {
        ++characterOpenSequence;
        ++videoRenderSequence;
        const showSequence = ++homeTabSwitchSequence;
        const navigationPerfMark = beginArchiveNavigationMeasure('home:characters');
        homeRenderSequence++;
        randomRenderSequence++;
        cancelVideoCardListRender();
        const outgoingContext = getVisibleScrollContext();
        captureTabScrollPosition(outgoingContext, getScrollOffset(outgoingContext));
        stopVideoPreview();
        disconnectVideoPreviewObserver();
        clearTimeout(previewScrollTimer);
        previewScrollTimer = null;
        previewIsScrolling = false;
        closeAllMenus();
        $('liquidDock')?.classList.remove('is-condensed');

        const homeScrollContext = {type: 'home', tab: 'characters'};
        const finishHomeScrollCommit = prepareTabScrollForCommit(homeScrollContext, 0);
        setCachedViewVisible($('detailView'), false);
        setCachedViewVisible($('homeView'), true);
        activeCharacterId = null;
        activeCharacterRecord = null;
        suspendedDetailScrollY = 0;
        activeHomeTab = 'characters';
        updateHomeTabsUI();
        updateMobilePreviewToggleUI();

        // Reuse a warm character grid. If the data was invalidated, keep the
        // old DOM visible while the refreshed data is prepared in the background.
        const grid = $('characterGrid');
        const ready = grid?.dataset.renderReady === '1' && Array.isArray(charactersCache);
        if (!ready) {
          requestAnimationFrame(() => {
            if (showSequence === homeTabSwitchSequence && activeHomeTab === 'characters' && !$('homeView').classList.contains('hidden-view')) {
              void renderHome();
            }
          });
        }

        finishHomeScrollCommit(() => showSequence === homeTabSwitchSequence, () => {
          finishArchiveNavigationMeasure(navigationPerfMark);
          if (!$('homeView').classList.contains('hidden-view')) {
            if (!document.documentElement.classList.contains('performance-mode') && !document.documentElement.classList.contains('native-hdd-mode')) playGlassPageTransition($('charactersPane'));
          }
          persistAppLocation();
        });
      }

      let glassCardObserver = null;
      function observeGlassCards(root = document) {
        const cards = root.querySelectorAll?.('.character-card, .video-card') || [];
        if (glassCardObserver) glassCardObserver.disconnect();
        if (!('IntersectionObserver' in window)) {
          cards.forEach(card => card.classList.add('glass-near'));
          return;
        }
        const viewportHeight = window.innerHeight || 800;
        const nearMargin = Math.min(260, Math.max(150, Math.round(viewportHeight * (isLowMemoryDevice() ? 0.18 : 0.22))));
        glassCardObserver = new IntersectionObserver(entries => {
          for (const entry of entries) {
            entry.target.classList.toggle('glass-near', entry.isIntersecting);
          }
        }, {root:null, rootMargin:`${nearMargin}px 0px`, threshold:0.001});
        cards.forEach(card => glassCardObserver.observe(card));
      }
      function renderEmptyState(isSearch) {
        const grid = $('characterGrid');
        if (characterImageObserver) { characterImageObserver.disconnect(); characterImageObserver = null; }
        grid.innerHTML = `<div class="empty-state"><div class="empty-icon">${isSearch ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/></svg>' : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>'}</div><h3>${isSearch ? 'شخصیتی پیدا نشد' : 'هنوز شخصیتی اضافه نکردی!'}</h3><p>${isSearch ? 'اسم دیگری را جست‌وجو کن.' : 'اولین شخصیتت را با یک عکس و نام بساز. بعد می‌توانی ویدئوهای مخصوصش را به آن اضافه کنی.'}</p>${isSearch ? '' : '<button class="primary-btn" id="emptyAddCharacter" type="button"><span>ساخت اولین شخصیت</span></button>'}</div>`;
        grid.dataset.renderReady = '1';
        const button = $('emptyAddCharacter'); if (button) button.addEventListener('click', () => openCharacterModal());
      }
      function characterCardMarkup(character) {
        const src = imageUrl(character);
        const videoCount = Number(character.videoCount || 0);
        const safeSrc = src ? escapeHtml(src) : '';
        const safeName = escapeHtml(character.name || 'شخصیت بدون نام');
        const hasHddPortrait = character.imageStorageLocation === 'external' || character.hddImageStorageLocation === 'external';
        const imageOffline = !safeSrc && hasHddPortrait && externalDriveState !== 'connected';
        return `<article class="character-card" data-character-id="${escapeHtml(character.id)}" tabindex="0" role="button" aria-label="ورود به شخصیت ${safeName}">
          <div class="character-art" data-character-art="${escapeHtml(character.id)}">
            ${safeSrc ? `<img class="art-bg" src="${safeSrc}" alt="" aria-hidden="true" loading="lazy" decoding="async"><img class="art-main" src="${safeSrc}" alt="${safeName}" loading="lazy" decoding="async" data-smart-image>` : '<span class="character-placeholder" aria-hidden="true">✦</span>'}
            ${imageOffline ? '<span class="video-storage-badge is-offline"><span>عکس روی هارد · آفلاین</span></span>' : ''}
            <span class="badge-count" aria-label="${faNumber(videoCount)} ویدئو">${faNumber(videoCount)} ویدئو</span>
          </div>
          <div class="character-info"><h3 title="${safeName}">${safeName}</h3><span class="mini-arrow" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg></span></div>
        </article>`;
      }
      async function renderCharacterCardList(grid, characters, renderId) {
        const items = Array.isArray(characters) ? characters : [];
        const batchSize = items.length > 48 ? (isLowMemoryDevice() ? 8 : 20) : Math.max(1, items.length);
        let index = 0;
        while (index < items.length) {
          if (renderId !== homeRenderSequence) return false;
          const end = Math.min(items.length, index + batchSize);
          const html = items.slice(index, end).map(characterCardMarkup).join('');
          const template = document.createElement('template');
          template.innerHTML = html;
          if (index === 0) grid.replaceChildren(template.content);
          else grid.append(template.content);
          index = end;
          if (index < items.length) await yieldVideoRenderTask();
        }
        return renderId === homeRenderSequence;
      }
      function scheduleCharacterImageHydration(characters) {
        if (characterImageObserver) characterImageObserver.disconnect();
        const pending = characters.filter(character =>
          (character?.localProfilePhotoUri || character?.imageStorageLocation === 'external' || character?.hddImageStorageLocation === 'external') &&
          !(character.image instanceof Blob) && !character.localProfilePhotoUrl
        );
        if (!pending.length) { characterImageObserver = null; return; }
        const byId = new Map(pending.map(character => [String(character.id), character]));
        const grid = $('characterGrid');
        const hydrateCard = async card => {
          const id = String(card?.dataset.characterId || '');
          const character = byId.get(id);
          if (!character || !card?.isConnected || (!character.localProfilePhotoUri && externalDriveState !== 'connected')) return;
          byId.delete(id);
          try {
            await hydrateCharacterImage(character);
            if (!card.isConnected) return;
            const src = imageUrl(character);
            const art = card.querySelector('[data-character-art]');
            if (!src || !art) return;
            art.querySelectorAll('img,.character-placeholder,.video-storage-badge').forEach(node => node.remove());
            const bg = document.createElement('img');
            bg.className = 'art-bg'; bg.src = src; bg.alt = ''; bg.setAttribute('aria-hidden','true'); bg.loading = 'lazy'; bg.decoding = 'async';
            const main = document.createElement('img');
            main.className = 'art-main'; main.src = src; main.alt = character.name || 'شخصیت'; main.loading = 'lazy'; main.decoding = 'async';
            art.prepend(bg, main);
            const applySmartFit = () => {
              if (!main.naturalWidth || !main.naturalHeight) return;
              const ratio = main.naturalWidth / main.naturalHeight;
              art.classList.toggle('is-portrait-fit', ratio >= .6 && ratio <= .9);
            };
            if (main.complete) applySmartFit(); else main.addEventListener('load', applySmartFit, {once:true});
          } catch (error) { console.info('Lazy profile image load skipped:', error); }
        };
        if ('IntersectionObserver' in window) {
          characterImageObserver = new IntersectionObserver(entries => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              characterImageObserver?.unobserve(entry.target);
              void hydrateCard(entry.target);
            }
          }, {root:null, rootMargin:'220px 0px', threshold:0.01});
          grid.querySelectorAll('[data-character-id]').forEach(card => {
            const character = byId.get(String(card.dataset.characterId || ''));
            if (character) characterImageObserver.observe(card);
          });
        } else {
          const firstCards = [...grid.querySelectorAll('[data-character-id]')].slice(0, 6);
          firstCards.forEach(card => { void hydrateCard(card); });
        }
      }

      async function renderHome(force = false) {
        const renderId = ++homeRenderSequence;
        const cacheRevision = charactersCacheRevision;
        const grid = $('characterGrid');
        grid.dataset.renderReady = '0';
        grid.setAttribute('aria-busy', 'true');
        try {
          const cachedCharacters = await getCachedCharacters(force);
          if (renderId !== homeRenderSequence) return;
          if (cacheRevision !== charactersCacheRevision) { void renderHome(true); return; }
          const characters = cachedCharacters.slice();
          characters.sort((a,b) => {
            if (characterSortMode === 'videos') return (Number(b.videoCount)||0) - (Number(a.videoCount)||0) || ((b.updatedAt||b.createdAt||0) - (a.updatedAt||a.createdAt||0));
            if (characterSortMode === 'alpha') return String(a.name||'').localeCompare(String(b.name||''), 'fa');
            return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
          });
          $('characterCount').textContent = `${faNumber(characters.length)} شخصیت`;
          $('characterTabCount').textContent = faNumber(characters.length);
          const search = normalizeSearchText($('searchInput').value);
          const filtered = characters.filter(character => normalizeSearchText(character.name || '').includes(search));
          if (!filtered.length) { renderEmptyState(Boolean(search)); grid.dataset.renderReady = '1'; return; }
          if (characterImageObserver) { characterImageObserver.disconnect(); characterImageObserver = null; }
          const rendered = await renderCharacterCardList(grid, filtered, renderId);
          if (!rendered || renderId !== homeRenderSequence) return;
          observeGlassCards(grid);
          grid.querySelectorAll('[data-smart-image]').forEach(image => {
            const applySmartFit = () => {
              if (!image.naturalWidth || !image.naturalHeight) return;
              const ratio = image.naturalWidth / image.naturalHeight;
              const art = image.closest('.character-art');
              if (!art) return;
              art.classList.toggle('is-portrait-fit', ratio >= 0.6 && ratio <= 0.9);
            };
            if (image.complete) applySmartFit(); else image.addEventListener('load', applySmartFit, {once:true});
          });
          scheduleCharacterImageHydration(filtered);
          grid.dataset.renderReady = '1';
        } catch (error) {
          if (renderId !== homeRenderSequence) return;
          console.error('renderHome failed:', error);
          $('characterCount').textContent = 'خطا'; $('characterTabCount').textContent = '—';
          grid.innerHTML = `<div class="empty-state"><h3>خواندن اطلاعات ناموفق بود</h3><p>${escapeHtml(explainError(error))}</p><button class="primary-btn" id="retryCharacterStorage" type="button"><span>تلاش دوباره</span></button></div>`;
          $('retryCharacterStorage')?.addEventListener('click', async () => { try { storageMode = 'uninitialized'; dbOpenPromise = null; invalidateArchiveDataCaches(); await ensureStorage(); await renderHome(true); } catch (err) { showToast(explainError(err)); } });
          grid.dataset.renderReady = '0';
        } finally {
          if (renderId === homeRenderSequence) {
            grid.setAttribute('aria-busy', 'false');
            syncStudioMetrics();
          }
        }
      }
      function closeCharacterMenu() {
        const menu = $('characterMoreMenu'); const button = $('characterMoreBtn');
        if (menu) { menu.hidden = true; menu.style.removeProperty('display'); }
        if (button) button.setAttribute('aria-expanded', 'false');
      }
      function toggleCharacterMenu(focusFirstItem = false) {
        const menu = $('characterMoreMenu'); const button = $('characterMoreBtn');
        if (!menu || !button) return;
        const shouldOpen = menu.hidden;
        closeRandomVideoMenu(); closeVideoCardMenus(); updateMobilePreviewToggleUI();
        menu.hidden = !shouldOpen;
        button.setAttribute('aria-expanded', String(shouldOpen));
        if (shouldOpen) {
          menu.style.display = 'block';
          if (focusFirstItem) requestAnimationFrame(() => {
            if (!menu.hidden) menu.querySelector('button:not([hidden])')?.focus({preventScroll:true});
          });
        } else menu.style.removeProperty('display');
      }
      function shouldShowMobilePreviewToggle() {
        const coarsePrimary = Boolean(coarsePointerMedia && coarsePointerMedia.matches);
        const recentTouchInput = lastPreviewPointerType === 'touch' || lastPreviewPointerType === 'pen';
        return !canHoverVideoPreviews() || coarsePrimary || recentTouchInput;
      }
      function updateMobilePreviewToggleUI() {
        const visible = shouldShowMobilePreviewToggle();
        const stateText = mobileAutoVideoPreviewEnabled ? 'روشن' : 'خاموش';
        for (const [btnId, lblId] of [['toggleMobilePreviewBtn','mobilePreviewToggleLabel'],['toggleRandomMobilePreviewBtn','randomMobilePreviewToggleLabel']]) {
          const btn = $(btnId); const lbl = $(lblId);
          if (btn && lbl) {
            btn.hidden = !visible;
            lbl.textContent = `پیش‌نمایش خودکار ویدئو: ${stateText}`;
            btn.setAttribute('aria-checked', String(mobileAutoVideoPreviewEnabled));
            btn.classList.toggle('is-enabled', mobileAutoVideoPreviewEnabled);
          }
        }
      }
      async function toggleMobilePreviewPreference() {
        if (!shouldShowMobilePreviewToggle()) return;
        mobileAutoVideoPreviewEnabled = !mobileAutoVideoPreviewEnabled;
        updateMobilePreviewToggleUI();
        if (!mobileAutoVideoPreviewEnabled) {
          clearTimeout(touchPreviewTimer); touchPreviewTimer = null; stopVideoPreview();
        } else if (isTouchVideoPreviewMode() && !document.hidden && getVisibleVideoList() && $('playerModal').hidden && !previewIsScrolling) {
          scheduleTouchVideoPreview();
        }
        await saveMobilePreviewPreference(mobileAutoVideoPreviewEnabled);
        showToast(mobileAutoVideoPreviewEnabled ? 'پیش‌نمایش خودکار ویدئو روشن شد.' : 'پیش‌نمایش خودکار ویدئو خاموش شد.');
      }

      function updateCharacterDetailHeader(character, videoCount) {
        const header = $('characterDetailHeader');
        if (!header || !character) return;
        const characterId = String(character.id ?? '');
        header.dataset.characterId = characterId;
        $('characterHeaderTitle').textContent = character.name || 'شخصیت بدون نام';
        if ($('pageTitle')) $('pageTitle').textContent = character.name || 'شخصیت';
        $('characterHeaderAvatar').alt = `تصویر ${character.name || 'شخصیت'}`;
        const count = Number.isFinite(Number(videoCount)) ? Number(videoCount) : Number(character.videoCount || 0);
        $('characterHeaderVideoCount').textContent = `${faNumber(count)} ویدئو`;

        const avatar = $('characterHeaderAvatar');
        const avatarBg = $('characterHeaderAvatarBg');
        const ambientBg = $('characterHeaderBg');
        const placeholder = $('characterHeaderPlaceholder');
        const src = imageUrl(character);
        header.classList.remove('is-wide-photo', 'has-image');
        if (!src) {
          avatar.hidden = true; avatarBg.hidden = true; ambientBg.hidden = true;
          avatar.removeAttribute('src'); avatarBg.removeAttribute('src'); ambientBg.removeAttribute('src');
          placeholder.hidden = false;
          return;
        }
        placeholder.hidden = true; avatar.hidden = false; avatarBg.hidden = false; ambientBg.hidden = false;
        const applyAspect = () => {
          if (header.dataset.characterId !== characterId || !avatar.naturalWidth || !avatar.naturalHeight) return;
          header.classList.toggle('is-wide-photo', avatar.naturalWidth / avatar.naturalHeight > 1.25);
          header.classList.add('has-image');
        };
        const handleImageFailure = () => {
          if (header.dataset.characterId !== characterId) return;
          header.classList.remove('has-image', 'is-wide-photo');
          avatar.hidden = true; avatarBg.hidden = true; ambientBg.hidden = true;
          placeholder.hidden = false;
        };
        avatar.onload = applyAspect;
        avatar.onerror = handleImageFailure;
        avatar.src = src; avatarBg.src = src; ambientBg.src = src;
        if (avatar.complete) {
          if (avatar.naturalWidth && avatar.naturalHeight) applyAspect(); else handleImageFailure();
        }
      }

      async function openCharacter(id) {
        homeRenderSequence++;
        randomRenderSequence++;
        cancelVideoCardListRender();
        captureTabScrollPosition(getVisibleScrollContext(), getScrollOffset(getVisibleScrollContext()));
        // A character open supersedes any tab-switch scroll restoration that
        // may still be waiting for its final animation frame.
        const navigationSequence = ++homeTabSwitchSequence;
        stopVideoPreview();
        const openSequence = ++characterOpenSequence;
        const selectedId = String(id ?? '');
        if (!selectedId) return;
        const navigationPerfMark = beginArchiveNavigationMeasure('character:detail');
        const detailScrollContext = { type: 'detail', id: selectedId };
        setTabScrollPosition(detailScrollContext, 0);
        activeCharacterId = selectedId;
        activeHomeTab = 'characters';
        suspendedDetailScrollY = 0;
        const cachedCharacter = Array.isArray(charactersCache)
          ? charactersCache.find(item => String(item?.id) === selectedId) : null;
        activeCharacterRecord = cachedCharacter || null;
        updateHomeTabsUI();
        $('liquidDock')?.classList.remove('is-condensed');
        setCachedViewVisible($('homeView'), false);
        const detailEl = $('detailView');
        detailEl.classList.remove('is-detail-entering');
        setCachedViewVisible(detailEl, true);
        detailEl.scrollTop = 0;
        if (!document.documentElement.classList.contains('performance-mode') && !document.documentElement.classList.contains('native-hdd-mode') && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
          requestAnimationFrame(() => {
            detailEl.classList.add('is-detail-entering');
            setTimeout(() => detailEl.classList.remove('is-detail-entering'), 520);
          });
        } else {
          detailEl.classList.remove('is-detail-entering');
        }
        if (cachedCharacter && !nativeAndroidArchive) updateCharacterDetailHeader(cachedCharacter, cachedCharacter.videoCount || 0);
        else {
          $('characterHeaderTitle').textContent = 'در حال بارگذاری…';
          $('characterHeaderPlaceholder').hidden = false;
          $('characterHeaderAvatar').hidden = true;
          $('characterHeaderAvatarBg').hidden = true;
          $('characterHeaderBg').hidden = true;
        }
        closeCharacterMenu(); updateMobilePreviewToggleUI();
        renderVideoLoadingState($('videoList'));
        try {
          if (nativeAndroidArchive) {
            // Do not open a stale home-card snapshot when its export folder was
            // deleted moments ago and the foreground watchdog has not run yet.
            const previousLocalRevision = localVideoCopyIndexRevision;
            await refreshLocalVideoCopyIndex(true);
            if (localVideoCopyIndexRevision !== previousLocalRevision) invalidateArchiveDataCaches();
          }
          let detailCharacter = await getCharacter(selectedId);
          if (!detailCharacter) {
            // The shared refresh routine distinguishes a confirmed deletion from
            // a temporary HDD manifest read failure and returns home on deletion.
            await refreshExternalDriveListViews(true);
            if (openSequence !== characterOpenSequence || String(activeCharacterId) !== selectedId || $('detailView').classList.contains('hidden-view')) return;
            detailCharacter = await getCharacter(selectedId);
            if (!detailCharacter) throw new Error('این شخصیت دیگر نسخهٔ محلی معتبر یا رکوردی روی هارد ندارد.');
          }
          if (openSequence === characterOpenSequence && String(activeCharacterId) === selectedId) {
            await hydrateCharacterImage(detailCharacter);
            if (openSequence === characterOpenSequence && String(activeCharacterId) === selectedId) {
              activeCharacterRecord = detailCharacter;
              updateCharacterDetailHeader(detailCharacter, detailCharacter.videoCount || 0);
            }
          }
          await renderVideos();
          if (openSequence !== characterOpenSequence || String(activeCharacterId) !== selectedId) return;
          restoreTabScrollPosition(detailScrollContext, 0, () => openSequence === characterOpenSequence && navigationSequence === homeTabSwitchSequence && String(activeCharacterId) === selectedId, () => {
            finishArchiveNavigationMeasure(navigationPerfMark);
            if (!$('detailView').classList.contains('hidden-view')) playGlassPageTransition($('detailView'));
            persistAppLocation();
          });
        } catch (error) {
          if (openSequence === characterOpenSequence) {
            finishArchiveNavigationMeasure(navigationPerfMark);
            console.error(error);
            showToast(explainError(error));
          }
        }
      }

      function videoCardMarkup(video, scope = 'character') {
        const safeThumbnail = typeof video.thumbnail === 'string' && /^data:image\/(?:jpeg|png|webp);base64,/i.test(video.thumbnail) ? video.thumbnail : '';
        const id = escapeHtml(video.id);
        const name = escapeHtml(video.name || 'ویدئوی بدون نام');
        const safeScope = scope === 'random' ? 'random' : 'character';
        const isLocalCopy = video.storageLocation === 'local' && Boolean(video.localUri);
        const isExternal = video.storageLocation === 'external';
        const isExternalOffline = isExternal && externalDriveState !== 'connected';
        const storageBadge = isLocalCopy
          ? `<span class="video-storage-badge is-local"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M9 17h6M10 6h4"/></svg>روی گوشی · نسخهٔ هارد محفوظ</span>`
          : (isExternal ? `<span class="video-storage-badge ${isExternalOffline ? 'is-offline' : ''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 15h.01M11 15h.01M15 15h.01"/></svg>${isExternalOffline ? 'هارد جداست' : 'روی هارد'}</span>` : '');
        return `<article class="video-card ${isExternalOffline ? 'is-external-offline' : ''}" data-video-card="${id}" data-video-scope="${safeScope}">
          <button class="video-play-surface" data-play-video="${id}" data-video-scope="${safeScope}" type="button" aria-label="پخش ${name}">
            <span class="video-preview-media">
              ${safeThumbnail ? `<img class="video-preview-image" src="${escapeHtml(safeThumbnail)}" alt="" loading="lazy" decoding="async">` : `<span class="video-preview-empty" aria-hidden="true">${icons.film}</span>`}
              <span class="video-preview-shade" aria-hidden="true"></span>
              ${storageBadge}
              <span class="thumb-play" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.7c0-.8.9-1.3 1.6-.9l10.1 6.1c.7.4.7 1.4 0 1.8L9.6 18.8c-.7-.4-1.6-.1-1.6-.9V5.7Z"/></svg></span>
              <span class="duration">${escapeHtml(formatDuration(video.duration))}</span>
              <span class="preview-status">پیش‌نمایش بی‌صدا</span>
            </span>
          </button>
          <div class="video-card-details">
            <button class="video-title-button" data-play-video="${id}" data-video-scope="${safeScope}" type="button" aria-label="پخش ${name} از ابتدا با صدا">
              <strong class="video-info-title">${name}</strong>
              <span class="video-info-meta"><span>${escapeHtml(formatSize(video.size))}</span><span>${escapeHtml(formatDate(video.createdAt))}</span></span>
            </button>
            <div class="video-card-menu-wrap">
              <button class="video-card-menu-btn" data-video-menu-trigger="${id}" data-video-scope="${safeScope}" type="button" aria-label="گزینه‌های ${name}" aria-haspopup="true" aria-expanded="false">
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
              </button>
              <div class="video-card-action-menu" data-video-action-menu="${id}" role="menu" hidden>
                ${isLocalCopy
                  ? `<button type="button" disabled aria-disabled="true" role="menuitem"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/><rect x="3" y="3" width="18" height="18" rx="4"/></svg> ذخیره‌شده روی گوشی</button>`
                  : `<button type="button" data-save-video="${id}" data-video-scope="${safeScope}" role="menuitem"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v11m-5-5 5 5 5-5"/><path d="M4 16v4h16v-4"/></svg> ذخیره در گوشی</button>`}
                <button type="button" data-rename-video="${id}" data-video-scope="${safeScope}" role="menuitem"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m14 5 5 5M4 20l4.3-.9L19 8.4a2.1 2.1 0 0 0-3-3L5.3 16.1 4 20Z"/></svg> تغییر نام ویدئو</button>
                <button type="button" class="danger" data-delete-video="${id}" data-video-scope="${safeScope}" role="menuitem"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6m4 4v6m6-6v6"/></svg> حذف ویدئو</button>
              </div>
            </div>
          </div>
        </article>`;
      }

      let previewEngine = null;
      let activeVideoPreview = null;
      let pendingPreviewCard = null;
      let previewGeneration = 0;
      let desktopPreviewTimer = null;
      let desktopPreviewCard = null;
      let touchPreviewTimer = null;
      let previewScrollTimer = null;
      let previewIsScrolling = false;
      let lastPaneScrollX = 0;
      let lastPaneScrollY = 0;
      let videoPreviewObserver = null;
      let videoCardListRenderSequence = 0;
      let lastPreviewPointerType = '';
      const previewVisibility = new Map();
      const videoPreviewDelegatedLists = new WeakSet();
      const previewHoverMedia = window.matchMedia ? window.matchMedia('(hover: hover) and (pointer: fine)') : null;
      const coarsePointerMedia = window.matchMedia ? window.matchMedia('(pointer: coarse)') : null;
      const anyCoarsePointerMedia = window.matchMedia ? window.matchMedia('(any-pointer: coarse)') : null;

      function getVisibleVideoList() {
        if (!$('detailView').classList.contains('hidden-view')) return $('videoList');
        if (!$('homeView').classList.contains('hidden-view') && activeHomeTab === 'random' && !$('randomVideosPane').hidden) return $('randomVideoGrid');
        return null;
      }
      function isPreviewBlockedByModal() {
        return ['characterModal','videoModal','videoRenameModal','videoDeleteConfirmModal','characterExportModal','videoSaveModal','playerModal'].some(id => !$(id).hidden);
      }
      function canHoverVideoPreviews() { return Boolean(previewHoverMedia && previewHoverMedia.matches); }
      function isDeviceLowMemory() {
        const memory = Number(navigator.deviceMemory || 0);
        const cores = Number(navigator.hardwareConcurrency || 0);
        const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        const dataSaving = Boolean(connection?.saveData) || ['slow-2g','2g'].includes(connection?.effectiveType);
        return dataSaving || (memory > 0 && memory <= 4) || (cores > 0 && cores <= 4);
      }
      // Native HDD mode keeps previews and batch work conservative while retaining a lighter glass look.
      function isLowMemoryDevice() { return nativeAndroidArchive || isDeviceLowMemory(); }
      if (nativeAndroidArchive) document.documentElement.classList.add('native-hdd-mode');
      if (isDeviceLowMemory()) document.documentElement.classList.add('performance-mode');
      function isTouchVideoPreviewMode() { return !canHoverVideoPreviews() || lastPreviewPointerType === 'touch' || lastPreviewPointerType === 'pen'; }
      [previewHoverMedia, coarsePointerMedia, anyCoarsePointerMedia].filter(Boolean).forEach(media => {
        const refreshToggleVisibility = () => updateMobilePreviewToggleUI();
        if (typeof media.addEventListener === 'function') media.addEventListener('change', refreshToggleVisibility);
        else if (typeof media.addListener === 'function') media.addListener(refreshToggleVisibility);
      });
      function ensurePreviewEngine() {
        if (previewEngine) return previewEngine;
        previewEngine = document.createElement('video');
        previewEngine.className = 'video-preview-engine';
        previewEngine.muted = true; previewEngine.defaultMuted = true; previewEngine.volume = 0;
        previewEngine.playsInline = true; previewEngine.controls = false; previewEngine.preload = 'metadata';
        return previewEngine;
      }
      function isCurrentVideoPreview(state) {
        const visibleList = getVisibleVideoList();
        return Boolean(state && activeVideoPreview === state && state.token === previewGeneration && state.card?.isConnected && visibleList?.contains(state.card) && !isPreviewBlockedByModal() && !document.hidden);
      }
      function stopVideoPreview(expectedToken = null) {
        if (expectedToken !== null && expectedToken !== previewGeneration) return;
        previewGeneration++;
        clearTimeout(desktopPreviewTimer); desktopPreviewTimer = null; desktopPreviewCard = null;
        clearTimeout(touchPreviewTimer); touchPreviewTimer = null;
        const state = activeVideoPreview;
        activeVideoPreview = null;
        pendingPreviewCard = null;
        if (state) {
          clearTimeout(state.seekTimer);
          state.card?.classList.remove('is-previewing');
          if (state.url) URL.revokeObjectURL(state.url);
        }
        if (previewEngine) {
          previewEngine.onloadedmetadata = null;
          previewEngine.ontimeupdate = null;
          previewEngine.onended = null;
          previewEngine.onerror = null;
          previewEngine.onseeked = null;
          if (previewEngine.parentNode) previewEngine.remove();
          if (state || previewEngine.hasAttribute('src')) {
            previewEngine.pause();
            previewEngine.removeAttribute('src');
            try { previewEngine.load(); } catch (_) {}
          }
        }
      }
      function playPreviewSegment(state) {
        if (!isCurrentVideoPreview(state)) return;
        clearTimeout(state.seekTimer); state.waitingForSeek = false; state.advancing = false;
        previewEngine.muted = true; previewEngine.volume = 0;
        const playResult = previewEngine.play();
        if (playResult && typeof playResult.catch === 'function') playResult.catch(() => stopVideoPreview(state.token));
      }
      function seekToPreviewSegment(state) {
        if (!isCurrentVideoPreview(state) || !state.duration) return;
        const isSegmented = state.duration > 12;
        const sample = isSegmented ? [0.15, 0.45, 0.75][state.sampleIndex] : 0;
        const maxStart = Math.max(0, state.duration - state.snippetLength - 0.08);
        const target = isSegmented ? Math.min(maxStart, Math.max(0, state.duration * sample)) : 0;
        state.segmentEnd = Math.min(state.duration, target + state.snippetLength);
        state.waitingForSeek = true; state.advancing = false;
        const completeSeek = () => { if (isCurrentVideoPreview(state) && state.waitingForSeek) playPreviewSegment(state); };
        previewEngine.onseeked = completeSeek;
        try {
          if (Math.abs((previewEngine.currentTime || 0) - target) < 0.06) completeSeek();
          else {
            previewEngine.currentTime = target;
            state.seekTimer = setTimeout(() => {
              if (isCurrentVideoPreview(state) && state.waitingForSeek) {
                if (Math.abs((previewEngine.currentTime || 0) - target) < 0.85) completeSeek();
                else stopVideoPreview(state.token);
              }
            }, 1300);
          }
        } catch (_) { stopVideoPreview(state.token); }
      }
      async function startVideoPreview(card) {
        const visibleList = getVisibleVideoList();
        if (isLowMemoryDevice() || !card || !card.isConnected || !visibleList?.contains(card) || document.hidden || previewIsScrolling || isPreviewBlockedByModal()) return;
        if (isTouchVideoPreviewMode() && !mobileAutoVideoPreviewEnabled) return;
        const id = card.dataset.videoCard;
        const scope = card.dataset.videoScope === 'random' ? 'random' : 'character';
        if (!id || (activeVideoPreview && activeVideoPreview.id === id && activeVideoPreview.scope === scope)) return;
        stopVideoPreview();
        const token = previewGeneration;
        pendingPreviewCard = card;
        try {
          const record = await getVideo(id, scope);
          if (token !== previewGeneration || !card.isConnected || !getVisibleVideoList()?.contains(card) || previewIsScrolling || isPreviewBlockedByModal() || !record?.blob || record.storageLocation === 'external') return;
          pendingPreviewCard = null;
          const mount = card.querySelector('.video-preview-media');
          if (!mount) return;
          const url = URL.createObjectURL(record.blob);
          const engine = ensurePreviewEngine();
          const state = {token,id,scope,card,mount,url,duration:0,snippetLength:3.6,segmentEnd:0,sampleIndex:0,waitingForSeek:false,advancing:false,seekTimer:null};
          activeVideoPreview = state;
          mount.appendChild(engine);
          card.classList.add('is-previewing');
          engine.onloadedmetadata = () => {
            if (!isCurrentVideoPreview(state)) return;
            const mediaDuration = Number.isFinite(engine.duration) && engine.duration > 0 ? engine.duration : Number(record.duration || 0);
            if (!Number.isFinite(mediaDuration) || mediaDuration < 0.7) { stopVideoPreview(token); return; }
            state.duration = mediaDuration;
            state.snippetLength = mediaDuration < 8 ? mediaDuration : Math.min(3.6, mediaDuration);
            state.sampleIndex = 0;
            seekToPreviewSegment(state);
          };
          engine.ontimeupdate = () => {
            if (!isCurrentVideoPreview(state) || state.waitingForSeek || state.advancing || engine.paused) return;
            if (engine.currentTime >= state.segmentEnd - 0.12) {
              state.advancing = true;
              state.sampleIndex = state.duration > 12 ? (state.sampleIndex + 1) % 3 : 0;
              seekToPreviewSegment(state);
            }
          };
          engine.onended = () => {
            if (!isCurrentVideoPreview(state) || state.advancing) return;
            state.advancing = true;
            state.sampleIndex = state.duration > 12 ? (state.sampleIndex + 1) % 3 : 0;
            seekToPreviewSegment(state);
          };
          engine.onerror = () => stopVideoPreview(token);
          engine.src = url;
          engine.load();
        } catch (_) { if (token === previewGeneration) stopVideoPreview(token); }
      }
      function mostVisibleVideoCard() {
        const list = getVisibleVideoList();
        if (!list) return null;
        let observedCard = null, observedRatio = 0;
        for (const [card, ratio] of previewVisibility.entries()) {
          if (card.isConnected && list.contains(card) && ratio > observedRatio) { observedCard = card; observedRatio = ratio; }
        }
        return observedCard && observedRatio >= 0.48 ? observedCard : null;
      }
      function scheduleTouchVideoPreview() {
        if (isLowMemoryDevice() || !isTouchVideoPreviewMode() || !mobileAutoVideoPreviewEnabled || document.hidden || previewIsScrolling || !getVisibleVideoList() || isPreviewBlockedByModal()) return;
        clearTimeout(touchPreviewTimer);
        touchPreviewTimer = setTimeout(() => {
          const card = mostVisibleVideoCard();
          if (card) startVideoPreview(card);
        }, 260);
      }
      function resumeVisibleVideoPreview() {
        if (!getVisibleVideoList() || document.hidden || isPreviewBlockedByModal() || previewIsScrolling) return;
        if (isTouchVideoPreviewMode()) scheduleTouchVideoPreview();
      }
      function disconnectVideoPreviewObserver() {
        if (videoPreviewObserver) { videoPreviewObserver.disconnect(); videoPreviewObserver = null; }
        previewVisibility.clear();
      }
      function scheduleDesktopVideoPreview(card) {
        clearTimeout(desktopPreviewTimer); desktopPreviewCard = card;
        desktopPreviewTimer = setTimeout(() => {
          if (card?.isConnected && card.matches(':hover') && !previewIsScrolling) startVideoPreview(card);
        }, 200);
      }
      function bindVideoPreviewCards(list = getVisibleVideoList()) {
        disconnectVideoPreviewObserver();
        if (!list) return;
        const cards = Array.from(list.querySelectorAll('.video-card'));
        if (!cards.length) return;
        if ('IntersectionObserver' in window) {
          videoPreviewObserver = new IntersectionObserver(entries => {
            for (const entry of entries) {
              previewVisibility.set(entry.target, entry.intersectionRatio);
              if (activeVideoPreview?.card === entry.target && (!entry.isIntersecting || entry.intersectionRatio < 0.18)) stopVideoPreview(activeVideoPreview.token);
            }
            if (isTouchVideoPreviewMode() && !previewIsScrolling) scheduleTouchVideoPreview();
          }, {threshold:[0,0.2,0.5,0.8]});
          cards.forEach(card => videoPreviewObserver.observe(card));
        }
        if (isTouchVideoPreviewMode()) scheduleTouchVideoPreview();
        if (canHoverVideoPreviews() && !videoPreviewDelegatedLists.has(list)) {
          videoPreviewDelegatedLists.add(list);
          list.addEventListener('pointerover', event => {
            if (event.pointerType !== 'mouse') return;
            const card = event.target?.closest?.('.video-card');
            if (!card || !list.contains(card) || (event.relatedTarget && card.contains(event.relatedTarget))) return;
            lastPreviewPointerType = 'mouse';
            scheduleDesktopVideoPreview(card);
          }, {passive:true});
          list.addEventListener('pointerout', event => {
            if (event.pointerType && event.pointerType !== 'mouse') return;
            const card = event.target?.closest?.('.video-card');
            if (!card || !list.contains(card) || (event.relatedTarget && card.contains(event.relatedTarget))) return;
            if (desktopPreviewCard === card) clearTimeout(desktopPreviewTimer);
            if (pendingPreviewCard === card || activeVideoPreview?.card === card) stopVideoPreview();
          }, {passive:true});
        }
      }
      let previewScrollThrottle = 0;
      function handleVideoPreviewScroll(event) {
        const host = event?.currentTarget || getScrollHost();
        // content-visibility:hidden can clamp a parked pane's scrollTop to zero;
        // that is a lifecycle change, not user scrolling, so ignore it.
        if (!host || host.hidden || host.inert || previewScrollThrottle) return;
        previewScrollThrottle = window.setTimeout(() => {
          previewScrollThrottle = 0;
          const currentScrollX = host.scrollLeft || 0;
          const currentScrollY = host.scrollTop || 0;
          if (Math.abs(currentScrollX - lastPaneScrollX) <= 1 && Math.abs(currentScrollY - lastPaneScrollY) <= 1) return;
          lastPaneScrollX = currentScrollX; lastPaneScrollY = currentScrollY;
          previewIsScrolling = true;
          clearTimeout(desktopPreviewTimer); clearTimeout(touchPreviewTimer);
          if (activeVideoPreview || pendingPreviewCard || (previewEngine && previewEngine.hasAttribute('src'))) stopVideoPreview();
          clearTimeout(previewScrollTimer);
          previewScrollTimer = setTimeout(() => {
            previewIsScrolling = false;
            scheduleLegacyVideoMetadataQueue();
            if (isTouchVideoPreviewMode()) scheduleTouchVideoPreview();
          }, 220);
        }, 24);
      }
      document.addEventListener('pointerdown', event => {
        if (event.pointerType === 'touch' || event.pointerType === 'pen') {
          lastPreviewPointerType = event.pointerType; updateMobilePreviewToggleUI(); scheduleTouchVideoPreview();
        }
      }, {passive:true});
      document.addEventListener('pointermove', event => {
        if (event.pointerType === 'mouse' && lastPreviewPointerType !== 'mouse') {
          lastPreviewPointerType = 'mouse';
          updateMobilePreviewToggleUI();
        }
      }, {passive:true});
      ['charactersPane','randomVideosPane','studioPane','detailView'].forEach(id => $(id)?.addEventListener('scroll', handleVideoPreviewScroll, {passive:true}));
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) stopVideoPreview();
        else scheduleLegacyVideoMetadataQueue();
      });

      const legacyVideoMetadataJobs = new Map();
      let legacyVideoMetadataObserver = null;
      let legacyVideoMetadataBusy = false;
      let legacyVideoMetadataIdleHandle = 0;
      const legacyVideoMetadataQueue = [];
      function scheduleLegacyVideoMetadataRecovery(list, videos, scope = 'character', contextId = null) {
        if (!list || typeof IntersectionObserver !== 'function') return;
        if (legacyVideoMetadataObserver) legacyVideoMetadataObserver.disconnect();
        const videosById = new Map(videos.map(item => [String(item.id), item]));
        legacyVideoMetadataObserver = new IntersectionObserver(entries => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            legacyVideoMetadataObserver.unobserve(entry.target);
            const id = String(entry.target.dataset.videoCard || '');
            const record = videosById.get(id);
            if (!record || record.thumbnail || legacyVideoMetadataJobs.has(`${scope}:${id}`)) continue;
            legacyVideoMetadataJobs.set(`${scope}:${id}`, true);
            legacyVideoMetadataQueue.push({record, scope, list, contextId});
          }
          scheduleLegacyVideoMetadataQueue();
        }, {root:null, rootMargin:'180px 0px', threshold:0.01});
        list.querySelectorAll('.video-card').forEach(card => {
          const id = String(card.dataset.videoCard || '');
          const record = videos.find(item => String(item.id) === id);
          if (record?.storageLocation === 'external' && (!record.thumbnail || !record.duration)) legacyVideoMetadataObserver.observe(card);
        });
      }
      function scheduleLegacyVideoMetadataQueue() {
        if (!legacyVideoMetadataQueue.length || legacyVideoMetadataBusy || legacyVideoMetadataIdleHandle ||
            document.hidden || previewIsScrolling || addingVideos || archiveExportRunning) return;
        const run = () => {
          legacyVideoMetadataIdleHandle = 0;
          void runLegacyVideoMetadataQueue();
        };
        if (typeof window.requestIdleCallback === 'function') {
          legacyVideoMetadataIdleHandle = window.requestIdleCallback(run, {timeout:2200});
        } else {
          legacyVideoMetadataIdleHandle = window.setTimeout(run, 360);
        }
      }
      async function runLegacyVideoMetadataQueue() {
        if (legacyVideoMetadataBusy || !legacyVideoMetadataQueue.length || document.hidden || previewIsScrolling || addingVideos || archiveExportRunning) return;
        legacyVideoMetadataBusy = true;
        const job = legacyVideoMetadataQueue.shift();
        if (!job) { legacyVideoMetadataBusy = false; return; }
        const {record,scope,list,contextId} = job;
        const isRelevant = () => list.isConnected && (scope === 'random'
          ? activeHomeTab === 'random' && !$('homeView').classList.contains('hidden-view')
          : String(activeCharacterId) === String(contextId) && !$('detailView').classList.contains('hidden-view'));
        let retryAfterInteraction = false;
        try {
          if (isRelevant() && !document.hidden && !previewIsScrolling) {
            let updated = job.preparedRecord || null;
            if (!updated) {
              let metadata;
              if (window.__nativeArchiveDrive?.available) {
                const {fileHandle} = await getExternalVideoFileHandle(record);
                metadata = await window.__nativeArchiveDrive.getVideoMetadata(fileHandle.uri);
              } else {
                const file = await readExternalVideoBlob(record, true);
                metadata = await getVideoMetadata(file);
              }
              if (isRelevant() && (metadata.thumbnail || metadata.duration)) {
                updated = {...record, thumbnail:metadata.thumbnail || record.thumbnail || '', duration:record.duration || metadata.duration || 0};
              }
            }
            if (updated && isRelevant()) {
              if (previewIsScrolling || document.hidden) {
                job.preparedRecord = updated;
                legacyVideoMetadataQueue.unshift(job);
                retryAfterInteraction = true;
              } else {
                await saveVideo(updated, scope);
                patchVideoThumbnailCard(list, updated);
              }
            }
          }
        } catch (error) {
          console.info('Legacy HDD video metadata hydration skipped:', error);
        } finally {
          if (!retryAfterInteraction) legacyVideoMetadataJobs.delete(`${scope}:${record.id}`);
          legacyVideoMetadataBusy = false;
          // Decode only one legacy file per idle turn. This prevents HDD reads,
          // video metadata decoding and manifest writes from competing with scroll.
          if (!retryAfterInteraction) scheduleLegacyVideoMetadataQueue();
        }
      }
      function cancelVideoCardListRender() {
        videoCardListRenderSequence++;
      }
      function yieldVideoRenderTask() {
        if (typeof window.scheduler?.yield === 'function') return window.scheduler.yield();
        return new Promise(resolve => setTimeout(resolve, 0));
      }
      function renderVideoCardList(list, videos, scope = 'character', contextId = null, onComplete = null) {
        const renderId = ++videoCardListRenderSequence;
        stopVideoPreview();
        disconnectVideoPreviewObserver();
        const items = Array.isArray(videos) ? videos : [];
        const batchSize = items.length > 40 ? (isLowMemoryDevice() ? 8 : 18) : Math.max(1, items.length);
        let index = 0;
        // Return a promise so callers that restore scroll can wait for the final
        // list height, while the visible destination and each batch appear early.
        return (async () => {
          while (index < items.length) {
            if (renderId !== videoCardListRenderSequence || !list?.isConnected) return false;
            const end = Math.min(items.length, index + batchSize);
            const html = items.slice(index, end).map(video => videoCardMarkup(video, scope)).join('');
            const template = document.createElement('template');
            template.innerHTML = html;
            if (index === 0) list.replaceChildren(template.content);
            else list.append(template.content);
            index = end;
            if (index < items.length) await yieldVideoRenderTask();
          }
          if (renderId !== videoCardListRenderSequence || !list?.isConnected) return false;
          bindVideoPreviewCards(list);
          scheduleLegacyVideoMetadataRecovery(list, items, scope, contextId);
          observeGlassCards(list);
          if (typeof onComplete === 'function') onComplete();
          return true;
        })();
      }
      function patchVideoThumbnailCard(list, video) {
        const card = Array.from(list.querySelectorAll('.video-card')).find(node => node.dataset.videoCard === String(video.id));
        if (!card) return;
        const media = card.querySelector('.video-preview-media');
        if (media && video.thumbnail && !media.querySelector('.video-preview-image')) {
          const image = document.createElement('img');
          image.className = 'video-preview-image'; image.alt = ''; image.loading = 'lazy'; image.decoding = 'async'; image.src = video.thumbnail;
          media.querySelector('.video-preview-empty')?.remove();
          media.insertBefore(image, media.firstChild);
        }
        const duration = card.querySelector('.duration');
        if (duration && video.duration) duration.textContent = formatDuration(video.duration);
      }
      function scheduleMissingThumbnailGeneration(videos, scope, list, contextId = null) {
        const lowMemory = isLowMemoryDevice();
        const missing = videos.filter(video => video.blob && (!video.duration || (!lowMemory && !video.thumbnail)));
        if (!missing.length || !list) return;
        const jobs = missing.filter(video => {
          const key = `${scope}:${video.id}`;
          if (thumbnailGenerationInFlight.has(key)) return false;
          thumbnailGenerationInFlight.add(key); return true;
        });
        if (!jobs.length) return;
        const stillRelevant = () => scope === 'random'
          ? activeHomeTab === 'random' && !$('homeView').classList.contains('hidden-view') && list.isConnected
          : activeCharacterId === contextId && !$('detailView').classList.contains('hidden-view') && list.isConnected;
        const run = async () => {
          try {
            for (const video of jobs) {
              if (!stillRelevant()) break;
              try {
                const metadata = await getVideoMetadata(video.blob);
                if (stillRelevant() && (metadata.thumbnail || metadata.duration)) {
                  const updated = {...video, thumbnail:metadata.thumbnail || video.thumbnail, duration:video.duration || metadata.duration || 0};
                  await saveVideo(updated, scope);
                  patchVideoThumbnailCard(list, updated);
                }
              } catch (_) {}
              finally { thumbnailGenerationInFlight.delete(`${scope}:${video.id}`); }
              await new Promise(resolve => setTimeout(resolve, 140));
            }
          } finally { jobs.forEach(video => thumbnailGenerationInFlight.delete(`${scope}:${video.id}`)); }
        };
        if ('requestIdleCallback' in window) window.requestIdleCallback(() => { void run(); }, {timeout:1400});
        else setTimeout(() => { void run(); }, 260);
      }
      function renderVideoLoadingState(list) {
        if (!list) return;
        cancelVideoCardListRender();
        list.innerHTML = `<div class="video-loading-skeleton" aria-label="در حال بارگذاری ویدئوها"><span></span><span></span><span></span></div>`;
      }
      function renderVideoLoadError(list, error) {
        if (!list) return;
        cancelVideoCardListRender();
        list.innerHTML = `<div class="empty-state"><div class="empty-icon">${icons.film}</div><h3>بارگذاری ویدئوها انجام نشد</h3><p>${escapeHtml(explainError(error))}</p><button class="primary-btn" id="retryCharacterVideosBtn" type="button">تلاش دوباره</button></div>`;
        $('retryCharacterVideosBtn')?.addEventListener('click', () => { void renderVideos(true); });
      }
      async function renderVideos(force = false, allowHidden = false) {
        const characterIdForRender = String(activeCharacterId ?? '');
        if (!characterIdForRender) return;
        const renderSequence = ++videoRenderSequence;
        const dataRevision = characterVideosCacheRevision;
        const list = $('videoList');
        const isCurrent = () => renderSequence === videoRenderSequence &&
          String(activeCharacterId ?? '') === characterIdForRender &&
          (allowHidden || !$('detailView').classList.contains('hidden-view'));

        // Never leave the previous character's cards visible while the next
        // character's IndexedDB query is in flight.
        const cachedVideos = characterVideosCache.get(characterIdForRender) || null;
        let cachedRenderPromise = null;
        if (Array.isArray(cachedVideos)) {
          const cachedSorted = cachedVideos.slice().sort((a,b) => (b.createdAt || 0) - (a.createdAt || 0));
          if (cachedSorted.length) cachedRenderPromise = renderVideoCardList(list, cachedSorted, 'character');
          else renderVideoLoadingState(list);
        } else {
          stopVideoPreview(); disconnectVideoPreviewObserver();
          renderVideoLoadingState(list);
        }

        const cachedCharacter = activeCharacterRecord && String(activeCharacterRecord.id) === characterIdForRender
          ? activeCharacterRecord : null;
        if (cachedCharacter) updateCharacterDetailHeader(cachedCharacter, cachedCharacter.videoCount || 0);

        try {
          const [videosResult, character] = await Promise.all([
            getCachedCharacterVideos(characterIdForRender, force),
            getCharacter(characterIdForRender)
          ]);
          if (!isCurrent()) return;
          if (dataRevision !== characterVideosCacheRevision) { void renderVideos(true, allowHidden); return; }

          const videos = videosResult.slice().sort((a,b) => (b.createdAt || 0) - (a.createdAt || 0));
          const currentCharacter = character || cachedCharacter;
          if (!character && !cachedCharacter) {
            cancelVideoCardListRender();
            list.innerHTML = `<div class="empty-state"><h3>این شخصیت پیدا نشد</h3><p>ممکن است از دستگاه یا آرشیو حذف شده باشد.</p></div>`;
            return;
          }
          if (currentCharacter) {
            activeCharacterRecord = currentCharacter;
            updateCharacterDetailHeader(currentCharacter, videos.length);
          }

          if (!videos.length) {
            cancelVideoCardListRender();
            stopVideoPreview(); disconnectVideoPreviewObserver();
            list.innerHTML = `<div class="empty-state"><div class="empty-icon">${icons.film}</div><h3>هنوز ویدئویی اضافه نشده</h3><p>ویدئوهای این مجموعه بعد از افزودن، همین‌جا با تصویر بندانگشتی نمایش داده می‌شوند.</p><button class="primary-btn" id="emptyAddVideo" type="button"><span>افزودن اولین ویدئو</span></button></div>`;
            $('emptyAddVideo')?.addEventListener('click', () => openVideoModal('character'));
          } else if (cachedRenderPromise && cachedVideos === videosResult) {
            const rendered = await cachedRenderPromise;
            if (!rendered || !isCurrent()) return;
            scheduleMissingThumbnailGeneration(videos, 'character', list, characterIdForRender);
          } else {
            const rendered = await renderVideoCardList(list, videos, 'character', characterIdForRender, () => {
              if (isCurrent()) scheduleMissingThumbnailGeneration(videos, 'character', list, characterIdForRender);
            });
            if (!rendered || !isCurrent()) return;
          }

          // Keep the list interactive while the profile image is fetched from
          // the external drive. A slow USB read must not block video rendering.
          if (currentCharacter && (currentCharacter.localProfilePhotoUri || currentCharacter.imageStorageLocation === 'external') && !(currentCharacter.image instanceof Blob) && !currentCharacter.localProfilePhotoUrl) {
            void hydrateCharacterImage(currentCharacter).then(loadedCharacter => {
              if (!isCurrent() || (!(loadedCharacter?.image instanceof Blob) && !loadedCharacter?.localProfilePhotoUrl)) return;
              activeCharacterRecord = loadedCharacter;
              updateCharacterDetailHeader(loadedCharacter, videos.length);
            });
          }

          if (character && character.videoCount !== videos.length) {
            character.videoCount = videos.length;
            character.updatedAt = Date.now();
            const recordToSave = {...character};
            if (recordToSave.imageStorageLocation === 'external') delete recordToSave.image;
            // This bookkeeping write is intentionally non-blocking.
            void saveCharacter(recordToSave).catch(error => console.info('Video count refresh skipped:', error));
          }
        } catch (error) {
          // If the database has a temporary hiccup, keep the already rendered
          // same-character cache instead of replacing it with an error or stale data.
          if (isCurrent() && !Array.isArray(cachedVideos)) renderVideoLoadError(list, error);
          console.warn('Character videos could not be rendered:', error);
        }
      }
      async function renderRandomVideos(force = false) {
        const renderId = ++randomRenderSequence;
        const cacheRevision = randomVideosCacheRevision;
        const list = $('randomVideoGrid');
        cancelVideoCardListRender();
        list.dataset.renderReady = '0';
        try {
          const videos = (await getCachedRandomVideos(force)).slice();
          if (renderId !== randomRenderSequence) return;
          if (cacheRevision !== randomVideosCacheRevision) { void renderRandomVideos(true); return; }
          $('randomVideoTabCount').textContent = faNumber(videos.length);
          syncStudioMetrics();
          $('randomVideoSortLabel').textContent = `مرتب‌سازی: ${randomVideoSort === 'newest' ? 'جدیدترین' : 'قدیمی‌ترین'}`;
          const sorted = videos.sort((a,b) => randomVideoSort === 'newest' ? (b.createdAt || 0) - (a.createdAt || 0) : (a.createdAt || 0) - (b.createdAt || 0));
          const search = normalizeSearchText($('randomVideoSearch').value);
          const filtered = sorted.filter(video => normalizeSearchText(video.name || '').includes(search));
          if (!filtered.length) {
            cancelVideoCardListRender();
            stopVideoPreview(); disconnectVideoPreviewObserver();
            list.innerHTML = `<div class="empty-state"><div class="empty-icon">${icons.film}</div><h3>${search ? 'ویدئویی پیدا نشد' : 'هنوز ویدئوی رندومی اضافه نکردی'}</h3><p>${search ? 'نام دیگری را جست‌وجو کن.' : 'ویدئوهایی که به شخصیت خاصی تعلق ندارند، اینجا نگهداری می‌شوند.'}</p>${search ? '' : '<button class="primary-btn" id="emptyAddRandomVideo" type="button"><span>افزودن اولین ویدئو</span></button>'}</div>`;
            $('emptyAddRandomVideo')?.addEventListener('click', () => openVideoModal('random'));
            list.dataset.renderReady = '1';
            return;
          }
          const rendered = await renderVideoCardList(list, filtered, 'random', null, () => {
            if (renderId !== randomRenderSequence) return;
            scheduleMissingThumbnailGeneration(filtered, 'random', list);
            list.dataset.renderReady = '1';
          });
          if (!rendered || renderId !== randomRenderSequence) return;
        } catch (error) {
          if (renderId !== randomRenderSequence) return;
          cancelVideoCardListRender();
          $('randomVideoTabCount').textContent = '—';
          list.innerHTML = `<div class="empty-state"><h3>آرشیو ویدئوهای رندوم در دسترس نیست</h3><p>${escapeHtml(explainError(error))}</p></div>`;
          list.dataset.renderReady = '0';
        }
      }

      async function openCharacterModal(character = null) {
        try {
          await ensureStorage();
          if (!(await verifyExternalDrive())) { showToast('برای ساخت یا ویرایش شخصیت، ابتدا هارد را از تب هارد وصل کن. اطلاعات روی گوشی ذخیره نمی‌شود.', 5000); return; }
        } catch (error) { showToast(explainError(error), 4500); return; }
        if (character) await hydrateCharacterImage(character);
        imageSelectionRevision++;
        selectedImageSnapshotPromise = null;
        selectedImageSnapshotError = null;
        clearPreviewUrl(); $('characterForm').reset(); selectedImage = null;
        editingCharacterId = character?.id || null; existingCharacterImage = character?.image || null;
        $('characterModalTitle').textContent = character ? 'ویرایش شخصیت' : 'یک شخصیت تازه بساز';
        $('characterModalHint').textContent = character ? 'نام یا عکس شخصیت را تغییر بده.' : 'عکس و اسمش رو وارد کن تا به مجموعه‌ات اضافه بشه.';
        $('saveCharacterBtnLabel').textContent = character ? 'ذخیره تغییرات' : 'اضافه کردن شخصیت';
        $('characterNameInput').value = character?.name || '';
        $('imageDropZone').classList.toggle('has-image', Boolean(character?.image));
        $('characterImagePreview').src = character?.image ? imageUrl(character) : '';
        showModal('characterModal');
        setTimeout(() => $('characterNameInput').focus(), 120);
      }
      async function openEditCharacter() {
        if (!activeCharacterId) return;
        const character = await getCharacter(activeCharacterId);
        if (character) { await hydrateCharacterImage(character); await openCharacterModal(character); }
      }
      async function openVideoModal(target = 'character') {
        videoAddTarget = target === 'random' ? 'random' : 'character';
        await ensureStorage();
        if (videoAddTarget === 'character' && !activeCharacterId) { showToast('اول یک شخصیت را باز کن.'); return; }
        if (!(await verifyExternalDrive())) { showToast('برای افزودن ویدئو، ابتدا به تب هارد برو و هارد را وصل کن. ویدئوی جدید در حافظهٔ گوشی ذخیره نمی‌شود.', 5500); return; }
        $('videoModalTitle').textContent = videoAddTarget === 'random' ? 'افزودن ویدئوی رندوم' : 'ویدئو اضافه کن';
        $('videoFilesInput').value = '';
        $('videoProgress').classList.remove('show');
        resetTransferProgress('videoProgress');
        showModal('videoModal');
      }
      async function getVideoMetadata(blob) {
        return new Promise(resolve => {
          const url = URL.createObjectURL(blob);
          const video = document.createElement('video');
          let finished = false, duration = 0;
          const skipThumbnail = isLowMemoryDevice() || Number(blob?.size || 0) > 180 * 1024 * 1024;
          const cleanup = () => {
            try { video.pause(); video.removeAttribute('src'); video.load(); } catch (_) {}
            URL.revokeObjectURL(url);
          };
          const finish = thumbnail => {
            if (finished) return;
            finished = true; clearTimeout(timer); cleanup();
            resolve({duration:Number.isFinite(duration) ? duration : 0,thumbnail:thumbnail || ''});
          };
          const capture = () => {
            let thumbnail = '';
            if (!skipThumbnail) {
              try {
                if (video.videoWidth && video.videoHeight) {
                  const canvas = document.createElement('canvas');
                  const scale = Math.min(1, 320 / video.videoWidth, 180 / video.videoHeight);
                  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
                  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
                  const context = canvas.getContext('2d', {alpha:false});
                  if (context) {
                    context.drawImage(video, 0, 0, canvas.width, canvas.height);
                    thumbnail = canvas.toDataURL('image/jpeg', 0.62);
                  }
                  canvas.width = 1; canvas.height = 1;
                }
              } catch (_) {}
            }
            finish(thumbnail);
          };
          const timer = setTimeout(() => finish(''), 18000);
          video.preload = 'metadata'; video.muted = true; video.playsInline = true;
          video.onloadedmetadata = () => {
            duration = Number.isFinite(video.duration) ? video.duration : 0;
            if (skipThumbnail) finish('');
          };
          video.onloadeddata = () => { if (!skipThumbnail) capture(); };
          video.onerror = () => finish('');
          video.src = url;
        });
      }
      const VIDEO_MIME_BY_EXTENSION = Object.freeze({
        'mp4': 'video/mp4', 'm4v': 'video/mp4', 'mov': 'video/quicktime', 'qt': 'video/quicktime', 'webm': 'video/webm', 'mkv': 'video/x-matroska', 'avi': 'video/x-msvideo', '3gp': 'video/3gpp', '3g2': 'video/3gpp2', 'mpg': 'video/mpeg', 'mpeg': 'video/mpeg', 'mpe': 'video/mpeg', 'mpv': 'video/mpeg', 'm2v': 'video/mpeg', 'ts': 'video/mp2t', 'mts': 'video/mp2t', 'm2ts': 'video/mp2t', 'wmv': 'video/x-ms-wmv', 'flv': 'video/x-flv', 'f4v': 'video/x-flv', 'ogv': 'video/ogg', 'ogg': 'video/ogg', 'vob': 'video/mpeg', 'asf': 'video/x-ms-asf', 'divx': 'video/x-msvideo', 'rm': 'application/vnd.rn-realmedia', 'rmvb': 'application/vnd.rn-realmedia-vbr', 'mxf': 'application/mxf', 'h265': 'video/hevc', 'hevc': 'video/hevc', '265': 'video/hevc'
      });
      function getVideoMimeType(file) {
        const declared = String(file?.type || '').trim().toLowerCase();
        if (declared.startsWith('video/')) return declared;
        const name = String(file?.name || '');
        const dot = name.lastIndexOf('.');
        const extension = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
        return VIDEO_MIME_BY_EXTENSION[extension] || 'application/octet-stream';
      }
      function isVideoFileCandidate(file) {
        const mime = String(file?.type || '').trim().toLowerCase();
        if (mime.startsWith('video/')) return true;
        const name = String(file?.name || '');
        const dot = name.lastIndexOf('.');
        const extension = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
        return Object.prototype.hasOwnProperty.call(VIDEO_MIME_BY_EXTENSION, extension);
      }
      async function addNativeVideoFiles(fileList, target = videoAddTarget) {
        const nativeDrive = window.__nativeArchiveDrive;
        if (!nativeDrive?.available) return addVideos(fileList, target);
        if (addingVideos) return;

        const scope = target === 'random' ? 'random' : 'character';
        const files = Array.from(fileList || []);
        if (scope === 'character' && !activeCharacterId) return showToast('اول یک شخصیت را باز کن.');
        if (!files.length) return;
        if (files.length > MAX_VIDEO_COUNT_PER_ADD) {
          $('videoFilesInput').value = '';
          return showToast(`در هر نوبت حداکثر ${faNumber(MAX_VIDEO_COUNT_PER_ADD)} ویدئو انتخاب کن.`);
        }

        const candidates = files.filter(isVideoFileCandidate);
        const valid = candidates.filter(file => file && typeof file.uri === 'string' && file.uri.trim());
        const rejectedCount = files.length - valid.length;
        if (!valid.length) {
          $('videoFilesInput').value = '';
          return showToast('فایل ویدئویی معتبر انتخاب نشده است.');
        }
        if (!(await verifyExternalDrive())) {
          $('videoFilesInput').value = '';
          showToast('اتصال هارد قطع شده است. هیچ ویدئویی در حافظهٔ گوشی ذخیره نشد؛ هارد را وصل کن و دوباره تلاش کن.', 6000);
          return;
        }

        const character = scope === 'character' ? await getCharacter(activeCharacterId) : null;
        if (scope === 'character' && !character) {
          $('videoFilesInput').value = '';
          return showToast('اطلاعات شخصیت پیدا نشد.');
        }

        const totalBytes = valid.reduce((sum, file) => sum + Math.max(0, Number(file.size) || 0), 0);
        const report = createTransferReporter('videoProgress', totalBytes, 'انتقال بومی مستقیم به هارد');
        const transferBatchId = makeId();
        let activeTransferId = '';
        let progressHandle = null;
        let activeImportIndex = 0;
        let added = 0;
        let failed = 0;
        let completedBytes = 0;
        const failureNames = [];
        let driveLost = false;

        addingVideos = true;
        $('videoProgress').classList.add('show');
        resetTransferProgress('videoProgress');
        report(0, `${faNumber(valid.length)} فایل · ${formatTransferBytes(totalBytes)}`, 'کپی بومی مستقیم روی هارد');

        try {
          try {
            progressHandle = await nativeDrive.addImportProgressListener(info => {
              if (String(info?.transferId || '') !== activeTransferId) return;
              const localDone = Math.max(0, Number(info.bytesCopied) || 0);
              const index = Math.max(0, Math.min(valid.length - 1, activeImportIndex));
              const current = valid[index];
              const result = report(completedBytes + localDone,
                `${faNumber(index + 1)} از ${faNumber(valid.length)} · ${info.name || current?.name || ''}`,
                'در حال انتقال مستقیم از فایل‌خوان اندروید به هارد');
              if (result?.speed > 0) $('videoProgressSpeed').textContent = formatTransferSpeed(result.speed);
              $('videoProgressLabel').textContent = `${formatTransferBytes(localDone)} از ${formatTransferBytes(Number(info.totalBytes) || Number(current?.size) || 0)} برای این فایل`;
            });
          } catch (listenerError) {
            console.info('Native import progress listener is unavailable; transfer will continue:', listenerError);
          }

          const workspace = await getExternalDriveWorkspace(false);
          for (let index = 0; index < valid.length; index++) {
            activeImportIndex = index;
            activeTransferId = `${transferBatchId}-${index}`;
            const file = valid[index];
            const fileName = String(file.name || `video-${index + 1}.mp4`);
            let relativePath = '';
            let pendingRecord = null;
            try {
              if (!(await verifyExternalDrive())) {
                driveLost = true;
                throw new Error('اتصال هارد هنگام انتقال قطع شد. فایل‌های باقی‌مانده منتقل نشدند.');
              }

              $('videoProgressLabel').textContent = `در حال آماده‌سازی فایل ${faNumber(index + 1)} از ${faNumber(valid.length)}…`;
              $('videoProgressFile').textContent = `${faNumber(index + 1)} از ${faNumber(valid.length)} · ${fileName}`;

              const fileMimeType = getVideoMimeType(file);
              const id = makeId();
              const idPart = safeArchiveSegment(id, 'video');
              const archiveName = `${idPart}_${safeVideoFileName(fileName)}`;
              const segments = scope === 'random'
                ? ['Random']
                : ['Characters', `${safeArchiveSegment(character?.name, 'Character')}_${safeArchiveSegment(character?.id, 'id')}`, 'Videos'];

              let directory = workspace;
              for (const segment of segments) directory = await directory.getDirectoryHandle(segment, {create:true});

              $('videoProgressLabel').textContent = 'انتقال بومی آغاز شد؛ داده از پل JavaScript عبور نمی‌کند.';
              const result = await nativeDrive.copyContentUriToDrive({
                sourceUri: file.uri,
                parentUri: directory.uri,
                name: archiveName,
                mimeType: fileMimeType,
                transferId:activeTransferId,
                expectedSize: Math.max(0, Number(file.size) || 0)
              });
              const bytesCopied = Math.max(0, Number(result?.bytesCopied) || Number(result?.size) || 0);
              if (!bytesCopied) throw new Error('هیچ داده‌ای از فایل انتخاب‌شده روی هارد نوشته نشد.');
              relativePath = [...segments, archiveName].join('/');

              if (Number(file.size) > 0 && bytesCopied !== Number(file.size)) {
                console.warn('[VYRA] Picker metadata size differs from copied stream size:', {
                  name:fileName, reported:Number(file.size), copied:bytesCopied
                });
              }

              // Native MediaMetadataRetriever can read containers that the WebView
              // cannot decode; metadata failure never blocks the original-byte copy.
              let metadata = {duration:0, thumbnail:''};
              try { metadata = await nativeDrive.getVideoMetadata(file.uri); }
              catch (metadataError) { console.info('Native video metadata extraction skipped:', fileName, metadataError); }

              pendingRecord = {
                id,
                name:fileName,
                size:bytesCopied,
                duration:Number(metadata?.duration) || 0,
                thumbnail:metadata?.thumbnail || '',
                createdAt:Date.now(),
                type:fileMimeType,
                storageLocation:'external',
                relativePath
              };
              if (scope === 'random') pendingRecord.scope = 'random';
              else pendingRecord.characterId = activeCharacterId;
              await saveVideo(pendingRecord, scope);

              completedBytes += bytesCopied;
              added++;
              const snapshot = report(completedBytes, `${faNumber(index + 1)} از ${faNumber(valid.length)} · ${fileName}`, 'انتقال کامل شد');
              if (snapshot?.speed > 0) $('videoProgressSpeed').textContent = formatTransferSpeed(snapshot.speed);
              setExternalDriveUI('connected');
            } catch (fileError) {
              failed++;
              failureNames.push(fileName);
              if (relativePath) {
                const cleanupRecord = pendingRecord || {storageLocation:'external', relativePath};
                try { await removeExternalVideoFile(cleanupRecord); }
                catch (cleanupError) { console.warn('Unindexed native import could not be cleaned up:', relativePath, cleanupError); }
              }
              console.error('Native video import failed:', fileName, fileError);
              let driveAvailable = false;
              try { driveAvailable = await verifyExternalDrive(); }
              catch (verifyError) { console.warn('Drive verification after native import error failed:', verifyError); }
              if (driveLost || !driveAvailable) {
                driveLost = true;
                const remaining = valid.length - index - 1;
                failed += remaining;
                failureNames.push(...valid.slice(index + 1).map(item => item.name || 'ویدئوی بدون نام'));
                break;
              }
              $('videoProgressLabel').textContent = 'این فایل منتقل نشد؛ انتقال فایل بعدی ادامه پیدا می‌کند.';
            }
          }
        } finally {
          if (progressHandle?.remove) {
            try { await progressHandle.remove(); } catch (_) {}
          }
          addingVideos = false;
          $('videoFilesInput').value = '';
          let refreshFailed = false;
          if (added) {
            try {
              if (scope === 'random') await renderRandomVideos(true);
              else { await renderVideos(); await renderHome(true); }
            } catch (renderError) {
              refreshFailed = true;
              console.error('Native video import succeeded but the visible list could not refresh:', renderError);
              invalidateRenderedTab(scope === 'random' ? 'random' : 'characters');
            }
          }
          if (added && failed === 0) {
            report(completedBytes, `${faNumber(added)} فایل با موفقیت ذخیره شد`, 'انتقال کامل شد');
            $('videoProgressLabel').textContent = 'تمام داده‌ها مستقیماً روی هارد نوشته و در فهرست برنامه ثبت شدند.';
            hideModal('videoModal');
            showToast(rejectedCount
              ? `${faNumber(added)} ویدئو ذخیره شد؛ ${faNumber(rejectedCount)} فایل غیر ویدئویی نادیده گرفته شد.${refreshFailed ? ' برای نمایش، فهرست را تازه‌سازی کن.' : ''}`
              : `${faNumber(added)} ویدئو مستقیماً روی هارد ذخیره شد.${refreshFailed ? ' برای نمایش، فهرست را تازه‌سازی کن.' : ''}`);
          } else if (added || failed) {
            const suffix = driveLost ? ' هارد قطع شده است.' : '';
            const rejected = rejectedCount ? ` ${faNumber(rejectedCount)} فایل نامعتبر هم نادیده گرفته شد.` : '';
            showToast(`${faNumber(added)} ویدئو ذخیره شد؛ ${faNumber(failed)} مورد ناموفق بود.${suffix}${rejected}${refreshFailed ? ' فهرست را تازه‌سازی کن.' : ''}`, 6500);
            $('videoProgressLabel').textContent = failureNames.length
              ? `ناموفق: ${failureNames.slice(0, 3).join('، ')}${failureNames.length > 3 ? ' و موارد دیگر' : ''}`
              : 'انتقال کامل شد.';
          }
        }
      }

      async function addVideos(fileList, target = videoAddTarget) {
        if (addingVideos) return;
        const scope = target === 'random' ? 'random' : 'character';
        const files = Array.from(fileList || []);
        if (scope === 'character' && !activeCharacterId) return showToast('اول یک شخصیت را باز کن.');
        if (!files.length) return;
        if (files.length > MAX_VIDEO_COUNT_PER_ADD) {
          $('videoFilesInput').value = '';
          return showToast(`در هر نوبت حداکثر ${faNumber(MAX_VIDEO_COUNT_PER_ADD)} ویدئو انتخاب کن.`);
        }
        const candidates = files.filter(isVideoFileCandidate);
        const valid = candidates.filter(file => file && Number(file.size) > 0);
        const rejectedCount = files.length - valid.length;
        if (!valid.length) {
          $('videoFilesInput').value = '';
          return showToast('فایل ویدئویی معتبر و غیرخالی انتخاب نشده است.');
        }
        if (!(await verifyExternalDrive())) {
          $('videoFilesInput').value = '';
          showToast('اتصال هارد قطع شده است. هیچ ویدئویی در حافظهٔ گوشی ذخیره نشد؛ هارد را وصل کن و دوباره تلاش کن.', 6000);
          return;
        }
        const character = scope === 'character' ? await getCharacter(activeCharacterId) : null;
        if (scope === 'character' && !character) {
          $('videoFilesInput').value = '';
          return showToast('اطلاعات شخصیت پیدا نشد.');
        }

        const totalBytes = valid.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
        const report = createTransferReporter('videoProgress', totalBytes, 'کپی مستقیم روی هارد');
        addingVideos = true;
        $('videoProgress').classList.add('show');
        resetTransferProgress('videoProgress');
        report(0, `${faNumber(valid.length)} فایل · ${formatTransferBytes(totalBytes)}`, 'کپی مستقیم روی هارد');

        let added = 0;
        let failed = 0;
        let completedBytes = 0;
        const failureNames = [];
        let driveLost = false;
        try {
          for (let index = 0; index < valid.length; index++) {
            const file = valid[index];
            const fileName = String(file.name || `video-${index + 1}.mp4`);
            let relativePath = '';
            let pendingRecord = null;
            try {
              // Re-check the persisted SAF grant before each file. A user may unplug
              // the OTG drive while a multi-file batch is running.
              if (!(await verifyExternalDrive())) {
                driveLost = true;
                throw new Error('اتصال هارد هنگام انتقال قطع شد. فایل‌های باقی‌مانده منتقل نشدند.');
              }
              $('videoProgressLabel').textContent = `در حال آماده‌سازی فایل ${faNumber(index + 1)} از ${faNumber(valid.length)}…`;
              $('videoProgressFile').textContent = `${faNumber(index + 1)} از ${faNumber(valid.length)} · ${fileName}`;
              const fileMimeType = getVideoMimeType(file);
              const blob = await normalizeBlobForStorage(file, fileMimeType);
              if (!blob || !blob.size) throw new Error('فایل انتخاب‌شده خالی یا غیرقابل‌خواندن است.');

              // Thumbnail/duration extraction is deliberately non-fatal. Some
              // containers/codecs do not expose browser metadata, but the original
              // video must still be copied byte-for-byte to the external drive.
              const metadataPromise = getVideoMetadata(blob).catch(error => {
                console.info('Video metadata extraction skipped:', fileName, error);
                return {duration:0, thumbnail:''};
              });
              const id = makeId();
              $('videoProgressLabel').textContent = 'انتقال مستقیم آغاز شد؛ مشخصات ویدئو هم‌زمان آماده می‌شود.';
              relativePath = await writeExternalVideoFile(file, id, scope, character, (written, fileTotal, localSpeed) => {
                const overallDone = completedBytes + written;
                report(overallDone, `${faNumber(index + 1)} از ${faNumber(valid.length)} · ${fileName}`, 'در حال کپی روی هارد');
                if (localSpeed > 0) $('videoProgressSpeed').textContent = formatTransferSpeed(localSpeed);
                $('videoProgressLabel').textContent = `${formatTransferBytes(written)} از ${formatTransferBytes(fileTotal)} برای این فایل`;
              });

              const metadata = await metadataPromise;
              pendingRecord = {
                id,
                name:fileName,
                size:Number(blob.size) || Number(file.size),
                duration:Number(metadata.duration) || 0,
                thumbnail:metadata.thumbnail || '',
                createdAt:Date.now(),
                type:fileMimeType,
                storageLocation:'external',
                relativePath
              };
              if (scope === 'random') pendingRecord.scope = 'random';
              else pendingRecord.characterId = activeCharacterId;
              await saveVideo(pendingRecord, scope);
              completedBytes += Number(file.size) || Number(blob.size) || 0;
              added++;
              report(completedBytes, `${faNumber(index + 1)} از ${faNumber(valid.length)} · ${fileName}`, 'انتقال کامل شد');
            } catch (fileError) {
              failed++;
              failureNames.push(fileName);
              // If the physical write succeeded but the manifest commit failed,
              // remove only the newly-created file. Existing archive records stay intact.
              if (relativePath) {
                // Metadata extraction can fail after the file was committed but
                // before the manifest record was assembled. Clean up by path in
                // that case too; never leave a newly-created file unindexed.
                const cleanupRecord = pendingRecord || {storageLocation:'external', relativePath};
                try { await removeExternalVideoFile(cleanupRecord); }
                catch (cleanupError) { console.warn('Unindexed failed-import file could not be cleaned up:', relativePath, cleanupError); }
              }
              console.error('Video import failed:', fileName, fileError);
              let driveAvailable = false;
              try { driveAvailable = await verifyExternalDrive(); }
              catch (verifyError) { console.warn('Drive verification after import error failed:', verifyError); }
              if (driveLost || !driveAvailable) {
                driveLost = true;
                const remaining = valid.length - index - 1;
                failed += remaining;
                failureNames.push(...valid.slice(index + 1).map(item => item.name || 'ویدئوی بدون نام'));
                break;
              }
              $('videoProgressLabel').textContent = `این فایل منتقل نشد؛ انتقال فایل بعدی ادامه پیدا می‌کند.`;
            }
          }
        } finally {
          addingVideos = false;
          $('videoFilesInput').value = '';
          let refreshFailed = false;
          if (added) {
            try {
              if (scope === 'random') await renderRandomVideos(true);
              else { await renderVideos(); await renderHome(true); }
            } catch (renderError) {
              refreshFailed = true;
              console.error('Video import succeeded but the visible list could not refresh:', renderError);
              invalidateRenderedTab(scope === 'random' ? 'random' : 'characters');
            }
          }
          if (added && failed === 0) {
            report(totalBytes, `${faNumber(added)} فایل با موفقیت ذخیره شد`, 'انتقال کامل شد');
            $('videoProgressLabel').textContent = 'تمام داده‌ها روی هارد نوشته و در فهرست برنامه ثبت شدند.';
            hideModal('videoModal');
            showToast(rejectedCount
              ? `${faNumber(added)} ویدئو ذخیره شد؛ ${faNumber(rejectedCount)} فایل غیر ویدئویی نادیده گرفته شد.${refreshFailed ? ' برای نمایش، فهرست را تازه‌سازی کن.' : ''}`
              : `${faNumber(added)} ویدئو مستقیماً روی هارد ذخیره شد.${refreshFailed ? ' برای نمایش، فهرست را تازه‌سازی کن.' : ''}`);
          } else if (added || failed) {
            const suffix = driveLost ? ' هارد قطع شده است.' : '';
            const rejected = rejectedCount ? ` ${faNumber(rejectedCount)} فایل نامعتبر هم نادیده گرفته شد.` : '';
            showToast(`${faNumber(added)} ویدئو ذخیره شد؛ ${faNumber(failed)} مورد ناموفق بود.${suffix}${rejected}${refreshFailed ? ' فهرست را تازه‌سازی کن.' : ''}`, 6500);
            $('videoProgressLabel').textContent = failureNames.length
              ? `ناموفق: ${failureNames.slice(0, 3).join('، ')}${failureNames.length > 3 ? ' و موارد دیگر' : ''}`
              : 'انتقال کامل شد.';
          }
        }
      }
      async function openRenameVideoModal(id, scope = 'character') {
        closeAllMenus();
        const video = await getVideo(id, scope);
        if (!video) return showToast('ویدئو پیدا نشد.');
        editingVideoAction = {id,scope:scope === 'random' ? 'random' : 'character'};
        $('videoRenameInput').value = video.name || '';
        showModal('videoRenameModal');
        setTimeout(() => { $('videoRenameInput').focus(); $('videoRenameInput').select(); }, 120);
      }
      async function handleVideoRename(event) {
        event.preventDefault();
        if (!editingVideoAction) return;
        const name = $('videoRenameInput').value.trim();
        if (!name) return showToast('نام ویدئو را وارد کن.');
        const {id,scope} = editingVideoAction;
        const video = await getVideo(id, scope);
        if (!video) return;
        video.name = name; video.updatedAt = Date.now();
        await saveVideo(video, scope);
        hideModal('videoRenameModal'); editingVideoAction = null;
        if (scope === 'random') await renderRandomVideos();
        else if (activeCharacterId === video.characterId) await renderVideos();
        showToast('نام ویدئو تغییر کرد.');
      }
      async function askDeleteVideo(id, scope = 'character') {
        closeAllMenus();
        const video = await getVideo(id, scope);
        if (!video) return showToast('ویدئو پیدا نشد.');
        pendingVideoDelete = {id,scope:scope === 'random' ? 'random' : 'character'};
        $('videoDeleteConfirmText').textContent = `«${video.name || 'ویدئوی بدون نام'}» برای همیشه از آرشیو حذف می‌شود. این کار قابل بازگشت نیست.`;
        showModal('videoDeleteConfirmModal');
      }
      async function confirmVideoDelete() {
        if (!pendingVideoDelete) return;
        const {id,scope} = pendingVideoDelete;
        if (activeVideoPreview?.id === id && activeVideoPreview?.scope === scope) stopVideoPreview(activeVideoPreview.token);
        try {
          const deletion = await deleteVideo(id, scope);
          pendingVideoDelete = null; hideModal('videoDeleteConfirmModal');
          if (scope === 'random') await renderRandomVideos();
          else { if (activeCharacterId) await renderVideos(); await renderHome(); }
          showToast(deletion?.fileCleanupError
            ? 'ویدئو از فهرست حذف شد، اما پاک‌کردن نسخهٔ هارد کامل نشد. پوشهٔ آرشیو را بررسی کن.'
            : (deletion?.localCopyCleanupError ? 'ویدئو حذف شد، اما پاک‌کردن نسخهٔ گوشی کامل نشد.' : 'ویدئو و نسخهٔ محلی آن حذف شدند.'));
        } catch (error) { showToast(error?.message || explainError(error), 5500); }
      }
      async function removeCharacter() {
        if (!activeCharacterId) return;
        const character = await getCharacter(activeCharacterId);
        if (!character) return;
        if (!window.confirm(`شخصیت «${character.name}» و تمام ویدئوهایش حذف شوند؟ این کار قابل بازگشت نیست.`)) return;
        try {
          const deletion = await deleteCharacterArchive(character);
          activeCharacterId = null; activeCharacterRecord = null; suspendedDetailScrollY = 0;
          showHome();
          showToast(deletion?.cleanupErrors?.length
            ? 'شخصیت از فهرست حذف شد؛ تعدادی فایل بدون ارجاع روی هارد باقی مانده‌اند و اطلاعات دیگر شخصیت‌ها دست‌نخورده است.'
            : 'شخصیت و ویدئوهایش حذف شدند.');
        } catch (error) { showToast(error?.message || explainError(error), 5500); }
      }

      function updatePlayState() {
        const player = $('playerVideo');
        const playing = !player.paused && !player.ended;
        $('bigPlay').classList.toggle('hidden', playing);
        $('bigPlay').setAttribute('aria-label', playing ? 'در حال پخش' : 'پخش');
        $('playPauseIcon').innerHTML = playing
          ? '<path d="M7 5h4v14H7zM14 5h4v14h-4z"/>'
          : '<path d="M8 5.7c0-.8.9-1.3 1.6-.9l10.1 6.1c.7.4.7 1.4 0 1.8L9.6 18.8c-.7-.4-1.6-.1-1.6-.9V5.7Z"/>';
        $('playPauseBtn').setAttribute('aria-label', playing ? 'توقف' : 'پخش');
        if (!playing) showPlayerControls(true); else schedulePlayerControlsHide();
      }
      function showPlayerControls(force = false) {
        const stage = $('playerStage');
        if (!stage) return;
        stage.classList.remove('controls-hidden');
        clearTimeout(playerControlsTimer);
        if (!force && !$('playerVideo').paused && !$('speedMenu').hidden && !playerScrubbing) return;
        if (!force && !$('playerVideo').paused) schedulePlayerControlsHide();
      }
      function schedulePlayerControlsHide() {
        clearTimeout(playerControlsTimer);
        playerControlsTimer = setTimeout(() => {
          const stage = $('playerStage');
          if (!$('playerModal').hidden && !$('playerVideo').paused && !$('playerVideo').ended && $('speedMenu').hidden && !playerScrubbing) {
            stage.classList.add('controls-hidden');
          }
        }, 2600);
      }
      function setPlaybackSpeed(value) {
        const player = $('playerVideo');
        const speed = Number(value);
        if (!speeds.includes(speed)) return;
        speedIndex = speeds.indexOf(speed);
        player.playbackRate = speed;
        $('speedBtn').textContent = `${speed}×`;
        $('speedMenu').querySelectorAll('[data-speed]').forEach(btn => {
          const active = Number(btn.dataset.speed) === speed;
          btn.classList.toggle('active', active);
          btn.textContent = speed === 1 && active ? 'عادی · 1×' : `${btn.dataset.speed}×`;
        });
        $('speedMenu').hidden = true;
        $('speedBtn').setAttribute('aria-expanded', 'false');
        showPlayerControls();
      }
      function updateProgress() {
        const player = $('playerVideo');
        $('currentTime').textContent = formatDuration(player.currentTime || 0);
        $('durationTime').textContent = formatDuration(player.duration || 0);
        const progress = player.duration ? Math.max(0, Math.min(100, (player.currentTime / player.duration) * 100)) : 0;
        $('progressBar').value = Math.round(progress * 10);
        $('progressBar').style.setProperty('--progress', `${progress}%`);
      }
      function safeVideoFileName(name, fallback = 'video.mp4') {
        return String(name || fallback).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || fallback;
      }
      function getPlayerErrorDescription(mediaError) {
        if (!mediaError) return 'مرورگر نتوانست اطلاعات کافی برای پخش فایل به دست بیاورد.';
        switch (mediaError.code) {
          case 1: return 'بارگذاری یا پخش فایل متوقف شد. دوباره تلاش کن.';
          case 2: return 'مرورگر هنگام خواندن فایل با خطای ورودی/خروجی روبه‌رو شد.';
          case 3: return 'فایل خوانده شد، اما رمزگشایی تصویر یا صدا ناموفق بود.';
          case 4: return 'قالب یا کدک فایل برای این نسخه از Chrome قابل پخش تشخیص داده نشد.';
          default: return 'پخش فایل ناموفق بود. ممکن است فایل ناقص باشد یا کدک آن پشتیبانی نشود.';
        }
      }
      function getBrowserCodecSummary() {
        const probe = document.createElement('video');
        return [
          ['MP4 / H.264', 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"'],
          ['MP4 / HEVC', 'video/mp4; codecs="hvc1.1.6.L93.B0"'],
          ['WebM / VP9', 'video/webm; codecs="vp09.00.10.08, opus"']
        ].map(([label, mime]) => {
          let result = '';
          try { result = probe.canPlayType(mime); } catch (_) {}
          return `${label}: ${result === 'probably' ? 'پشتیبانی می‌شود' : result === 'maybe' ? 'نامشخص' : 'پشتیبانی نشد'}`;
        }).join(' · ');
      }
      function showPlayerMediaError() {
        const player = $('playerVideo');
        const record = activePlayerRecord;
        const mediaError = player.error;
        $('playerErrorText').textContent = getPlayerErrorDescription(mediaError);
        const declaredType = record?.type || record?.blob?.type || 'نامشخص';
        const code = mediaError?.code ? `کد خطا: ${mediaError.code}` : 'کد خطا: نامشخص';
        $('playerCodecInfo').textContent = `نوع فایل: ${declaredType} · ${code} · ${getBrowserCodecSummary()}`;
        $('playerError').hidden = false;
        updatePlayState();
      }
      async function downloadVideoRecord(record, successMessage = 'نسخه اصلی بدون تغییر برای دانلود آماده شد.') {
        try {
          const blob = await resolveVideoBlob(record);
          if (!(blob instanceof Blob)) return showToast('فایل اصلی در دسترس نیست.');
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url; link.download = safeVideoFileName(record.name); link.style.display = 'none';
          document.body.appendChild(link); link.click(); link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 120000);
          showToast(successMessage);
        } catch (error) { showToast(error?.message || 'فایل اصلی در دسترس نیست.', 5000); }
      }
      function getCachedVideoRecord(id, scope = 'character') {
        if (scope === 'random') return (randomVideosCache || []).find(v => String(v.id) === String(id)) || null;
        for (const videos of characterVideosCache.values()) {
          const match = videos.find(v => String(v.id) === String(id));
          if (match) return match;
        }
        return activePlayerRecord && String(activePlayerRecord.id) === String(id) ? activePlayerRecord : null;
      }
      function resetVideoSaveProgress() {
        $('videoSaveProgressBar').style.width = '0%';
        $('videoSaveProgressTitle').textContent = 'در انتظار انتخاب پوشه';
        $('videoSaveProgressFile').textContent = 'فایل‌منیجر اندروید باز می‌شود…';
        $('videoSavePercent').textContent = '۰٪';
        $('videoSaveBytes').textContent = '۰ B / ۰ B';
        $('videoSaveSpeed').textContent = '—';
        $('videoSaveEta').textContent = '—';
        $('videoSaveProgressLabel').textContent = 'هارد اصلی دست‌نخورده باقی می‌ماند.';
      }
      function createVideoSaveProgressUpdater() {
        let lastBytes = 0;
        let lastAt = performance.now();
        let smoothSpeed = 0;
        return event => {
          const total = Math.max(0, Number(event?.totalBytes) || 0);
          const done = Math.max(0, Number(event?.bytesCopied) || 0);
          const now = performance.now();
          const elapsed = Math.max(0.001, (now - lastAt) / 1000);
          const delta = Math.max(0, done - lastBytes);
          if (delta > 0) {
            const instant = delta / elapsed;
            smoothSpeed = smoothSpeed > 0 ? smoothSpeed * .68 + instant * .32 : instant;
            lastBytes = done;
            lastAt = now;
          }
          const stage = String(event?.stage || '');
          const labels = {
            preparing: ['آماده‌سازی انتقال', 'در حال بررسی فایل‌های هارد و پوشهٔ مقصد…'],
            video: ['در حال ذخیرهٔ ویدئو', 'کپی مستقیم فایل اصلی؛ بدون تبدیل یا افت کیفیت.'],
            photo: ['در حال ذخیرهٔ عکس شخصیت', 'عکس پروفایل با فرمت اصلی کپی می‌شود.'],
            info: ['در حال ذخیرهٔ مشخصات شخصیت', 'نام و شناسهٔ شخصیت در فایل متنی ثبت می‌شود.'],
            done: ['ذخیره کامل شد', 'نسخهٔ مستقل آماده است؛ آرشیو هارد تغییر نکرده است.']
          };
          const pair = labels[stage] || labels.preparing;
          const percent = stage === 'done' ? 100 : (total > 0 ? Math.max(0, Math.min(100, done / total * 100)) : 0);
          const eta = smoothSpeed > 0 && total > done ? formatTransferEta((total - done) / smoothSpeed) : (percent >= 100 ? 'تمام شد' : '—');
          $('videoSaveProgressTitle').textContent = pair[0];
          $('videoSaveProgressFile').textContent = event?.name || 'در حال انتقال…';
          $('videoSavePercent').textContent = `${faNumber(percent.toFixed(percent >= 10 ? 1 : 2))}٪`;
          $('videoSaveProgressBar').style.width = `${percent.toFixed(2)}%`;
          $('videoSaveBytes').textContent = `${formatTransferBytes(done)} / ${total > 0 ? formatTransferBytes(total) : 'نامشخص'}`;
          $('videoSaveSpeed').textContent = formatTransferSpeed(smoothSpeed);
          $('videoSaveEta').textContent = eta;
          $('videoSaveProgressLabel').textContent = pair[1];
        };
      }
      async function saveVideoFromCard(id, scope = 'character') {
        if (videoSaveRunning) return;
        videoSaveRunning = true;
        let progressListener = null;
        try {
          const nativeDrive = window.__nativeArchiveDrive;
          if (!nativeAndroidArchive || typeof nativeDrive?.saveVideoToDevice !== 'function') {
            throw new Error('ذخیرهٔ مستقیم در پوشهٔ دلخواه فقط در نسخهٔ اندروید VYRA در دسترس است.');
          }
          const record = await getVideo(id, scope);
          if (!record) throw new Error('فایل ویدئو در آرشیو پیدا نشد.');
          if (record.storageLocation === 'local' && record.localUri) {
            throw new Error('این ویدئو هم‌اکنون روی گوشی ذخیره شده است؛ برنامه نسخهٔ گوشی را پخش می‌کند و نسخهٔ هارد را تکراری نشان نمی‌دهد. برای بازگشت به نسخهٔ هارد، فایل محلی را از پوشهٔ VYRA Exports پاک کن.');
          }
          if (record.storageLocation !== 'external' || !record.relativePath) {
            throw new Error('مسیر اصلی ویدئو روی هارد ثبت نشده است؛ برای جلوگیری از ذخیرهٔ فایل ناقص، عملیات متوقف شد.');
          }
          let character = null;
          if (scope !== 'random' && record.characterId != null) {
            character = await getCharacter(record.characterId);
          }
          resetVideoSaveProgress();
          $('videoSaveDescription').textContent = character?.name
            ? `ویدئوی «${record.name || 'بدون نام'}» به‌همراه عکس و مشخصات «${character.name}» ذخیره می‌شود.`
            : 'یک پوشه از حافظهٔ گوشی انتخاب کن. فایل اصلی بدون تبدیل و افت کیفیت کپی می‌شود.';
          showModal('videoSaveModal');
          const updateProgress = createVideoSaveProgressUpdater();
          if (typeof nativeDrive.addSaveProgressListener === 'function') {
            progressListener = await nativeDrive.addSaveProgressListener(updateProgress);
          }
          const sourceKey = localVideoSourceKey(record, scope);
          const normalizedScope = scope === 'random' ? 'random' : 'character';
          const result = await nativeDrive.saveVideoToDevice({
            relativePath: String(record.relativePath),
            fileName: safeVideoFileName(record.name || 'video.mp4'),
            mimeType: record.type || legacyMimeFromName(record.name || 'video.mp4', 'video'),
            expectedSize: Math.max(0, Number(record.size) || 0),
            transferId: makeId(),
            sourceKey,
            scope:normalizedScope,
            videoId:String(record.id),
            characterId: character?.id == null ? '' : String(character.id),
            characterName: character?.name ? String(character.name) : '',
            imageRelativePath: character?.imageStorageLocation === 'external' ? String(character.imageRelativePath || '') : '',
            recordMetadata:{
              id:String(record.id), name:String(record.name || 'video.mp4'), size:Number(record.size) || 0,
              type:String(record.type || legacyMimeFromName(record.name || 'video.mp4', 'video')),
              duration:Number(record.duration) || 0, thumbnail:String(record.thumbnail || ''),
              createdAt:Number(record.createdAt) || Date.now(), updatedAt:Number(record.updatedAt) || 0,
              characterId:character?.id == null ? null : String(character.id), relativePath:String(record.relativePath), scope:normalizedScope
            },
            characterMetadata:character ? (() => {
              const snapshot = {...character};
              delete snapshot.image; delete snapshot.blob; delete snapshot.imageData; delete snapshot.file;
              delete snapshot.localProfilePhotoUrl; delete snapshot.localProfilePhotoUri;
              return snapshot;
            })() : null
          });
          if (result?.cancelled) {
            videoSaveRunning = false;
            hideModal('videoSaveModal');
            showToast('انتخاب پوشه لغو شد؛ هیچ فایلی ذخیره نشد.');
            return;
          }
          if (!result?.saved) throw new Error('اندروید ذخیرهٔ ویدئو را تأیید نکرد.');
          updateProgress({stage:'done', bytesCopied:result.bytesCopied || 0, totalBytes:result.totalBytes || 0, name:result.videoName || record.name});
          await refreshLocalVideoCopyIndex(true);
          invalidateArchiveDataCaches();
          videoSaveRunning = false;
          hideModal('videoSaveModal');
          await refreshExternalDriveListViews();
          if (result.warning) showToast(result.warning, 6500);
          else if (result.characterSaved) showToast('ویدئو، عکس و مشخصات شخصیت ذخیره شدند؛ از این پس نسخهٔ گوشی پخش می‌شود و نسخهٔ هارد تکراری نمایش داده نمی‌شود.', 6500);
          else showToast('ویدئو روی گوشی ذخیره شد؛ نسخهٔ گوشی پخش می‌شود و نسخهٔ هارد تکراری نمایش داده نمی‌شود.', 6000);
        } catch (error) {
          videoSaveRunning = false;
          if (!$('videoSaveModal').hidden) hideModal('videoSaveModal');
          if (error?.name === 'AbortError') showToast('انتخاب پوشه لغو شد.');
          else showToast(error?.message || 'ذخیرهٔ ویدئو در گوشی ناموفق بود.', 6000);
        } finally {
          try { await progressListener?.remove?.(); } catch (_) {}
          if (videoSaveRunning) {
            videoSaveRunning = false;
            if (!$('videoSaveModal').hidden) hideModal('videoSaveModal');
          }
        }
      }

      function dataUrlToBlob(dataUrl) {
        const [header, data] = String(dataUrl || '').split(',', 2);
        const mime = (header.match(/data:([^;]+)/) || [,'image/jpeg'])[1];
        const binary = atob(data || '');
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new Blob([bytes], {type:mime});
      }
      function safeArchiveSegment(value, fallback = 'Item') {
        return String(value || fallback).normalize('NFKC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.\.+/g, '_').trim().slice(0, 100) || fallback;
      }
      function uniqueArchivePath(path, usedPaths) {
        const normalized = String(path).replace(/\\/g, '/').replace(/^\/+/, '');
        const slash = normalized.lastIndexOf('/');
        const folder = slash >= 0 ? normalized.slice(0, slash + 1) : '';
        const filename = slash >= 0 ? normalized.slice(slash + 1) : normalized;
        const dot = filename.lastIndexOf('.');
        const stem = dot > 0 ? filename.slice(0, dot) : filename;
        const ext = dot > 0 ? filename.slice(dot) : '';
        let candidate = normalized, n = 2;
        while (usedPaths.has(candidate.toLocaleLowerCase())) candidate = `${folder}${stem} (${n++})${ext}`;
        usedPaths.add(candidate.toLocaleLowerCase());
        return candidate;
      }
      function blobExtension(blob, fallback = '.bin') {
        const mime = String(blob?.type || '').toLowerCase().split(';')[0].trim();
        const map = {'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp','image/gif':'.gif','video/mp4':'.mp4','video/webm':'.webm','video/quicktime':'.mov','video/x-matroska':'.mkv'};
        return map[mime] || fallback;
      }
      function dataUrlToArchiveBlob(dataUrl) {
        if (typeof dataUrl !== 'string' || !/^data:[^,]*;base64,/i.test(dataUrl)) return null;
        try { return dataUrlToBlob(dataUrl); } catch (_) { return null; }
      }
      const ZIP_CRC_TABLE = (() => {
        const t = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
          let c = n;
          for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
          t[n] = c >>> 0;
        }
        return t;
      })();
      function getZipCrcWorker() {
        if (zipCrcWorker) return zipCrcWorker;
        if (typeof Worker === 'undefined' || typeof URL.createObjectURL !== 'function') throw new Error('Worker is unavailable');
        const workerSource = `
          const table = new Uint32Array(256);
          for (let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?(0xEDB88320^(c>>>1)):(c>>>1);table[n]=c>>>0;}
          self.onmessage = async event => {
            const {id,blob}=event.data;let crc=0xFFFFFFFF,processed=0,lastReport=0;
            const update=chunk=>{for(let i=0;i<chunk.length;i++)crc=table[(crc^chunk[i])&255]^(crc>>>8);processed+=chunk.length;if(processed-lastReport>=2*1024*1024||processed>=blob.size){lastReport=processed;self.postMessage({id,processed,size:blob.size});}};
            try{
              if(blob.stream){const reader=blob.stream().getReader();try{while(true){const part=await reader.read();if(part.done)break;update(part.value);}}finally{try{reader.releaseLock();}catch(_){}}}
              else{const step=2*1024*1024;for(let offset=0;offset<blob.size;offset+=step){const part=blob.slice(offset,Math.min(blob.size,offset+step));update(new Uint8Array(await part.arrayBuffer()));}}
              if(!blob.size)self.postMessage({id,processed:0,size:0});
              self.postMessage({id,done:true,crc:(crc^0xFFFFFFFF)>>>0});
            }catch(error){self.postMessage({id,error:String(error&&error.message||error)});}
          };
        `;
        zipCrcWorkerUrl = URL.createObjectURL(new Blob([workerSource], {type:'text/javascript'}));
        zipCrcWorker = new Worker(zipCrcWorkerUrl);
        zipCrcWorker.onmessage = event => {
          const data = event.data || {};
          const job = zipCrcJobs.get(data.id);
          if (!job) return;
          try {
            if (data.processed != null) job.onBytes(Number(data.processed) || 0, Number(data.size) || 0);
            if (data.error) { zipCrcJobs.delete(data.id); job.reject(new Error(data.error)); }
            else if (data.done) { zipCrcJobs.delete(data.id); job.resolve(Number(data.crc) >>> 0); }
          } catch (error) { zipCrcJobs.delete(data.id); job.reject(error); }
        };
        zipCrcWorker.onerror = event => {
          const error = new Error(event?.message || 'پردازش پس‌زمینهٔ ZIP ناموفق بود.');
          for (const job of zipCrcJobs.values()) job.reject(error);
          zipCrcJobs.clear();
          try { zipCrcWorker.terminate(); } catch (_) {}
          zipCrcWorker = null;
          if (zipCrcWorkerUrl) URL.revokeObjectURL(zipCrcWorkerUrl);
          zipCrcWorkerUrl = null;
        };
        return zipCrcWorker;
      }
      async function calculateBlobCrc32Main(blob, onBytes = () => {}) {
        let crc = 0xFFFFFFFF;
        let processed = 0;
        let lastReported = 0;
        let nextYieldAt = 4 * 1024 * 1024;
        const update = bytes => {
          for (let i = 0; i < bytes.length; i++) crc = ZIP_CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
          processed += bytes.length;
          if (processed - lastReported >= 2 * 1024 * 1024 || processed >= blob.size) { lastReported = processed; onBytes(processed, blob.size); }
        };
        if (blob.stream) {
          const reader = blob.stream().getReader();
          try {
            while (true) {
              const {done, value} = await reader.read();
              if (done) break;
              update(value);
              if (processed >= nextYieldAt) { nextYieldAt = processed + 4 * 1024 * 1024; await new Promise(resolve => setTimeout(resolve, 0)); }
            }
          } finally { try { reader.releaseLock(); } catch (_) {} }
        } else {
          const chunkSize = 2 * 1024 * 1024;
          for (let offset = 0; offset < blob.size; offset += chunkSize) {
            update(new Uint8Array(await blob.slice(offset, Math.min(blob.size, offset + chunkSize)).arrayBuffer()));
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        }
        if (!blob.size) onBytes(0, 0);
        return (crc ^ 0xFFFFFFFF) >>> 0;
      }
      async function calculateBlobCrc32(blob, onBytes = () => {}) {
        try {
          const worker = getZipCrcWorker();
          const id = ++zipCrcJobSequence;
          return await new Promise((resolve, reject) => {
            zipCrcJobs.set(id, {resolve, reject, onBytes});
            try { worker.postMessage({id, blob}); }
            catch (error) { zipCrcJobs.delete(id); reject(error); }
          });
        } catch (error) {
          console.info('ZIP worker unavailable; using bounded fallback:', error);
          return calculateBlobCrc32Main(blob, onBytes);
        }
      }
      function createZip64Extra(values) {
        if (!values.length) return new Uint8Array(0);
        const payloadLength = values.length * 8;
        const extra = new Uint8Array(4 + payloadLength);
        const view = new DataView(extra.buffer);
        view.setUint16(0, 0x0001, true);
        view.setUint16(2, payloadLength, true);
        values.forEach((value, index) => view.setBigUint64(4 + index * 8, BigInt(value), true));
        return extra;
      }
      async function createZipBlob(entries, onProgress = () => {}) {
        const encoder = new TextEncoder();
        const localParts = [];
        const centralParts = [];
        const validEntries = entries.filter(entry => entry?.blob instanceof Blob);
        const ZIP32_MAX = 0xFFFFFFFF;
        const ZIP16_MAX = 0xFFFF;
        let localOffset = 0;
        let centralSize = 0;
        let writtenEntries = 0;
        let needsZip64 = validEntries.length >= ZIP16_MAX;
        let lastProgressAt = 0;
        const totalPayloadBytes = validEntries.reduce((sum, entry) => sum + (Number(entry.blob.size) || 0), 0);
        if (!Number.isSafeInteger(totalPayloadBytes)) throw new Error('حجم کل آرشیو از محدودهٔ قابل پردازش مرورگر بیشتر است.');
        let completedPayloadBytes = 0;
        const emitProgress = (done, total, path, force = false) => {
          const now = Date.now();
          if (force || now - lastProgressAt >= 100 || done >= total) {
            lastProgressAt = now;
            onProgress(done, total, path);
          }
        };
        const now = new Date();
        const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | (Math.floor(now.getSeconds() / 2) & 31);
        const dosDate = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
        for (let i = 0; i < validEntries.length; i++) {
          const entry = validEntries[i];
          const nameBytes = encoder.encode(entry.path);
          if (nameBytes.length > ZIP16_MAX) throw new Error('نام یکی از فایل‌ها برای قرار گرفتن در ZIP بیش از حد طولانی است.');
          const fileSize = Number(entry.blob.size);
          if (!Number.isSafeInteger(fileSize) || fileSize < 0) throw new Error('حجم یکی از فایل‌ها در این مرورگر قابل پردازش نیست.');
          if (!Number.isSafeInteger(localOffset)) throw new Error('اندازهٔ آرشیو از محدودهٔ امن مرورگر عبور کرده است.');
          const localZip64 = fileSize >= ZIP32_MAX;
          const localExtra = localZip64 ? createZip64Extra([fileSize, fileSize]) : new Uint8Array(0);
          const nextLocalOffset = localOffset + 30 + nameBytes.length + localExtra.length + fileSize;
          if (!Number.isSafeInteger(nextLocalOffset)) throw new Error('حجم آرشیو از محدودهٔ امن مرورگر بیشتر است.');
          const centralZip64Size = fileSize >= ZIP32_MAX;
          const centralZip64Offset = localOffset >= ZIP32_MAX;
          if (localZip64 || centralZip64Offset || nextLocalOffset >= ZIP32_MAX) needsZip64 = true;

          const crc = await calculateBlobCrc32(entry.blob, (p, size) => {
            emitProgress(completedPayloadBytes + p, totalPayloadBytes, entry.path, p >= size);
          });
          completedPayloadBytes += fileSize;
          emitProgress(completedPayloadBytes, totalPayloadBytes, entry.path, true);

          const localHeader = new Uint8Array(30);
          const lv = new DataView(localHeader.buffer);
          lv.setUint32(0, 0x04034B50, true);
          lv.setUint16(4, localZip64 ? 45 : 20, true);
          lv.setUint16(6, 0x0800, true);
          lv.setUint16(8, 0, true);
          lv.setUint16(10, dosTime, true);
          lv.setUint16(12, dosDate, true);
          lv.setUint32(14, crc, true);
          lv.setUint32(18, localZip64 ? ZIP32_MAX : fileSize, true);
          lv.setUint32(22, localZip64 ? ZIP32_MAX : fileSize, true);
          lv.setUint16(26, nameBytes.length, true);
          lv.setUint16(28, localExtra.length, true);
          localParts.push(localHeader, nameBytes, localExtra, entry.blob);

          const centralExtraValues = [];
          if (centralZip64Size) centralExtraValues.push(fileSize, fileSize);
          if (centralZip64Offset) centralExtraValues.push(localOffset);
          const centralExtra = createZip64Extra(centralExtraValues);
          const centralHeader = new Uint8Array(46);
          const cv = new DataView(centralHeader.buffer);
          cv.setUint32(0, 0x02014B50, true);
          cv.setUint16(4, 0x031E, true);
          cv.setUint16(6, centralExtra.length ? 45 : 20, true);
          cv.setUint16(8, 0x0800, true);
          cv.setUint16(10, 0, true);
          cv.setUint16(12, dosTime, true);
          cv.setUint16(14, dosDate, true);
          cv.setUint32(16, crc, true);
          cv.setUint32(20, centralZip64Size ? ZIP32_MAX : fileSize, true);
          cv.setUint32(24, centralZip64Size ? ZIP32_MAX : fileSize, true);
          cv.setUint16(28, nameBytes.length, true);
          cv.setUint16(30, centralExtra.length, true);
          cv.setUint32(42, centralZip64Offset ? ZIP32_MAX : localOffset, true);
          centralParts.push(centralHeader, nameBytes, centralExtra);

          localOffset = nextLocalOffset;
          centralSize += 46 + nameBytes.length + centralExtra.length;
          if (!Number.isSafeInteger(centralSize)) throw new Error('فهرست فایل‌های ZIP از محدودهٔ امن مرورگر عبور کرده است.');
          if (centralSize >= ZIP32_MAX) needsZip64 = true;
          writtenEntries++;
          emitProgress(i + 1, validEntries.length, entry.path, true);
        }

        const archiveEndOffset = localOffset + centralSize;
        if (!Number.isSafeInteger(archiveEndOffset)) throw new Error('اندازهٔ نهایی آرشیو از محدودهٔ امن مرورگر بیشتر است.');
        if (archiveEndOffset >= ZIP32_MAX || localOffset >= ZIP32_MAX || centralSize >= ZIP32_MAX || writtenEntries >= ZIP16_MAX) needsZip64 = true;

        const outputParts = [...localParts, ...centralParts];
        if (needsZip64) {
          // ZIP64 end-of-central-directory record (44 bytes of data + 12-byte header).
          const zip64End = new Uint8Array(56);
          const z = new DataView(zip64End.buffer);
          z.setUint32(0, 0x06064B50, true);
          z.setBigUint64(4, 44n, true);
          z.setUint16(12, 0x031E, true);
          z.setUint16(14, 45, true);
          z.setUint32(16, 0, true);
          z.setUint32(20, 0, true);
          z.setBigUint64(24, BigInt(writtenEntries), true);
          z.setBigUint64(32, BigInt(writtenEntries), true);
          z.setBigUint64(40, BigInt(centralSize), true);
          z.setBigUint64(48, BigInt(localOffset), true);

          const locator = new Uint8Array(20);
          const l = new DataView(locator.buffer);
          l.setUint32(0, 0x07064B50, true);
          l.setUint32(4, 0, true);
          l.setBigUint64(8, BigInt(archiveEndOffset), true);
          l.setUint32(16, 1, true);
          outputParts.push(zip64End, locator);
        }

        const end = new Uint8Array(22);
        const ev = new DataView(end.buffer);
        ev.setUint32(0, 0x06054B50, true);
        ev.setUint16(4, 0, true);
        ev.setUint16(6, 0, true);
        ev.setUint16(8, Math.min(writtenEntries, ZIP16_MAX), true);
        ev.setUint16(10, Math.min(writtenEntries, ZIP16_MAX), true);
        ev.setUint32(12, Math.min(centralSize, ZIP32_MAX), true);
        ev.setUint32(16, Math.min(localOffset, ZIP32_MAX), true);
        ev.setUint16(20, 0, true);
        outputParts.push(end);

        if (!totalPayloadBytes) emitProgress(0, 0, 'Archive_Data.json', true);
        return new Blob(outputParts, {type:'application/zip'});
      }
      async function collectArchiveSettings() {
        const settings = {local:readLocalSettings(), indexedDB:{}, note:'اجازهٔ دسترسی هارد و شناسهٔ پوشه به این فایل منتقل نمی‌شود؛ پس از بازیابی باید هارد را دوباره انتخاب کنی.'};
        try {
          Object.assign(settings.local, memoryStore.settings || {});
          if (db && db.objectStoreNames.contains('settings')) {
            const records = await requestStore('settings', 'readonly', store => store.getAll());
            for (const record of records || []) {
              if (!record?.key || record.key === EXTERNAL_DRIVE_HANDLE_KEY) continue;
              const portable = {...record};
              delete portable.handle;
              try { JSON.stringify(portable); settings.indexedDB[String(record.key)] = portable; }
              catch (_) { /* تنظیم غیرقابل‌سریال‌سازی را وارد خروجی قابل‌حمل نمی‌کنیم. */ }
            }
          }
        } catch (error) { console.info('Some app settings could not be added to the backup:', error); }
        return settings;
      }
      async function collectArchiveData(onProgress = () => {}) {
        if (!(await verifyExternalDrive())) throw new Error('برای بکاپ کامل، هارد حاوی آرشیو را وصل کن.');
        onProgress(0, 0, 'در حال خواندن فهرست آرشیو از هارد…');
        const manifest = await loadDriveManifest();
        const characters = manifest.characters.map(character => ({...character}));
        const videoStoreRecords = manifest.videos.map(video => ({...video}));
        const randomVideos = manifest.randomVideos.map(video => ({...video}));
        const charIds = new Set(characters.map(character => String(character.id)));
        const characterVideos = videoStoreRecords.filter(video => video.characterId != null && charIds.has(String(video.characterId)));
        const orphanVideos = videoStoreRecords.filter(video => video.characterId == null || !charIds.has(String(video.characterId)));
        const settings = await collectArchiveSettings();
        const externalItems = [
          ...characters.filter(character => character.imageStorageLocation === 'external').map(record => ({kind:'image', record})),
          ...[...characterVideos, ...orphanVideos, ...randomVideos].filter(video => video.storageLocation === 'external').map(record => ({kind:'video', record}))
        ];
        for (let index = 0; index < externalItems.length; index++) {
          const item = externalItems[index];
          if (item.kind === 'image') item.record.image = await getExternalCharacterImageBlob(item.record, true);
          else item.record.blob = await readExternalVideoBlob(item.record, true);
          onProgress(index + 1, externalItems.length, `${item.kind === 'image' ? 'عکس' : 'ویدئو'} · ${item.record.name || item.record.id || ''}`);
        }
        return {characters, characterVideos, randomVideos, orphanVideos, settings};
      }
      function buildArchiveEntries(data) {
        const entries = [], usedPaths = new Set(), characterMetadata = [], randomMetadata = [], orphanMetadata = [];
        let totalBytes = 0;
        const addEntry = (path, blob) => {
          if (!(blob instanceof Blob)) return '';
          const p = uniqueArchivePath(path, usedPaths);
          entries.push({path:p, blob}); totalBytes += blob.size; return p;
        };
        for (const character of data.characters) {
          const folder = `${safeArchiveSegment(character.name, 'Character')}_${safeArchiveSegment(String(character.id).slice(0, 10), 'id')}`;
          const meta = {id:character.id, name:character.name, createdAt:character.createdAt, updatedAt:character.updatedAt, videos:[]};
          if (character.image instanceof Blob) meta.imageFile = addEntry(`Characters/${folder}/Profile_Image${blobExtension(character.image, '.jpg')}`, character.image);
          const videos = data.characterVideos.filter(v => String(v.characterId) === String(character.id));
          meta.videos = videos.map(v => {
            const fallbackName = `video${blobExtension(v.blob, '.mp4')}`;
            const vName = safeArchiveSegment(safeVideoFileName(v.name, fallbackName), fallbackName);
            const filePath = addEntry(`Characters/${folder}/Videos/${vName}`, v.blob);
            const thumb = dataUrlToArchiveBlob(v.thumbnail);
            const thumbnailFile = thumb ? addEntry(`Characters/${folder}/Thumbnails/${vName.replace(/\.[^.]*$/, '')}.jpg`, thumb) : '';
            return {id:v.id, name:v.name, size:v.size, duration:v.duration, file:filePath, thumbnail:thumbnailFile || undefined};
          });
          characterMetadata.push(meta);
        }
        for (const video of data.randomVideos) {
          const fallbackName = `random${blobExtension(video.blob, '.mp4')}`;
          const vName = safeArchiveSegment(safeVideoFileName(video.name, fallbackName), fallbackName);
          const filePath = addEntry(`Random/${vName}`, video.blob);
          const thumb = dataUrlToArchiveBlob(video.thumbnail);
          const thumbnailFile = thumb ? addEntry(`Random/Thumbnails/${vName.replace(/\.[^.]*$/, '')}.jpg`, thumb) : '';
          randomMetadata.push({id:video.id, name:video.name, size:video.size, duration:video.duration, file:filePath, thumbnail:thumbnailFile || undefined});
        }
        for (const video of data.orphanVideos) {
          const fallbackName = `unassigned-${String(video.id || entries.length)}${blobExtension(video.blob, '.mp4')}`;
          const vName = safeArchiveSegment(safeVideoFileName(video.name, fallbackName), fallbackName);
          const filePath = addEntry(`Unassigned/Videos/${vName}`, video.blob);
          const thumb = dataUrlToArchiveBlob(video.thumbnail);
          const thumbnailFile = thumb ? addEntry(`Unassigned/Thumbnails/${vName.replace(/\.[^.]*$/, '')}.jpg`, thumb) : '';
          orphanMetadata.push({id:video.id, name:video.name, characterId:video.characterId ?? null, size:video.size, duration:video.duration, file:filePath, thumbnail:thumbnailFile || undefined});
        }
        const settingsFile = addEntry('Settings/Archive_Settings.json', new Blob([JSON.stringify(data.settings || {local:{},indexedDB:{}}, null, 2)], {type:'application/json'}));
        const manifest = {
          format:'Revayat Character Studio Archive', version:3, exportedAt:new Date().toISOString(),
          statistics:{characters:characterMetadata.length, images:characterMetadata.filter(c=>c.imageFile).length, characterVideos:characterMetadata.reduce((n,c)=>n+c.videos.length,0), randomVideos:randomMetadata.length, unassignedVideos:orphanMetadata.length},
          settingsFile, characters:characterMetadata, randomVideos:randomMetadata, unassignedVideos:orphanMetadata
        };
        addEntry('Archive_Data.json', new Blob([JSON.stringify(manifest, null, 2)], {type:'application/json'}));
        return {entries, totalBytes};
      }
      async function openCharacterVideosExportDialog() {
        if (characterExportRunning) return;
        const characterId = activeCharacterId;
        if (characterId == null) return showToast('اول یک شخصیت را باز کن.');
        try {
          if (!(await verifyExternalDrive())) throw new Error('برای استخراج ویدئوها، هارد آرشیو را وصل کن.');
          const [character, storedVideos] = await Promise.all([
            getCharacter(characterId),
            getCachedCharacterVideos(characterId, true)
          ]);
          if (activeCharacterId !== characterId) return;
          if (!character) throw new Error('اطلاعات این شخصیت پیدا نشد.');
          const videos = [];
          for (const video of (storedVideos || [])) {
            const hddRecord = video?.storageLocation === 'local' && video?.hddStorageLocation === 'external'
              ? {...video, storageLocation:'external'} : video;
            if (hddRecord?.storageLocation === 'external') videos.push({...hddRecord, blob:await readExternalVideoBlob(hddRecord)});
            else if (video?.blob instanceof Blob) videos.push(video);
          }
          const totalBytes = videos.reduce((sum, video) => sum + (Number(video.blob?.size || video.size) || 0), 0);
          characterExportSnapshot = {id:characterId, name:character.name || 'Character', videos, totalBytes};
          $('characterExportTitle').textContent = `استخراج ویدئوهای «${character.name || 'شخصیت'}»`;
          $('characterExportHint').textContent = 'فقط ویدئوهای همین شخصیت در یک فایل ZIP مستقل قرار می‌گیرند.';
          $('characterExportVideoCount').textContent = faNumber(videos.length);
          $('characterExportSize').textContent = formatSize(totalBytes);
          $('characterExportMessage').textContent = videos.length
            ? 'نسخه اصلی ویدئوها بدون تغییر در فایل ZIP قرار می‌گیرد؛ اطلاعات داخل آرشیو جابه‌جا یا حذف نمی‌شود.'
            : 'برای این شخصیت ویدئوی قابل استخراجی پیدا نشد.';
          $('characterExportProgressWrap').classList.remove('show');
          $('characterExportProgressBar').style.width = '0%';
          $('characterExportProgressLabel').textContent = 'آماده‌سازی…';
          $('characterExportStartBtn').disabled = !videos.length;
          $('characterExportStartBtn').textContent = 'ساخت فایل ZIP';
          showModal('characterExportModal');
        } catch (error) {
          showToast(explainError(error), 5000);
        }
      }
      async function startCharacterVideosExport() {
        if (characterExportRunning) return;
        const snapshot = characterExportSnapshot;
        if (!snapshot?.videos?.length) return showToast('ویدئویی برای استخراج وجود ندارد.');
        characterExportRunning = true;
        $('characterExportStartBtn').disabled = true;
        $('characterExportCancelBtn').disabled = true;
        $('characterExportCloseBtn').disabled = true;
        $('characterExportProgressWrap').classList.add('show');
        $('characterExportProgressBar').style.width = '0%';
        $('characterExportProgressLabel').textContent = 'در حال آماده‌سازی فایل ZIP…';
        let completed = false;
        try {
          const folder = safeArchiveSegment(snapshot.name, 'Character');
          const usedPaths = new Set();
          const entries = [];
          for (let index = 0; index < snapshot.videos.length; index++) {
            const video = snapshot.videos[index];
            if (!(video?.blob instanceof Blob)) continue;
            const fallbackName = `video-${index + 1}${blobExtension(video.blob, '.mp4')}`;
            const fileName = safeArchiveSegment(safeVideoFileName(video.name, fallbackName), fallbackName);
            const path = uniqueArchivePath(`${folder}/${fileName}`, usedPaths);
            entries.push({path, blob:video.blob});
          }
          if (!entries.length) throw new Error('فایل ویدئویی معتبری برای ساخت ZIP پیدا نشد.');
          const zipBlob = await createZipBlob(entries, (done, total, path) => {
            const percent = total ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 100;
            $('characterExportProgressBar').style.width = `${percent}%`;
            $('characterExportProgressLabel').textContent = `پردازش ${faNumber(Math.min(Math.ceil(done), total))} از ${faNumber(total)} · ${path || ''}`;
          });
          const url = URL.createObjectURL(zipBlob);
          const link = document.createElement('a');
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          link.href = url;
          link.download = `${folder}_Videos_${stamp}.zip`;
          link.style.display = 'none';
          document.body.appendChild(link);
          link.click();
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 180000);
          $('characterExportProgressBar').style.width = '100%';
          $('characterExportProgressLabel').textContent = 'فایل ZIP برای دانلود آماده شد.';
          $('characterExportMessage').textContent = `فایل ZIP شامل ${faNumber(entries.length)} ویدئو است. نسخه‌های اصلی همچنان در آرشیو باقی می‌مانند.`;
          $('characterExportStartBtn').textContent = 'فایل آماده شد';
          completed = true;
          showToast(`خروجی ZIP شامل ${faNumber(entries.length)} ویدئو آماده شد.`, 4500);
        } catch (error) {
          showToast(explainError(error), 5000);
          $('characterExportStartBtn').disabled = false;
          $('characterExportStartBtn').textContent = 'تلاش دوباره';
        } finally {
          characterExportRunning = false;
          $('characterExportCancelBtn').disabled = false;
          $('characterExportCloseBtn').disabled = false;
          if (!completed && characterExportSnapshot?.videos?.length) $('characterExportStartBtn').disabled = false;
        }
      }
      function openArchiveExportDialog() {
        if (archiveExportRunning) return;
        $('archiveExportProgressWrap').classList.remove('show');
        resetTransferProgress('archiveExportProgress');
        $('archiveExportMessage').textContent = 'نسخهٔ مستقل از همهٔ شخصیت‌ها، عکس‌ها، ویدئوهای قدیمی گوشی و فایل‌های جدید هارد ساخته می‌شود؛ آرشیو اصلی تغییر نمی‌کند.';
        $('archiveExportStartBtn').disabled = false;
        $('archiveExportStartBtn').textContent = 'ساخت فایل ZIP';
        showModal('archiveExportModal');
      }
      async function startArchiveExport() {
        if (archiveExportRunning) return;
        archiveExportRunning = true;
        $('archiveExportStartBtn').disabled = true; $('archiveExportCancelBtn').disabled = true; $('archiveExportCloseBtn').disabled = true;
        $('archiveExportProgressWrap').classList.add('show');
        resetTransferProgress('archiveExportProgress');
        $('archiveExportProgressTitle').textContent = 'مرحلهٔ ۱ · جمع‌آوری فایل‌ها';
        $('archiveExportProgressFile').textContent = 'خواندن فهرست شخصیت‌ها و آرشیو…';
        $('archiveExportProgressLabel').textContent = 'در حال بررسی منابع ذخیره‌سازی…';
        let completed = false;
        try {
          const data = await collectArchiveData((done, total, label) => {
            if (total > 0) {
              const pct = Math.max(0, Math.min(95, 95 * done / total));
              $('archiveExportProgressBar').style.width = `${pct.toFixed(1)}%`;
              $('archiveExportPercent').textContent = `${faNumber(pct.toFixed(1))}٪`;
              $('archiveExportBytes').textContent = `${faNumber(done)} / ${faNumber(total)} فایل`;
              $('archiveExportProgressFile').textContent = `${faNumber(done)} از ${faNumber(total)} · ${label || 'فایل'}`;
            } else $('archiveExportProgressFile').textContent = label || 'در حال بررسی آرشیو…';
            $('archiveExportProgressLabel').textContent = 'در حال بررسی و آماده‌سازی اطلاعات برای ZIP…';
          });
          const videoCount = data.characterVideos.length + data.randomVideos.length + data.orphanVideos.length;
          const imageCount = data.characters.filter(c => c.image instanceof Blob).length;
          $('archiveExportCharacterCount').textContent = faNumber(data.characters.length);
          $('archiveExportImageCount').textContent = faNumber(imageCount);
          $('archiveExportVideoCount').textContent = faNumber(videoCount);
          const built = buildArchiveEntries(data);
          $('archiveExportSize').textContent = formatSize(built.totalBytes);
          const report = createTransferReporter('archiveExportProgress', built.totalBytes, 'ساخت آرشیو ZIP');
          report(0, `${faNumber(built.entries.length)} فایل · ${faNumber(imageCount)} عکس · ${faNumber(videoCount)} ویدئو`, 'مرحلهٔ ۲ · ساخت ZIP');
          $('archiveExportMessage').textContent = `در حال بسته‌بندی ${faNumber(imageCount)} عکس و ${faNumber(videoCount)} ویدئو. محتوای اصلی بدون تغییر باقی می‌ماند.`;
          const zipBlob = await createZipBlob(built.entries, (done, total, path) => {
            report(done, path || 'در حال پردازش فایل‌ها…', 'مرحلهٔ ۲ · محاسبه و ساخت ZIP');
            $('archiveExportProgressLabel').textContent = 'محاسبهٔ checksum در پردازش پس‌زمینه؛ صفحه هنگام ساخت آرشیو قابل استفاده می‌ماند.';
          });
          $('archiveExportProgressLabel').textContent = 'ZIP ساخته شد؛ در حال آماده‌سازی دانلود…';
          $('archiveExportProgressBar').style.width = '100%';
          $('archiveExportPercent').textContent = '۱۰۰٪';
          $('archiveExportEta').textContent = 'تمام شد';
          $('archiveExportBytes').textContent = `${formatTransferBytes(built.totalBytes)} / ${formatTransferBytes(built.totalBytes)}`;
          const url = URL.createObjectURL(zipBlob);
          const link = document.createElement('a');
          link.href = url; link.download = `Revayat_Full_Backup_${new Date().toISOString().replace(/[:.]/g,'-')}.zip`;
          link.style.display = 'none'; document.body.appendChild(link); link.click(); link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 180000);
          $('archiveExportStartBtn').textContent = 'آماده شد';
          $('archiveExportMessage').textContent = `بکاپ کامل آماده شد: ${faNumber(data.characters.length)} شخصیت، ${faNumber(imageCount)} عکس و ${faNumber(videoCount)} ویدئو. فایل اصلی برنامه دست‌نخورده باقی ماند.`;
          completed = true;
          showToast(`بکاپ کامل شامل ${faNumber(data.characters.length)} شخصیت، ${faNumber(imageCount)} عکس و ${faNumber(videoCount)} ویدئو آماده شد.`, 5000);
        } catch (error) {
          console.error('Full archive export failed:', error);
          $('archiveExportProgressLabel').textContent = 'ساخت بکاپ کامل نشد؛ اطلاعات اصلی دست‌نخورده باقی مانده‌اند.';
          showToast(explainError(error), 5500);
          $('archiveExportStartBtn').disabled = false; $('archiveExportStartBtn').textContent = 'تلاش دوباره';
        } finally {
          archiveExportRunning = false;
          $('archiveExportCancelBtn').disabled = false; $('archiveExportCloseBtn').disabled = false;
          if (!completed) $('archiveExportStartBtn').disabled = false;
        }
      }

      async function openPlayer(id, scope = 'character') {
        stopVideoPreview(); closeAllMenus();
        let video;

        // Android has one authoritative playback surface: NativeVideoPlayerActivity
        // (Media3 with LibVLC fallback). Never route local copies through the legacy
        // HTML <video> overlay or the localhost WebView streaming endpoint.
        if (androidNativePlaybackRequired) {
          try {
            const nativeDrive = window.__nativeArchiveDrive;
            if (!nativeDrive?.available || typeof nativeDrive.openNativeVideoPlayer !== 'function') {
              throw new Error('پلیر اصلی اندروید در دسترس نیست؛ برنامه را یک‌بار ببند و دوباره باز کن.');
            }
            // A user may delete the selected export folder outside VYRA while
            // this screen remains open. Reconcile SAF parent listings before the
            // selected URI is resolved; a removed copy then falls back to HDD.
            const previousLocalRevision = localVideoCopyIndexRevision;
            await refreshLocalVideoCopyIndex(true);
            if (localVideoCopyIndexRevision !== previousLocalRevision) {
              invalidateArchiveDataCaches();
              void refreshExternalDriveListViews(true);
            }
            video = await getVideo(id, scope);
            if (!video) throw new Error('فایل ویدئو پیدا نشد.');

            let currentUri = '';
            if (video.storageLocation === 'local' && video.localUri) {
              // SAF content URI is passed directly to Media3/LibVLC. No WebView URL,
              // Blob conversion, or dependency on the HDD is involved.
              currentUri = String(video.localUri);
            } else if (video.storageLocation === 'external' && video.relativePath) {
              if (!(await verifyExternalDrive())) throw new Error('هارد اکسترنال در دسترس نیست.');
              const {fileHandle} = await getExternalVideoFileHandle(video);
              currentUri = String(fileHandle?.uri || '');
            } else {
              throw new Error('نشانی پایدار فایل برای پلیر اصلی پیدا نشد. فهرست آرشیو را تازه‌سازی کن.');
            }
            if (!currentUri.startsWith('content://')) throw new Error('نشانی SAF ویدئو معتبر نیست.');

            const sourceQueue = scope === 'random'
              ? await getRandomVideos()
              : await getCharacterVideos(video.characterId);
            const queueRecords = (Array.isArray(sourceQueue) ? sourceQueue : []).filter(item =>
              item && (
                (item.storageLocation === 'local' && typeof item.localUri === 'string' && item.localUri.startsWith('content://')) ||
                (item.storageLocation === 'external' && typeof item.relativePath === 'string' && item.relativePath)
              )
            );
            if (!queueRecords.some(item => String(item.id) === String(video.id))) queueRecords.push(video);
            const selectedQueueIndex = Math.max(0, queueRecords.findIndex(item => String(item.id) === String(video.id)));
            const MAX_NATIVE_QUEUE = 80;
            const queueStart = Math.max(0, Math.min(selectedQueueIndex - 24, queueRecords.length - MAX_NATIVE_QUEUE));
            const boundedQueue = queueRecords.slice(queueStart, queueStart + MAX_NATIVE_QUEUE);
            const nativePlaylist = boundedQueue.map(item => ({
              id:String(item.id),
              title:String(item.name || 'VYRA Player'),
              ...(item.storageLocation === 'local' && item.localUri
                ? {uri:String(item.localUri)}
                : {relativePath:String(item.relativePath || '')})
            }));
            const nativeQueueIndex = Math.max(0, boundedQueue.findIndex(item => String(item.id) === String(video.id)));
            await nativeDrive.openNativeVideoPlayer(
              currentUri,
              video.name || 'VYRA Player',
              nativePlaylist,
              nativeQueueIndex
            );
            return;
          } catch (error) {
            // Deliberately fail closed on Android. Falling back to the retired web
            // player would make phone and HDD videos behave differently again.
            if (video?.storageLocation === 'local' && video?.localSourceKey) {
              await refreshLocalVideoCopyIndex(true).catch(() => {});
              if (!localVideoCopyIndex.has(video.localSourceKey)) {
                const restored = await getVideo(id, scope).catch(() => null);
                if (restored?.storageLocation === 'external') return openPlayer(id, scope);
              }
            }
            if (video?.storageLocation === 'external' || video?.hddStorageLocation === 'external') {
              const driveAvailable = await probeExternalDriveFast().catch(() => false);
              setExternalDriveUI(driveAvailable ? 'connected' : 'disconnected');
              if (!driveAvailable) void refreshExternalVideoListViews();
            }
            console.error('[VYRA] Native-only Android playback could not start:', error);
            showToast(error?.message || 'پخش با پلیر اصلی اندروید انجام نشد.', 6000);
            return;
          }
        }

        // Browser preview mode remains available outside Android. Android never
        // reaches this legacy HTML player path.
        let playbackObjectUrl = null;
        let playbackStreamToken = null;
        let playbackSource = '';
        try {
          video = await getVideo(id, scope);
          if (!video) return showToast('فایل ویدئو پیدا نشد.');
          const playbackBlob = await resolveVideoBlob(video);
          if (!(playbackBlob instanceof Blob)) return showToast('فایل ویدئو پیدا نشد.');
          video = {...video, blob:playbackBlob};
          playbackObjectUrl = URL.createObjectURL(playbackBlob);
          playbackSource = playbackObjectUrl;
        } catch (error) {
          if (playbackObjectUrl) URL.revokeObjectURL(playbackObjectUrl);
          return showToast(error?.message || 'برای پخش این ویدئو هارد را وصل کن.', 5500);
        }

        closePlayer(false);
        activePlayerRecord = video;
        activePlayerUrl = playbackObjectUrl;
        activePlayerStreamToken = playbackStreamToken;
        $('playerOverlayTitle').textContent = video.name;
        $('playerError').hidden = true;
        revealOnlyNextStageTap = false; playerScrubbing = false;
        const player = $('playerVideo');
        player.src = playbackSource;
        player.load();
        player.playbackRate = 1; player.muted = false; player.volume = 1;
        setPlaybackSpeed(1);
        $('playerStage').classList.remove('controls-hidden');
        $('playerModal').hidden = false; document.body.style.overflow = 'hidden';
        try { await player.play(); } catch (_) {}
        updatePlayState(); updateProgress();
      }
      function closePlayer(restoreScroll = true) {
        const modal = $('playerModal');
        if (modal.hidden && !activePlayerUrl && !activePlayerStreamToken) return;
        clearTimeout(playerControlsTimer);
        if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
        const player = $('playerVideo');
        player.pause(); player.removeAttribute('src'); player.load();
        if (activePlayerUrl) { URL.revokeObjectURL(activePlayerUrl); activePlayerUrl = null; }
        const streamToken = activePlayerStreamToken;
        activePlayerStreamToken = null;
        if (streamToken) {
          Promise.resolve(window.__nativeArchiveDrive?.releaseVideoStream?.(streamToken)).catch(error => {
            console.info('Native HDD playback stream cleanup failed:', error);
          });
        }
        activePlayerRecord = null; $('playerError').hidden = true; $('speedMenu').hidden = true;
        modal.hidden = true;
        if (restoreScroll) { document.body.style.overflow = ''; setTimeout(resumeVisibleVideoPreview, 180); }
      }
      window.addEventListener('focus', () => { if (!document.hidden) resumeVisibleVideoPreview(); });
      function setupPlayer() {
        const video = $('playerVideo'), stage = $('playerStage'), seekWrap = $('seekWrap'), progressBar = $('progressBar');
        $('playPauseBtn').addEventListener('click', () => { video.paused ? video.play().catch(() => {}) : video.pause(); showPlayerControls(); });
        $('bigPlay').addEventListener('click', () => { video.paused || video.ended ? video.play().catch(() => {}) : video.pause(); showPlayerControls(); });
        video.addEventListener('play', updatePlayState); video.addEventListener('pause', updatePlayState); video.addEventListener('ended', updatePlayState);
        video.addEventListener('timeupdate', updateProgress); video.addEventListener('loadedmetadata', () => { $('playerError').hidden = true; updateProgress(); });
        video.addEventListener('durationchange', updateProgress); video.addEventListener('seeked', updateProgress);
        video.addEventListener('error', () => { if (!$('playerModal').hidden) showPlayerMediaError(); });
        progressBar.addEventListener('pointerdown', () => { playerScrubbing = true; seekWrap.classList.add('is-scrubbing'); showPlayerControls(true); });
        progressBar.addEventListener('input', e => {
          if (video.duration) {
            video.currentTime = (Number(e.target.value) / 1000) * video.duration;
            progressBar.style.setProperty('--progress', `${Number(e.target.value) / 10}%`);
          }
          showPlayerControls(true);
        });
        const finishScrubbing = () => { if (!playerScrubbing) return; playerScrubbing = false; seekWrap.classList.remove('is-scrubbing'); showPlayerControls(); };
        window.addEventListener('pointerup', finishScrubbing);
        window.addEventListener('pointercancel', finishScrubbing);
        $('rewindBtn').addEventListener('click', () => { if (Number.isFinite(video.duration)) video.currentTime = Math.max(0, video.currentTime - 10); showPlayerControls(); });
        $('forwardBtn').addEventListener('click', () => { if (Number.isFinite(video.duration)) video.currentTime = Math.min(video.duration, video.currentTime + 10); showPlayerControls(); });
        $('muteBtn').addEventListener('click', () => {
          video.muted = !video.muted;
          $('muteIcon').innerHTML = video.muted ? '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m16 9 5 6m0-6-5 6"/>' : '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15 9a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12"/>';
          $('volumeRange').value = video.muted ? '0' : String(video.volume || 1);
          showPlayerControls();
        });
        $('volumeRange').addEventListener('input', e => {
          video.volume = Number(e.target.value); video.muted = video.volume === 0;
          $('muteIcon').innerHTML = video.muted ? '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m16 9 5 6m0-6-5 6"/>' : '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15 9a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12"/>';
          showPlayerControls();
        });
        $('speedBtn').addEventListener('click', () => { $('speedMenu').hidden = !$('speedMenu').hidden; if ($('speedMenu').hidden) showPlayerControls(); else showPlayerControls(true); });
        $('speedMenu').addEventListener('click', e => { const choice = e.target.closest('[data-speed]'); if (choice) setPlaybackSpeed(choice.dataset.speed); });
        $('fullscreenBtn').addEventListener('click', async () => {
          try {
            if (!document.fullscreenElement) await stage.requestFullscreen();
            else await document.exitFullscreen();
            showPlayerControls(true);
          } catch (_) { showToast('حالت تمام‌صفحه در دسترس نیست.'); }
        });
        $('closePlayer').addEventListener('click', () => closePlayer());
        $('playerModal').addEventListener('click', e => { if (e.target === $('playerModal')) closePlayer(); });
        stage.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') showPlayerControls(); });
        stage.addEventListener('pointerdown', e => {
          if (stage.classList.contains('controls-hidden') && (e.target === video || e.target === stage)) {
            revealOnlyNextStageTap = true; showPlayerControls(true);
          } else if (e.pointerType === 'touch' || e.pointerType === 'pen') showPlayerControls();
        }, {passive:true});
        stage.addEventListener('click', e => {
          if (revealOnlyNextStageTap) { revealOnlyNextStageTap = false; return; }
          if (e.target === video || e.target === stage) {
            if (stage.classList.contains('controls-hidden')) { showPlayerControls(true); return; }
            if (e.target === video) { video.paused ? video.play().catch(() => {}) : video.pause(); }
          }
        });
        stage.addEventListener('dblclick', e => {
          if (e.target !== video) return;
          const rect = stage.getBoundingClientRect();
          const delta = e.clientX - rect.left < rect.width / 2 ? -10 : 10;
          video.currentTime = Math.max(0, Math.min(video.duration || Infinity, video.currentTime + delta));
          showPlayerControls();
        });
        $('retryPlayerBtn')?.addEventListener('click', () => {
          const player = $('playerVideo');
          $('playerError').hidden = true;
          try { player.load(); player.play().catch(() => {}); } catch (_) {}
        });
        $('shareOriginalVideoBtn').addEventListener('click', () => shareVideoRecord(activePlayerRecord));
        $('downloadOriginalVideoBtn').addEventListener('click', () => downloadVideoRecord(activePlayerRecord));
      }

      async function readImageDimensions(blob) {
        if (!blob) return {imageWidth:0,imageHeight:0,imageRatio:1.55};
        const url = URL.createObjectURL(blob);
        try {
          const img = new Image();
          await new Promise(res => {
            img.onload = res;
            img.onerror = res;
            img.src = url;
          });
          return {
            imageWidth: img.naturalWidth || 0,
            imageHeight: img.naturalHeight || 0,
            imageRatio: img.naturalHeight ? img.naturalWidth / img.naturalHeight : 1.55
          };
        } catch (_) {
          return {imageWidth:0,imageHeight:0,imageRatio:1.55};
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      async function handleCharacterSubmit(event) {
        event.preventDefault();
        if (characterSaveInProgress) return;
        const name = $('characterNameInput').value.trim();
        if (!name) return showToast('اسم شخصیت رو وارد کن.');

        const btn = $('saveCharacterBtn');
        const input = $('characterImageInput');
        const nameInput = $('characterNameInput');
        characterSaveInProgress = true;
        btn.disabled = true;
        if (input) input.disabled = true;
        nameInput.disabled = true;
        let newImagePath = '';
        let characterRecordSaved = false;
        try {
          // The image-picker handler may still be snapshotting the selected file.
          // Wait for that one-time read so a submit cannot race image preparation.
          const pendingImage = selectedImageSnapshotPromise;
          if (pendingImage) await pendingImage;
          if (selectedImageSnapshotError) throw selectedImageSnapshotError;
          const imageToSave = selectedImage;
          if (!imageToSave && !editingCharacterId && !existingCharacterImage) {
            throw new Error('اول عکس شخصیت رو از گالری انتخاب کن.');
          }

          await ensureStorage();
          if (!(await verifyExternalDrive())) throw new Error('برای ذخیرهٔ شخصیت، هارد را از تب هارد دوباره وصل کن. اطلاعاتی در حافظهٔ گوشی ذخیره نمی‌شود.');
          const now = Date.now();
          const id = editingCharacterId || makeId();
          const old = editingCharacterId ? await getCharacter(editingCharacterId) : null;
          if (editingCharacterId && !old) throw new Error('اطلاعات شخصیت خوانده نشد؛ هیچ داده‌ای تغییر نکرد.');
          const wasOpenDetail = Boolean(old && activeCharacterId === id);
          let record = {...(old || {}), id, name, videoCount:Number(old?.videoCount || 0), createdAt:old?.createdAt || now, updatedAt:now};
          if (imageToSave) {
            const permission = await externalDriveHandle?.queryPermission?.({mode:'readwrite'});
            if (permission && permission !== 'granted') throw new Error('اجازهٔ نوشتن روی هارد منقضی شده است؛ از تب هارد دوباره اتصال و اجازه را تأیید کن.');
            // imageToSave is a detached in-memory Blob, not a temporary Android
            // content-provider File reference.
            const image = imageToSave;
            const dimensions = await readImageDimensions(image);
            newImagePath = await writeExternalCharacterImage(image, id, name);
            record = {...record, image:null, imageStorageLocation:'external', imageRelativePath:newImagePath,
              imageMimeType:image.type || 'image/jpeg', imageSize:image.size, ...dimensions};
          } else if (old?.imageStorageLocation === 'external') {
            record.image = null;
          } else {
            throw new Error('عکس این شخصیت روی هارد موجود نیست؛ دوباره آن را انتخاب کن.');
          }

          // Commit the metadata only after the new image file has closed successfully.
          await saveCharacter(record);
          characterRecordSaved = true;

          // Remove the previous image only after the new manifest entry is durable.
          if (old?.imageStorageLocation === 'external' && imageToSave && old.imageRelativePath && old.imageRelativePath !== newImagePath) {
            try { await removeExternalCharacterImage(old); }
            catch (cleanupError) { console.warn('Old external profile image could not be removed:', cleanupError); }
          }

          const saved = await getCharacter(id);
          if (!saved || saved.name !== name || saved.imageStorageLocation !== 'external' || !saved.imageRelativePath) {
            throw new Error('ثبت شخصیت در فهرست هارد تأیید نشد؛ عکس اصلی حفظ شده است. دوباره تلاش کن.');
          }
          if (saved.imageStorageLocation === 'external') {
            try { await hydrateCharacterImage(saved); }
            catch (hydrateError) { console.info('Saved profile image will hydrate on the next view refresh:', hydrateError); }
          }
          if (old && imageToSave) releaseImageUrl(id);
          hideModal('characterModal'); clearPreviewUrl();
          selectedImage = null; selectedImageSnapshotError = null; selectedImageSnapshotPromise = null;
          editingCharacterId = null; existingCharacterImage = null;
          if (wasOpenDetail) {
            activeCharacterRecord = saved;
            updateCharacterDetailHeader(saved, saved.videoCount);
            await renderVideos();
          } else await renderHome(true);
          persistAppLocation();
          showToast(old ? `تغییرات «${name}» ذخیره شد.` : `«${name}» با موفقیت روی هارد ذخیره شد.`);
        } catch (error) {
          // The new unique image is safe to remove only if the manifest commit
          // did not succeed. Never touch the previous/current profile image.
          if (newImagePath && !characterRecordSaved) {
            try {
              const parts = newImagePath.split('/').filter(Boolean);
              let directory = await getExternalDriveWorkspace(false);
              for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part, {create:false});
              await directory.removeEntry(parts[parts.length - 1]);
            } catch (_) {}
          }
          console.error('handleCharacterSubmit failed:', error);
          showToast(explainError(error), 6000);
        } finally {
          characterSaveInProgress = false;
          btn.disabled = false;
          if (input) input.disabled = false;
          nameInput.disabled = false;
          $('saveCharacterBtnLabel').textContent = editingCharacterId ? 'ذخیره تغییرات' : 'اضافه کردن شخصیت';
        }
      }

      $('toolbarAddCharacter').addEventListener('click', () => openCharacterModal());
      $('backHome').addEventListener('click', showHome);
      $('topbarAddVideo').addEventListener('click', () => openVideoModal('character'));
      $('toolbarAddRandomVideo').addEventListener('click', () => openVideoModal('random'));
      $('charactersTabBtn').addEventListener('click', () => setHomeTab('characters'));
      $('randomVideosTabBtn').addEventListener('click', () => setHomeTab('random'));
      $('studioTabBtn')?.addEventListener('click', () => setHomeTab('studio'));
      $('themeToggleBtn')?.addEventListener('click', toggleTheme);
      $('dockPlusBtn')?.addEventListener('click', () => {
        if (!$('detailView').classList.contains('hidden-view')) openVideoModal('character');
        else if (activeHomeTab === 'random') openVideoModal('random');
        else openCharacterModal();
        setTimeout(() => window.ArchiveRefractiveDock?.select(activeHomeTab), 420);
      });
      $('searchClearBtn')?.addEventListener('click', () => { $('searchInput').value = ''; $('searchInput').dispatchEvent(new Event('input')); });
      $('randomSearchClearBtn')?.addEventListener('click', () => { $('randomVideoSearch').value = ''; $('randomVideoSearch').dispatchEvent(new Event('input')); });
      document.querySelectorAll('[data-character-sort]').forEach(btn => {
        btn.addEventListener('click', () => {
          characterSortMode = btn.dataset.characterSort || 'newest';
          document.querySelectorAll('[data-character-sort]').forEach(node => node.classList.toggle('is-active', node === btn));
          renderHome();
        });
      });
      $('characterMoreBtn').addEventListener('click', e => { e.stopPropagation(); toggleCharacterMenu(); });
      $('randomVideoMoreBtn').addEventListener('click', e => { e.stopPropagation(); toggleRandomVideoMenu(); });
      $('toggleMobilePreviewBtn').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); toggleMobilePreviewPreference(); });
      $('toggleRandomMobilePreviewBtn').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); toggleMobilePreviewPreference(); });
      $('toggleRandomVideoSortBtn').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); toggleRandomVideoSort(); });
      $('editCharacterBtn').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); closeCharacterMenu(); openEditCharacter(); });
      $('deleteCharacterBtn').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); closeCharacterMenu(); removeCharacter(); });
      $('exportArchiveBtn').addEventListener('click', openArchiveExportDialog);
      $('connectExternalDriveBtn').addEventListener('click', connectExternalDrive);
      $('refreshArchiveStatsBtn')?.addEventListener('click', () => refreshArchiveMetrics(true));
      window.addEventListener('focus', () => { if (!document.hidden) void verifyExternalDrive().then(() => refreshExternalDriveListViews()); });
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void verifyExternalDrive().then(() => refreshExternalDriveListViews());
        else stopVideoPreview();
      });
      $('archiveExportStartBtn').addEventListener('click', startArchiveExport);
      $('exportCharacterVideosMenuBtn').addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation();
        closeCharacterMenu();
        openCharacterVideosExportDialog();
      });
      $('characterExportStartBtn').addEventListener('click', startCharacterVideosExport);
      $('searchInput').addEventListener('input', () => {
        clearTimeout(homeSearchTimer);
        homeSearchTimer = setTimeout(() => { homeSearchTimer = null; renderHome(); }, 110);
      });
      $('randomVideoSearch').addEventListener('input', () => {
        clearTimeout(randomSearchTimer);
        randomSearchTimer = setTimeout(() => { randomSearchTimer = null; renderRandomVideos(); }, 110);
      });
      $('characterGrid').addEventListener('click', e => { const card = e.target.closest('[data-character-id]'); if (card) openCharacter(card.dataset.characterId); });
      $('characterGrid').addEventListener('keydown', e => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const card = e.target.closest('[data-character-id]');
        if (!card) return;
        e.preventDefault();
        openCharacter(card.dataset.characterId);
      });
      if (window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) {
        let sheenRaf = 0;
        let lastSheenTarget = null;
        let lastSheenX = 0;
        let lastSheenY = 0;
        document.addEventListener('pointermove', e => {
          if (e.pointerType !== 'mouse') return;
          const card = e.target.closest?.('.character-card, .video-card .video-preview-media');
          if (!card) return;
          lastSheenTarget = card;
          lastSheenX = e.clientX;
          lastSheenY = e.clientY;
          if (sheenRaf) return;
          sheenRaf = requestAnimationFrame(() => {
            sheenRaf = 0;
            if (!lastSheenTarget?.isConnected) return;
            const rect = lastSheenTarget.getBoundingClientRect();
            const px = ((lastSheenX - rect.left) / Math.max(1, rect.width)) * 100;
            const py = ((lastSheenY - rect.top) / Math.max(1, rect.height)) * 100;
            lastSheenTarget.style.setProperty('--mx', `${px.toFixed(1)}%`);
            lastSheenTarget.style.setProperty('--my', `${py.toFixed(1)}%`);
          });
        }, {passive:true});
      }
      function handleVideoCardListClick(event) {
        const trigger = event.target.closest('[data-video-menu-trigger]');
        if (trigger) {
          event.preventDefault(); event.stopPropagation();
          const menu = trigger.closest('.video-card-menu-wrap')?.querySelector('.video-card-action-menu');
          const shouldOpen = Boolean(menu?.hidden);
          closeAllMenus();
          if (shouldOpen && menu) { menu.hidden = false; trigger.setAttribute('aria-expanded','true'); }
          return;
        }
        const save = event.target.closest('[data-save-video]');
        if (save) { event.preventDefault(); event.stopPropagation(); closeAllMenus(); saveVideoFromCard(save.dataset.saveVideo, save.dataset.videoScope); return; }
        const rename = event.target.closest('[data-rename-video]');
        if (rename) { event.preventDefault(); event.stopPropagation(); openRenameVideoModal(rename.dataset.renameVideo, rename.dataset.videoScope); return; }
        const remove = event.target.closest('[data-delete-video]');
        if (remove) { event.preventDefault(); event.stopPropagation(); askDeleteVideo(remove.dataset.deleteVideo, remove.dataset.videoScope); return; }
        const play = event.target.closest('[data-play-video]');
        if (play) openPlayer(play.dataset.playVideo, play.dataset.videoScope);
      }
      $('videoList').addEventListener('click', handleVideoCardListClick);
      $('randomVideoGrid').addEventListener('click', handleVideoCardListClick);
      document.addEventListener('click', event => {
        if (!event.target.closest?.('.more-wrap,.home-more-wrap,.video-card-menu-wrap')) closeAllMenus();
      });
      document.querySelectorAll('[data-close]').forEach(btn => btn.addEventListener('click', () => hideModal(btn.dataset.close)));
      document.querySelectorAll('.modal-backdrop').forEach(backdrop => backdrop.addEventListener('click', event => { if (event.target === backdrop && !addingVideos) hideModal(backdrop.id); }));
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          closeAllMenus();
          for (const id of ['archiveExportModal','characterExportModal','videoSaveModal','videoDeleteConfirmModal','videoRenameModal','characterModal','videoModal']) {
            if (!$(id).hidden) { hideModal(id); return; }
          }
          if (!$('playerModal').hidden) closePlayer();
        }
      });
      $('characterImageInput').addEventListener('change', async event => {
        const file = event.target.files?.[0];
        if (!file) return;
        const token = ++imageSelectionRevision;
        selectedImage = null;
        selectedImageSnapshotError = null;
        if (file.size > MAX_IMAGE_SIZE) {
          selectedImageSnapshotError = new Error('حجم عکس انتخاب‌شده زیاد است؛ عکس کم‌حجم‌تری انتخاب کن.');
          event.target.value = '';
          showToast(selectedImageSnapshotError.message);
          return;
        }
        const button = $('saveCharacterBtn');
        const label = $('saveCharacterBtnLabel');
        if (!characterSaveInProgress) button.disabled = true;
        label.textContent = 'در حال آماده‌سازی عکس…';
        clearPreviewUrl();
        $('imageDropZone').classList.remove('has-image');

        const task = (async () => {
          const snapshot = await materializeImageBlob(file, file.type || 'image/jpeg');
          if (token !== imageSelectionRevision) return null;
          selectedImage = snapshot;
          previewUrl = URL.createObjectURL(snapshot);
          $('characterImagePreview').src = previewUrl;
          $('imageDropZone').classList.add('has-image');
          return snapshot;
        })();
        selectedImageSnapshotPromise = task;
        try {
          await task;
        } catch (error) {
          if (token === imageSelectionRevision) {
            selectedImageSnapshotError = error;
            selectedImage = null;
            console.error('Profile image snapshot failed:', error);
            showToast(explainError(error), 5500);
          }
        } finally {
          if (token === imageSelectionRevision) {
            if (selectedImageSnapshotPromise === task) selectedImageSnapshotPromise = null;
            if (!characterSaveInProgress) {
              button.disabled = false;
              label.textContent = editingCharacterId ? 'ذخیره تغییرات' : 'اضافه کردن شخصیت';
            }
          }
        }
      });
      $('characterForm').addEventListener('submit', handleCharacterSubmit);
      let nativeVideoPickerInFlight = false;
      $('videoFilesInput').addEventListener('click', event => {
        if (!window.__nativeArchiveDrive?.available) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (nativeVideoPickerInFlight || addingVideos) return;
        nativeVideoPickerInFlight = true;
        (async () => {
          try {
            const selection = await window.__nativeArchiveDrive.pickVideoFiles();
            if (!selection?.cancelled && selection?.files?.length) {
              await addNativeVideoFiles(selection.files, videoAddTarget);
            }
          } catch (error) {
            if (error?.name !== 'AbortError') {
              console.error('Native video picker failed:', error);
              showToast(error?.message || 'بازکردن انتخاب‌گر ویدئو ناموفق بود.', 5000);
            }
          } finally {
            nativeVideoPickerInFlight = false;
            $('videoFilesInput').value = '';
          }
        })();
      }, true);
      $('videoFilesInput').addEventListener('change', event => addVideos(event.target.files, videoAddTarget));
      $('videoRenameForm').addEventListener('submit', handleVideoRename);
      $('confirmVideoDeleteBtn').addEventListener('click', confirmVideoDelete);

      async function restoreAppLocation() {
        const saved = readAppLocation();
        restoringAppLocation = true;
        tabScrollPositions = sanitizeTabScrollPositions(saved?.scrollPositions);
        activeHomeTab = saved?.tab || 'characters';
        // Migrate the previous single-window scroll value into the last active
        // destination once. Newer saves always carry independent pane offsets.
        if (!saved?.scrollPositions) {
          const legacyY = saved?.view === 'detail'
            ? (saved?.detailScrollY || saved?.scrollY || 0)
            : (saved?.scrollY || 0);
          if (saved?.view === 'detail' && saved?.characterId != null) {
            tabScrollPositions.details[String(saved.characterId)] = Math.max(0, Number(legacyY) || 0);
          } else {
            tabScrollPositions.home[activeHomeTab] = Math.max(0, Number(legacyY) || 0);
          }
        }
        activeCharacterId = null;
        activeCharacterRecord = null;
        suspendedDetailScrollY = saved?.detailScrollY || (saved?.view === 'detail' ? saved?.scrollY || 0 : 0);
        setCachedViewVisible($('detailView'), false);
        setCachedViewVisible($('homeView'), true);
        updateHomeTabsUI();

        if (activeHomeTab === 'random') await renderRandomVideos(true);
        else if (activeHomeTab === 'studio') syncStudioMetrics();
        else if (!saved?.characterId) await renderHome();

        let restoredSavedDetail = false;
        if (saved?.characterId) {
          let restoredCharacter = false;
          try {
            const character = await getCharacter(saved.characterId);
            if (character) {
              restoredCharacter = true;
              activeCharacterId = String(character.id);
              activeCharacterRecord = character;
              const shouldShowDetail = saved?.view === 'detail' || activeHomeTab === 'characters';
              if (shouldShowDetail) {
                restoredSavedDetail = true;
                activeHomeTab = 'characters';
                updateHomeTabsUI();
                setCachedViewVisible($('homeView'), false);
                setCachedViewVisible($('detailView'), true);
                updateCharacterDetailHeader(character, character.videoCount || 0);
                await renderVideos();
              }
            }
          } catch (error) {
            console.warn('Saved character context could not be restored:', error);
          }
          // A stale phone-side character ID must never leave the first screen empty
          // after the legacy archive has been purged or a new HDD is selected.
          if (!restoredCharacter) {
            activeCharacterId = null;
            activeCharacterRecord = null;
            if (activeHomeTab === 'characters') await renderHome(true);
          }
        }
        if (activeHomeTab === 'studio') void refreshArchiveMetrics();
        const restoredContext = restoredSavedDetail && activeCharacterId != null
          ? { type: 'detail', id: String(activeCharacterId) }
          : { type: 'home', tab: activeHomeTab };
        const legacyFallbackY = saved?.view === 'detail'
          ? (restoredSavedDetail ? (saved?.detailScrollY || saved?.scrollY || 0) : 0)
          : (saved?.scrollY || 0);
        const restoreY = getTabScrollPosition(restoredContext, legacyFallbackY);
        restoreScrollPosition(restoreY, restoredContext);
      }

      async function init() {
        try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; } catch (_) {}
        purgeLegacyDeviceContent();
        initializeTheme();
        initializeArchiveDisclosure();
        // The legacy HTML player is browser-only. On Android we do not even
        // initialize its controls/listeners; all full playback is NativeVideoPlayerActivity.
        if (!androidNativePlaybackRequired) setupPlayer();
        try {
          const mode = await ensureStorage();
          await loadMobilePreviewPreference();
          if (mode === 'indexeddb') await enablePersistentStorage();
          await initializeExternalDrive();
          startExternalDriveMonitor();
          await restoreAppLocation();
          if (activeHomeTab === 'studio') await refreshArchiveMetrics(true);
        } catch (error) { showToast(explainError(error), 4500); }
        $('liquidDock')?.classList.remove('is-condensed');
        requestAnimationFrame(() => syncDockIndicator());
        window.addEventListener('resize', () => syncDockIndicator(), {passive:true});
        let appScrollSaveTimer = 0;
        const queueAppScrollSave = () => {
          clearTimeout(appScrollSaveTimer);
          appScrollSaveTimer = window.setTimeout(scheduleAppLocationSave, 140);
        };
        // Every view owns its scrollport. The document itself never scrolls,
        // so the header, glass dock and wallpaper cannot drift with the content.
        const scrollHostTabs = {
          charactersPane: 'characters', randomVideosPane: 'random', studioPane: 'studio'
        };
        ['charactersPane','randomVideosPane','studioPane','detailView'].forEach(id => {
          const host = $(id);
          if (!host) return;
          host.addEventListener('scroll', () => {
            // Hidden panes may emit a scroll event when content-visibility skips
            // their descendants. Never let that overwrite the saved user offset.
            if (host.hidden || host.inert) return;
            const context = id === 'detailView'
              ? (activeCharacterId != null ? {type:'detail', id:String(activeCharacterId)} : null)
              : {type:'home', tab:scrollHostTabs[id]};
            if (context) captureTabScrollPosition(context, host.scrollTop || 0);
            queueAppScrollSave();
          }, {passive:true});
          host.addEventListener('scrollend', () => {
            clearTimeout(appScrollSaveTimer);
            scheduleAppLocationSave();
          }, {passive:true});
        });
        window.addEventListener('pagehide', () => {
          clearTimeout(locationSaveTimer);
          persistAppLocation();
        });
        window.addEventListener('beforeunload', () => {
          clearTimeout(locationSaveTimer);
          persistAppLocation();
        });
      }
      init();
    })();

