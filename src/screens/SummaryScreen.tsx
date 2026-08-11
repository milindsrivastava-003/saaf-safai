import { View, Text, StyleSheet, Pressable } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { HomeStackParamList } from '../navigation/types';
import { useScanStore } from '../state/scanStore';
import { AppButton } from '../components/AppButton';
import { formatBytes, formatDurationMs } from '../utils/format';
import { theme } from '../theme';

type Props = NativeStackScreenProps<HomeStackParamList, 'Summary'>;

export function SummaryScreen({ navigation }: Props) {
  const lastDeletedCount = useScanStore((s) => s.lastDeletedCount);
  const lastFreedBytes = useScanStore((s) => s.lastFreedBytes);
  const trashCount = useScanStore((s) => s.trash.length);
  const groupsCleared = useScanStore((s) => s.metrics.duplicateGroupsFound);
  const endToEndMs = useScanStore((s) => s.metrics.endToEndDurationMs);
  const reset = useScanStore((s) => s.reset);
  const [copied, setCopied] = useState(false);

  return (
    <View style={styles.center}>
      <View style={styles.receipt}>
        <Text style={styles.hero}>{formatBytes(lastFreedBytes)}</Text>
        <Text style={styles.sub}>FREED</Text>

        <View style={styles.tear} />

        <Row label="Files removed" value={`${lastDeletedCount}`} />
        <Row label="Groups cleared" value={`${groupsCleared}`} />
        <Row label="Time on-device" value={formatDurationMs(endToEndMs)} />

        {trashCount > 0 && <Text style={styles.warning}>{trashCount} item(s) could not be deleted</Text>}

        <View style={styles.actions}>
          <Pressable
            style={styles.iconBtn}
            accessibilityRole="button"
            accessibilityLabel="Copy summary"
            onPress={async () => {
              await Clipboard.setStringAsync(
                `Freed ${formatBytes(lastFreedBytes)} across ${lastDeletedCount} files in ${formatDurationMs(endToEndMs)}.`,
              );
              setCopied(true);
              setTimeout(() => setCopied(false), 1800);
            }}
          >
            <MaterialIcons name={copied ? 'check' : 'content-copy'} size={18} color={theme.color.mist} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <AppButton
              label="Done"
              onPress={() => {
                reset();
                navigation.reset({ index: 0, routes: [{ name: 'Home' }] });
              }}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: theme.color.void },
  receipt: {
    width: '100%',
    maxWidth: 360,
    borderRadius: theme.radius.lg,
    backgroundColor: theme.color.ink2,
    borderWidth: 1,
    borderColor: theme.color.hairline,
    padding: 26,
    alignItems: 'center',
  },
  hero: {
    fontFamily: theme.font.mono,
    fontSize: 32,
    fontWeight: '700',
    color: theme.color.reclaim,
    fontVariant: ['tabular-nums'],
  },
  sub: { fontFamily: theme.font.mono, fontSize: 12, letterSpacing: 2, color: theme.color.mist, marginTop: 4 },
  tear: {
    width: '100%',
    height: 1,
    marginVertical: 18,
    borderStyle: 'dashed',
    borderWidth: 1,
    borderColor: theme.color.hairline,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', width: '100%', paddingVertical: 3 },
  rowLabel: { fontFamily: theme.font.mono, fontSize: 12, color: theme.color.mist },
  rowValue: {
    fontFamily: theme.font.mono,
    fontSize: 12,
    color: theme.color.text,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  warning: { fontSize: 12, color: theme.color.reclaim, marginTop: 12, textAlign: 'center' },
  actions: { flexDirection: 'row', gap: 10, width: '100%', marginTop: 22, alignItems: 'center' },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.ink,
    borderWidth: 1,
    borderColor: theme.color.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
