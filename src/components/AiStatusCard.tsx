import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { useScanStore } from '../state/scanStore';
import { theme } from '../theme';

/**
 * On-device AI status, shown under a completed scan.
 *
 * Deliberately appears only after results are already visible: the AI pass
 * refines an existing scan and must never look like something the user is
 * waiting on. Every state says plainly what happened, including the failure
 * cases — an enhancement that silently did nothing is worse than one that
 * says it was unavailable.
 *
 * The "Processed on this device" line is not decoration. The model is
 * bundled in the APK and inference is local, so it is a statement of fact
 * that holds in airplane mode.
 */
export function AiStatusCard() {
  const aiEnabled = useScanStore((s) => s.aiEnabled);
  const phase = useScanStore((s) => s.aiPhase);
  const done = useScanStore((s) => s.aiProgressDone);
  const total = useScanStore((s) => s.aiProgressTotal);
  const m = useScanStore((s) => s.metrics);

  if (!aiEnabled || phase === 'idle') return null;

  return (
    <View style={styles.card}>
      <View style={styles.headRow}>
        {phase === 'running' ? (
          <ActivityIndicator size="small" color={theme.color.signal} />
        ) : (
          <MaterialIcons
            name={phase === 'done' ? 'auto-awesome' : 'info-outline'}
            size={16}
            color={phase === 'done' ? theme.color.signal : theme.color.mistDim}
          />
        )}
        <Text style={styles.headText}>
          {phase === 'running'
            ? 'Enhancing results with on-device intelligence…'
            : phase === 'done'
              ? 'On-device analysis complete'
              : 'On-device analysis unavailable'}
        </Text>
      </View>

      {phase === 'running' && total > 0 && (
        <Text style={styles.detail}>
          {done} of {total} candidates analysed
        </Text>
      )}

      {phase === 'done' && (
        <>
          <Text style={styles.detail}>
            {m.aiCandidatesProcessed} candidates analysed
            {m.itemsDiscovered > 0 ? ` (${m.aiCoveragePercent.toFixed(1)}% of library)` : ''}
            {m.aiCacheHits > 0 ? ` · ${m.aiCacheHits} reused` : ''}
          </Text>
          <Text style={styles.detail}>
            {m.aiMergesApplied > 0
              ? `${m.aiMergesApplied} similar set${m.aiMergesApplied === 1 ? '' : 's'} merged`
              : 'No additional similar sets found'}
            {m.aiFailures > 0 ? ` · ${m.aiFailures} skipped` : ''}
          </Text>
          {m.aiCappedAt != null && (
            <Text style={styles.detail}>
              Limited to the top {m.aiCappedAt} candidates this scan.
            </Text>
          )}
        </>
      )}

      {phase === 'unavailable' && (
        <Text style={styles.detail}>
          Duplicate, blur and junk detection are unaffected.
          {m.aiUnavailableReason ? ` (${m.aiUnavailableReason})` : ''}
        </Text>
      )}

      <View style={styles.privacyRow}>
        <MaterialIcons name="lock" size={11} color={theme.color.mistDim} />
        <Text style={styles.privacyText}>Processed on this device</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.color.ink,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.hairline,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginTop: 18,
    alignSelf: 'stretch',
  },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headText: { flex: 1, fontSize: 13, fontWeight: '600', color: theme.color.text },
  detail: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.color.mist,
    marginTop: 6,
    marginLeft: 24,
  },
  privacyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 10,
    marginLeft: 24,
  },
  privacyText: {
    fontFamily: theme.font.mono,
    fontSize: 10,
    letterSpacing: 0.5,
    color: theme.color.mistDim,
  },
});
