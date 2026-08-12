import { View, Text, StyleSheet, ScrollView, Platform, Pressable } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { useEffect } from 'react';
import { useOnboardingStore } from '../state/onboardingStore';
import { useScanStore } from '../state/scanStore';
import { currentPackageName } from './OnboardingScreen';
import { androidApiLevel, type PermissionState } from '../services/permissions';
import { AppButton } from '../components/AppButton';
import { theme } from '../theme';

/**
 * Permission status, and the routes to fix each one.
 *
 * Exists because permissions can change outside the app at any time (system
 * settings, Android auto-revoking unused permissions). Without somewhere to
 * see current state, a user whose access was revoked just sees scans
 * quietly returning less and has no way to work out why.
 *
 * Every row states the concrete consequence of its state rather than only
 * "Allowed"/"Denied", so the impact on what the app can find is legible.
 */
export function PermissionsScreen() {
  const permissions = useOnboardingStore((s) => s.permissions);
  const refresh = useOnboardingStore((s) => s.refreshPermissions);
  const requestAllFiles = useOnboardingStore((s) => s.requestAllFilesAccess);
  const widenLimited = useOnboardingStore((s) => s.widenLimitedMedia);
  const openSettings = useOnboardingStore((s) => s.openSettings);
  const aiEnabled = useScanStore((s) => s.aiEnabled);
  const setAiEnabled = useScanStore((s) => s.setAiEnabled);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const showNotifications = Platform.OS !== 'android' || androidApiLevel >= 33;
  const showAllFiles = Platform.OS === 'android' && androidApiLevel >= 30;

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.promiseCard}>
        <MaterialIcons name="lock" size={16} color={theme.color.signal} />
        <Text style={styles.promiseText}>
          Files are analysed on this device. Nothing is uploaded to a Saaf Safai server.
        </Text>
      </View>

      <Text style={styles.sectionLabel}>PRIVACY &amp; PERMISSIONS</Text>

      <PermissionRow
        icon="photo-library"
        title="Photos & Videos"
        state={permissions.media}
        grantedNote="Saaf Safai can scan your full photo and video library."
        limitedNote="Only the photos you selected are visible. Duplicates in the rest of your library will not be found."
        deniedNote="Photo and video scanning is unavailable. Duplicate and blur detection cannot run."
      />
      {permissions.media === 'limited' && (
        <View style={styles.rowAction}>
          <AppButton label="Select more photos" variant="text" onPress={widenLimited} />
        </View>
      )}
      {(permissions.media === 'denied' || permissions.media === 'blocked') && (
        <View style={styles.rowAction}>
          <AppButton label="Open app settings" variant="text" onPress={openSettings} />
        </View>
      )}

      {showAllFiles && (
        <>
          <PermissionRow
            icon="folder-open"
            title="Shared storage"
            state={permissions.allFiles}
            grantedNote="Saaf Safai can scan Downloads, Documents, APKs and archives across shared storage."
            deniedNote="Limited. Only folders you pick manually can be searched — APKs and archives elsewhere will not be found."
          />
          {permissions.allFiles !== 'granted' && (
            <View style={styles.rowAction}>
              <AppButton
                label="Grant full access"
                variant="text"
                onPress={() => requestAllFiles(currentPackageName())}
              />
            </View>
          )}
        </>
      )}

      {showNotifications && (
        <>
          <PermissionRow
            icon="notifications-none"
            title="Notifications"
            state={permissions.notifications}
            grantedNote="You'll be told when a long scan finishes."
            deniedNote="Scans still run; you just won't get a completion notification."
          />
          {(permissions.notifications === 'denied' || permissions.notifications === 'blocked') && (
            <View style={styles.rowAction}>
              <AppButton label="Open app settings" variant="text" onPress={openSettings} />
            </View>
          )}
        </>
      )}

      <Text style={[styles.sectionLabel, { marginTop: 22 }]}>ON-DEVICE INTELLIGENCE</Text>

      <View style={styles.card}>
        <View style={styles.cardHead}>
          <MaterialIcons name="auto-awesome" size={20} color={theme.color.mist} />
          <Text style={styles.cardTitle}>Smart similarity</Text>
          <Pressable
            onPress={() => setAiEnabled(!aiEnabled)}
            accessibilityRole="switch"
            accessibilityState={{ checked: aiEnabled }}
            accessibilityLabel="Toggle on-device smart similarity"
            hitSlop={8}
          >
            <MaterialIcons
              name={aiEnabled ? 'toggle-on' : 'toggle-off'}
              size={30}
              color={aiEnabled ? theme.color.signal : theme.color.mistDim}
            />
          </Pressable>
        </View>
        <Text style={styles.cardNote}>
          Runs a small image model on your phone to catch duplicates that differ by cropping,
          rotation or re-compression. The model is bundled in the app and works in airplane
          mode — no image, embedding, filename or path ever leaves your device, and there is no
          Saaf Safai server to send it to.
        </Text>
        <Text style={styles.cardNote}>
          It only suggests. Nothing is ever deleted without you reviewing and confirming it.
        </Text>
      </View>

      <View style={styles.scopeNote}>
        <Text style={styles.scopeText}>
          Android does not allow any app to read other apps&rsquo; private folders or system
          files. Saaf Safai scans as much of your accessible storage as Android permits, and no
          more.
        </Text>
      </View>

      <View style={{ height: 12 }} />
      <AppButton label="Re-check permissions" icon="refresh" variant="text" onPress={refresh} />
    </ScrollView>
  );
}

function stateLabel(state: PermissionState): { text: string; color: string; icon: keyof typeof MaterialIcons.glyphMap } {
  switch (state) {
    case 'granted':
      return { text: 'Allowed', color: theme.color.signal, icon: 'check-circle' };
    case 'limited':
      return { text: 'Partial', color: theme.color.reclaim, icon: 'error-outline' };
    case 'blocked':
      return { text: 'Blocked', color: theme.color.danger, icon: 'block' };
    case 'denied':
      return { text: 'Not allowed', color: theme.color.danger, icon: 'cancel' };
    case 'unsupported':
      return { text: 'N/A', color: theme.color.mistDim, icon: 'remove-circle-outline' };
    default:
      return { text: 'Checking…', color: theme.color.mistDim, icon: 'help-outline' };
  }
}

function PermissionRow({
  icon,
  title,
  state,
  grantedNote,
  limitedNote,
  deniedNote,
}: {
  icon: keyof typeof MaterialIcons.glyphMap;
  title: string;
  state: PermissionState;
  grantedNote: string;
  limitedNote?: string;
  deniedNote: string;
}) {
  const badge = stateLabel(state);
  const note =
    state === 'granted'
      ? grantedNote
      : state === 'limited'
        ? (limitedNote ?? deniedNote)
        : state === 'unknown'
          ? ''
          : deniedNote;

  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <MaterialIcons name={icon} size={20} color={theme.color.mist} />
        <Text style={styles.cardTitle}>{title}</Text>
        <View style={styles.badgeWrap}>
          <MaterialIcons name={badge.icon} size={14} color={badge.color} />
          <Text style={[styles.badgeText, { color: badge.color }]}>{badge.text}</Text>
        </View>
      </View>
      {note.length > 0 && <Text style={styles.cardNote}>{note}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, backgroundColor: theme.color.void, flexGrow: 1 },
  promiseCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: theme.color.ink,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.hairline,
    padding: 12,
    marginBottom: 18,
  },
  promiseText: { flex: 1, fontSize: 12, lineHeight: 17, color: theme.color.mist },
  sectionLabel: {
    fontFamily: theme.font.mono,
    fontSize: 11,
    letterSpacing: 1.5,
    color: theme.color.signal,
    marginBottom: 10,
  },
  card: {
    backgroundColor: theme.color.ink,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.hairline,
    padding: 14,
    marginBottom: 8,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardTitle: { flex: 1, fontSize: 14, fontWeight: '700', color: theme.color.text },
  badgeWrap: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  badgeText: { fontFamily: theme.font.mono, fontSize: 11, fontWeight: '700' },
  cardNote: { fontSize: 12, lineHeight: 18, color: theme.color.mist, marginTop: 8 },
  rowAction: { alignItems: 'flex-start', marginTop: -2, marginBottom: 10 },
  scopeNote: {
    borderLeftWidth: 2,
    borderLeftColor: theme.color.hairline,
    paddingLeft: 12,
    marginTop: 16,
  },
  scopeText: { fontSize: 12, lineHeight: 18, color: theme.color.mistDim },
});
