import { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, RefreshControl, ScrollView } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { useScanStore } from '../state/scanStore';
import { getStorageSnapshot, type StorageSnapshot } from '../services/deviceStorage';
import { CircularProgress } from '../components/CircularProgress';
import { formatBytes } from '../utils/format';
import { theme } from '../theme';

export function StorageScreen() {
  const [snapshot, setSnapshot] = useState<StorageSnapshot | null>(null);
  const [loading, setLoading] = useState(true);

  const freeBeforeScan = useScanStore((s) => s.metrics.freeBytesBeforeScan);
  const freeAfterCleanup = useScanStore((s) => s.metrics.freeBytesAfterCleanup);

  const load = useCallback(async () => {
    try {
      setSnapshot(await getStorageSnapshot());
    } catch (err) {
      console.warn('[StorageScreen] getStorageSnapshot failed:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  // Refresh every time the tab is opened, so it reflects any cleanup that
  // just happened on the Clean tab.
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  if (loading || !snapshot) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={theme.color.signal} />
      </View>
    );
  }

  const usedPct = Math.round(snapshot.usedFraction * 100);
  const reclaimed = freeBeforeScan != null && freeAfterCleanup != null ? freeAfterCleanup - freeBeforeScan : null;

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={
        <RefreshControl refreshing={false} onRefresh={load} tintColor={theme.color.signal} />
      }
    >
      <View style={styles.gaugeWrap}>
        <CircularProgress size={200} strokeWidth={12} progress={snapshot.usedFraction} color={theme.color.signal}>
          <Text style={styles.gaugeHero}>{usedPct}%</Text>
          <Text style={styles.gaugeUnit}>USED</Text>
        </CircularProgress>
      </View>

      <View style={styles.card}>
        <Row icon="storage" label="Total" value={formatBytes(snapshot.totalBytes)} />
        <Row icon="donut-large" label="Used" value={formatBytes(snapshot.usedBytes)} />
        <Row icon="check-circle-outline" label="Free" value={formatBytes(snapshot.freeBytes)} accent />
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Last cleanup</Text>
        {freeBeforeScan == null ? (
          <Text style={styles.emptyText}>Run a scan from the Clean tab to see before/after here.</Text>
        ) : (
          <>
            <Row icon="hourglass-empty" label="Before" value={formatBytes(freeBeforeScan)} />
            <Row
              icon="hourglass-bottom"
              label="After"
              value={freeAfterCleanup != null ? formatBytes(freeAfterCleanup) : 'Pending…'}
            />
            <View style={styles.divider} />
            <Row
              icon="trending-up"
              label="Reclaimed"
              value={reclaimed != null ? formatBytes(Math.max(0, reclaimed)) : '—'}
              accent
              bold
            />
          </>
        )}
      </View>
    </ScrollView>
  );
}

function Row({
  icon,
  label,
  value,
  accent,
  bold,
}: {
  icon: keyof typeof MaterialIcons.glyphMap;
  label: string;
  value: string;
  accent?: boolean;
  bold?: boolean;
}) {
  return (
    <View style={styles.row}>
      <MaterialIcons name={icon} size={16} color={accent ? theme.color.reclaim : theme.color.mist} />
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, accent && styles.rowValueAccent, bold && styles.rowValueBold]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.color.void },
  container: { padding: 20, backgroundColor: theme.color.void, flexGrow: 1 },
  gaugeWrap: { alignItems: 'center', marginVertical: 16 },
  gaugeHero: {
    fontFamily: theme.font.mono,
    fontSize: 32,
    fontWeight: '700',
    color: theme.color.text,
    fontVariant: ['tabular-nums'],
  },
  gaugeUnit: { fontFamily: theme.font.mono, fontSize: 11, letterSpacing: 2, color: theme.color.mist, marginTop: 4 },
  card: {
    backgroundColor: theme.color.ink,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.hairline,
    padding: 16,
    marginBottom: 16,
  },
  cardTitle: {
    fontFamily: theme.font.mono,
    fontSize: 11,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: theme.color.signal,
    marginBottom: 10,
  },
  emptyText: { fontSize: 13, color: theme.color.mist, lineHeight: 19 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
  rowLabel: { flex: 1, fontSize: 13, color: theme.color.mist },
  rowValue: {
    fontFamily: theme.font.mono,
    fontSize: 14,
    color: theme.color.text,
    fontVariant: ['tabular-nums'],
  },
  rowValueAccent: { color: theme.color.reclaim },
  rowValueBold: { fontWeight: '700', fontSize: 16 },
  divider: { height: 1, backgroundColor: theme.color.hairline, marginVertical: 6 },
});
