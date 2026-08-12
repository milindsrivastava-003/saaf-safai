import { Platform } from 'react-native';
import * as MediaLibrary from 'expo-media-library/legacy';
import * as Notifications from 'expo-notifications';
import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import { Linking } from 'react-native';

/**
 * Single source of truth for what Saaf Safai can access and how it asks.
 *
 * Requests used to be scattered across the scanners and fired mid-task —
 * media access when the user tapped Scan, and notifications *after a scan
 * finished*, which is the worst possible moment to interrupt someone. The
 * onboarding flow needs to explain everything up front and then request
 * sequentially, so all of that has to live behind one interface.
 *
 * Two things here are deliberately NOT modelled as runtime permissions,
 * because Android does not treat them that way:
 *
 *  - Folder access (SAF) is a document *picker*, not a permission. There is
 *    no dialog to pre-request; the user chooses a folder in context and
 *    that grant is scoped to that folder. Putting it in an upfront
 *    "grant everything" sequence would be misleading and impossible.
 *
 *  - All Files Access (MANAGE_EXTERNAL_STORAGE) is granted through a system
 *    *settings screen*, not a dialog. It cannot be requested inline, and
 *    there is no callback — the user leaves the app, toggles it, and comes
 *    back, so status has to be re-checked on resume.
 */

export type PermissionState =
  | 'granted'
  | 'limited'
  | 'denied'
  | 'blocked'
  | 'unsupported'
  | 'unknown';

export interface PermissionSnapshot {
  media: PermissionState;
  notifications: PermissionState;
  allFiles: PermissionState;
}

/** Android API level, or 0 on other platforms. */
export const androidApiLevel: number =
  Platform.OS === 'android' ? Number(Platform.Version) : 0;

/** Android 13 (API 33) split storage into per-type media permissions and
 * introduced POST_NOTIFICATIONS as a runtime permission. */
const ANDROID_13 = 33;
/** Android 11 (API 30) introduced MANAGE_EXTERNAL_STORAGE and scoped
 * storage enforcement that makes it necessary for device-wide scanning. */
const ANDROID_11 = 30;

// ---------------------------------------------------------------------------
// Photos & videos
// ---------------------------------------------------------------------------

function mapMedia(response: MediaLibrary.PermissionResponse): PermissionState {
  if (response.accessPrivileges === 'limited') return 'limited';
  if (response.granted || response.accessPrivileges === 'all') return 'granted';
  // `canAskAgain === false` means the OS will no longer show the dialog —
  // the only route left is app settings, and the UI must say so rather than
  // pointlessly re-prompting.
  return response.canAskAgain === false ? 'blocked' : 'denied';
}

export async function checkMediaPermission(): Promise<PermissionState> {
  try {
    return mapMedia(await MediaLibrary.getPermissionsAsync());
  } catch {
    return 'unknown';
  }
}

export async function requestMediaPermission(): Promise<PermissionState> {
  try {
    const current = await MediaLibrary.getPermissionsAsync();
    // Already fully granted — do not re-prompt. Note that 'limited' is
    // deliberately NOT short-circuited: the user may want to widen it.
    if (current.granted && current.accessPrivileges !== 'limited') return 'granted';
    if (current.canAskAgain === false) return mapMedia(current);
    return mapMedia(await MediaLibrary.requestPermissionsAsync());
  } catch {
    return 'unknown';
  }
}

/** Android 14+ / iOS 14+ "selected photos" picker, to widen a limited grant. */
export async function presentLimitedPicker(): Promise<void> {
  try {
    await MediaLibrary.presentPermissionsPickerAsync();
  } catch (err) {
    console.warn('[permissions] presentPermissionsPickerAsync failed:', err);
  }
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export async function checkNotificationPermission(): Promise<PermissionState> {
  // Below Android 13 notifications need no runtime grant — reporting
  // 'granted' here keeps the UI from showing a request the OS would ignore.
  if (Platform.OS === 'android' && androidApiLevel < ANDROID_13) return 'granted';
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) return 'granted';
    return current.canAskAgain === false ? 'blocked' : 'denied';
  } catch {
    return 'unknown';
  }
}

export async function requestNotificationPermission(): Promise<PermissionState> {
  if (Platform.OS === 'android' && androidApiLevel < ANDROID_13) return 'granted';
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) return 'granted';
    if (current.canAskAgain === false) return 'blocked';
    const result = await Notifications.requestPermissionsAsync();
    if (result.granted) return 'granted';
    return result.canAskAgain === false ? 'blocked' : 'denied';
  } catch {
    return 'unknown';
  }
}

// ---------------------------------------------------------------------------
// All Files Access (MANAGE_EXTERNAL_STORAGE)
// ---------------------------------------------------------------------------

/** Shared-storage root. Readable in full only with All Files Access on
 * Android 11+; before that, legacy READ_EXTERNAL_STORAGE covered it. */
export const SHARED_STORAGE_ROOT = 'file:///storage/emulated/0/';

/**
 * Probes whether the app actually has device-wide shared-storage read
 * access, by attempting to list the storage root.
 *
 * This is a behavioural check rather than a permission query on purpose:
 * `MANAGE_EXTERNAL_STORAGE` is a special "appop" toggled in system
 * settings, and there is no Expo API that reports its state. Trying the
 * operation is both the most accurate answer (it reflects what the scanner
 * can really do) and avoids shipping a native module just to read a flag.
 */
export async function checkAllFilesAccess(): Promise<PermissionState> {
  if (Platform.OS !== 'android') return 'unsupported';
  // Below Android 11 there is no such permission; legacy storage access
  // already covers shared storage, so report it as granted if we have media
  // permission (which implies READ_EXTERNAL_STORAGE on those versions).
  if (androidApiLevel < ANDROID_11) {
    const media = await checkMediaPermission();
    return media === 'granted' ? 'granted' : 'denied';
  }

  try {
    const entries = await FileSystem.readDirectoryAsync(SHARED_STORAGE_ROOT);
    // A successful listing with real entries is proof of access. An empty
    // result is ambiguous (an genuinely empty root is implausible), so treat
    // it as not granted rather than claiming access we may not have.
    return entries.length > 0 ? 'granted' : 'denied';
  } catch {
    return 'denied';
  }
}

/**
 * Sends the user to the system screen where All Files Access is toggled.
 *
 * There is no result to await — Android grants this outside the app, so the
 * caller must re-check status when the app returns to the foreground.
 * Falls back to the app's own settings page if the specific screen is
 * unavailable on this OEM/version, so the user is never left with a
 * dead button.
 */
export async function openAllFilesAccessSettings(packageName: string): Promise<void> {
  if (Platform.OS !== 'android' || androidApiLevel < ANDROID_11) return;
  try {
    await IntentLauncher.startActivityAsync(
      IntentLauncher.ActivityAction.MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
      { data: `package:${packageName}` },
    );
  } catch (err) {
    console.warn('[permissions] per-app All Files screen unavailable, falling back:', err);
    try {
      await IntentLauncher.startActivityAsync(
        IntentLauncher.ActivityAction.MANAGE_ALL_FILES_ACCESS_PERMISSION,
      );
    } catch {
      await Linking.openSettings().catch(() => {});
    }
  }
}

/** Opens this app's system settings page — the only remaining route once a
 * permission has been permanently denied. */
export function openAppSettings(): Promise<void> {
  return Linking.openSettings();
}

// ---------------------------------------------------------------------------
// Snapshot + sequential request flow
// ---------------------------------------------------------------------------

export async function checkAll(): Promise<PermissionSnapshot> {
  const [media, notifications, allFiles] = await Promise.all([
    checkMediaPermission(),
    checkNotificationPermission(),
    checkAllFilesAccess(),
  ]);
  return { media, notifications, allFiles };
}

export type RequestStep = 'media' | 'notifications';

export interface StepResult {
  step: RequestStep;
  state: PermissionState;
  /** True when no dialog was shown because it was already granted. */
  skipped: boolean;
}

/**
 * Runs the runtime permission requests one at a time, awaiting each result
 * before starting the next.
 *
 * Sequencing is not cosmetic: Android queues concurrent permission requests
 * unpredictably and some OEM ROMs drop all but the first, so firing them
 * together produces missed dialogs. Awaiting each one also lets the caller
 * show which step is in progress.
 *
 * All Files Access is intentionally excluded — it is a settings screen with
 * no result to await, so it is offered separately after this completes.
 */
export async function requestSequentially(
  onStep?: (step: RequestStep) => void,
): Promise<StepResult[]> {
  const results: StepResult[] = [];

  const before = await checkMediaPermission();
  if (before === 'granted') {
    results.push({ step: 'media', state: 'granted', skipped: true });
  } else {
    onStep?.('media');
    results.push({ step: 'media', state: await requestMediaPermission(), skipped: false });
  }

  const notifBefore = await checkNotificationPermission();
  if (notifBefore === 'granted') {
    results.push({ step: 'notifications', state: 'granted', skipped: true });
  } else {
    onStep?.('notifications');
    results.push({
      step: 'notifications',
      state: await requestNotificationPermission(),
      skipped: false,
    });
  }

  return results;
}

/** Whether core scanning can run at all. 'limited' counts: the user chose
 * to share a subset and the app should scan exactly that subset. */
export function canScanMedia(state: PermissionState): boolean {
  return state === 'granted' || state === 'limited';
}
