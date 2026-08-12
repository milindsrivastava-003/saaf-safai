import { View, Text, StyleSheet, Pressable } from 'react-native';
import { useState } from 'react';
import { useVideoPlayer, VideoView } from 'expo-video';
import { MaterialIcons } from '@expo/vector-icons';
import type { MediaInfo } from '../models/MediaInfo';
import { MediaThumbnail } from './MediaThumbnail';
import { theme } from '../theme';

/**
 * A media view that can actually play video, for the compare screen.
 *
 * MediaThumbnail deliberately shows a still keyframe — it is used in lists
 * and on the swipe card where a dozen autoplaying videos would be both
 * unreadable and expensive. But when deciding whether to delete a video,
 * a single frame is not enough evidence: two clips can share a keyframe and
 * differ completely. Playback is therefore opt-in per pane, started by the
 * user, and only in the compare view.
 */
export function MediaPreview({ media }: { media: MediaInfo }) {
  const [playing, setPlaying] = useState(false);
  const isVideo = media.type === 'video';

  if (!isVideo || !media.filePath) {
    return <MediaThumbnail media={media} contentFit="contain" />;
  }

  if (!playing) {
    return (
      <Pressable
        style={styles.fill}
        onPress={() => setPlaying(true)}
        accessibilityRole="button"
        accessibilityLabel="Play this video"
      >
        <MediaThumbnail media={media} contentFit="contain" />
        <View style={styles.playOverlay} pointerEvents="none">
          <View style={styles.playBadge}>
            <MaterialIcons name="play-arrow" size={28} color={theme.color.void} />
          </View>
        </View>
      </Pressable>
    );
  }

  return <VideoPane uri={media.filePath} onStop={() => setPlaying(false)} />;
}

/**
 * Split into its own component so the player is created only once the user
 * asks for playback. `useVideoPlayer` is a hook, so it cannot be called
 * conditionally — mounting this lazily is what keeps an idle pane from
 * holding a decoder open.
 */
function VideoPane({ uri, onStop }: { uri: string; onStop: () => void }) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = true;
    p.muted = false;
    p.play();
  });

  return (
    <View style={styles.fill}>
      <VideoView
        style={styles.fill}
        player={player}
        contentFit="contain"
        nativeControls
      />
      <Pressable
        style={styles.stopBtn}
        onPress={onStop}
        accessibilityRole="button"
        accessibilityLabel="Stop playback"
        hitSlop={8}
      >
        <MaterialIcons name="stop" size={16} color={theme.color.text} />
      </Pressable>
    </View>
  );
}

/** Small inline label so the compare panes can say what they're showing. */
export function MediaKindLabel({ media }: { media: MediaInfo }) {
  if (media.type !== 'video') return null;
  return (
    <Text style={styles.kind}>
      {media.durationSeconds > 0 ? `Video · ${media.durationSeconds}s` : 'Video'}
    </Text>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  playOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBadge: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: theme.color.signal,
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 0.92,
  },
  stopBtn: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: 'rgba(10,14,20,0.8)',
    borderRadius: 4,
    padding: 4,
  },
  kind: {
    fontFamily: theme.font.mono,
    fontSize: 10,
    color: theme.color.mistDim,
    textAlign: 'center',
    marginTop: 2,
  },
});
