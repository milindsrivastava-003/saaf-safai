import * as Notifications from 'expo-notifications';

/**
 * The foreground-service integration (@supersami/rn-foreground-service) is
 * DISABLED as of this file — confirmed on real Android 14+ hardware to
 * enter a runaway internal error/retry loop ("Update Service Triggered" ->
 * error -> "Stop Service Triggered", repeating) badly enough that it
 * starved the JS thread and froze the actual scan's own progress. This
 * happened even after fixing the first bug (an undocumented required
 * `ServiceType` field missing from the package's published types) — two
 * separate real-device failures from one under-maintained native module is
 * enough to not trust it with the app's core feature. Continuous
 * background execution (surviving app-minimize) is dropped for now in
 * favor of not breaking scanning itself.
 *
 * What's kept and does work reliably: the completion notification below,
 * which is plain `expo-notifications` and has never errored in testing.
 *
 * To revisit background execution later: either find/vet a better-
 * maintained Android foreground-service library, or invest in a small
 * custom native module — don't re-enable this specific package without
 * re-verifying the retry-loop issue is actually fixed upstream.
 */

export function registerForegroundService(): void {
  // no-op — see file header.
}

/**
 * Reports whether we may post a notification. Deliberately does NOT request
 * the permission: this runs at the *end* of a scan, and popping a system
 * dialog there — after the user has been waiting, with no explanation of
 * why — was exactly the surprise-prompt behaviour the onboarding flow
 * replaced. Notifications are requested up front (see services/permissions)
 * and simply skipped here if the user declined.
 */
export async function ensureNotificationPermission(): Promise<boolean> {
  try {
    const current = await Notifications.getPermissionsAsync();
    return current.granted;
  } catch {
    return false;
  }
}

export async function startBackgroundScan(_title: string): Promise<void> {
  // no-op — see file header. Scanning still runs normally in the
  // foreground; it just won't survive minimizing the app for long.
}

export async function updateBackgroundScanProgress(_done: number, _total: number): Promise<void> {
  // no-op — see file header.
}

export async function stopBackgroundScan(): Promise<void> {
  // no-op — see file header.
}

/** Fires once scanning finishes. Reaches the user even if they've switched
 * away from the app, as long as the process itself is still alive. */
export async function notifyScanComplete(summary: string): Promise<void> {
  try {
    const ok = await ensureNotificationPermission();
    if (!ok) return;
    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Scan complete',
        body: summary,
      },
      trigger: null,
    });
  } catch (err) {
    console.warn('[backgroundScan] completion notification failed:', err);
  }
}
