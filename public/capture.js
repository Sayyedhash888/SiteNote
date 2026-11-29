const screenshots = (() => {
  const maxEdge = 1600;
  const maxBytes = 768 * 1024;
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

  function matches(width, height, viewport) {
    return width > 0 && height > 0 && viewport.width > 0 && viewport.height > 0 &&
      Math.abs(width * viewport.height - height * viewport.width) <=
      Math.max(width * viewport.height * .03, viewport.width, viewport.height);
  }

  return { encode, matches };
})();
