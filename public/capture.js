const screenshots = (() => {
  const resolveCapMod = p => {
    if (typeof URL !== 'function') return p;
    const base = document.currentScript?.src
      ? new URL('./', document.currentScript.src)
      : new URL('/__sitenote_notebook/', document.baseURI !== 'about:blank' ? document.baseURI : location.href);
    return new URL(p, base).href;
  };
  const encode = (image, source, kind) => import(resolveCapMod('./snapshot-encoding.js')).then(module => module.encodeSnapshot(image, source, kind));

  function matches(width, height, viewport) {
    return width > 0 && height > 0 && viewport.width > 0 && viewport.height > 0 &&
      Math.abs(width * viewport.height - height * viewport.width) <=
      Math.max(width * viewport.height * .03, viewport.width, viewport.height);
  }

  function canCapturePreview() {
    // Mobile browsers can expose these names without supporting current-tab capture.
    const ua = navigator.userAgent || '';
    const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(ua) ||
      (/Macintosh/i.test(ua) || navigator.platform === 'MacIntel') && navigator.maxTouchPoints > 1;
    return !mobile && typeof ImageCapture === 'function' &&
      typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
      typeof navigator.mediaDevices?.setCaptureHandleConfig === 'function';
  }

  let capturing = false, activeCheck, stream, captureHandle, cropSurface, restricted, frameReady = false, captureEpoch = 0;
  function stopCapture() {
    captureEpoch++;
    const previous = stream;
    stream = captureHandle = cropSurface = undefined;
    restricted = frameReady = false;
    previous?.getTracks().forEach(track => track.stop());
    if (previous) navigator.mediaDevices.setCaptureHandleConfig({ permittedOrigins: [] });
  }
  window.addEventListener('pagehide', stopCapture);

  async function waitForFirstFrame(video, selected, timeout) {
    // The permission promise resolves before the chosen tab has necessarily produced a frame.
    video.muted = video.playsInline = true;
    let callback, fallback;
    try {
      video.srcObject = selected;
      await Promise.race([timeout, video.play()]);
      await Promise.race([timeout, new Promise(resolve => {
        const ready = () => video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
        callback = video.requestVideoFrameCallback?.(() => { if (ready()) resolve(); });
        // A static tab may not schedule another compositor callback. Fall back to
        // checking HAVE_CURRENT_DATA, never to assuming a timer produced pixels.
        const poll = () => { if (ready()) resolve(); else fallback = setTimeout(poll, 32); };
        fallback = setTimeout(poll, 120);
      })]);
    } finally {
      clearTimeout(fallback);
      if (callback !== undefined) video.cancelVideoFrameCallback?.(callback);
    }
  }
  function emptyFrame(bitmap) {
    const sample = document.createElement('canvas');
    sample.width = sample.height = 96;
    const context = sample.getContext('2d');
    context.drawImage(bitmap, 0, 0, sample.width, sample.height);
    const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
    for (let i = 4; i < pixels.length; i += 4) {
      if (Math.abs(pixels[i] - pixels[0]) > 12 || Math.abs(pixels[i + 1] - pixels[1]) > 12 ||
          Math.abs(pixels[i + 2] - pixels[2]) > 12) return false;
    }
    return true;
  }

  function canCheckPreview(frame) {
    return !!stream && frameReady && cropSurface === frame.parentElement;
  }

  async function grabPreview(frame, viewport, { check = false, readViewport } = {}) {
    if (check && !canCheckPreview(frame)) return null;
    if (!check && activeCheck) await activeCheck;
    if (!canCapturePreview()) throw Error('Use a desktop browser with tab capture, or add a screenshot to share this note.');
    if (frame.hidden) throw Error('Open the preview before capturing it.');
    if (capturing) throw Error('A preview capture is already in progress.');
    capturing = true;
    const device = navigator.mediaDevices;
    let bitmap, player, timer, finishCheck, expired = false;
    if (check) activeCheck = new Promise(resolve => { finishCheck = resolve; });
    try {
      const first = !stream;
      if (first) {
        const epoch = captureEpoch;
        const handle = crypto.randomUUID();
        device.setCaptureHandleConfig({ handle, permittedOrigins: [location.origin] });
        const dpr = window.devicePixelRatio || 1;
        const selected = await device.getDisplayMedia({ video: { displaySurface: 'browser',
          width: { ideal: Math.round(window.innerWidth * dpr) },
          height: { ideal: Math.round(window.innerHeight * dpr) }, resizeMode: 'none' }, audio: false,
          preferCurrentTab: true, selfBrowserSurface: 'include', monitorTypeSurfaces: 'exclude', surfaceSwitching: 'exclude' });
        const track = selected.getVideoTracks()[0];
        if (epoch !== captureEpoch || track?.getSettings().displaySurface !== 'browser' ||
            track.getCaptureHandle?.()?.handle !== handle) {
          selected.getTracks().forEach(track => track.stop());
          throw Error('Choose This Tab to capture the SiteNote preview.');
        }
        stream = selected;
        captureHandle = handle;
        track.addEventListener('ended', () => { if (stream === selected) stopCapture(); }, { once: true });
      }
      const track = stream.getVideoTracks()[0];
      const handle = captureHandle;
      const epoch = captureEpoch;
      if (track.getCaptureHandle?.()?.handle !== handle) {
        stopCapture();
        throw Error('Choose This Tab to capture the SiteNote preview.');
      }
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(Error('The browser could not capture the preview. Try again.'));
        }, check ? 750 : 5000);
      });
      const surface = frame.parentElement;
      await Promise.race([timeout, (async () => {
        if (typeof RestrictionTarget !== 'undefined' && track.restrictTo && cropSurface !== surface) {
          try {
            await track.restrictTo(await RestrictionTarget.fromElement(surface));
            if (expired || captureEpoch !== epoch) return;
            cropSurface = surface;
            restricted = true;
          } catch { /* Region capture is still available on this browser. */ }
        }
        if (typeof CropTarget !== 'undefined' && track.cropTo && cropSurface !== surface) {
          await track.cropTo(await CropTarget.fromElement(surface));
          if (expired || captureEpoch !== epoch) return;
          cropSurface = surface;
          restricted = false;
        }
        if (!check && !restricted) document.body.classList.add('capturing-preview');
        if (!check && (first || !restricted)) {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
      })()]);
      const current = () => {
        if (captureEpoch !== epoch) throw Error('Tab sharing ended before the preview could be captured.');
        if (track.getCaptureHandle?.()?.handle !== handle) {
          stopCapture();
          throw Error('The selected tab changed. Capture the SiteNote tab again.');
        }
      };
      current();
      if (!frameReady) {
        player = document.createElement('video');
        await waitForFirstFrame(player, stream, timeout);
      }
      const grab = () => {
        current();
        return Promise.race([timeout, Promise.resolve(new ImageCapture(track).grabFrame()).then(frame => {
          if (expired) frame.close();
          return frame;
        })]);
      };
      const fits = frame => {
        const current = readViewport?.() || viewport;
        return matches(frame.width, frame.height, current);
      };
      for (let attempt = 0; ; attempt++) {
        try {
          bitmap = await grab();
        } catch (error) {
          // Chromium can reject grabFrame without a reason on a cold track.
          // Retry only that transient case within the original capture deadline.
          if (error != null || expired || frameReady || attempt) throw error;
          current();
          await Promise.race([timeout, new Promise(resolve => requestAnimationFrame(resolve))]);
          continue;
        }
        current();
        if (cropSurface !== surface) {
          const { left, top, right, bottom } = surface.getBoundingClientRect();
          const sx = bitmap.width / window.innerWidth, sy = bitmap.height / window.innerHeight;
          const x = Math.round(left * sx), y = Math.round(top * sy);
          const width = Math.round(right * sx) - x, height = Math.round(bottom * sy) - y;
          if (x < 0 || y < 0 || x + width > bitmap.width || y + height > bitmap.height) {
            throw Error('Fit the entire preview inside the window before capturing it.');
          }
          const full = bitmap;
          bitmap = await createImageBitmap(full, x, y, width, height);
          full.close();
        }
        current();
        const problem = !fits(bitmap) ? 'The preview changed size. Capture it again.' :
          emptyFrame(bitmap) ? 'The captured preview is blank. Wait for the site to load, or add a screenshot.' : null;
        if (!problem) break;
        // One cold retry, including browsers that need a software crop.
        if (frameReady || attempt) throw Error(problem);
        bitmap.close();
        bitmap = undefined;
      }
      frameReady = true;
      return bitmap;
    } catch (error) {
      bitmap?.close();
      if (!stream) device.setCaptureHandleConfig({ permittedOrigins: [] });
      if (['NotAllowedError', 'AbortError', 'InvalidStateError'].includes(error?.name)) {
        throw Error('Choose this SiteNote tab when prompted, or add a screenshot.');
      }
      throw error ?? Error('The browser could not capture the preview. Try again.');
    } finally {
      clearTimeout(timer);
      if (player) {
        player.pause();
        player.srcObject = null;
      }
      document.body.classList.remove('capturing-preview');
      capturing = false;
      if (finishCheck) {
        activeCheck = undefined;
        finishCheck();
      }
    }
  }

  async function capturePreview(frame, viewport, kind = 'legacy', point) {
    const bitmap = await grabPreview(frame, viewport);
    try {
      const image = await encode(bitmap, { x: 0, y: 0, width: bitmap.width, height: bitmap.height },
        kind === 'legacy' ? 'live-legacy' : 'live');
      if (kind === 'context' && point) {
        const { cssFrame, extractPatch } = await import(resolveCapMod('./visual-patch.mjs'));
        const live = cssFrame(bitmap, viewport.width, viewport.height);
        image.visual_patch = extractPatch(live, point[0] * live.width / 100, point[1] * live.height / 100);
      }
      return image;
    } finally { bitmap.close(); }
  }

  return { encode, matches, canCapturePreview, canCheckPreview, capturePreview, grabPreview, stopCapture };
})();
