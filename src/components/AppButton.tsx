import { Pressable, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { theme } from '../theme';

type Variant = 'filled' | 'outlined' | 'text' | 'danger';

interface Props {
  label: string;
  onPress: () => void;
  icon?: keyof typeof MaterialIcons.glyphMap;
  variant?: Variant;
  disabled?: boolean;
  loading?: boolean;
}

const COLORS: Record<Variant, { bg: string; fg: string; border?: string }> = {
  filled: { bg: theme.color.signal, fg: theme.color.void },
  danger: { bg: theme.color.danger, fg: theme.color.void },
  outlined: { bg: 'transparent', fg: theme.color.text, border: theme.color.hairline },
  text: { bg: 'transparent', fg: theme.color.mist },
};

export function AppButton({ label, onPress, icon, variant = 'filled', disabled, loading }: Props) {
  const colors = COLORS[variant];
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.base,
        {
          backgroundColor: colors.bg,
          borderColor: colors.border ?? 'transparent',
          borderWidth: colors.border ? 1 : 0,
          opacity: disabled ? 0.4 : pressed ? 0.8 : 1,
        },
      ]}
    >
      {loading ? (
        <ActivityIndicator color={colors.fg} size="small" />
      ) : (
        <>
          {icon && <MaterialIcons name={icon} size={18} color={colors.fg} style={styles.icon} />}
          <Text style={[styles.label, { color: colors.fg }]}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 22,
    borderRadius: theme.radius.pill,
    minWidth: 140,
  },
  icon: { marginRight: 6 },
  label: { fontSize: 14, fontWeight: '700' },
});
