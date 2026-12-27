import { t } from './i18n';
import { ProviderError, type ImagePayload } from './providers/types';

/** Longer sides are scaled down: more detail than this adds cost and time, not legibility. */
const MAX_SIDE = 1600;
const MAX_BYTES = 4 * 1024 * 1024;
const LOAD_TIMEOUT_MS = 30_000;

function base64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(binary);
}

/**
 * The image at an address, as a model can take it. One that is small enough and in a common
 * format goes as it is; anything else is drawn again, on white so transparent text stays legible.
 */
export async function loadImage(src: string, signal?: AbortSignal): Promise<ImagePayload> {
  let blob: Blob;
  try {
    const timeout = AbortSignal.timeout(LOAD_TIMEOUT_MS);
    // The page showed the image with the site's cookies; some sites refuse it without them.
    const response = await fetch(src, { credentials: 'include', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    blob = await response.blob();
  } catch (error) {
    throw new ProviderError(t('读取图片失败：{error}', { error: (error as Error).message }), false);
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new ProviderError(t('无法读取这张图片'), false);
  }
  const { width, height } = bitmap;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  // A JPEG has no transparency to lose; other formats may hide dark text on a clear background.
  if (scale === 1 && blob.type === 'image/jpeg' && blob.size <= MAX_BYTES) {
    bitmap.close();
    return { mime: blob.type, base64: base64(new Uint8Array(await blob.arrayBuffer())) };
  }
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  // Screenshots come as PNG and keep their small text sharp that way; photos are smaller as JPEG.
  const mime = blob.type === 'image/png' ? 'image/png' : 'image/jpeg';
  let drawn = await canvas.convertToBlob(mime === 'image/png' ? { type: mime } : { type: mime, quality: 0.9 });
  // Only recompress when the original encoding exceeded the limit. The
  // canvas already includes the white background used for transparency.
  if (drawn.size > MAX_BYTES) drawn = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
  if (drawn.size > MAX_BYTES) throw new ProviderError(t('图片太大，无法翻译'), false);
  return { mime: drawn.type, base64: base64(new Uint8Array(await drawn.arrayBuffer())) };
}
