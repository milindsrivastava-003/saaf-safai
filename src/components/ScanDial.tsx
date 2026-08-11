import { useEffect } from 'react';
import { Pressable, Text, StyleSheet } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withSequence,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import { theme } from '../theme';

interface Props {
  label?: string;
  onPress: () => void;
}

const SIZE = 168;

export function ScanDial({ label = 'SCAN', onPress }: Props) {
  const pulse = useSharedValue(0);

  useEffect(() => {
    pulse.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 1400, easing: Easing.inOut(Easing.ease) }),
        withTiming(0, { duration: 1400, easing: Easing.inOut(Easing.ease) }),
      ),
      -1,
      false,
    );
  }, [pulse]);

  const glowStyle = useAnimatedStyle(() => ({
    opacity: 0.16 + pulse.value * 0.22,
    transform: [{ scale: 1 + pulse.value * 0.08 }],
  }));

  return (
    <Pressable onPress={onPress} style={styles.wrap} accessibilityRole="button" accessibilityLabel={label}>
      <Animated.View style={[styles.glow, glowStyle]} />
      <Animated.View style={styles.dial}>
        <Text style={styles.label}>{label}</Text>
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { width: SIZE, height: SIZE, alignItems: 'center', justifyContent: 'center' },
  glow: {
    position: 'absolute',
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    backgroundColor: theme.color.signal,
  },
  dial: {
    width: SIZE - 20,
    height: SIZE - 20,
    borderRadius: (SIZE - 20) / 2,
    borderWidth: 1.5,
    borderColor: 'rgba(77, 240, 200, 0.45)',
    backgroundColor: theme.color.ink,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: theme.color.signal,
    shadowOpacity: 0.5,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 0 },
  },
  label: {
    fontFamily: theme.font.mono,
    color: theme.color.signal,
    fontSize: 15,
    letterSpacing: 3,
    fontWeight: '600',
  },
});
