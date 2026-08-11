import { View, Text, StyleSheet, Pressable } from 'react-native';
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
import { AppButton } from '../components/AppButton';
import { MediaThumbnail } from '../components/MediaThumbnail';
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

  return (
    <View style={styles.card}>
      <Dots current={groupNumber} total={totalGroups} />
      {/* `key` forces a fresh instance per card so gesture shared values
       * never carry stale drag state over from the previous photo. */}
      <AnimatedDeck key={item.photo.id} item={item} />
    </View>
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
          <MediaThumbnail media={item.photo} />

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

          <View style={styles.keeperChip}>
            <MediaThumbnail media={item.keeper} />
          </View>
        </Animated.View>
      </GestureDetector>

      <View style={styles.swipeActions}>
        <Pressable
          style={[styles.roundBtn, styles.roundBtnDanger]}
          onPress={() => flingTo(-1, 'delete')}
          accessibilityRole="button"
          accessibilityLabel="Delete"
        >
          <MaterialIcons name="close" size={22} color={theme.color.danger} />
        </Pressable>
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
