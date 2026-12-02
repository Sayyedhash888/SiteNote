export async function encodeSnapshot(image, source) {
  const { x, y, width, height } = source;
  if (width < 1 || height < 1) throw Error('The crop must contain part of the image.');
  const canvas = document.createElement('canvas');
  let scale = Math.min(1, 1280 / Math.max(width, height));
  for (const [step, quality] of [.75, .66, .57, .48, .4, .32, .24, .18].entries()) {
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
    if (blob?.type !== 'image/webp') throw Error('This browser could not create a WebP. Try an updated Chrome, Edge, Firefox, or Safari.');
    if (blob.size <= 120 * 1024) return { blob, width: canvas.width, height: canvas.height };
    scale *= step < 4 ? .9 : .78;
  }
  throw Error('The snapshot is too large. Crop a smaller area and try again.');
}

export function webpDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
