import { View, Text, StyleSheet, ActivityIndicator, Pressable } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { HomeStackParamList } from '../navigation/types';
import { useScanStore } from '../state/scanStore';
import { AppButton } from '../components/AppButton';
import { ScanDial } from '../components/ScanDial';
import { CircularProgress } from '../components/CircularProgress';
import { AiStatusCard } from '../components/AiStatusCard';
import { formatBytes } from '../utils/format';
import { theme } from '../theme';

type Props = NativeStackScreenProps<HomeStackParamList, 'Home'>;

export function HomeScreen({ navigation }: Props) {
  const phase = useScanStore((s) => s.phase);

  return (
    <View style={styles.screen}>
      {phase === 'idle' && <IdleView navigation={navigation} />}
      {phase === 'requestingPermission' && (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={theme.color.signal} />
        </View>
      )}
      {phase === 'permissionDenied' && <PermissionDeniedView />}
      {phase === 'permissionLimited' && <PermissionLimitedView />}
      {phase === 'scanning' && <ScanningView />}
      {phase === 'done' && <DoneView navigation={navigation} />}
    </View>
  );
}

function IconFab({
  icon,
  label,
  onPress,
}: {
  icon: keyof typeof MaterialIcons.glyphMap;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={styles.fab} accessibilityRole="button" accessibilityLabel={label}>
      <MaterialIcons name={icon} size={18} color={theme.color.mist} />
    </Pressable>
  );
}

function IdleView({ navigation }: { navigation: Props['navigation'] }) {
  const startGalleryScan = useScanStore((s) => s.startGalleryScan);
  const pickFolderAndScan = useScanStore((s) => s.pickFolderAndScan);

  return (
    <View style={styles.center}>
      <ScanDial onPress={startGalleryScan} />
      <View style={styles.fabCorner}>
        <IconFab icon="delete-sweep" label="Find junk files in a folder" onPress={() => navigation.navigate('Junk')} />
        <View style={{ height: 10 }} />
        <IconFab icon="folder-open" label="Scan a specific folder instead" onPress={pickFolderAndScan} />
      </View>
    </View>
  );
}

function PermissionDeniedView() {
  const openSettings = useScanStore((s) => s.openSettings);
  const startGalleryScan = useScanStore((s) => s.startGalleryScan);

  return (
    <View style={styles.center}>
      <MaterialIcons name="lock-outline" size={40} color={theme.color.mist} />
      <Text style={styles.body}>Photo access denied. Grant it in Settings.</Text>
      <View style={{ height: 20 }} />
      <AppButton label="Open Settings" onPress={openSettings} />
      <View style={{ height: 8 }} />
      <AppButton label="Try again" variant="text" onPress={startGalleryScan} />
    </View>
  );
}

function PermissionLimitedView() {
  const pickMoreLimitedPhotos = useScanStore((s) => s.pickMoreLimitedPhotos);
  const continueWithLimitedAccess = useScanStore((s) => s.continueWithLimitedAccess);

  return (
    <View style={styles.center}>
      <MaterialIcons name="photo-size-select-actual" size={40} color={theme.color.mist} />
      <Text style={styles.body}>Only some photos are shared.</Text>
      <View style={{ height: 20 }} />
      <AppButton label="Choose more" onPress={pickMoreLimitedPhotos} />
      <View style={{ height: 8 }} />
      <AppButton label="Scan what's shared" variant="text" onPress={continueWithLimitedAccess} />
    </View>
  );
}

function ScanningView() {
  const progressDone = useScanStore((s) => s.progressDone);
  const progressTotal = useScanStore((s) => s.progressTotal);
  const pct = progressTotal === 0 ? 0 : progressDone / progressTotal;
  const isGrouping = progressTotal > 0 && progressDone >= progressTotal;

  return (
    <View style={styles.center}>
      <CircularProgress size={172} strokeWidth={10} progress={pct} spinning={progressTotal === 0}>
        <Text style={styles.ringCount}>
          {progressDone} <Text style={styles.ringOf}>/{progressTotal || '—'}</Text>
        </Text>
      </CircularProgress>
      <Text style={styles.tag}>{isGrouping ? 'GROUPING' : 'INDEXING'}</Text>
      {!isGrouping && progressDone > 0 && progressDone < progressTotal && (
        <Text style={styles.firstScanHint}>
          {progressTotal > 5000 && progressDone < progressTotal * 0.1
            ? 'First scan takes 20–30 min. Later scans are seconds.'
            : null}
        </Text>
      )}
    </View>
  );
}

function DoneView({ navigation }: { navigation: Props['navigation'] }) {
  const groups = useScanStore((s) => s.groups);
  const blurryOutsideGroups = useScanStore((s) => s.blurryOutsideGroups);
  const totalReclaimableBytes = useScanStore((s) => s.totalReclaimableBytes());
  const bytesScanned = useScanStore((s) => s.metrics.bytesScanned);
  const hashFailureCount = useScanStore((s) => s.metrics.hashFailureCount);
  const startGalleryScan = useScanStore((s) => s.startGalleryScan);

  const gb = totalReclaimableBytes / (1024 * 1024 * 1024);
  const heroValue = gb >= 1 ? gb.toFixed(1) : (totalReclaimableBytes / (1024 * 1024)).toFixed(0);
  const heroUnit = gb >= 1 ? 'GB RECLAIMABLE' : 'MB RECLAIMABLE';
  const fraction = bytesScanned === 0 ? 0 : totalReclaimableBytes / bytesScanned;

  return (
    <View style={styles.center}>
      <CircularProgress size={188} strokeWidth={10} progress={Math.min(fraction, 1)} color={theme.color.reclaim}>
        <Text style={styles.gaugeHero}>{heroValue}</Text>
        <Text style={styles.gaugeUnit}>{heroUnit}</Text>
      </CircularProgress>

      <View style={styles.chipRow}>
        <View style={styles.chip} accessibilityLabel={`${groups.length} duplicate groups`}>
          <MaterialIcons name="content-copy" size={14} color={theme.color.mist} />
          <Text style={styles.chipText}>{groups.length}</Text>
        </View>
        <Pressable
          style={styles.chip}
          accessibilityRole="button"
          accessibilityLabel={`${blurryOutsideGroups.length} blurry photos, tap to review`}
          disabled={blurryOutsideGroups.length === 0}
          onPress={() => navigation.navigate('Blurry')}
        >
          <MaterialIcons
            name="blur-on"
            size={14}
            color={blurryOutsideGroups.length > 0 ? theme.color.reclaim : theme.color.mist}
          />
          <Text style={styles.chipText}>{blurryOutsideGroups.length}</Text>
        </Pressable>
      </View>

      {hashFailureCount > 0 && (
        <Text style={styles.warning}>{hashFailureCount} photo(s) skipped from matching</Text>
      )}

      <View style={{ height: 22 }} />
      <AppButton
        label="Review"
        icon="chevron-right"
        disabled={groups.length === 0}
        onPress={() => navigation.navigate('Review')}
      />

      {/* Below the results and the primary action: the AI pass refines a
          scan that is already complete, so it must never read as something
          the user is waiting on before they can proceed. */}
      <AiStatusCard />

      <View style={styles.iconRow}>
        <IconFab icon="refresh" label="Rescan" onPress={startGalleryScan} />
        <IconFab icon="bar-chart" label="View performance metrics" onPress={() => navigation.navigate('Metrics')} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.color.void },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  body: { fontSize: 14, color: theme.color.mist, textAlign: 'center', marginTop: 10 },
  warning: { fontSize: 12, color: theme.color.reclaim, marginTop: 12, textAlign: 'center' },
  tag: {
    fontFamily: theme.font.mono,
    fontSize: 11,
    letterSpacing: 3,
    color: theme.color.mist,
    marginTop: 18,
  },
  ringCount: {
    fontFamily: theme.font.mono,
    fontSize: 20,
    color: theme.color.text,
    fontVariant: ['tabular-nums'],
  },
  ringOf: { color: theme.color.mistDim },
  firstScanHint: { fontSize: 11, color: theme.color.mist, marginTop: 12, textAlign: 'center', paddingHorizontal: 24 },
  gaugeHero: {
    fontFamily: theme.font.mono,
    fontSize: 36,
    fontWeight: '700',
    color: theme.color.reclaim,
    fontVariant: ['tabular-nums'],
  },
  gaugeUnit: {
    fontFamily: theme.font.mono,
    fontSize: 11,
    letterSpacing: 2,
    color: theme.color.mist,
    marginTop: 4,
  },
  chipRow: { flexDirection: 'row', gap: 10, marginTop: 22 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.ink,
    borderWidth: 1,
    borderColor: theme.color.hairline,
  },
  chipText: {
    fontFamily: theme.font.mono,
    fontSize: 12.5,
    color: theme.color.text,
    fontVariant: ['tabular-nums'],
  },
  iconRow: { flexDirection: 'row', gap: 12, marginTop: 16 },
  fabCorner: { position: 'absolute', bottom: 48, right: 32 },
  fab: {
    width: 40,
    height: 40,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.ink,
    borderWidth: 1,
    borderColor: theme.color.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
