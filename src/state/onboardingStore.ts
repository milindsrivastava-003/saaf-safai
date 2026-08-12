import { create } from 'zustand';
import * as SQLite from 'expo-sqlite';
import {
  checkAll,
  requestSequentially,
  openAllFilesAccessSettings,
  presentLimitedPicker,
  openAppSettings,
  type PermissionSnapshot,
  type RequestStep,
} from '../services/permissions';

/**
 * Tracks whether the first-run privacy/permission explanation has been
 * shown, and the live permission state used by both onboarding and the
 * settings screen.
 *
 * Completion is persisted so the explanation appears exactly once. It is
 * stored separately from *permission* state on purpose: the user may later
 * revoke a permission in system settings, and that should surface as
 * degraded functionality with a retry, not as the onboarding reappearing
 * and re-explaining everything from scratch.
 *
 * Persistence reuses the existing SQLite database rather than adding
 * AsyncStorage — one storage dependency is enough for a single flag.
 */

const SETTINGS_TABLE = `CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
)`;

const ONBOARDING_KEY = 'onboarding_completed_v1';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = SQLite.openDatabaseAsync('space_cleaner_cache.db').then(async (db) => {
      await db.execAsync(SETTINGS_TABLE);
      return db;
    });
  }
  return dbPromise;
}

async function readCompleted(): Promise<boolean> {
  try {
    const db = await getDb();
    const row = await db.getFirstAsync<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      [ONBOARDING_KEY],
    );
    return row?.value === '1';
  } catch (err) {
    // If we cannot tell, show the onboarding. Explaining twice is a minor
    // annoyance; silently requesting permissions without explanation is the
    // exact thing this flow exists to prevent.
    console.warn('[onboarding] could not read completion flag, will show onboarding:', err);
    return false;
  }
}

async function writeCompleted(): Promise<void> {
  try {
    const db = await getDb();
    await db.runAsync('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)', [
      ONBOARDING_KEY,
      '1',
    ]);
  } catch (err) {
    console.warn('[onboarding] could not persist completion flag:', err);
  }
}

export type OnboardingPhase = 'loading' | 'needed' | 'requesting' | 'done';

interface OnboardingState {
  phase: OnboardingPhase;
  permissions: PermissionSnapshot;
  /** Which OS dialog is on screen right now, for the progress indicator. */
  activeStep: RequestStep | null;

  init: () => Promise<void>;
  refreshPermissions: () => Promise<void>;
  grantAll: () => Promise<void>;
  requestAllFilesAccess: (packageName: string) => Promise<void>;
  widenLimitedMedia: () => Promise<void>;
  openSettings: () => Promise<void>;
  /** Lets the user proceed without granting everything — the app still
   * works, with reduced coverage. */
  skip: () => Promise<void>;
}

const EMPTY: PermissionSnapshot = {
  media: 'unknown',
  notifications: 'unknown',
  allFiles: 'unknown',
};

export const useOnboardingStore = create<OnboardingState>()((set, get) => ({
  phase: 'loading',
  permissions: EMPTY,
  activeStep: null,

  init: async () => {
    const [completed, permissions] = await Promise.all([readCompleted(), checkAll()]);
    set({ permissions, phase: completed ? 'done' : 'needed' });
  },

  refreshPermissions: async () => {
    set({ permissions: await checkAll() });
  },

  grantAll: async () => {
    set({ phase: 'requesting' });
    try {
      await requestSequentially((step) => set({ activeStep: step }));
    } finally {
      set({ activeStep: null });
    }
    await get().refreshPermissions();
    await writeCompleted();
    set({ phase: 'done' });
  },

  requestAllFilesAccess: async (packageName: string) => {
    await openAllFilesAccessSettings(packageName);
    // No result to await: the grant happens in system settings. The app's
    // foreground listener re-checks on resume (see App.tsx).
  },

  widenLimitedMedia: async () => {
    await presentLimitedPicker();
    await get().refreshPermissions();
  },

  openSettings: async () => {
    await openAppSettings();
  },

  skip: async () => {
    await writeCompleted();
    await get().refreshPermissions();
    set({ phase: 'done' });
  },
}));
