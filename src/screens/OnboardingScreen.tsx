import { View, Text, StyleSheet, ScrollView, ActivityIndicator, Platform } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useOnboardingStore } from '../state/onboardingStore';
import { androidApiLevel } from '../services/permissions';
import { AppButton } from '../components/AppButton';
import { theme } from '../theme';

/**
 * First-run privacy and permission explanation.
 *
 * The whole point is that nothing is requested until the user has read this
 * and pressed Continue — previously the media dialog appeared the moment
 * they tapped Scan, and the notification dialog appeared *after* a scan
 * finished, both with no explanation of why.
 *
 * Every claim on this screen is checked against the implementation: the app
 * makes no network calls, so "stays on your device" is stated plainly; and
 * the storage wording is "as much as Android allows" because private app
 * sandboxes are genuinely unreachable.
 */
export function OnboardingScreen() {
  const phase = useOnboardingStore((s) => s.phase);
  const activeStep = useOnboardingStore((s) => s.activeStep);
  const grantAll = useOnboardingStore((s) => s.grantAll);
  const skip = useOnboardingStore((s) => s.skip);

  const requesting = phase === 'requesting';

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.header}>
        <MaterialIcons name="cleaning-services" size={36} color={theme.color.signal} />
        <Text style={styles.title}>Saaf Safai</Text>
        <Text style={styles.subtitle}>Secure File Manager</Text>
      </View>

      <View style={styles.promiseCard}>
        <MaterialIcons name="lock" size={18} color={theme.color.signal} />
        <View style={styles.promiseTextWrap}>
          <Text style={styles.promiseHeading}>Your files stay on your device.</Text>
          <Text style={styles.promiseBody}>
            Saaf Safai finds duplicates and junk entirely on your phone. Your files are never
            uploaded to a Saaf Safai server — there is no Saaf Safai account and no backend.
            Everything works offline.
          </Text>
        </View>
      </View>

      <Text style={styles.sectionLabel}>WHAT WE NEED ACCESS TO</Text>

      <PermissionCard
        icon="photo-library"
        title="Photos & Videos"
        required
        body="To find duplicate, similar, blurry and dark photos and videos. Every image is analysed on your device — nothing is sent anywhere."
      />

      <PermissionCard
        icon="folder-open"
        title="Files & Folders"
        body={
          androidApiLevel >= 30
            ? 'To clean Downloads, Documents, APKs and archives. Android asks for this in system settings, and you can also just pick individual folders instead. We only see shared storage — other apps’ private data stays private.'
            : 'To clean Downloads, Documents, APKs and archives in shared storage.'
        }
        note="Optional — you can grant this later, or pick folders one at a time."
      />

      {(Platform.OS !== 'android' || androidApiLevel >= 33) && (
        <PermissionCard
          icon="notifications-none"
          title="Notifications"
          body="Only to tell you when a long scan has finished. No marketing, ever."
          note="Optional — scanning works without it."
        />
      )}

      <View style={styles.scopeNote}>
        <Text style={styles.scopeText}>
          Saaf Safai scans as much of your accessible storage as Android allows. Android keeps
          other apps&rsquo; private folders and system files off-limits, and we cannot see them.
        </Text>
      </View>

      {requesting && (
        <View style={styles.requestingRow}>
          <ActivityIndicator color={theme.color.signal} />
          <Text style={styles.requestingText}>
            {activeStep === 'media'
              ? 'Waiting for photo & video permission…'
              : activeStep === 'notifications'
                ? 'Waiting for notification permission…'
                : 'Finishing up…'}
          </Text>
        </View>
      )}

      <View style={styles.actions}>
        <AppButton
          label={requesting ? 'Requesting…' : 'Continue'}
          icon="arrow-forward"
          onPress={grantAll}
          disabled={requesting}
        />
        <View style={{ height: 8 }} />
        <AppButton label="Not now" variant="text" onPress={skip} disabled={requesting} />
      </View>

      <Text style={styles.footnote}>
        Android will now show its own permission dialogs, one at a time. You can change any of
        these later in Settings.
      </Text>
    </ScrollView>
  );
}

function PermissionCard({
  icon,
  title,
  body,
  note,
  required,
}: {
  icon: keyof typeof MaterialIcons.glyphMap;
  title: string;
  body: string;
  note?: string;
  required?: boolean;
}) {
  return (
    <View style={styles.permCard}>
      <MaterialIcons name={icon} size={22} color={theme.color.signal} style={styles.permIcon} />
      <View style={styles.permTextWrap}>
        <View style={styles.permTitleRow}>
          <Text style={styles.permTitle}>{title}</Text>
          {required && <Text style={styles.requiredPill}>REQUIRED</Text>}
        </View>
        <Text style={styles.permBody}>{body}</Text>
        {note && <Text style={styles.permNote}>{note}</Text>}
      </View>
    </View>
  );
}

/** Package name is needed for the per-app All Files Access settings intent. */
export function currentPackageName(): string {
  return (
    Constants.expoConfig?.android?.package ??
    'com.spacecleaner.spacecleanerrn'
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingBottom: 40, backgroundColor: theme.color.void, flexGrow: 1 },
  header: { alignItems: 'center', marginTop: 24, marginBottom: 24 },
  title: {
    fontSize: 26,
    fontWeight: '800',
    color: theme.color.text,
    marginTop: 10,
    letterSpacing: 0.5,
  },
  subtitle: {
    fontFamily: theme.font.mono,
    fontSize: 11,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: theme.color.mist,
    marginTop: 4,
  },
  promiseCard: {
    flexDirection: 'row',
    gap: 12,
    backgroundColor: theme.color.ink,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.signal,
    padding: 16,
    marginBottom: 24,
  },
  promiseTextWrap: { flex: 1 },
  promiseHeading: { fontSize: 15, fontWeight: '700', color: theme.color.text, marginBottom: 6 },
  promiseBody: { fontSize: 13, lineHeight: 19, color: theme.color.mist },
  sectionLabel: {
    fontFamily: theme.font.mono,
    fontSize: 11,
    letterSpacing: 1.5,
    color: theme.color.mist,
    marginBottom: 10,
  },
  permCard: {
    flexDirection: 'row',
    gap: 12,
    backgroundColor: theme.color.ink,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.hairline,
    padding: 14,
    marginBottom: 10,
  },
  permIcon: { marginTop: 2 },
  permTextWrap: { flex: 1 },
  permTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  permTitle: { fontSize: 14, fontWeight: '700', color: theme.color.text },
  requiredPill: {
    fontFamily: theme.font.mono,
    fontSize: 9,
    letterSpacing: 1,
    color: theme.color.void,
    backgroundColor: theme.color.signal,
    borderRadius: 3,
    paddingHorizontal: 5,
    paddingVertical: 1,
    overflow: 'hidden',
  },
  permBody: { fontSize: 13, lineHeight: 19, color: theme.color.mist },
  permNote: { fontSize: 12, lineHeight: 17, color: theme.color.mistDim, marginTop: 5 },
  scopeNote: {
    borderLeftWidth: 2,
    borderLeftColor: theme.color.hairline,
    paddingLeft: 12,
    marginTop: 14,
    marginBottom: 24,
  },
  scopeText: { fontSize: 12, lineHeight: 18, color: theme.color.mistDim },
  requestingRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  requestingText: { fontSize: 13, color: theme.color.mist },
  actions: { marginTop: 4 },
  footnote: {
    fontSize: 11,
    lineHeight: 16,
    color: theme.color.mistDim,
    textAlign: 'center',
    marginTop: 18,
  },
});
