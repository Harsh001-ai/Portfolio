/**
 * ==============================================================================
 * PROGRESSIVE HERO CANVAS SEQUENCE & SYNCHRONIZED STORYTELLING ENGINE
 * ==============================================================================
 * - Instant first paint: Frame 001 + hero typography + CTAs render immediately
 * - Non-blocking progressive streaming: keyframes first (every 4th), then backfill
 * - Nearest-loaded frame fallback so scrubbing works smoothly before 100% cached
 * - Lerped 60 FPS requestAnimationFrame interpolation with idle-stop
 * - Capped devicePixelRatio (max 2) + lightweight mobile / reduced-motion fallback
 * - Subtle in-HUD micro loading indicator that fades out once complete
 * ==============================================================================
 */

(function () {
  'use strict';

  const storyData = window.PORTFOLIO_DATA ? window.PORTFOLIO_DATA.heroStory : null;
  if (!storyData) {
    console.error('heroStory configuration not found in PORTFOLIO_DATA.');
    return;
  }

  // DOM Elements
  const container = document.getElementById('heroScrollContainer');
  const canvas = document.getElementById('heroSequenceCanvas');
  if (!canvas || !container) return;

  const ctx = canvas.getContext('2d');
  const streamStatus = document.getElementById('heroStreamStatus');
  const streamLabel = document.getElementById('heroStreamLabel');
  const streamFill = document.getElementById('heroStreamFill');
  const hudFrame = document.getElementById('hudFrame');
  const hudScrub = document.getElementById('hudScrub');

  // Narrative Panel DOM Elements
  const chapterIndexLabel = document.getElementById('chapterIndexLabel');
  const chapterEyebrowText = document.getElementById('chapterEyebrowText');
  const chapterTitle = document.getElementById('chapterTitle');
  const chapterDesc = document.getElementById('chapterDesc');
  const chapterTelemetry = document.getElementById('chapterTelemetry');
  const chapterJumpNav = document.getElementById('chapterJumpNav');
  const scrollCue = document.getElementById('heroScrollCue');
  const progressSegments = document.querySelectorAll('.progress-segment-fill');

  // Accessibility, Mobile & Connection Checks
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const saveData = Boolean(conn && conn.saveData);
  const isMobile = window.innerWidth < 768;
  const isLowPower = isMobile || saveData || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4);

  const TOTAL_FRAMES = storyData.totalFrames || 240;
  const staticOnly = prefersReducedMotion || saveData;
  const frameStep = staticOnly ? TOTAL_FRAMES : (isLowPower ? 2 : 1);
  const CONCURRENCY = isMobile ? 4 : 6;

  // Sparse Cache indexed by real frame number (1..TOTAL_FRAMES)
  const frameCache = new Array(TOTAL_FRAMES + 1);
  const frameLoaded = new Uint8Array(TOTAL_FRAMES + 1);
  const loadQueue = [];
  let totalScheduled = 0;
  let totalCompleted = 0;
  let inFlight = 0;

  // Animation & Interpolation State
  let targetFrame = 1;
  let displayFrame = 1;
  let lastDrawnFrame = -1;
  let activeChapterId = null;
  let animRafId = null;
  let scrollRafId = null;
  let titleSwapTimer = null;
  let descSwapTimer = null;

  function getFrameUrl(frameNum) {
    const padded = String(frameNum).padStart(3, '0');
    return `${storyData.folderPath}/${storyData.filePrefix}${padded}${storyData.fileExt}`;
  }

  // Build progressive wave order: Frame 1 -> every 4th keyframe -> remaining frames
  function buildLoadOrder() {
    if (staticOnly) {
      return [1];
    }

    const seen = new Set();
    const order = [];
    const add = (n) => {
      if (n >= 1 && n <= TOTAL_FRAMES && !seen.has(n)) {
        seen.add(n);
        order.push(n);
      }
    };

    // Wave 0: Frame 001 (instant first paint) + final frame
    add(1);
    add(TOTAL_FRAMES);

    // Wave 1: every 4th keyframe across the timeline for rapid smooth scrubbing
    for (let i = 5; i < TOTAL_FRAMES; i += 4) {
      add(i);
    }

    // Wave 2: backfill in-between frames respecting device frameStep
    for (let i = 1 + frameStep; i < TOTAL_FRAMES; i += frameStep) {
      add(i);
    }

    return order;
  }

  // Find exact frame or closest already-loaded neighbor
  function findNearestLoaded(desired) {
    const n = Math.min(TOTAL_FRAMES, Math.max(1, Math.round(desired)));
    if (frameLoaded[n] && frameCache[n]) return n;

    for (let delta = 1; delta < TOTAL_FRAMES; delta++) {
      const prev = n - delta;
      if (prev >= 1 && frameLoaded[prev] && frameCache[prev]) return prev;
      const next = n + delta;
      if (next <= TOTAL_FRAMES && frameLoaded[next] && frameCache[next]) return next;
    }
    return 0;
  }

  function drawFrame(img) {
    if (!img || !img.complete || img.naturalWidth === 0) return;

    const cw = canvas.width;
    const ch = canvas.height;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;

    ctx.clearRect(0, 0, cw, ch);

    const scale = Math.min(cw / iw, ch / ih);
    const w = iw * scale;
    const h = ih * scale;
    const x = (cw - w) / 2;
    const y = (ch - h) / 2;

    ctx.drawImage(img, x, y, w, h);
  }

  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const stage = canvas.parentElement;
    const w = stage ? stage.clientWidth : window.innerWidth;
    const h = stage ? stage.clientHeight : window.innerHeight;

    if (w === 0 || h === 0) return;

    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);

    const frameToDraw = findNearestLoaded(displayFrame);
    if (frameToDraw) {
      drawFrame(frameCache[frameToDraw]);
      lastDrawnFrame = frameToDraw;
    }
  }

  function renderFrameNumber(desired) {
    const actual = findNearestLoaded(desired);
    if (!actual) return;

    if (actual !== lastDrawnFrame) {
      drawFrame(frameCache[actual]);
      lastDrawnFrame = actual;
    }

    if (hudFrame) {
      hudFrame.textContent = `FRAME ${String(actual).padStart(3, '0')} / ${TOTAL_FRAMES}`;
    }
  }

  // Smooth lerped 60 FPS animation loop (stops automatically when settled)
  function startAnimLoop() {
    if (animRafId !== null) return;

    const tick = () => {
      const diff = targetFrame - displayFrame;
      if (Math.abs(diff) < 0.08) {
        displayFrame = targetFrame;
        renderFrameNumber(displayFrame);
        animRafId = null;
        return;
      }

      displayFrame += diff * 0.22;
      renderFrameNumber(displayFrame);
      animRafId = requestAnimationFrame(tick);
    };

    animRafId = requestAnimationFrame(tick);
  }

  // Update non-blocking in-HUD stream progress indicator
  function updateStreamIndicator() {
    if (!streamStatus) return;

    if (staticOnly || totalScheduled <= 1) {
      streamStatus.classList.add('done');
      return;
    }

    const pct = Math.min(100, Math.round((totalCompleted / totalScheduled) * 100));
    if (streamLabel) streamLabel.textContent = `SYNC ${pct}%`;
    if (streamFill) streamFill.style.width = `${pct}%`;

    if (totalCompleted >= totalScheduled) {
      setTimeout(() => {
        streamStatus.classList.add('done');
      }, 350);
    }
  }

  // Progressive concurrent frame streamer
  function pumpQueue() {
    while (inFlight < CONCURRENCY && loadQueue.length > 0) {
      const frameNum = loadQueue.shift();
      inFlight++;

      const img = new Image();
      img.decoding = 'async';

      const finish = (ok) => {
        inFlight--;
        totalCompleted++;
        if (ok) {
          frameCache[frameNum] = img;
          frameLoaded[frameNum] = 1;

          // Instant paint for Frame 001 or if this newly loaded frame is closer to current target
          if (frameNum === 1 || Math.abs(frameNum - displayFrame) < Math.abs(lastDrawnFrame - displayFrame)) {
            renderFrameNumber(displayFrame);
          }
        }
        updateStreamIndicator();
        pumpQueue();
      };

      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      img.src = getFrameUrl(frameNum);
    }
  }

  /*
   * ==============================================================================
   * SYNCHRONIZED NARRATIVE CHAPTER ENGINE
   * ==============================================================================
   */
  function updateNarrative(progress) {
    const chapters = storyData.chapters;
    let currentChapter = chapters[0];

    for (let i = 0; i < chapters.length; i++) {
      if (progress >= chapters[i].startProgress && progress <= chapters[i].endProgress) {
        currentChapter = chapters[i];
        break;
      }
    }
    if (progress >= 0.99) {
      currentChapter = chapters[chapters.length - 1];
    }

    // Update segmented progress bars
    if (progressSegments && progressSegments.length === chapters.length) {
      chapters.forEach((ch, idx) => {
        const seg = progressSegments[idx];
        if (!seg) return;

        if (progress >= ch.endProgress) {
          seg.style.width = '100%';
        } else if (progress < ch.startProgress) {
          seg.style.width = '0%';
        } else {
          const span = ch.endProgress - ch.startProgress;
          const local = (progress - ch.startProgress) / span;
          seg.style.width = `${Math.min(Math.max(local * 100, 0), 100)}%`;
        }
      });
    }

    // Animate chapter text swap only on actual change
    if (currentChapter.id !== activeChapterId) {
      const isInitial = activeChapterId === null;
      activeChapterId = currentChapter.id;

      if (!isInitial && window.AV_SOUND && window.AV_SOUND.isEnabled()) {
        window.AV_SOUND.playChapterChime(parseInt(currentChapter.number, 10));
      }

      if (chapterIndexLabel) chapterIndexLabel.textContent = currentChapter.indexLabel;
      if (chapterEyebrowText) chapterEyebrowText.textContent = currentChapter.eyebrow;
      if (chapterTelemetry) chapterTelemetry.textContent = currentChapter.annotation;

      // Render heading with explicit space before line break for clean SR/SEO/copy-paste
      const applyTitle = () => {
        if (!chapterTitle) return;
        const lines = currentChapter.title.split('\n').map(s => s.trim()).filter(Boolean);
        chapterTitle.innerHTML = lines.join(' <br>');
      };

      if (isInitial) {
        applyTitle();
        if (chapterDesc) chapterDesc.textContent = currentChapter.description;
      } else {
        if (chapterTitle) {
          chapterTitle.classList.add('switching');
          clearTimeout(titleSwapTimer);
          titleSwapTimer = setTimeout(() => {
            applyTitle();
            chapterTitle.classList.remove('switching');
          }, 130);
        }
        if (chapterDesc) {
          chapterDesc.classList.add('switching');
          clearTimeout(descSwapTimer);
          descSwapTimer = setTimeout(() => {
            chapterDesc.textContent = currentChapter.description;
            chapterDesc.classList.remove('switching');
          }, 130);
        }
      }

      // Active jump button
      if (chapterJumpNav) {
        chapterJumpNav.querySelectorAll('.chapter-jump-btn').forEach((btn, idx) => {
          btn.classList.toggle('active', chapters[idx].id === currentChapter.id);
        });
      }

      // Subtle scroll cue visibility at the end of hero
      if (scrollCue) {
        scrollCue.style.opacity = progress >= 0.9 ? '0.45' : '';
      }
    }
  }

  function handleScroll() {
    if (scrollRafId !== null) return;

    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;

      const rect = container.getBoundingClientRect();
      const scrollDistance = container.offsetHeight - window.innerHeight;
      if (scrollDistance <= 0) return;

      const progress = Math.min(Math.max(-rect.top / scrollDistance, 0), 1);

      if (hudScrub) {
        hudScrub.textContent = `SCRUB ${Math.round(progress * 100)}%`;
      }

      updateNarrative(progress);

      if (!staticOnly) {
        targetFrame = 1 + progress * (TOTAL_FRAMES - 1);
        startAnimLoop();
      }
    });
  }

  function initChapterJumps() {
    if (!chapterJumpNav) return;

    const chapters = storyData.chapters;
    chapterJumpNav.innerHTML = chapters.map((ch, idx) => `
      <button type="button" class="chapter-jump-btn ${idx === 0 ? 'active' : ''}" data-chapter-index="${idx}" title="Jump to ${ch.eyebrow}" aria-label="Jump to Chapter ${ch.number}">
        ${ch.number}
      </button>
    `).join('');

    chapterJumpNav.querySelectorAll('.chapter-jump-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.getAttribute('data-chapter-index'), 10);
        const targetProgress = chapters[idx].startProgress + 0.02;
        const scrollDistance = container.offsetHeight - window.innerHeight;
        const targetScrollY = container.offsetTop + (scrollDistance * targetProgress);

        window.scrollTo({
          top: targetScrollY,
          behavior: 'smooth'
        });
      });
    });
  }

  // BOOT IMMEDIATELY (non-blocking — never locks scroll)
  resizeCanvas();
  initChapterJumps();
  updateNarrative(0);

  if (!staticOnly) {
    window.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();
  } else if (streamStatus) {
    streamStatus.classList.add('done');
  }

  const onResize = () => {
    resizeCanvas();
    if (!staticOnly) handleScroll();
  };
  window.addEventListener('resize', onResize, { passive: true });
  window.addEventListener('orientationchange', onResize, { passive: true });

  // Stream Frame 001 immediately, then progressive waves in background
  const order = buildLoadOrder();
  totalScheduled = order.length;
  order.forEach((n) => loadQueue.push(n));
  pumpQueue();
})();
