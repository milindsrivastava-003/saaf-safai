/**
 * Bounds how long the caller waits on a promise — it can't cancel the
 * underlying native work (Skia decode, video-thumbnail extraction, etc.
 * keep running in the background either way), but it stops one hung
 * native call from blocking an entire worker slot forever, which is what
 * actually matters for keeping a concurrent scan loop moving.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`[timeout] ${label} exceeded ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer)) as Promise<T>;
}
