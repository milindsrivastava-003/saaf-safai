import * as VideoThumbnails from 'expo-video-thumbnails';

/**
 * On-demand video keyframe thumbnails for display.
 *
 * `expo-image` cannot decode a video file, so pointing an <Image> at an
 * `.mp4` renders an empty black box — which is what every video duplicate
 * looked like in review. Videos need a real extracted frame to show.
 *
 * Deliberately generated lazily rather than during the scan: the scan
 * already extracts a keyframe for hashing, but persisting ~1,400 of them
 * would cost disk and scan time for frames the user will mostly never see
 * (only a handful of videos are ever displayed). Extracting on first
 * display and caching the result keeps the scan lean and the UI correct.
 *
 * The cache is in-memory and per-session. The generated files live in the
 * OS cache directory, so Android can reclaim them under storage pressure —
 * appropriate for regenerable data.
 */

const cache = new Map<string, string | null>();
const inFlight = new Map<string, Promise<string | null>>();

/** Bounded so a long session browsing many videos can't grow without limit.
 * Well above the number of videos visible in any realistic review session. */
const MAX_CACHED = 300;

async function extract(uri: string): Promise<string | null> {
  try {
    // 1s in, matching the frame the scanner hashes, so the thumbnail the
    // user sees is the same frame the duplicate decision was made on.
    const { uri: thumbUri } = await VideoThumbnails.getThumbnailAsync(uri, {
      time: 1000,
      quality: 0.6,
    });
    return thumbUri;
  } catch (err) {
    // Some containers (transport streams, DRM, corrupt files) have no
    // extractable frame. Cache the null so we don't retry on every render.
    console.warn(`[videoThumbs] could not extract a frame from ${uri}:`, err);
    return null;
  }
}

/**
 * Returns a displayable image URI for a video, or null if no frame could be
 * extracted. Concurrent callers for the same video share one extraction.
 */
export function getVideoThumbnail(uri: string): Promise<string | null> {
  const cached = cache.get(uri);
  if (cached !== undefined) return Promise.resolve(cached);

  const existing = inFlight.get(uri);
  if (existing) return existing;

  const promise = extract(uri).then((result) => {
    if (cache.size >= MAX_CACHED) {
      // Simple FIFO eviction — the oldest entry is the least likely to be
      // back on screen, and an exact LRU isn't worth the bookkeeping here.
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(uri, result);
    inFlight.delete(uri);
    return result;
  });

  inFlight.set(uri, promise);
  return promise;
}
