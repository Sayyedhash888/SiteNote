const screenshots = (() => {
  const maxEdge = 1600;
  const maxBytes = 768 * 1024;
  const media = navigator.mediaDevices;
  let handle;

  function available() {
    if (!media?.getDisplayMedia || !media.setCaptureHandleConfig || !globalThis.CropTarget?.fromElement ||
        !globalThis.ImageCapture) return false;
    if (!handle) {
      try {
        const next = crypto.randomUUID();
        media.setCaptureHandleConfig({ handle: next, exposeOrigin: true, permittedOrigins: [location.origin] });
        handle = next;
      } catch { return false; }
    }
    return true;
  }

  function canvasBlob(canvas, quality) {
    return new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
  }

  async function encode(image, source) {
    const { x, y, width, height } = source;
    if (width < 1 || height < 1) throw Error('The crop must contain part of the image.');
    const canvas = document.createElement('canvas');
    let scale = Math.min(1, maxEdge / Math.max(width, height));
    for (const quality of [.83, .65, .48, .42, .38]) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d', { alpha: false });
      context.fillStyle = 'white';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
      const blob = await canvasBlob(canvas, quality);
      if (blob?.type !== 'image/webp') throw Error('This browser could not create a WebP. Try an updated Chrome, Edge, Firefox, or Safari.');
      if (blob.size <= maxBytes) {
        const url = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(Error('The image could not be read. Select it again.'));
          reader.readAsDataURL(blob);
        });
        return { url, width: canvas.width, height: canvas.height };
      }
      scale *= .83;
    }
    throw Error('The snapshot is too large. Crop a smaller area and try again.');
  }

  function fromThisTab(track) {
    const selected = track?.getCaptureHandle?.();
    return track?.getSettings().displaySurface === 'browser' && selected?.handle === handle && selected.origin === location.origin;
  }

  async function within(promise, delay) {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Capture timed out.')), delay);
      })]);
    } finally { clearTimeout(timer); }
  }

  async function capture(target, onReady) {
    if (!available()) throw Error('Tab capture is unavailable in this browser. Choose an image instead.');
    let stream, still;
    try {
      stream = await media.getDisplayMedia({
        video: true, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude'
      });
      const track = stream.getVideoTracks()[0];
      if (!fromThisTab(track)) {
        throw Error('Select this ScopeShield tab in the picker. You can also choose an image.');
      }
      if (!track.cropTo) throw Error('This browser cannot crop the selected tab. Choose an image instead.');
      try {
        await within(CropTarget.fromElement(target).then(crop => track.cropTo(crop)), 5000);
      } catch {
        throw Error('The browser could not crop the selected tab. Try again or choose an image.');
      }
      try {
        const frame = new ImageCapture(track).grabFrame();
        onReady();
        still = await within(frame, 5000);
      } catch {
        throw Error('The browser could not capture a frame. Try again or choose an image.');
      }
      if (!fromThisTab(track)) throw Error('The shared tab changed before the snapshot was ready. Try again.');
      const { width, height } = still;
      const bounds = target.getBoundingClientRect();
      if (!matches(width, height, bounds)) {
        throw Error('The capture and preview sizes do not match. Keep the preview visible and try again.');
      }
      stream.getTracks().forEach(track => track.stop());
      return await encode(still, { x: 0, y: 0, width, height });
    } catch (error) {
      if (error.name === 'NotAllowedError' || error.name === 'AbortError') {
        throw Error('Tab sharing was cancelled. Try again or choose an image. Your draft is still here.');
      }
      if (error.name === 'NotReadableError' || error.name === 'NotFoundError' || error.name === 'InvalidStateError') {
        throw Error('The browser could not start tab sharing. Try again or choose an image.');
      }
      throw error;
    } finally {
      stream?.getTracks().forEach(track => track.stop());
      still?.close();
    }
  }

  function matches(width, height, viewport) {
    return width > 0 && height > 0 && viewport.width > 0 && viewport.height > 0 &&
      Math.abs(width * viewport.height - height * viewport.width) <=
      Math.max(width * viewport.height * .03, viewport.width, viewport.height);
  }

  return { available, capture, encode, matches };
})();
