import { useState, useCallback } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable, Dimensions } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { HomeStackParamList } from '../navigation/types';
import { useScanStore } from '../state/scanStore';
import { MediaThumbnail } from '../components/MediaThumbnail';
import { AppButton } from '../components/AppButton';
import { formatBytes } from '../utils/format';
import type { MediaInfo } from '../models/MediaInfo';
import { theme } from '../theme';

type Props = NativeStackScreenProps<HomeStackParamList, 'Blurry'>;

const COLUMNS = 2;
const CELL = (Dimensions.get('window').width - 12 * 3) / COLUMNS;

export function BlurryScreen({ navigation }: Props) {
  const blurryOutsideGroups = useScanStore((s) => s.blurryOutsideGroups);
  const deleteBlurry = useScanStore((s) => s.deleteBlurry);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(blurryOutsideGroups.map((m) => m.id)),
  );
  const [deleting, setDeleting] = useState(false);

  const selectedBytes = blurryOutsideGroups
    .filter((m) => selectedIds.has(m.id))
    .reduce((sum, m) => sum + m.fileSizeBytes, 0);

  const toggle = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  if (blurryOutsideGroups.length === 0) {
    return (
      <View style={styles.center}>
        <MaterialIcons name="check-circle" size={40} color={theme.color.signal} />
        <Text style={styles.body}>No blurry photos to review.</Text>
        <View style={{ height: 20 }} />
        <AppButton label="Done" onPress={() => navigation.goBack()} />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.color.void }}>
      <FlatList
        data={blurryOutsideGroups}
        keyExtractor={(m) => m.id}
        numColumns={COLUMNS}
        columnWrapperStyle={styles.row}
        contentContainerStyle={styles.grid}
        renderItem={({ item }) => (
          <BlurryCell item={item} selected={selectedIds.has(item.id)} onToggle={() => toggle(item.id)} />
        )}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text style={styles.headerText}>
              {blurryOutsideGroups.length} blurry photo{blurryOutsideGroups.length === 1 ? '' : 's'}
            </Text>
            <Pressable onPress={() => setSelectedIds(new Set(blurryOutsideGroups.map((m) => m.id)))}>
              <Text style={styles.selectAll}>Select all</Text>
            </Pressable>
          </View>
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
            await deleteBlurry(selectedIds);
            setDeleting(false);
            navigation.goBack();
          }}
        />
      </View>
    </View>
  );
}

function BlurryCell({ item, selected, onToggle }: { item: MediaInfo; selected: boolean; onToggle: () => void }) {
  return (
    <Pressable onPress={onToggle} style={styles.cell}>
      <View style={[styles.thumb, selected && styles.thumbSelected]}>
        <MediaThumbnail media={item} />
        {selected && (
          <View style={styles.checkOverlay}>
            <MaterialIcons name="check-circle" size={22} color={theme.color.signal} />
          </View>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.color.void,
    paddingHorizontal: 32,
  },
  body: { fontSize: 14, color: theme.color.mist, textAlign: 'center', marginTop: 10 },
  grid: { padding: 12, paddingBottom: 110 },
  row: { gap: 8, marginBottom: 8 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  headerText: { flex: 1, fontSize: 12, color: theme.color.mist },
  selectAll: { color: theme.color.signal, fontSize: 12.5, fontWeight: '600' },
  cell: { flex: 1 },
  thumb: {
    width: CELL,
    height: CELL,
    borderRadius: theme.radius.sm,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'transparent',
  },
  thumbSelected: { borderColor: theme.color.signal },
  checkOverlay: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: 'rgba(10,14,20,0.72)',
    borderRadius: 12,
  },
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
