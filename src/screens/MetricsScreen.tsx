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
        <Row label="Dedupe rate" value={`${metrics.dedupeRatePercent.toFixed(1)}% of items were duplicates`} />
      </SectionCard>

      <SectionCard title="Indexing outcomes">
        <Row label="Discovered" value={`${metrics.itemsDiscovered}`} />
        <Row label="Indexed" value={`${metrics.itemsIndexed}`} />
        <Row label="Skipped" value={`${metrics.itemsSkipped}`} />
        <Row label="Failed" value={`${metrics.itemsFailed}`} />
        <Row
          label="Reused from cache"
          value={`${metrics.cacheHitCount} (${metrics.cacheHitRatePercent.toFixed(1)}%)`}
        />
        {metrics.failureSamples.length > 0 && (
          <View style={styles.failureList}>
            <Text style={styles.failureHeading}>Why items were skipped/failed</Text>
            {metrics.failureSamples.slice(0, 8).map((f, i) => (
              <Text key={`${f.filename}-${i}`} style={styles.failureLine} numberOfLines={2}>
                {f.filename} — {f.outcome}: {f.reason}
              </Text>
            ))}
            {metrics.failureSamples.length > 8 && (
              <Text style={styles.failureLine}>…and {metrics.failureSamples.length - 8} more</Text>
            )}
          </View>
        )}
      </SectionCard>

      {metrics.aiStatus !== 'idle' && (
        <SectionCard title="On-device AI (separate from baseline)">
          <Text style={styles.stageNote}>
            AI runs after the scan completes and is excluded from the indexing
            timings above, so baseline and baseline+AI stay comparable.
          </Text>
          <Row label="Status" value={metrics.aiStatus} />
          {metrics.aiModelVariant && <Row label="Model" value={metrics.aiModelVariant} />}
          {metrics.aiUnavailableReason && (
            <Row label="Reason" value={metrics.aiUnavailableReason} />
          )}
          <Row label="Candidates considered" value={`${metrics.aiCandidatesConsidered}`} />
          <Row label="Candidates processed" value={`${metrics.aiCandidatesProcessed}`} />
          <Row
            label="Library coverage"
            value={`${metrics.aiCoveragePercent.toFixed(1)}% of ${metrics.itemsDiscovered}`}
          />
          <Row label="Embeddings reused (cache)" value={`${metrics.aiCacheHits}`} />
          <Row label="Inferences run" value={`${metrics.aiInferenceCount}`} />
          <Row label="Failures" value={`${metrics.aiFailures}`} />
          <Row label="Similar sets merged" value={`${metrics.aiMergesApplied}`} />
          {metrics.aiCappedAt != null && (
            <Row label="Capped at" value={`${metrics.aiCappedAt} candidates`} />
          )}
          <View style={styles.divider} />
          <Row label="Total AI time" value={formatDurationMs(metrics.aiDurationMs)} bold />
          <Row
            label="AI throughput"
            value={`${metrics.aiThroughputPerSecond.toFixed(1)} candidates/sec`}
            bold
          />
        </SectionCard>
      )}

      {metrics.stageBreakdown().length > 0 && (
        <SectionCard title="Stage breakdown (per-stage cost)">
          <Text style={styles.stageNote}>
            Time is summed across all {metrics.concurrency} workers, so stages total more than the
            wall clock. % is share of total worker capacity — the biggest number is the bottleneck.
          </Text>
          {metrics.stageBreakdown().map((s) => (
            <Row
              key={s.name}
              label={`${s.name} (n=${s.count})`}
              value={`${formatDurationMs(s.totalMs)} · ${s.pctOfPool.toFixed(1)}% · ${s.avgMs.toFixed(1)}ms avg`}
            />
          ))}
        </SectionCard>
      )}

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
  stageNote: {
    fontSize: 11,
    lineHeight: 15,
    color: theme.color.mist,
    marginBottom: 8,
  },
  failureList: {
    marginTop: 8,
    borderTopWidth: 1,
    borderTopColor: theme.color.hairline,
    paddingTop: 8,
  },
  failureHeading: {
    fontFamily: theme.font.mono,
    fontSize: 10,
    letterSpacing: 1,
    textTransform: 'uppercase',
    color: theme.color.mist,
    marginBottom: 6,
  },
  failureLine: {
    fontFamily: theme.font.mono,
    fontSize: 10,
    lineHeight: 14,
    color: theme.color.mist,
    marginBottom: 2,
  },
});
