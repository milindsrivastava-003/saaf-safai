import { Image } from 'expo-image';
import { View, Text, StyleSheet } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import type { MediaInfo } from '../models/MediaInfo';
import { theme } from '../theme';

interface Props {
  media: MediaInfo;
  contentFit?: 'cover' | 'contain';
}

/**
 * Simpler than the Flutter version: gallery items already carry a usable
 * local file:// URI on `media.filePath` (resolved directly from the asset,
 * or via getAssetInfoAsync only for iOS ph:// URIs), and folder-scanned
 * items use their SAF URI directly — neither needs an async per-render
 * thumbnail fetch.
 */
export function MediaThumbnail({ media, contentFit = 'cover' }: Props) {
  if (media.filePath) {
    return (
      <View style={styles.container}>
        <Image source={{ uri: media.filePath }} style={styles.image} contentFit={contentFit} />
        {media.type === 'video' && (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{media.durationSeconds > 0 ? `${media.durationSeconds}s` : 'video'}</Text>
          </View>
        )}
      </View>
    );
  }

  return (
    <View style={[styles.container, styles.center]}>
      <MaterialIcons name={media.type === 'video' ? 'videocam' : 'image'} size={40} color={theme.color.mistDim} />
      {media.type === 'video' && media.durationSeconds > 0 && (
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
