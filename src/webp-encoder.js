// Isolate the optional WebAssembly codec from both the notebook and preview.
import createEncoder from '@jsquash/webp/codec/enc/webp_enc.js';
import wasmBinary from '@jsquash/webp/codec/enc/webp_enc.wasm';
import { defaultOptions } from '@jsquash/webp/meta.js';

const ready = createEncoder({ wasmBinary });
self.onmessage = async ({ data: { pixels, quality } }) => {
  try {
    const encoder = await ready;
    const bytes = encoder.encode(pixels.data, pixels.width, pixels.height, {
      ...defaultOptions, quality: quality * 100, method: 2, low_memory: 1
    });
    if (!bytes?.length) throw Error();
    self.postMessage(new Blob([bytes], { type: 'image/webp' }));
  } catch {
    self.postMessage(null);
  }
};
