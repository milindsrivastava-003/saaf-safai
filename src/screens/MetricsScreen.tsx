import { View, Text, StyleSheet, ScrollView } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { useScanStore } from '../state/scanStore';
import { AppButton } from '../components/AppButton';
import { formatBytes, formatDurationMs } from '../utils/format';
import type { ScanMetrics } from '../models/ScanMetrics';
import { theme } from '../theme';

export function MetricsScreen() {
  const metrics = useScanStore((s) => s.metrics);
  const [copied, setCopied] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <SectionCard title="Scan summary">
        <Row label="Items discovered" value={`${metrics.itemsDiscovered}`} />
        <Row label="Photos indexed" value={`${metrics.imagesIndexed}`} />
        <Row label="Videos indexed" value={`${metrics.videosIndexed}`} />
        <Row label="Data scanned" value={formatBytes(metrics.bytesScanned)} />
        <Row label="Duplicate groups found" value={`${metrics.duplicateGroupsFound}`} />
        <Row label="Duplicate items found" value={`${metrics.duplicateItemsFound}`} />
        <Row label="Blurry photos flagged" value={`${metrics.blurryItemsFound}`} />
        <Row label="Failed to analyze" value={`${metrics.hashFailureCount}`} />
        <Row label="Reused from cache" value={`${metrics.cacheHitCount}`} />
        <Row label="Dedupe rate" value={`${metrics.dedupeRatePercent.toFixed(1)}% of items were duplicates`} />
      </SectionCard>

      <SectionCard title="Cleanup results">
        <Row label="Files deleted" value={`${metrics.filesDeleted}`} />
        <Row label="Space reclaimed" value={formatBytes(metrics.bytesReclaimed)} />
      </SectionCard>

      <SectionCard title="Time breakdown (pipeline)">
        <Row label="1. Discovery (file listing)" value={formatDurationMs(metrics.discoveryDurationMs)} />
        <Row label="2. Indexing (hashing + blur analysis)" value={formatDurationMs(metrics.indexingDurationMs)} />
        <Row label="3. Duplicate grouping" value={formatDurationMs(metrics.groupingDurationMs)} />
        <Row label="4. User review (swiping)" value={formatDurationMs(metrics.reviewDurationMs)} />
        <Row label="5. Deletion" value={formatDurationMs(metrics.deletionDurationMs)} />
        <View style={styles.divider} />
        <Row label="Automated pipeline (1+2+3)" value={formatDurationMs(metrics.automatedPipelineDurationMs)} bold />
        <Row label="End-to-end (discovery -> deletion)" value={formatDurationMs(metrics.endToEndDurationMs)} bold />
      </SectionCard>

      <SectionCard title="Throughput">
        <Row label="Indexing speed (items)" value={`${metrics.indexingItemsPerSecond.toFixed(1)} items/sec`} />
        <Row label="Indexing speed (data)" value={`${metrics.indexingMbPerSecond.toFixed(1)} MB/sec`} />
      </SectionCard>

      <AppButton
        label={copied ? 'Copied' : 'Copy summary'}
        icon="content-copy"
        variant="outlined"
        onPress={async () => {
          await Clipboard.setStringAsync(buildResumeSummary(metrics));
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }}
      />
      <View style={{ height: 24 }} />
    </ScrollView>
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={[styles.rowLabel, bold && styles.bold]}>{label}</Text>
      <Text style={[styles.rowValue, bold && styles.bold]}>{value}</Text>
    </View>
  );
}

function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{title}</Text>
      {children}
    </View>
  );
}

function buildResumeSummary(m: ScanMetrics): string {
  const lines: string[] = [];
  lines.push(
    'Built an on-device AI-assisted media deduplication app (React Native/TypeScript) using perceptual ' +
      'hashing (dHash) and Laplacian-variance blur detection, with union-find clustering for duplicate grouping.',
  );
  lines.push(
    `- Indexed ${m.itemsDiscovered} photos/videos (${formatBytes(m.bytesScanned)}) in ` +
      `${formatDurationMs(m.indexingDurationMs)} (~${m.indexingItemsPerSecond.toFixed(0)} items/sec), entirely on-device with no cloud calls.`,
  );
  lines.push(
    `- Detected ${m.duplicateGroupsFound} duplicate groups (${m.duplicateItemsFound} redundant files, ` +
      `${m.dedupeRatePercent.toFixed(1)}% of scanned items).`,
  );
  if (m.filesDeleted > 0) {
    lines.push(
      `- Reclaimed ${formatBytes(m.bytesReclaimed)} of device storage by deleting ${m.filesDeleted} files ` +
        `through a swipe-to-review UI, end-to-end pipeline time: ${formatDurationMs(m.endToEndDurationMs)}.`,
    );
  }
  return lines.join('\n');
}

const styles = StyleSheet.create({
  container: { padding: 16, backgroundColor: theme.color.void, flexGrow: 1 },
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
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 },
  rowLabel: { flex: 1, fontSize: 13, color: theme.color.mist },
  rowValue: {
    fontFamily: theme.font.mono,
    fontSize: 13,
    fontWeight: '600',
    color: theme.color.text,
    fontVariant: ['tabular-nums'],
  },
  bold: { fontWeight: '700', color: theme.color.reclaim },
  divider: { height: 1, backgroundColor: theme.color.hairline, marginVertical: 8 },
});
