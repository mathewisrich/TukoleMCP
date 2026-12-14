// Progressive enhancement for the Tukole CRT website.
// Zero network requests, zero trackers. Everything works with JavaScript turned off.

(() => {
  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = reducedMotionQuery.matches;

  // 1. CRT Topbar Clock
  const clockEl = document.getElementById("os-clock");
  if (clockEl) {
    const tick = () => {
      const d = new Date();
      const day = d
        .toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short" })
        .toUpperCase();
      clockEl.textContent = `${day} ${d.toTimeString().slice(0, 8)}`;
    };
    tick();
    window.setInterval(tick, 1000);
  }

  // 2. Matrix Rain Backdrop (respects prefers-reduced-motion; toggleable via hardware RAIN switch)
  const rainCanvas = document.getElementById("matrix-rain");
  const rainBtn = document.getElementById("toggle-rain");
  const rainChars = "01TUKOLE";
  const rainSize = 14;
  let rainTimer = null;
  let rainDrops = [];
  let rainEnabled = !reduced;

  const resizeRain = () => {
    if (!rainCanvas) return;
    rainCanvas.width = window.innerWidth;
    rainCanvas.height = window.innerHeight;
    const cols = Math.max(1, Math.floor(rainCanvas.width / rainSize));
    rainDrops = Array.from({ length: cols }, (_, i) => rainDrops[i] ?? Math.floor(Math.random() * -40));
  };

  function stopRain(label) {
    if (rainTimer !== null) {
      window.clearInterval(rainTimer);
      rainTimer = null;
    }
    window.removeEventListener("resize", resizeRain);
    document.body.classList.add("rain-off");
    if (rainBtn) {
      rainBtn.textContent = label || "RAIN: OFF";
      rainBtn.classList.remove("is-active");
      rainBtn.setAttribute("aria-pressed", "false");
    }
  }

  function startRain() {
    if (!rainCanvas || reduced) {
      stopRain(reduced ? "RAIN: REDUCED" : "RAIN: OFF");
      return;
    }
    const ctx = rainCanvas.getContext("2d");
    if (!ctx) return;
    stopRain();
    document.body.classList.remove("rain-off");
    if (rainBtn) {
      rainBtn.textContent = "RAIN: ON";
      rainBtn.classList.add("is-active");
      rainBtn.setAttribute("aria-pressed", "true");
    }
    resizeRain();
    window.addEventListener("resize", resizeRain);

    rainTimer = window.setInterval(() => {
      ctx.fillStyle = "rgba(6, 8, 7, 0.22)";
      ctx.fillRect(0, 0, rainCanvas.width, rainCanvas.height);
      ctx.fillStyle = "#00ff41";
      ctx.font = `${rainSize}px monospace`;
      for (let i = 0; i < rainDrops.length; i++) {
        const ch = rainChars[Math.floor(Math.random() * rainChars.length)] || "0";
        ctx.fillText(ch, i * rainSize, rainDrops[i] * rainSize);
        if (rainDrops[i] * rainSize > rainCanvas.height && Math.random() > 0.975) {
          rainDrops[i] = 0;
        }
        rainDrops[i]++;
      }
    }, 95);
  }

  if (rainBtn) {
    rainBtn.hidden = false;
    rainBtn.addEventListener("click", () => {
      if (reduced) return;
      rainEnabled = document.body.classList.contains("rain-off");
      if (rainEnabled) startRain();
      else stopRain("RAIN: OFF");
    });
  }

  // 3. CRT Monitor Effects: Losing-Signal B&W Static + Danger-Green NO SIGNAL (Offline)
  const tube = document.querySelector(".crt-tube");
  const staticCanvas = document.getElementById("crt-static");
  const osdEl = document.getElementById("crt-osd");
  const noSignalEl = document.getElementById("crt-no-signal");
  const dismissOfflineBtn = document.getElementById("dismiss-no-signal");
  const signalTextEl = document.getElementById("signal-text");
  const fxBtn = document.getElementById("toggle-fx");
  const signalBtn = document.getElementById("btn-signal");

  const FX_STORAGE_KEY = "tukole-crt-fx";
  const BOOT_STATIC_MS = 680;
  const BOOT_LOCK_MS = 320;
  const holdSignal = new URLSearchParams(window.location.search).get("signal") === "hold";

  let userFxOff = false;
  try {
    userFxOff = window.localStorage.getItem(FX_STORAGE_KEY) === "off";
  } catch {
    userFxOff = false;
  }

  let fxOff = reduced || userFxOff;
  let isOffline = !navigator.onLine;
  let dismissedOffline = false;
  let staticRaf = null;
  let lastStaticFrame = 0;
  let rollOffset = 0;
  let glitchTimer = null;
  let lockTimer = null;
  let osdTimer = null;

  // Compact internal pixel buffer matching 16:10 CRT aspect for crisp square retro TV snow
  const STATIC_W = 360;
  const STATIC_H = 225;
  let staticCtx = null;
  let staticImage = null;
  let staticPixels = null;

  if (staticCanvas) {
    staticCanvas.width = STATIC_W;
    staticCanvas.height = STATIC_H;
    staticCtx = staticCanvas.getContext("2d");
    if (staticCtx) {
      staticImage = staticCtx.createImageData(STATIC_W, STATIC_H);
      staticPixels = new Uint32Array(staticImage.data.buffer);
    }
  }

  function drawStaticFrame(heavy) {
    if (!staticCtx || !staticImage || !staticPixels) return;
    const len = staticPixels.length;
    for (let i = 0; i < len; i++) {
      // High-contrast monochrome black & white TV snow (little-endian ABGR)
      const r = Math.random();
      const v = r > 0.72 ? 235 + ((r * 20) | 0) : r < 0.3 ? ((r * 65) | 0) : ((r * 195) | 0);
      staticPixels[i] = (255 << 24) | (v << 16) | (v << 8) | v;
    }

    // Rolling vertical-hold sync bar moving down the glass
    if (heavy) {
      const barH = 14;
      const barY = rollOffset % STATIC_H;
      rollOffset = (rollOffset + 19) % STATIC_H;
      for (let dy = 0; dy < barH; dy++) {
        const y = (barY + dy) % STATIC_H;
        const rowOffset = y * STATIC_W;
        const edge = dy < 2 || dy >= barH - 2;
        const v = edge ? 235 : 14;
        const color = (255 << 24) | (v << 16) | (v << 8) | v;
        for (let x = 0; x < STATIC_W; x++) {
          if (edge || Math.random() > 0.14) staticPixels[rowOffset + x] = color;
        }
      }
    }

    // Horizontal sync-tear black/white scan bands
    const bands = heavy ? 5 : 2;
    for (let b = 0; b < bands; b++) {
      const yStart = Math.floor(Math.random() * (STATIC_H - 10));
      const bandH = 2 + Math.floor(Math.random() * (heavy ? 12 : 5));
      const bright = Math.random() > 0.45 ? 245 : 10;
      const color = (255 << 24) | (bright << 16) | (bright << 8) | bright;
      for (let y = yStart; y < Math.min(STATIC_H, yStart + bandH); y++) {
        const rowOffset = y * STATIC_W;
        for (let x = 0; x < STATIC_W; x++) {
          staticPixels[rowOffset + x] = color;
        }
      }
    }

    // Thin danger-green interference scan trace inside the monochrome static
    const greenLines = heavy ? 2 : 1;
    const dangerGreen = (255 << 24) | (65 << 16) | (255 << 8) | 0; // #00ff41 in ABGR
    for (let g = 0; g < greenLines; g++) {
      const gy = Math.floor(Math.random() * STATIC_H);
      const rowOffset = gy * STATIC_W;
      for (let x = 0; x < STATIC_W; x++) {
        if (Math.random() > 0.16) staticPixels[rowOffset + x] = dangerGreen;
      }
    }

    staticCtx.putImageData(staticImage, 0, 0);
  }

  function startStaticLoop(heavy) {
    if (!staticCtx || fxOff || reduced) return;
    if (staticRaf !== null) return;
    lastStaticFrame = 0;
    const step = (ts) => {
      if (fxOff || reduced) {
        stopStaticLoop();
        return;
      }
      if (ts - lastStaticFrame >= 42) {
        drawStaticFrame(heavy);
        lastStaticFrame = ts;
      }
      staticRaf = window.requestAnimationFrame(step);
    };
    drawStaticFrame(heavy);
    staticRaf = window.requestAnimationFrame(step);
  }

  function stopStaticLoop() {
    if (staticRaf !== null) {
      window.cancelAnimationFrame(staticRaf);
      staticRaf = null;
    }
    if (staticCtx) {
      staticCtx.clearRect(0, 0, STATIC_W, STATIC_H);
    }
  }

  function showOsd(text, ms) {
    if (!osdEl) return;
    if (osdTimer !== null) {
      window.clearTimeout(osdTimer);
      osdTimer = null;
    }
    osdEl.textContent = text;
    osdEl.hidden = false;
    if (ms > 0) {
      osdTimer = window.setTimeout(() => {
        osdEl.hidden = true;
        osdTimer = null;
      }, ms);
    }
  }

  function hideOsd() {
    if (osdTimer !== null) {
      window.clearTimeout(osdTimer);
      osdTimer = null;
    }
    if (osdEl) osdEl.hidden = true;
  }

  function clearSignalTimers() {
    if (glitchTimer !== null) {
      window.clearTimeout(glitchTimer);
      glitchTimer = null;
    }
    if (lockTimer !== null) {
      window.clearTimeout(lockTimer);
      lockTimer = null;
    }
  }

  function endGlitch() {
    clearSignalTimers();
    if (tube) {
      tube.classList.remove("is-losing-signal", "is-locking-signal");
    }
    if (!isOffline) {
      stopStaticLoop();
      document.body.classList.remove("signal-warning");
      if (signalTextEl) signalTextEl.textContent = "SIGNAL: LOCKED";
      hideOsd();
    }
  }

  function triggerSignalGlitch(staticMs = BOOT_STATIC_MS, hold = false, lockMs = BOOT_LOCK_MS) {
    if (!tube || fxOff || reduced || isOffline) return;
    clearSignalTimers();
    rollOffset = 0;
    tube.classList.remove("is-locking-signal");
    tube.classList.add("is-losing-signal");
    document.body.classList.add("signal-warning");
    if (signalTextEl) signalTextEl.textContent = "LOSING SIGNAL";
    showOsd("LOSING SIGNAL // RECONNECTING...", 0);
    startStaticLoop(true);

    if (!hold) {
      glitchTimer = window.setTimeout(() => {
        glitchTimer = null;
        if (fxOff || reduced || isOffline) {
          endGlitch();
          return;
        }
        tube.classList.remove("is-losing-signal");
        tube.classList.add("is-locking-signal");
        if (signalTextEl) signalTextEl.textContent = "SIGNAL: LOCKING";
        showOsd("LOCKING SIGNAL...", 0);
        lockTimer = window.setTimeout(() => {
          lockTimer = null;
          endGlitch();
        }, lockMs);
      }, staticMs);
    }
  }

  function syncOfflineUI() {
    if (!tube) return;
    if (isOffline) {
      endGlitch();
      document.body.classList.add("signal-warning");
      if (signalTextEl) signalTextEl.textContent = "NO SIGNAL";
      if (!dismissedOffline) {
        tube.classList.add("is-no-signal");
        if (noSignalEl) noSignalEl.hidden = false;
        if (!fxOff && !reduced) startStaticLoop(false);
        else stopStaticLoop();
      } else {
        tube.classList.remove("is-no-signal");
        if (noSignalEl) noSignalEl.hidden = true;
        stopStaticLoop();
      }
    } else {
      dismissedOffline = false;
      tube.classList.remove("is-no-signal");
      if (noSignalEl) noSignalEl.hidden = true;
      document.body.classList.remove("signal-warning");
      if (signalTextEl) signalTextEl.textContent = "SIGNAL: LOCKED";
      if (
        !tube.classList.contains("is-losing-signal") &&
        !tube.classList.contains("is-locking-signal")
      ) {
        stopStaticLoop();
      }
    }
  }

  function applyFxState() {
    document.body.classList.toggle("fx-off", fxOff || reduced);
    if (fxBtn) {
      fxBtn.hidden = false;
      if (reduced) {
        fxBtn.textContent = "CRT FX: REDUCED";
        fxBtn.disabled = true;
        fxBtn.classList.remove("is-active");
        fxBtn.setAttribute("aria-pressed", "false");
      } else {
        fxBtn.disabled = false;
        fxBtn.textContent = fxOff ? "CRT FX: OFF" : "CRT FX: ON";
        fxBtn.classList.toggle("is-active", !fxOff);
        fxBtn.setAttribute("aria-pressed", String(!fxOff));
      }
    }
    if (signalBtn) {
      signalBtn.hidden = false;
      signalBtn.disabled = fxOff || reduced || isOffline;
    }
    if (fxOff || reduced) {
      endGlitch();
      stopStaticLoop();
    } else if (isOffline && !dismissedOffline) {
      startStaticLoop(false);
    }
  }

  if (fxBtn) {
    fxBtn.addEventListener("click", () => {
      if (reduced) return;
      userFxOff = !userFxOff;
      fxOff = userFxOff;
      try {
        window.localStorage.setItem(FX_STORAGE_KEY, userFxOff ? "off" : "on");
      } catch {
        /* private mode */
      }
      applyFxState();
    });
  }

  if (signalBtn) {
    signalBtn.addEventListener("click", () => {
      triggerSignalGlitch(BOOT_STATIC_MS, false, BOOT_LOCK_MS);
    });
  }

  if (dismissOfflineBtn) {
    dismissOfflineBtn.addEventListener("click", () => {
      dismissedOffline = true;
      syncOfflineUI();
    });
  }

  window.addEventListener("offline", () => {
    isOffline = true;
    dismissedOffline = false;
    syncOfflineUI();
    if (signalBtn) signalBtn.disabled = true;
  });

  window.addEventListener("online", () => {
    const wasOffline = isOffline;
    isOffline = false;
    syncOfflineUI();
    if (signalBtn) signalBtn.disabled = fxOff || reduced;
    if (wasOffline && !fxOff && !reduced) {
      triggerSignalGlitch(380, false, 280);
    }
  });

  const syncReducedMotion = () => {
    reduced = reducedMotionQuery.matches;
    if (reduced) {
      if (rainBtn) rainBtn.disabled = true;
      stopRain("RAIN: REDUCED");
      fxOff = true;
    } else {
      if (rainBtn) rainBtn.disabled = false;
      if (rainEnabled) startRain();
      else stopRain("RAIN: OFF");
      fxOff = userFxOff;
    }
    applyFxState();
    syncOfflineUI();
  };

  if (typeof reducedMotionQuery.addEventListener === "function") {
    reducedMotionQuery.addEventListener("change", syncReducedMotion);
  }

  function playBootSignal() {
    if (!isOffline && !fxOff && !reduced) {
      triggerSignalGlitch(BOOT_STATIC_MS, holdSignal, BOOT_LOCK_MS);
    }
  }

  // Play the ~1s losing-signal static & picture roll-in on every page load and refresh
  // (skipped for prefers-reduced-motion, offline, or when CRT FX is switched off).
  syncReducedMotion();
  playBootSignal();

  window.addEventListener("pageshow", (event) => {
    if (event.persisted) playBootSignal();
  });

  // 4. Copy buttons (progressive enhancement over static textareas/code boxes)
  for (const button of document.querySelectorAll("button.copy")) {
    const targetId = button.getAttribute("data-copy-target");
    const source = targetId ? document.getElementById(targetId) : button.previousElementSibling;
    if (!navigator.clipboard || !source) continue;
    button.hidden = false;
    button.addEventListener("click", async () => {
      const value = "value" in source ? source.value : source.textContent;
      await navigator.clipboard.writeText((value || "").trim());
      const prev = button.textContent;
      button.textContent = "Copied";
      window.setTimeout(() => (button.textContent = prev), 1800);
    });
  }

  // 5. App deeplink fallback reveal
  for (const link of document.querySelectorAll("a[data-app-link]")) {
    link.addEventListener("click", () => {
      let left = false;
      const away = () => (left = true);
      window.addEventListener("blur", away, { once: true });
      document.addEventListener("visibilitychange", away, { once: true });
      window.setTimeout(() => {
        window.removeEventListener("blur", away);
        document.removeEventListener("visibilitychange", away);
        if (left) return;
        const fallback = link.closest(".client, .featured-client, .split-col")?.querySelector("details.fallback");
        if (fallback) fallback.open = true;
        const note = link.closest(".client, .featured-client, .split-col")?.querySelector(".fallback-note");
        if (note) note.hidden = false;
      }, 2000);
    });
  }
})();
