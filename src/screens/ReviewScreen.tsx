import { View, Text, StyleSheet, Pressable, Modal } from 'react-native';
import { useState } from 'react';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSpring,
  interpolate,
  Extrapolation,
  runOnJS,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { MaterialIcons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { HomeStackParamList } from '../navigation/types';
import { useScanStore, type ReviewItem } from '../state/scanStore';
import { isBlurry } from '../models/MediaInfo';
import { AppButton } from '../components/AppButton';
import { MediaThumbnail } from '../components/MediaThumbnail';
import { MediaPreview, MediaKindLabel } from '../components/MediaPreview';
import { formatBytes } from '../utils/format';
import { theme } from '../theme';

type Props = NativeStackScreenProps<HomeStackParamList, 'Review'>;

const SWIPE_THRESHOLD = 120;
const VELOCITY_THRESHOLD = 800;

export function ReviewScreen({ navigation }: Props) {
  const item = useScanStore((s) => s.currentReviewItem());

  return (
    <View style={styles.screen}>{item ? <SwipeCard item={item} /> : <ReviewDoneView navigation={navigation} />}</View>
  );
}

function SwipeCard({ item }: { item: ReviewItem }) {
  const groupNumber = item.groupNumber;
  const totalGroups = item.totalGroups;
  const groupSize = useScanStore((s) => s.groups[groupNumber - 1]?.photos.length ?? 0);

  return (
    <View style={styles.card}>
      <Dots current={groupNumber} total={totalGroups} />
      {/* Says which duplicate set this card belongs to. Without it, a large
          set looks like the reference photo is stuck on the same image —
          every card in a set is compared against that set's one keeper, so
          the reference is *supposed* to repeat for the length of the set. */}
      <Text style={styles.groupCaption}>
        Set {groupNumber} of {totalGroups}
        {groupSize > 2 ? ` · ${groupSize} similar photos` : ''}
      </Text>
      <PendingTrashBar />
      {/* `key` forces a fresh instance per card so gesture shared values
       * never carry stale drag state over from the previous photo. */}
      <AnimatedDeck key={item.photo.id} item={item} />
    </View>
  );
}

/**
 * Live count of what's marked, with a way to actually delete it without
 * finishing the whole queue.
 *
 * Swiping left only moves a photo into an in-app trash; nothing is deleted
 * until the trash is confirmed. That confirmation used to live solely at
 * the end of the queue, so on a large library (hundreds of duplicates) the
 * user had to swipe through every single card before anything could be
 * freed — and with no visible count in the meantime, swiping left looked
 * like it did nothing at all.
 */
function PendingTrashBar() {
  const trashCount = useScanStore((s) => s.trash.length);
  const trashBytes = useScanStore((s) => s.trash.reduce((sum, m) => sum + m.fileSizeBytes, 0));
  const confirmDeleteTrash = useScanStore((s) => s.confirmDeleteTrash);
  const [deleting, setDeleting] = useState(false);

  if (trashCount === 0) return null;

  return (
    <View style={styles.trashBar}>
      <Text style={styles.trashText}>
        {trashCount} marked · {formatBytes(trashBytes)}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Delete ${trashCount} marked items now`}
        disabled={deleting}
        onPress={async () => {
          setDeleting(true);
          try {
            await confirmDeleteTrash();
          } finally {
            setDeleting(false);
          }
        }}
        style={({ pressed }) => [styles.trashBtn, pressed && styles.trashBtnPressed]}
      >
        <MaterialIcons name="delete-forever" size={16} color={theme.color.void} />
        <Text style={styles.trashBtnText}>{deleting ? 'Deleting…' : 'Delete now'}</Text>
      </Pressable>
    </View>
  );
}

/**
 * Steps back one card and reverses that decision.
 *
 * Swipes are quick and easy to misfire, and nothing is actually deleted
 * until the trash is confirmed — so a mis-swipe should never be permanent.
 * Disabled rather than hidden at the start of the queue, so the control
 * doesn't appear and disappear under the user's thumb.
 */
function UndoButton() {
  const undoLast = useScanStore((s) => s.undoLast);
  const canUndo = useScanStore((s) => s.reviewCursor > 0);

  return (
    <Pressable
      style={[styles.roundBtnSmall, !canUndo && styles.roundBtnDisabled]}
      onPress={undoLast}
      disabled={!canUndo}
      accessibilityRole="button"
      accessibilityLabel="Undo last decision"
      accessibilityState={{ disabled: !canUndo }}
    >
      <MaterialIcons
        name="undo"
        size={18}
        color={canUndo ? theme.color.mist : theme.color.mistDim}
      />
    </Pressable>
  );
}

function Dots({ current, total }: { current: number; total: number }) {
  const shown = Math.min(total, 6);
  return (
    <View style={styles.dots}>
      {Array.from({ length: shown }).map((_, i) => (
        <View key={i} style={[styles.dot, i < current && styles.dotOn]} />
      ))}
    </View>
  );
}

function AnimatedDeck({ item }: { item: ReviewItem }) {
  const keepCurrent = useScanStore((s) => s.keepCurrent);
  const deleteCurrent = useScanStore((s) => s.deleteCurrent);
  const [compareOpen, setCompareOpen] = useState(false);

  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);

  function commit(action: 'keep' | 'delete') {
    if (action === 'keep') keepCurrent();
    else deleteCurrent();
  }

  function flingTo(direction: 1 | -1, action: 'keep' | 'delete') {
    translateX.value = withTiming(direction * 520, { duration: 220 }, (finished) => {
      if (finished) runOnJS(commit)(action);
    });
  }

  const pan = Gesture.Pan()
    .onUpdate((e) => {
      translateX.value = e.translationX;
      translateY.value = e.translationY * 0.15;
    })
    .onEnd((e) => {
      const past = Math.abs(e.translationX) > SWIPE_THRESHOLD || Math.abs(e.velocityX) > VELOCITY_THRESHOLD;
      if (past) {
        const direction: 1 | -1 = e.translationX > 0 ? 1 : -1;
        runOnJS(flingTo)(direction, direction > 0 ? 'keep' : 'delete');
      } else {
        translateX.value = withSpring(0, { damping: 16 });
        translateY.value = withSpring(0, { damping: 16 });
      }
    });

  const cardStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      {
        rotate: `${interpolate(translateX.value, [-300, 300], [-10, 10], Extrapolation.CLAMP)}deg`,
      },
    ],
  }));

  const keepGlowStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translateX.value, [0, 150], [0, 0.65], Extrapolation.CLAMP),
  }));
  const delGlowStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translateX.value, [-150, 0], [0.65, 0], Extrapolation.CLAMP),
  }));

  return (
    <View style={styles.deck}>
      <View style={styles.cardBack} />

      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.cardFront, cardStyle]}>
          {/* 'contain' so the full frame is visible: the user is comparing
              this against the keeper, and cropping would hide the very
              differences they are being asked to judge. */}
          <MediaThumbnail media={item.photo} contentFit="contain" />

          <Animated.View pointerEvents="none" style={[styles.edgeGlow, styles.edgeGlowLeft, delGlowStyle]}>
            <LinearGradient
              style={StyleSheet.absoluteFill}
              colors={[theme.color.danger, 'transparent']}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
            />
          </Animated.View>
          <Animated.View pointerEvents="none" style={[styles.edgeGlow, styles.edgeGlowRight, keepGlowStyle]}>
            <LinearGradient
              style={StyleSheet.absoluteFill}
              colors={['transparent', theme.color.signal]}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
            />
          </Animated.View>

          {/* Tappable: the chip is too small to actually judge against, and
              the whole decision is "is this a worse copy of that?". */}
          <Pressable
            style={styles.keeperChip}
            onPress={() => setCompareOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="Compare with the copy being kept"
          >
            <MediaThumbnail media={item.keeper} contentFit="contain" />
            <View style={styles.keeperChipHint}>
              <MaterialIcons name="zoom-out-map" size={12} color={theme.color.text} />
            </View>
          </Pressable>
        </Animated.View>
      </GestureDetector>

      <CompareOverlay
        visible={compareOpen}
        item={item}
        onClose={() => setCompareOpen(false)}
      />

      <View style={styles.swipeActions}>
        <Pressable
          style={[styles.roundBtn, styles.roundBtnDanger]}
          onPress={() => flingTo(-1, 'delete')}
          accessibilityRole="button"
          accessibilityLabel="Delete"
        >
          <MaterialIcons name="close" size={22} color={theme.color.danger} />
        </Pressable>

        <UndoButton />

        <Pressable
          style={[styles.roundBtn, styles.roundBtnKeep]}
          onPress={() => flingTo(1, 'keep')}
          accessibilityRole="button"
          accessibilityLabel="Keep both"
        >
          <MaterialIcons name="check" size={22} color={theme.color.signal} />
        </Pressable>
      </View>
    </View>
  );
}

/**
 * Full-screen side-by-side of the candidate and the copy being kept.
 *
 * The swipe card can only show the keeper as a small corner chip, which is
 * not enough to answer the question the user is actually being asked —
 * "is this a worse copy of that?". Resolution, size and quality flags are
 * shown alongside because those are the grounds the app used to pick the
 * keeper, and the user deserves to see the same evidence.
 */
function CompareOverlay({
  visible,
  item,
  onClose,
}: {
  visible: boolean;
  item: ReviewItem;
  onClose: () => void;
}) {
  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.compareBackdrop}>
        <View style={styles.compareHeader}>
          <Text style={styles.compareTitle}>Compare</Text>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close comparison"
            hitSlop={12}
          >
            <MaterialIcons name="close" size={24} color={theme.color.text} />
          </Pressable>
        </View>

        <View style={styles.comparePanes}>
          <ComparePane label="THIS ONE" media={item.photo} tone={theme.color.danger} />
          <ComparePane label="KEEPING" media={item.keeper} tone={theme.color.signal} />
        </View>

        <Text style={styles.compareHint}>
          Swipe left to delete this one, right to keep both.
        </Text>
      </View>
    </Modal>
  );
}

function ComparePane({
  label,
  media,
  tone,
}: {
  label: string;
  media: ReviewItem['photo'];
  tone: string;
}) {
  const megapixels = (media.width * media.height) / 1_000_000;
  return (
    <View style={styles.comparePane}>
      <Text style={[styles.compareLabel, { color: tone }]}>{label}</Text>
      {/* Playable here, unlike the swipe card: deciding whether to delete a
          video needs more than one frame, since two different clips can
          share a keyframe. */}
      <View style={[styles.compareImageWrap, { borderColor: tone }]}>
        <MediaPreview media={media} />
      </View>
      <MediaKindLabel media={media} />
      <Text style={styles.compareMeta}>
        {media.width > 0 && media.height > 0
          ? `${media.width}×${media.height}  ·  ${megapixels.toFixed(1)} MP`
          : 'Dimensions unknown'}
      </Text>
      <Text style={styles.compareMeta}>{formatBytes(media.fileSizeBytes)}</Text>
      {isBlurry(media) && <Text style={styles.compareFlag}>Looks blurry</Text>}
    </View>
  );
}

function ReviewDoneView({ navigation }: { navigation: Props['navigation'] }) {
  const trashCount = useScanStore((s) => s.trash.length);
  const confirmDeleteTrash = useScanStore((s) => s.confirmDeleteTrash);

  return (
    <View style={styles.center}>
      <MaterialIcons name="checklist" size={40} color={theme.color.mist} />
      <Text style={styles.body}>{trashCount} marked for deletion</Text>
      {trashCount > 0 && (
        <>
          <View style={{ height: 20 }} />
          <AppButton
            label="Confirm delete"
            icon="delete-forever"
            variant="danger"
            onPress={async () => {
              await confirmDeleteTrash();
              navigation.replace('Summary');
            }}
          />
        </>
      )}
    </View>
  );
}

const CARD_GAP = 16;

const styles = StyleSheet.create({
  trashBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    paddingHorizontal: 4,
    marginBottom: 4,
  },
  trashText: {
    fontFamily: theme.font.mono,
    fontSize: 12,
    color: theme.color.mist,
    fontVariant: ['tabular-nums'],
  },
  trashBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: theme.color.reclaim,
    borderRadius: theme.radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  trashBtnPressed: { opacity: 0.7 },
  trashBtnText: {
    fontFamily: theme.font.mono,
    fontSize: 12,
    fontWeight: '700',
    color: theme.color.void,
  },
  keeperChipHint: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: 'rgba(10,14,20,0.72)',
    borderRadius: 3,
    padding: 2,
  },
  compareBackdrop: { flex: 1, backgroundColor: 'rgba(6,9,13,0.97)', padding: 16 },
  compareHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    marginBottom: 8,
  },
  compareTitle: {
    fontFamily: theme.font.mono,
    fontSize: 12,
    letterSpacing: 1.5,
    color: theme.color.mist,
  },
  comparePanes: { flex: 1, flexDirection: 'row', gap: 10 },
  comparePane: { flex: 1 },
  compareLabel: {
    fontFamily: theme.font.mono,
    fontSize: 10,
    letterSpacing: 1.2,
    marginBottom: 6,
    textAlign: 'center',
  },
  compareImageWrap: {
    flex: 1,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    overflow: 'hidden',
    marginBottom: 8,
  },
  compareMeta: {
    fontFamily: theme.font.mono,
    fontSize: 11,
    color: theme.color.mist,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  compareFlag: {
    fontFamily: theme.font.mono,
    fontSize: 10,
    color: theme.color.reclaim,
    textAlign: 'center',
    marginTop: 4,
  },
  compareHint: {
    fontSize: 12,
    color: theme.color.mistDim,
    textAlign: 'center',
    marginTop: 14,
    marginBottom: 4,
  },
  groupCaption: {
    fontFamily: theme.font.mono,
    fontSize: 11,
    color: theme.color.mistDim,
    textAlign: 'center',
    marginTop: 2,
    marginBottom: 2,
  },
  roundBtnSmall: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: theme.color.hairline,
    backgroundColor: theme.color.ink,
  },
  roundBtnDisabled: { opacity: 0.4 },
  screen: { flex: 1, backgroundColor: theme.color.void },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  body: { fontSize: 14, color: theme.color.mist, textAlign: 'center', marginTop: 10 },
  card: { flex: 1, padding: CARD_GAP },
  dots: { flexDirection: 'row', gap: 6, justifyContent: 'center', marginBottom: 14 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: theme.color.mistDim },
  dotOn: { width: 16, backgroundColor: theme.color.signal },
  deck: { flex: 1, position: 'relative' },
  cardBack: {
    position: 'absolute',
    top: 14,
    left: 10,
    right: 10,
    bottom: 74,
    borderRadius: theme.radius.lg,
    backgroundColor: theme.color.ink2,
    transform: [{ scale: 0.95 }],
  },
  cardFront: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 88,
    borderRadius: theme.radius.lg,
    overflow: 'hidden',
    backgroundColor: theme.color.ink,
    borderWidth: 1,
    borderColor: theme.color.hairline,
  },
  edgeGlow: { position: 'absolute', top: 0, bottom: 0, width: '45%' },
  edgeGlowLeft: { left: 0 },
  edgeGlowRight: { right: 0 },
  keeperChip: {
    position: 'absolute',
    top: 14,
    left: 14,
    width: 40,
    height: 40,
    borderRadius: 20,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: theme.color.signal,
    backgroundColor: theme.color.ink,
  },
  swipeActions: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 24,
  },
  roundBtn: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.color.ink2,
    borderWidth: 1,
  },
  roundBtnDanger: { borderColor: 'rgba(255, 92, 114, 0.5)' },
  roundBtnKeep: { borderColor: 'rgba(77, 240, 200, 0.5)' },
});
