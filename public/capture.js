const screenshots = (() => {
  const encode = (image, source, kind) => import('./snapshot-encoding.js').then(module => module.encodeSnapshot(image, source, kind));

  function matches(width, height, viewport) {
    return width > 0 && height > 0 && viewport.width > 0 && viewport.height > 0 &&
      Math.abs(width * viewport.height - height * viewport.width) <=
      Math.max(width * viewport.height * .03, viewport.width, viewport.height);
  }

  function canCapturePreview() {
    return typeof ImageCapture !== 'undefined' &&
      !!navigator.mediaDevices?.getDisplayMedia && !!navigator.mediaDevices?.setCaptureHandleConfig;
  }

  let capturing = false, stream, captureHandle, cropSurface, captureEpoch = 0;
  function stopCapture() {
    captureEpoch++;
    const previous = stream;
    stream = captureHandle = cropSurface = undefined;
    previous?.getTracks().forEach(track => track.stop());
    if (previous) navigator.mediaDevices.setCaptureHandleConfig({ permittedOrigins: [] });
  }
  window.addEventListener('pagehide', stopCapture);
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

  async function grabPreview(frame, viewport) {
    if (!canCapturePreview()) throw Error('Use a desktop browser with tab capture, or add a screenshot to share this note.');
    if (frame.hidden) throw Error('Open the preview before capturing it.');
    if (capturing) throw Error('A preview capture is already in progress.');
    capturing = true;
    const device = navigator.mediaDevices;
    let bitmap, timer;
    try {
      if (!stream) {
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
      if (track.getCaptureHandle?.()?.handle !== handle) {
        stopCapture();
        throw Error('Choose This Tab to capture the SiteNote preview.');
      }
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('The browser could not capture the preview. Try again.')), 5000);
      });
      const surface = frame.parentElement;
      document.body.classList.add('capturing-preview');
      await Promise.race([timeout, (async () => {
        if (typeof CropTarget !== 'undefined' && track.cropTo && cropSurface !== surface) {
          await track.cropTo(await CropTarget.fromElement(surface));
          cropSurface = surface;
        }
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      })()]);
      bitmap = await Promise.race([timeout, new ImageCapture(track).grabFrame()]);
      if (track.getCaptureHandle?.()?.handle !== handle) {
        stopCapture();
        throw Error('The selected tab changed. Capture the SiteNote tab again.');
      }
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
      if (!matches(bitmap.width, bitmap.height, viewport)) {
        throw Error('The preview changed size. Capture it again.');
      }
      if (emptyFrame(bitmap)) {
        throw Error('The captured preview is blank. Wait for the site to load, or add a screenshot.');
      }
      return bitmap;
    } catch (error) {
      bitmap?.close();
      if (!stream) device.setCaptureHandleConfig({ permittedOrigins: [] });
      if (['NotAllowedError', 'AbortError', 'InvalidStateError'].includes(error.name)) {
        throw Error('Choose this SiteNote tab when prompted, or add a screenshot.');
      }
      throw error;
    } finally {
      clearTimeout(timer);
      document.body.classList.remove('capturing-preview');
      capturing = false;
    }
  }

  async function capturePreview(frame, viewport, kind = 'legacy', point) {
    const bitmap = await grabPreview(frame, viewport);
    try {
      const image = await encode(bitmap, { x: 0, y: 0, width: bitmap.width, height: bitmap.height },
        kind === 'legacy' ? 'live-legacy' : 'live');
      if (kind === 'context' && point) {
        const { cssFrame, extractPatch } = await import('./visual-patch.mjs');
        const live = cssFrame(bitmap, viewport.width, viewport.height);
        image.visual_patch = extractPatch(live, point[0] * live.width / 100, point[1] * live.height / 100);
      }
      return image;
    } finally { bitmap.close(); }
  }

  return { encode, matches, canCapturePreview, capturePreview, grabPreview, stopCapture };
})();
