import { Image } from 'expo-image';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import type { MediaInfo } from '../models/MediaInfo';
import { getVideoThumbnail } from '../services/videoThumbs';
import { theme } from '../theme';

interface Props {
  media: MediaInfo;
  /**
   * 'contain' shows the whole frame (nothing cropped) and is what any view
   * where the user is *judging* the image should use — cropping hides the
   * very differences they are being asked to compare. 'cover' is for dense
   * grids where filling the tile matters more than completeness.
   */
  contentFit?: 'cover' | 'contain';
}

/**
 * Gallery items carry a usable local file:// URI on `media.filePath`
 * (resolved directly from the asset, or via getAssetInfoAsync only for iOS
 * ph:// URIs), and folder-scanned items use their SAF URI directly.
 *
 * Videos are the exception: expo-image cannot decode a video container, so
 * handing it an .mp4 path renders a black box. Those need a keyframe
 * extracted first (see services/videoThumbs).
 */
export function MediaThumbnail({ media, contentFit = 'cover' }: Props) {
  const isVideo = media.type === 'video';
  const [videoThumb, setVideoThumb] = useState<string | null>(null);
  const [thumbPending, setThumbPending] = useState(isVideo);

  useEffect(() => {
    if (!isVideo || !media.filePath) {
      setThumbPending(false);
      return;
    }

    let cancelled = false;
    setThumbPending(true);
    getVideoThumbnail(media.filePath)
      .then((uri) => {
        // The card may have been swiped away while the frame was extracting;
        // setting state then would warn and waste a render.
        if (cancelled) return;
        setVideoThumb(uri);
        setThumbPending(false);
      })
      .catch(() => {
        if (!cancelled) setThumbPending(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isVideo, media.filePath]);

  const displayUri = isVideo ? videoThumb : media.filePath;

  if (displayUri) {
    return (
      <View style={styles.container}>
        <Image source={{ uri: displayUri }} style={styles.image} contentFit={contentFit} />
        {isVideo && (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>
              {media.durationSeconds > 0 ? `${media.durationSeconds}s` : 'video'}
            </Text>
          </View>
        )}
      </View>
    );
  }

  // Still extracting a video frame — a spinner reads as "loading" rather
  // than the black rectangle this used to show indefinitely.
  if (thumbPending) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator color={theme.color.mistDim} />
      </View>
    );
  }

  return (
    <View style={[styles.container, styles.center]}>
      <MaterialIcons
        name={isVideo ? 'videocam' : 'image'}
        size={40}
        color={theme.color.mistDim}
      />
      {isVideo && media.durationSeconds > 0 && (
        <Text style={styles.fallbackText}>{media.durationSeconds}s</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.color.ink2 },
  center: { alignItems: 'center', justifyContent: 'center' },
  image: { flex: 1, width: '100%', height: '100%' },
  fallbackText: { color: theme.color.mist, fontSize: 12, marginTop: 6 },
  badge: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    backgroundColor: 'rgba(10,14,20,0.72)',
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  badgeText: { color: theme.color.text, fontSize: 12 },
});
