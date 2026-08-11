import { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, RefreshControl, ScrollView } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useScanStore } from '../state/scanStore';
import { useJunkStore } from '../state/junkStore';
import { isJunkCandidate } from '../models/JunkFile';
import { getStorageSnapshot, type StorageSnapshot } from '../services/deviceStorage';
import { StorageDonut } from '../components/StorageDonut';
import { formatBytes } from '../utils/format';
import { theme } from '../theme';

export function StorageScreen() {
  const [snapshot, setSnapshot] = useState<StorageSnapshot | null>(null);
  const [loading, setLoading] = useState(true);

  const allMedia = useScanStore((s) => s.allMedia);
  const groups = useScanStore((s) => s.groups);
  const blurryOutsideGroups = useScanStore((s) => s.blurryOutsideGroups);
  const freeBeforeScan = useScanStore((s) => s.metrics.freeBytesBeforeScan);
  const freeAfterCleanup = useScanStore((s) => s.metrics.freeBytesAfterCleanup);

  const junkFiles = useJunkStore((s) => s.files);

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

  const hasScanned = allMedia.length > 0;
  const photosVideosBytes = allMedia.reduce((sum, m) => sum + m.fileSizeBytes, 0);
  const duplicateBytes = groups.reduce((sum, g) => sum + g.reclaimableBytes, 0);
  const duplicateSetCount = groups.length;

  const junkCandidates = junkFiles.filter(isJunkCandidate);
  const junkBytes = junkCandidates.reduce((sum, f) => sum + f.sizeBytes, 0);

  const unknownBytes = Math.max(0, snapshot.usedBytes - photosVideosBytes - junkBytes);

  const photosFraction = snapshot.totalBytes === 0 ? 0 : photosVideosBytes / snapshot.totalBytes;
  const junkFraction = snapshot.totalBytes === 0 ? 0 : junkBytes / snapshot.totalBytes;
  const unknownFraction = snapshot.totalBytes === 0 ? 0 : unknownBytes / snapshot.totalBytes;

  const reclaimed = freeBeforeScan != null && freeAfterCleanup != null ? freeAfterCleanup - freeBeforeScan : null;

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={false} onRefresh={load} tintColor={theme.color.signal} />}
    >
      <View style={styles.donutWrap}>
        <StorageDonut
          size={200}
          strokeWidth={16}
          segments={[
            { fraction: photosFraction, color: theme.color.signal },
            { fraction: junkFraction, color: theme.color.reclaim },
            { fraction: unknownFraction, color: theme.color.unknown, hatched: true },
          ]}
        >
          <Text style={styles.donutHero}>{formatBytes(snapshot.freeBytes)}</Text>
          <Text style={styles.donutSub}>FREE OF {formatBytes(snapshot.totalBytes)}</Text>
        </StorageDonut>
      </View>

      <View style={styles.card}>
        <Row dotColor={theme.color.signal} label="Photos & videos" value={hasScanned ? formatBytes(photosVideosBytes) : undefined} />
        {hasScanned ? (
          <>
            {duplicateSetCount > 0 && (
              <SubRow label={`${duplicateSetCount} set${duplicateSetCount === 1 ? '' : 's'} of photos that look the same`} value={formatBytes(duplicateBytes)} />
            )}
            {blurryOutsideGroups.length > 0 && (
              <SubRow label={`${blurryOutsideGroups.length} blurry photo${blurryOutsideGroups.length === 1 ? '' : 's'}`} />
            )}
          </>
        ) : (
          <Text style={styles.hint}>Scan from the Clean tab to see what's using space here.</Text>
        )}

        <View style={styles.divider} />

        <Row dotColor={theme.color.reclaim} label="Downloads & junk files" value={junkCandidates.length > 0 ? formatBytes(junkBytes) : undefined} />
        {junkCandidates.length === 0 && <Text style={styles.hint}>Nothing found yet — try "Find junk files" on the Clean tab.</Text>}

        <View style={styles.divider} />

        <Row dotColor={theme.color.unknown} hatched label="Apps, system & everything else" value={formatBytes(unknownBytes)} />
        <Text style={styles.note}>
          This app can't look inside other apps to clean them — that needs a permission we chose not to ask for.
        </Text>

        <Row dotColor={theme.color.hairline} label="Free space" value={formatBytes(snapshot.freeBytes)} />
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Last time you cleaned up</Text>
        {freeBeforeScan == null ? (
          <Text style={styles.hint}>Run a scan and clean up from the Clean tab to see before/after here.</Text>
        ) : (
          <>
            <Text style={styles.beforeAfterRow}>
              Before <Text style={styles.beforeAfterValue}>{formatBytes(freeBeforeScan)}</Text> free
            </Text>
            <Text style={styles.beforeAfterRow}>
              After{' '}
              <Text style={styles.beforeAfterValue}>
                {freeAfterCleanup != null ? `${formatBytes(freeAfterCleanup)} free` : 'not cleaned up yet'}
              </Text>
            </Text>
            {reclaimed != null && (
              <View style={styles.freedWrap}>
                <Text style={styles.freedHero}>+{formatBytes(Math.max(0, reclaimed))}</Text>
                <Text style={styles.freedLabel}>YOU FREED UP</Text>
              </View>
            )}
          </>
        )}
      </View>
    </ScrollView>
  );
}

function Row({
  dotColor,
  hatched,
  label,
  value,
}: {
  dotColor: string;
  hatched?: boolean;
  label: string;
  value?: string;
}) {
  return (
    <View style={styles.row}>
      <View style={[styles.dot, { backgroundColor: hatched ? theme.color.unknown : dotColor }, hatched && styles.dotHatched]} />
      <Text style={styles.rowLabel}>{label}</Text>
      {value != null && <Text style={styles.rowValue}>{value}</Text>}
    </View>
  );
}

function SubRow({ label, value }: { label: string; value?: string }) {
  return (
    <View style={styles.subrow}>
      <Text style={styles.subrowLabel}>{label}</Text>
      {value != null && <Text style={styles.subrowValue}>{value}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.color.void },
  container: { padding: 20, backgroundColor: theme.color.void, flexGrow: 1 },
  donutWrap: { alignItems: 'center', marginVertical: 16 },
  donutHero: {
    fontFamily: theme.font.mono,
    fontSize: 24,
    fontWeight: '700',
    color: theme.color.text,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  donutSub: { fontFamily: theme.font.mono, fontSize: 10, letterSpacing: 1.5, color: theme.color.mist, marginTop: 4, textAlign: 'center' },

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

  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  dotHatched: { borderWidth: 1, borderColor: theme.color.mistDim, borderRadius: 2 },
  rowLabel: { flex: 1, fontSize: 13, color: theme.color.text },
  rowValue: { fontFamily: theme.font.mono, fontSize: 13, color: theme.color.mist, fontVariant: ['tabular-nums'] },

  subrow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, paddingLeft: 19 },
  subrowLabel: { flex: 1, fontSize: 12, color: theme.color.mist },
  subrowValue: { fontFamily: theme.font.mono, fontSize: 11.5, color: theme.color.reclaim, fontVariant: ['tabular-nums'] },

  hint: { fontSize: 12, color: theme.color.mist, paddingLeft: 19, paddingBottom: 4, lineHeight: 17 },
  note: { fontSize: 11, color: theme.color.mist, lineHeight: 16, paddingLeft: 19, paddingTop: 2, paddingBottom: 6 },
  divider: { height: 1, backgroundColor: theme.color.hairline, marginVertical: 6 },

  beforeAfterRow: { fontSize: 13, color: theme.color.mist, paddingVertical: 3 },
  beforeAfterValue: { fontFamily: theme.font.mono, color: theme.color.text, fontWeight: '600' },
  freedWrap: { alignItems: 'center', marginTop: 10 },
  freedHero: { fontFamily: theme.font.mono, fontSize: 22, fontWeight: '700', color: theme.color.reclaim },
  freedLabel: { fontFamily: theme.font.mono, fontSize: 10, letterSpacing: 1.5, color: theme.color.mist, marginTop: 2 },
});
