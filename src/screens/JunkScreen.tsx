import { useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { HomeStackParamList } from '../navigation/types';
import { useJunkStore } from '../state/junkStore';
import { useOnboardingStore } from '../state/onboardingStore';
import { currentPackageName } from './OnboardingScreen';
import { isJunkCandidate, CATEGORY_LABEL, type JunkFile } from '../models/JunkFile';
import { AppButton } from '../components/AppButton';
import { CircularProgress } from '../components/CircularProgress';
import { formatBytes } from '../utils/format';
import { theme } from '../theme';

type Props = NativeStackScreenProps<HomeStackParamList, 'Junk'>;

export function JunkScreen({ navigation }: Props) {
  const phase = useJunkStore((s) => s.phase);

  return (
    <View style={styles.screen}>
      {phase === 'idle' && <IdleView />}
      {phase === 'scanning' && <ScanningView />}
      {phase === 'done' && <ResultsView navigation={navigation} />}
    </View>
  );
}

function IdleView() {
  const startScan = useJunkStore((s) => s.startScan);
  const startFullScan = useJunkStore((s) => s.startFullScan);
  const needsAllFiles = useJunkStore((s) => s.needsAllFilesAccess);
  const requestAllFiles = useOnboardingStore((s) => s.requestAllFilesAccess);
  const allFilesState = useOnboardingStore((s) => s.permissions.allFiles);

  const canScanEverything = allFilesState === 'granted';

  return (
    <View style={styles.center}>
      <MaterialIcons name="folder-delete" size={40} color={theme.color.mist} />
      <Text style={styles.body}>
        Find junk — APKs, archives, documents and old cache files.
      </Text>

      <View style={{ height: 20 }} />

      {/* Scanning everything is the mode that actually finds stray APKs:
          picking a single folder only ever sees what the user thought to
          choose. Offered first when it's available. */}
      {canScanEverything ? (
        <AppButton label="Scan whole device" icon="storage" onPress={startFullScan} />
      ) : (
        <AppButton
          label="Scan whole device"
          icon="storage"
          onPress={() => requestAllFiles(currentPackageName())}
        />
      )}

      <View style={{ height: 8 }} />
      <AppButton label="Pick a folder instead" variant="text" icon="folder-open" onPress={startScan} />

      {!canScanEverything && (
        <Text style={styles.accessNote}>
          {needsAllFiles
            ? 'Full-device scanning needs “All files access”. Turn it on in the system screen, then come back and try again.'
            : 'Scanning the whole device needs “All files access”, which Android grants in system settings. Without it, only folders you pick can be searched.'}
        </Text>
      )}
    </View>
  );
}

function ScanningView() {
  const progressDone = useJunkStore((s) => s.progressDone);
  const progressTotal = useJunkStore((s) => s.progressTotal);
  const pct = progressTotal === 0 ? 0 : progressDone / progressTotal;

  return (
    <View style={styles.center}>
      <CircularProgress size={140} strokeWidth={8} progress={pct} spinning={progressTotal === 0}>
        <Text style={styles.ringCount}>
          {progressDone} <Text style={styles.ringOf}>/{progressTotal || '—'}</Text>
        </Text>
      </CircularProgress>
      <Text style={styles.tag}>SCANNING FILES</Text>
    </View>
  );
}

function ResultsView({ navigation }: { navigation: Props['navigation'] }) {
  const files = useJunkStore((s) => s.files);
  const selectedIds = useJunkStore((s) => s.selectedIds);
  const selectedBytes = useJunkStore((s) => s.selectedBytes());
  const toggleSelect = useJunkStore((s) => s.toggleSelect);
  const selectAllCandidates = useJunkStore((s) => s.selectAllCandidates);
  const deleteSelected = useJunkStore((s) => s.deleteSelected);
  const reset = useJunkStore((s) => s.reset);
  const [deleting, setDeleting] = useState(false);

  const sorted = [...files].sort((a, b) => b.sizeBytes - a.sizeBytes);

  if (files.length === 0) {
    return (
      <View style={styles.center}>
        <MaterialIcons name="check-circle" size={40} color={theme.color.signal} />
        <Text style={styles.body}>No junk found in that folder.</Text>
        <View style={{ height: 20 }} />
        <AppButton label="Done" onPress={() => navigation.goBack()} />
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={sorted}
        keyExtractor={(f) => f.id}
        contentContainerStyle={styles.listContent}
        renderItem={({ item }) => (
          <JunkRow item={item} selected={selectedIds.has(item.id)} onToggle={() => toggleSelect(item.id)} />
        )}
        ListHeaderComponent={
          <Pressable style={styles.selectAllRow} onPress={selectAllCandidates}>
            <Text style={styles.selectAllText}>Select all candidates</Text>
          </Pressable>
        }
      />

      <View style={styles.bar}>
        <View>
          <Text style={styles.barLabel}>{selectedIds.size} selected</Text>
          <Text style={styles.barValue}>{formatBytes(selectedBytes)}</Text>
        </View>
        <AppButton
          label={deleting ? 'Deleting…' : 'Delete selected'}
          icon="delete"
          variant="danger"
          loading={deleting}
          disabled={selectedIds.size === 0}
          onPress={async () => {
            setDeleting(true);
            await deleteSelected();
            setDeleting(false);
            if (useJunkStore.getState().files.length === 0) {
              reset();
              navigation.goBack();
            }
          }}
        />
      </View>
    </View>
  );
}

function JunkRow({ item, selected, onToggle }: { item: JunkFile; selected: boolean; onToggle: () => void }) {
  return (
    <Pressable style={styles.row} onPress={onToggle}>
      <View style={[styles.checkbox, selected && styles.checkboxOn]}>
        {selected && <MaterialIcons name="check" size={14} color={theme.color.void} />}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowName} numberOfLines={1}>
          {item.name}
        </Text>
        <View style={styles.rowTags}>
          <Text style={styles.rowMeta}>{CATEGORY_LABEL[item.category]}</Text>
          {item.duplicateGroupId && <Badge label="Duplicate" color={theme.color.signal} />}
          {item.looksUnused && <Badge label="Unused" color={theme.color.reclaim} />}
        </View>
      </View>
      <Text style={styles.rowSize}>{formatBytes(item.sizeBytes)}</Text>
    </Pressable>
  );
}

function Badge({ label, color }: { label: string; color: string }) {
  return (
    <View style={[styles.badge, { borderColor: color }]}>
      <Text style={[styles.badgeText, { color }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.color.void },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  body: { fontSize: 14, color: theme.color.mist, textAlign: 'center', marginTop: 10, lineHeight: 20 },
  accessNote: {
    fontSize: 12,
    lineHeight: 18,
    color: theme.color.mistDim,
    textAlign: 'center',
    marginTop: 16,
    paddingHorizontal: 8,
  },
  tag: { fontFamily: theme.font.mono, fontSize: 11, letterSpacing: 3, color: theme.color.mist, marginTop: 18 },
  ringCount: { fontFamily: theme.font.mono, fontSize: 18, color: theme.color.text, fontVariant: ['tabular-nums'] },
  ringOf: { color: theme.color.mistDim },

  listContent: { padding: 16, paddingBottom: 100 },
  selectAllRow: { alignItems: 'flex-end', marginBottom: 8 },
  selectAllText: { color: theme.color.signal, fontSize: 12.5, fontWeight: '600' },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 4,
    borderBottomWidth: 1,
    borderBottomColor: theme.color.hairline,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: theme.color.mistDim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: theme.color.signal, borderColor: theme.color.signal },
  rowName: { color: theme.color.text, fontSize: 14 },
  rowTags: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  rowMeta: { color: theme.color.mist, fontSize: 11 },
  rowSize: {
    fontFamily: theme.font.mono,
    fontSize: 12.5,
    color: theme.color.text,
    fontVariant: ['tabular-nums'],
  },
  badge: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 },
  badgeText: { fontSize: 10, fontWeight: '700' },

  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
    backgroundColor: theme.color.ink2,
    borderTopWidth: 1,
    borderTopColor: theme.color.hairline,
  },
  barLabel: { color: theme.color.mist, fontSize: 11 },
  barValue: { color: theme.color.reclaim, fontFamily: theme.font.mono, fontSize: 16, fontWeight: '700' },
});
