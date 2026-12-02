import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CcSwitchProfileInfo } from '@agy-client/shared';

export interface ResolvedCcSwitchProfile {
  info: CcSwitchProfileInfo;
  /** Runtime environment variables to inject into `agy acp` (never serialized to web clients) */
  env: Record<string, string>;
  /** Env keys to explicitly unset when switching away from API-key/custom profiles */
  unsetEnvKeys: string[];
}

const CC_SWITCH_ENV_KEYS = [
  'ANTIGRAVITY_APP_DATA_DIR',
  'GEMINI_API_KEY',
  'GOOGLE_GEMINI_BASE_URL',
  'GEMINI_MODEL',
];

function formatHostLabel(urlStr: string | null): string | null {
  if (!urlStr) return null;
  try {
    return new URL(urlStr).host;
  } catch {
    return urlStr;
  }
}

function parseDotEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) out[key] = val;
  }
  return out;
}

function readModelFromSettingsFile(appDataDir: string | null): string | null {
  if (!appDataDir) return null;
  const settingsPath = path.join(appDataDir, 'settings.json');
  try {
    if (!fs.existsSync(settingsPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
    return typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : null;
  } catch {
    return null;
  }
}

export async function loadCcSwitchProfiles(): Promise<ResolvedCcSwitchProfile[]> {
  const home = os.homedir();
  const ccSwitchDir = path.join(home, '.cc-switch');
  const dbPath = path.join(ccSwitchDir, 'cc-switch.db');
  const profiles: ResolvedCcSwitchProfile[] = [];

  if (fs.existsSync(dbPath)) {
    try {
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const rows = db
          .prepare(
            `SELECT id, app_type, name, is_current, settings_config
             FROM providers
             WHERE app_type IN ('agy', 'gemini')
             ORDER BY CASE app_type WHEN 'agy' THEN 0 ELSE 1 END, is_current DESC, sort_index ASC`,
          )
          .all() as Array<{
          id: string;
          app_type: string;
          name: string | null;
          is_current: number;
          settings_config: string | null;
        }>;

        for (const row of rows) {
          let parsed: Record<string, unknown> = {};
          try {
            if (row.settings_config) {
              parsed = JSON.parse(row.settings_config) as Record<string, unknown>;
            }
          } catch {
            parsed = {};
          }

          const rawEnv =
            parsed.env && typeof parsed.env === 'object'
              ? (parsed.env as Record<string, unknown>)
              : {};
          const env: Record<string, string> = {};
          for (const [k, v] of Object.entries(rawEnv)) {
            if (typeof v === 'string' && v.trim()) {
              env[k] = v.trim();
            }
          }

          const appType = row.app_type === 'agy' ? 'agy' : 'gemini';
          let appDataDir: string | null = null;
          if (appType === 'agy') {
            const candidate = path.join(ccSwitchDir, 'agy', row.id, 'antigravity-cli');
            if (fs.existsSync(candidate)) {
              appDataDir = candidate;
              env.ANTIGRAVITY_APP_DATA_DIR = candidate;
            }
          }

          const baseUrl = env.GOOGLE_GEMINI_BASE_URL || null;
          const configObj = parsed.config as Record<string, unknown> | undefined;
          const modelObj = configObj?.model as Record<string, unknown> | undefined;
          const defaultModel =
            readModelFromSettingsFile(appDataDir) ||
            (typeof modelObj?.name === 'string' && modelObj.name.trim()
              ? modelObj.name.trim()
              : null) ||
            env.GEMINI_MODEL ||
            null;

          const trimmedName = (row.name || '').trim();
          const hostLabel = formatHostLabel(baseUrl);
          const displayName = trimmedName
            ? `${trimmedName} (${appType})`
            : hostLabel
              ? `cc-switch ${appType} · ${hostLabel}`
              : `cc-switch ${appType} (${row.id.slice(0, 8)})`;

          profiles.push({
            info: {
              id: `${appType}:${row.id}`,
              source: 'cc-switch',
              appType,
              name: displayName,
              baseUrl,
              defaultModel,
              appDataDir,
              hasApiKey: Boolean(env.GEMINI_API_KEY),
              isCurrentInCcSwitch: Boolean(row.is_current),
            },
            env,
            unsetEnvKeys: CC_SWITCH_ENV_KEYS.filter((k) => !(k in env)),
          });
        }
      } finally {
        db.close();
      }
    } catch (err) {
      console.warn('[cc-switch] Failed to read ~/.cc-switch/cc-switch.db:', err);
    }
  }

  // Also check ~/.gemini/.env as a fallback if present and no cc-switch profiles matched
  const geminiDotEnvPath = path.join(home, '.gemini', '.env');
  if (profiles.length === 0 && fs.existsSync(geminiDotEnvPath)) {
    try {
      const env = parseDotEnv(fs.readFileSync(geminiDotEnvPath, 'utf8'));
      if (env.GEMINI_API_KEY || env.GOOGLE_GEMINI_BASE_URL) {
        const baseUrl = env.GOOGLE_GEMINI_BASE_URL || null;
        profiles.push({
          info: {
            id: 'gemini-env:default',
            source: 'gemini-env',
            appType: 'gemini',
            name: `~/.gemini/.env${baseUrl ? ` · ${formatHostLabel(baseUrl)}` : ''}`,
            baseUrl,
            defaultModel: env.GEMINI_MODEL || null,
            appDataDir: null,
            hasApiKey: Boolean(env.GEMINI_API_KEY),
            isCurrentInCcSwitch: false,
          },
          env,
          unsetEnvKeys: CC_SWITCH_ENV_KEYS.filter((k) => !(k in env)),
        });
      }
    } catch {
      // ignore unreadable .env
    }
  }

  // Always offer System / Official ~/.gemini/antigravity-cli profile
  const defaultAppData = path.join(home, '.gemini', 'antigravity-cli');
  profiles.push({
    info: {
      id: 'system:default',
      source: 'system',
      appType: 'system',
      name: 'System Default (~/.gemini / OAuth)',
      baseUrl: null,
      defaultModel: readModelFromSettingsFile(defaultAppData),
      appDataDir: defaultAppData,
      hasApiKey: false,
      isCurrentInCcSwitch: false,
    },
    env: {},
    unsetEnvKeys: [...CC_SWITCH_ENV_KEYS],
  });

  return profiles;
}

export function pickDefaultProfile(
  profiles: ResolvedCcSwitchProfile[],
  requestedId?: string,
): ResolvedCcSwitchProfile | null {
  if (profiles.length === 0) return null;

  if (requestedId) {
    const exact = profiles.find(
      (p) => p.info.id === requestedId || p.info.id.endsWith(`:${requestedId}`),
    );
    if (exact) return exact;
  }

  // 1. If launched inside a shell with ANTIGRAVITY_APP_DATA_DIR pointing to a cc-switch agy dir
  const envAppData = process.env.ANTIGRAVITY_APP_DATA_DIR;
  if (envAppData) {
    const matchingDir = profiles.find((p) => p.info.appDataDir === envAppData);
    if (matchingDir) return matchingDir;
  }

  // 2. Active `agy` provider marked is_current in cc-switch
  const currentAgy = profiles.find(
    (p) => p.info.appType === 'agy' && p.info.isCurrentInCcSwitch,
  );
  if (currentAgy) return currentAgy;

  // 3. Any `agy` provider with an initialized ~/.cc-switch/agy/<id>/antigravity-cli dir & API key
  const readyAgy = profiles.find(
    (p) => p.info.appType === 'agy' && (p.info.appDataDir || p.info.hasApiKey),
  );
  if (readyAgy) return readyAgy;

  // 4. Active `gemini` provider in cc-switch with credentials
  const currentGemini = profiles.find(
    (p) => p.info.appType === 'gemini' && p.info.isCurrentInCcSwitch && p.info.hasApiKey,
  );
  if (currentGemini) return currentGemini;

  // 5. Fallback to first available profile
  return profiles[0];
}

/**
 * Parse a human-readable model string like "Gemini 4 Neon (XHigh)" or slug "gemini-4-neon"
 * into normalized base model name and optional thought level.
 */
export function parsePreferredModel(modelSpec: string | null): {
  modelHint: string;
  thoughtHint: string | null;
} | null {
  if (!modelSpec || !modelSpec.trim()) return null;
  const trimmed = modelSpec.trim();
  const paren = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(trimmed);
  if (paren) {
    return {
      modelHint: paren[1].trim().toLowerCase(),
      thoughtHint: paren[2].trim().toLowerCase(),
    };
  }
  return {
    modelHint: trimmed.toLowerCase(),
    thoughtHint: null,
  };
}
