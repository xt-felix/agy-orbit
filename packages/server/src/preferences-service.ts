import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface SessionConfigMemory {
  model?: string;
  thoughtLevel?: string;
  modeId?: string;
  updatedAt?: string;
}

export interface ClientPreferences {
  sandbox?: boolean;
  dangerouslySkipPermissions?: boolean;
  processPerSession?: boolean;
  profileId?: string;
  /** Last selected model value per cc-switch profile ID (or "default") */
  modelByProfile?: Record<string, string>;
  /** Last selected thinking level value per profile ID */
  thoughtByProfile?: Record<string, string>;
  /** Last selected mode ID per profile ID */
  modeByProfile?: Record<string, string>;
  /** Per-session remembered model/thinking/mode (pruned to latest 100) */
  sessionConfigs?: Record<string, SessionConfigMemory>;
}

export function getStateDir(): string {
  return process.env.AGY_CLIENT_STATE_DIR || path.join(os.homedir(), '.agy-web-client');
}

function getPrefsPath(): string {
  return path.join(getStateDir(), 'preferences.json');
}

export function loadPreferences(): ClientPreferences {
  const prefsPath = getPrefsPath();
  try {
    if (!fs.existsSync(prefsPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as ClientPreferences;
    }
  } catch {
    // ignore corrupt preferences
  }
  return {};
}

export function savePreferences(patch: Partial<ClientPreferences>): ClientPreferences {
  const prefsPath = getPrefsPath();
  const prev = loadPreferences();
  const next: ClientPreferences = { ...prev, ...patch };
  try {
    fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
    fs.writeFileSync(prefsPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch {
    // non-fatal
  }
  return next;
}

export function rememberModelChoice(
  profileKey: string,
  sessionId: string,
  patch: { model?: string; thoughtLevel?: string; modeId?: string },
): void {
  const prev = loadPreferences();
  const key = profileKey || 'default';

  const modelByProfile = { ...(prev.modelByProfile || {}) };
  const thoughtByProfile = { ...(prev.thoughtByProfile || {}) };
  const modeByProfile = { ...(prev.modeByProfile || {}) };
  const sessionConfigs = { ...(prev.sessionConfigs || {}) };

  if (patch.model) modelByProfile[key] = patch.model;
  if (patch.thoughtLevel) thoughtByProfile[key] = patch.thoughtLevel;
  if (patch.modeId) modeByProfile[key] = patch.modeId;

  if (sessionId) {
    sessionConfigs[sessionId] = {
      ...(sessionConfigs[sessionId] || {}),
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    // Prune oldest entries above 100
    const entries = Object.entries(sessionConfigs);
    if (entries.length > 100) {
      entries.sort((a, b) =>
        String(b[1].updatedAt || '').localeCompare(String(a[1].updatedAt || '')),
      );
      const kept: Record<string, SessionConfigMemory> = {};
      for (const [k, v] of entries.slice(0, 100)) kept[k] = v;
      savePreferences({
        modelByProfile,
        thoughtByProfile,
        modeByProfile,
        sessionConfigs: kept,
      });
      return;
    }
  }

  savePreferences({
    modelByProfile,
    thoughtByProfile,
    modeByProfile,
    sessionConfigs,
  });
}
