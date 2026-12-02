const screenshots = (() => {
  const encode = (image, source, kind) => import('./snapshot-encoding.js').then(module => module.encodeSnapshot(image, source, kind));

  function matches(width, height, viewport) {
    return width > 0 && height > 0 && viewport.width > 0 && viewport.height > 0 &&
      Math.abs(width * viewport.height - height * viewport.width) <=
      Math.max(width * viewport.height * .03, viewport.width, viewport.height);
  }

  function canCapturePreview() {
    return typeof RestrictionTarget !== 'undefined' && typeof ImageCapture !== 'undefined' &&
      !!navigator.mediaDevices?.getDisplayMedia && !!navigator.mediaDevices?.setCaptureHandleConfig;
  }

  let capturing = false;
  async function capturePreview(frame, viewport, kind = 'legacy', point) {
    if (!canCapturePreview() || frame.hidden) throw Error('Preview capture is unavailable in this browser.');
    if (capturing) throw Error('A preview capture is already in progress.');
    capturing = true;
    const device = navigator.mediaDevices;
    const handle = crypto.randomUUID();
    let stream, bitmap, timer;
    try {
      device.setCaptureHandleConfig({ handle, permittedOrigins: [location.origin] });
      try {
        stream = await device.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: false,
          preferCurrentTab: true, selfBrowserSurface: 'include', monitorTypeSurfaces: 'exclude', surfaceSwitching: 'exclude' });
      } catch (error) {
        if (error.name === 'NotAllowedError' || error.name === 'AbortError') throw Error('Capture canceled. Try again and choose This Tab.');
        throw error;
      }
      const [track] = stream.getVideoTracks();
      if (track?.getSettings().displaySurface !== 'browser' || track.getCaptureHandle?.()?.handle !== handle) {
        throw Error('Choose This Tab to capture the SiteNote preview.');
      }
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('The browser could not capture the preview. Try again.')), 5000);
      });
      await Promise.race([timeout, RestrictionTarget.fromElement(frame).then(target => track.restrictTo(target))]);
      bitmap = await Promise.race([timeout, new ImageCapture(track).grabFrame()]);
      if (track.getCaptureHandle?.()?.handle !== handle) {
        bitmap.close();
        throw Error('The selected tab changed. Capture the SiteNote tab again.');
      }
    } finally {
      clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      device.setCaptureHandleConfig({ permittedOrigins: [] });
      capturing = false;
    }
    try {
      if (!matches(bitmap.width, bitmap.height, viewport)) throw Error('The preview changed size. Capture it again.');
      const image = await encode(bitmap, { x: 0, y: 0, width: bitmap.width, height: bitmap.height }, kind);
      if (kind === 'context' && point) {
        const { cssFrame, extractPatch } = await import('./visual-patch.mjs');
        const live = cssFrame(bitmap, viewport.width, viewport.height);
        image.visual_patch = extractPatch(live, point[0] * live.width / 100, point[1] * live.height / 100);
      }
      return image;
    } finally { bitmap.close(); }
  }

  return { encode, matches, canCapturePreview, capturePreview };
})();
