import { useCallback, useEffect, useReducer, useRef } from 'react';
import type {
  ProtocolLogEntry,
  ServerStatus,
  ServerToClientMessage,
  SessionDelta,
  SessionState,
  SessionSummary,
} from '@agy-client/shared';
import * as api from '../lib/api';
import { isMacDesktopApp, notifyDesktop } from '../lib/desktop';

const LAST_SESSION_KEY = 'agy_last_selected_session_v1';

function readSavedSession(): { sessionId: string; cwd?: string } | null {
  try {
    const raw = localStorage.getItem(LAST_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { sessionId?: string; cwd?: string };
    return parsed?.sessionId ? { sessionId: parsed.sessionId, cwd: parsed.cwd } : null;
  } catch {
    return null;
  }
}

function writeSavedSession(sessionId: string | null, cwd?: string): void {
  try {
    if (!sessionId) {
      localStorage.removeItem(LAST_SESSION_KEY);
    } else {
      localStorage.setItem(LAST_SESSION_KEY, JSON.stringify({ sessionId, cwd }));
    }
  } catch {
    // ignore storage errors
  }
}

export interface ToastMessage {
  id: string;
  level: 'error' | 'info' | 'success';
  text: string;
}

interface ClientStoreState {
  wsConnected: boolean;
  bootstrapping: boolean;
  status: ServerStatus | null;
  sessions: SessionSummary[];
  activeSessions: Record<string, SessionState>;
  selectedSessionId: string | null;
  protocolLogs: ProtocolLogEntry[];
  toasts: ToastMessage[];
}

type Action =
  | { type: 'ws_state'; connected: boolean }
  | { type: 'bootstrap_done' }
  | { type: 'server_msg'; msg: ServerToClientMessage }
  | { type: 'merge_session_snapshot'; session: SessionState }
  | { type: 'select_session'; sessionId: string | null }
  | { type: 'add_toast'; toast: ToastMessage }
  | { type: 'dismiss_toast'; id: string }
  | { type: 'clear_logs' };

const initialState: ClientStoreState = {
  wsConnected: false,
  bootstrapping: true,
  status: null,
  sessions: [],
  activeSessions: {},
  selectedSessionId: null,
  protocolLogs: [],
  toasts: [],
};

function applyDeltaToSession(session: SessionState, delta: SessionDelta): SessionState {
  switch (delta.kind) {
    case 'timeline_append':
      return {
        ...session,
        updatedAt: delta.item.timestamp,
        timeline: [...session.timeline, delta.item],
      };

    case 'timeline_text_delta': {
      const timeline = [...session.timeline];
      const idx = timeline.findIndex((it) => it.id === delta.itemId);
      if (idx >= 0) {
        const target = timeline[idx];
        if (target.type === 'assistant' || target.type === 'thought' || target.type === 'user') {
          timeline[idx] = {
            ...target,
            text: target.text + delta.delta,
            timestamp: delta.timestamp,
          };
          return { ...session, updatedAt: delta.timestamp, timeline };
        }
      }
      // Fallback if item wasn't found yet
      timeline.push({
        id: delta.itemId,
        type: delta.itemType,
        text: delta.delta,
        timestamp: delta.timestamp,
      });
      return { ...session, updatedAt: delta.timestamp, timeline };
    }

    case 'tool_call_upsert': {
      const timeline = [...session.timeline];
      const idx = timeline.findIndex(
        (it) => it.type === 'tool_call' && it.toolCall.toolCallId === delta.toolCall.toolCallId,
      );
      if (idx >= 0) {
        timeline[idx] = {
          ...timeline[idx],
          type: 'tool_call',
          toolCall: delta.toolCall,
        };
      } else {
        timeline.push({
          id: `tc_${delta.toolCall.toolCallId}`,
          type: 'tool_call',
          toolCall: delta.toolCall,
          timestamp: delta.timestamp,
        });
      }
      return { ...session, updatedAt: delta.timestamp, timeline };
    }

    case 'config_options': {
      const modeOpt = delta.configOptions.find((o) => o.category === 'mode' || o.id === 'mode');
      return {
        ...session,
        configOptions: delta.configOptions,
        currentModeId:
          modeOpt && typeof modeOpt.currentValue === 'string'
            ? modeOpt.currentValue
            : session.currentModeId,
      };
    }

    case 'current_mode':
      return {
        ...session,
        currentModeId: delta.modeId,
        configOptions: session.configOptions.map((o) =>
          o.category === 'mode' || o.id === 'mode' ? { ...o, currentValue: delta.modeId } : o,
        ),
      };

    case 'available_commands':
      return { ...session, availableCommands: delta.commands };

    case 'usage':
      return { ...session, usage: delta.usage };

    case 'plan':
      return { ...session, plan: delta.plan };

    case 'subagent_upsert': {
      const idx = session.subagents.findIndex((s) => s.sessionId === delta.subagent.sessionId);
      const next = [...session.subagents];
      if (idx >= 0) next[idx] = delta.subagent;
      else next.push(delta.subagent);
      return { ...session, subagents: next };
    }

    case 'prompt_suggestions':
      return { ...session, promptSuggestions: delta.suggestions };

    case 'meta':
      return {
        ...session,
        title: delta.title !== undefined ? delta.title : session.title,
        updatedAt: delta.updatedAt !== undefined ? delta.updatedAt : session.updatedAt,
        isRunning: delta.isRunning !== undefined ? delta.isRunning : session.isRunning,
        stopReason: delta.stopReason !== undefined ? delta.stopReason : session.stopReason,
      };
  }
}

function reducer(state: ClientStoreState, action: Action): ClientStoreState {
  switch (action.type) {
    case 'ws_state':
      return { ...state, wsConnected: action.connected };
    case 'bootstrap_done':
      return { ...state, bootstrapping: false };
    case 'select_session':
      return { ...state, selectedSessionId: action.sessionId };
    case 'add_toast':
      return { ...state, toasts: [...state.toasts.slice(-4), action.toast] };
    case 'dismiss_toast':
      return { ...state, toasts: state.toasts.filter((t) => t.id !== action.id) };
    case 'clear_logs':
      return { ...state, protocolLogs: [] };

    case 'merge_session_snapshot': {
      const existing = state.activeSessions[action.session.sessionId];
      if (!existing) {
        return {
          ...state,
          activeSessions: {
            ...state.activeSessions,
            [action.session.sessionId]: action.session,
          },
        };
      }
      // Preserve live WS updates that may have arrived before the HTTP response resolved
      return {
        ...state,
        activeSessions: {
          ...state.activeSessions,
          [action.session.sessionId]: {
            ...action.session,
            availableCommands:
              existing.availableCommands.length > action.session.availableCommands.length
                ? existing.availableCommands
                : action.session.availableCommands,
            usage: existing.usage ?? action.session.usage,
            timeline:
              existing.timeline.length > action.session.timeline.length
                ? existing.timeline
                : action.session.timeline,
            pendingPermissions:
              existing.pendingPermissions.length > action.session.pendingPermissions.length
                ? existing.pendingPermissions
                : action.session.pendingPermissions,
            pendingElicitations:
              existing.pendingElicitations.length > action.session.pendingElicitations.length
                ? existing.pendingElicitations
                : action.session.pendingElicitations,
            subagents:
              existing.subagents.length > action.session.subagents.length
                ? existing.subagents
                : action.session.subagents,
            promptSuggestions:
              existing.promptSuggestions.length > action.session.promptSuggestions.length
                ? existing.promptSuggestions
                : action.session.promptSuggestions,
          },
        },
      };
    }

    case 'server_msg': {
      const msg = action.msg;
      switch (msg.type) {
        case 'init': {
          const activeIds = Object.keys(msg.activeSessions);
          const saved = readSavedSession();
          const nextSelected =
            state.selectedSessionId && msg.activeSessions[state.selectedSessionId]
              ? state.selectedSessionId
              : saved?.sessionId && msg.activeSessions[saved.sessionId]
                ? saved.sessionId
                : activeIds[0] || null;
          return {
            ...state,
            bootstrapping: false,
            status: msg.status,
            sessions: msg.sessions,
            activeSessions: msg.activeSessions,
            selectedSessionId: nextSelected,
            protocolLogs: msg.protocolLogs,
          };
        }

        case 'status_update':
          return { ...state, status: msg.status };

        case 'sessions_list':
          return { ...state, sessions: msg.sessions };

        case 'session_snapshot':
          return {
            ...state,
            selectedSessionId: state.selectedSessionId || msg.session.sessionId,
            activeSessions: {
              ...state.activeSessions,
              [msg.session.sessionId]: msg.session,
            },
          };

        case 'session_delta': {
          const current = state.activeSessions[msg.sessionId];
          if (!current) return state;
          return {
            ...state,
            activeSessions: {
              ...state.activeSessions,
              [msg.sessionId]: applyDeltaToSession(current, msg.delta),
            },
          };
        }

        case 'session_removed': {
          const nextActive = { ...state.activeSessions };
          delete nextActive[msg.sessionId];
          const remainingIds = Object.keys(nextActive);
          return {
            ...state,
            activeSessions: nextActive,
            selectedSessionId:
              state.selectedSessionId === msg.sessionId
                ? remainingIds[0] || null
                : state.selectedSessionId,
          };
        }

        case 'permission_request': {
          const current = state.activeSessions[msg.request.sessionId];
          if (!current) return state;
          const exists = current.pendingPermissions.some(
            (p) => p.requestId === msg.request.requestId,
          );
          if (exists) return state;
          return {
            ...state,
            activeSessions: {
              ...state.activeSessions,
              [msg.request.sessionId]: {
                ...current,
                pendingPermissions: [...current.pendingPermissions, msg.request],
              },
            },
          };
        }

        case 'permission_resolved': {
          const current = state.activeSessions[msg.sessionId];
          if (!current) return state;
          return {
            ...state,
            activeSessions: {
              ...state.activeSessions,
              [msg.sessionId]: {
                ...current,
                pendingPermissions: current.pendingPermissions.filter(
                  (p) => p.requestId !== msg.requestId,
                ),
              },
            },
          };
        }

        case 'elicitation_request': {
          const current = state.activeSessions[msg.request.sessionId];
          if (!current) return state;
          const exists = current.pendingElicitations.some(
            (e) => e.requestId === msg.request.requestId,
          );
          if (exists) return state;
          return {
            ...state,
            activeSessions: {
              ...state.activeSessions,
              [msg.request.sessionId]: {
                ...current,
                pendingElicitations: [...current.pendingElicitations, msg.request],
              },
            },
          };
        }

        case 'elicitation_resolved': {
          const current = state.activeSessions[msg.sessionId];
          if (!current) return state;
          return {
            ...state,
            activeSessions: {
              ...state.activeSessions,
              [msg.sessionId]: {
                ...current,
                pendingElicitations: current.pendingElicitations.filter(
                  (e) => e.requestId !== msg.requestId,
                ),
              },
            },
          };
        }

        case 'protocol_log': {
          const nextLogs = [...state.protocolLogs, msg.entry];
          if (nextLogs.length > 250) {
            nextLogs.splice(0, nextLogs.length - 250);
          }
          return { ...state, protocolLogs: nextLogs };
        }

        case 'error':
          return state;
      }
    }
  }
}

export function useAgyClient(notificationsEnabled = false) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const disposedRef = useRef(false);
  const notifyEnabledRef = useRef(notificationsEnabled);
  notifyEnabledRef.current = notificationsEnabled;

  const fireNotification = useCallback((title: string, body: string) => {
    if (!notifyEnabledRef.current) return;
    if (isMacDesktopApp()) {
      if (document.hidden || !document.hasFocus()) {
        notifyDesktop(title, body);
      }
      return;
    }
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (!document.hidden) return;
    try {
      new Notification(title, { body });
    } catch {
      // ignore
    }
  }, []);

  const pushToast = useCallback((level: ToastMessage['level'], text: string) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    dispatch({ type: 'add_toast', toast: { id, level, text } });
    window.setTimeout(() => {
      dispatch({ type: 'dismiss_toast', id });
    }, 5000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    dispatch({ type: 'dismiss_toast', id });
  }, []);

  useEffect(() => {
    disposedRef.current = false;
    let attempt = 0;

    async function connect() {
      try {
        const boot = await api.bootstrap();
        if (disposedRef.current) return;

        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(boot.token)}`;
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          attempt = 0;
          dispatch({ type: 'ws_state', connected: true });
        };

        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(String(ev.data)) as ServerToClientMessage;
            if (msg.type === 'permission_request') {
              fireNotification(
                'Orbit: Permission Required',
                msg.request.toolCall.title || 'Tool execution requires approval',
              );
            } else if (msg.type === 'elicitation_request') {
              fireNotification('Orbit: Question', msg.request.message);
            } else if (
              msg.type === 'session_delta' &&
              msg.delta.kind === 'meta' &&
              msg.delta.isRunning === false &&
              msg.delta.stopReason === 'end_turn'
            ) {
              fireNotification('Orbit: Task Completed', 'The agent finished its response.');
            }
            if (msg.type === 'error') {
              pushToast('error', msg.message);
            } else {
              dispatch({ type: 'server_msg', msg });
            }
          } catch {
            // ignore malformed frames
          }
        };

        ws.onclose = () => {
          dispatch({ type: 'ws_state', connected: false });
          wsRef.current = null;
          if (!disposedRef.current) {
            const delay = Math.min(8000, 800 * Math.pow(1.6, attempt++));
            reconnectTimerRef.current = window.setTimeout(() => void connect(), delay);
          }
        };

        ws.onerror = () => {
          ws.close();
        };
      } catch (err) {
        dispatch({ type: 'bootstrap_done' });
        if (!disposedRef.current) {
          const delay = Math.min(8000, 1200 * Math.pow(1.5, attempt++));
          reconnectTimerRef.current = window.setTimeout(() => void connect(), delay);
        }
        console.error('Bootstrap failed:', err);
      }
    }

    void connect();

    return () => {
      disposedRef.current = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
    };
  }, []);

  const selectSession = useCallback((sessionId: string | null) => {
    dispatch({ type: 'select_session', sessionId });
    if (!sessionId) {
      writeSavedSession(null);
    }
  }, []);

  // Persist currently active sessionId + cwd across page refreshes & server restarts
  const activeSession = state.selectedSessionId
    ? state.activeSessions[state.selectedSessionId] || null
    : null;

  useEffect(() => {
    if (activeSession) {
      writeSavedSession(activeSession.sessionId, activeSession.cwd);
    }
  }, [activeSession]);

  // If browser refreshed after a server restart (activeSessions empty), automatically reload
  // the user's last viewed session (unless `?openDir=` is explicitly opening another folder).
  const autoRestoredRef = useRef(false);
  useEffect(() => {
    if (autoRestoredRef.current) return;
    if (state.bootstrapping || !state.status?.connected || !state.status?.authenticated) return;
    if (state.selectedSessionId) {
      autoRestoredRef.current = true;
      return;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.has('openDir') || params.has('newWindow')) {
      autoRestoredRef.current = true;
      return;
    }

    const saved = readSavedSession();
    if (!saved?.sessionId) {
      autoRestoredRef.current = true;
      return;
    }
    const match = state.sessions.find((s) => s.sessionId === saved.sessionId);
    if (!match) return;

    autoRestoredRef.current = true;
    void api
      .loadSession(match.sessionId, match.cwd || saved.cwd)
      .then(({ session }) => {
        dispatch({ type: 'merge_session_snapshot', session });
        dispatch({ type: 'select_session', sessionId: session.sessionId });
      })
      .catch(() => {
        // Non-fatal: user stays on welcome screen if session no longer exists
      });
  }, [state.bootstrapping, state.status, state.selectedSessionId, state.sessions]);

  const createSession = useCallback(
    async (
      cwd?: string,
      additionalDirectories?: string[],
      opts?: { select?: boolean },
    ) => {
      const shouldSelect = opts?.select ?? true;
      const { session } = await api.createSession(cwd, additionalDirectories);
      dispatch({ type: 'merge_session_snapshot', session });
      if (shouldSelect) {
        dispatch({ type: 'select_session', sessionId: session.sessionId });
        writeSavedSession(session.sessionId, session.cwd);
      }
      return session;
    },
    [],
  );

  const openSession = useCallback(
    async (
      sessionId: string,
      mode: 'load' | 'resume' = 'load',
      cwd?: string,
      opts?: { select?: boolean },
    ) => {
      const shouldSelect = opts?.select ?? true;
      if (state.activeSessions[sessionId] && mode === 'resume') {
        if (shouldSelect) {
          dispatch({ type: 'select_session', sessionId });
          writeSavedSession(sessionId, state.activeSessions[sessionId].cwd);
        }
        return state.activeSessions[sessionId];
      }
      const { session } =
        mode === 'load'
          ? await api.loadSession(sessionId, cwd)
          : await api.resumeSession(sessionId, cwd);
      dispatch({ type: 'merge_session_snapshot', session });
      if (shouldSelect) {
        dispatch({ type: 'select_session', sessionId: session.sessionId });
        writeSavedSession(session.sessionId, session.cwd);
      }
      return session;
    },
    [state.activeSessions],
  );

  const closeSession = useCallback(async (sessionId: string) => {
    const saved = readSavedSession();
    if (saved?.sessionId === sessionId) {
      writeSavedSession(null);
    }
    await api.closeSession(sessionId);
  }, []);

  const clearLogs = useCallback(() => {
    dispatch({ type: 'clear_logs' });
  }, []);

  return {
    ...state,
    activeSession,
    selectSession,
    createSession,
    openSession,
    closeSession,
    clearLogs,
    pushToast,
    dismissToast,
  };
}
