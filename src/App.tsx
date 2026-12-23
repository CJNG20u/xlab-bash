import { RepositoryPanel } from './components/RepositoryPanel.tsx';
import { WorkspaceNav, type WorkspaceDestination } from './components/WorkspaceNav.tsx';
import { useWorkspaceViewport } from './hooks/useWorkspaceViewport.ts';
import { VoicePrompt } from './components/VoicePrompt.tsx';
import { AgentsView, type AgentTarget } from './components/AgentsView.tsx';
import { usePWAUpdate } from './hooks/usePWAUpdate.ts';
import {
  FolderOpen,
  Keyboard,
  KeyboardOff,
  Maximize,
  Minimize,
  Minus,
  Plus,
  Search,
  Terminal,
  Smartphone,
  X,
  Zap,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuthScreen } from './components/AuthScreen.tsx';
import { DevKeyboard } from './components/DevKeyboard.tsx';
import { FilesView } from './components/FilesView.tsx';
import { HostKeyModal } from './components/HostKeyModal.tsx';
import { HostsView } from './components/HostsView.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { QuickBar } from './components/QuickBar.tsx';
import { SettingsModal, type SettingsTab } from './components/SettingsModal.tsx';
import { TerminalPane, type TerminalPaneHandle } from './components/TerminalPane.tsx';
import { api } from './lib/api.ts';
import { applyAppAccentTheme } from './lib/appThemes.ts';
import { DEFAULT_PC_6ROW_LAYOUT, DEFAULT_SETTINGS } from './lib/defaultLayout.ts';
import type {
  AppSettings,
  AuthStatus,
  ConnectionState,
  ContainerTerminalTarget,
  HostKeyPrompt,
  HostSummary,
  KeyboardLayoutRecord,
  KeyboardMode,
  QuickConnectTarget,
  ShellSessionInfo,
  SnippetItem,
  TerminalSession,
} from './types/index.ts';

// Open tabs are remembered (without any credentials) so a page reload or an
// app restart re-attaches to shells that are still running on the server.
const TABS_STORAGE_KEY = 'xlab-bash:tabs';
const LAST_TMUX_KEY = 'xlab-bash:last-tmux';
type LastTmux = AgentTarget & { session: string };

function loadLastTmux(): LastTmux | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(LAST_TMUX_KEY) ?? 'null');
    if (typeof value?.hostId === 'string' && typeof value.username === 'string' &&
        typeof value.session === 'string' && (value.containerId === undefined || typeof value.containerId === 'string')) return value;
  } catch { /* Storage is optional. */ }
}

interface StoredTab {
  id: string;
  title: string;
  subtitle: string;
  hostId?: string;
  container?: ContainerTerminalTarget;
  tmuxSession?: string;
  sessionKey: string;
}

function loadStoredTabs(): TerminalSession[] {
  try {
    const raw = window.localStorage.getItem(TABS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as StoredTab[]) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t) => t && typeof t.id === 'string' && typeof t.sessionKey === 'string')
      .map((t) => ({
        id: t.id,
        title: t.title,
        subtitle: t.subtitle,
        hostId: t.hostId,
        container: t.container,
        tmuxSession: t.tmuxSession,
        sessionKey: t.sessionKey,
        status: 'connecting' as const,
        reconnectAttempt: 0,
        hostKeyPrompt: null,
      }));
  } catch {
    return [];
  }
}

function saveStoredTabs(sessions: TerminalSession[]): void {
  try {
    const tabs: StoredTab[] = sessions
      .filter((s) => s.sessionKey)
      .map((s) => ({
        id: s.id,
        title: s.title,
        subtitle: s.subtitle,
        hostId: s.hostId,
        container: s.container,
        tmuxSession: s.tmuxSession,
        sessionKey: s.sessionKey!,
      }));
    window.localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(tabs));
  } catch {
    // storage unavailable (private mode): tabs just won't survive a reload
  }
}

function clearStoredTabs(): void {
  try {
    window.localStorage.removeItem(TABS_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export default function App() {
  const [authLoading, setAuthLoading] = useState(true);
  const [authStatus, setAuthStatus] = useState<AuthStatus>({
    authenticated: false,
    needsSetup: false,
    encryptionKeyConfigured: false,
    envAuthActive: false,
  });

  const workspaceRef = useWorkspaceViewport(authStatus.authenticated);
  const lastTerminal = useRef<string | null>(null);
  const [hosts, setHosts] = useState<HostSummary[]>([]);
  const [hostsLoaded, setHostsLoaded] = useState(false);
  const [snippets, setSnippets] = useState<SnippetItem[]>([]);
  const [layouts, setLayouts] = useState<KeyboardLayoutRecord[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);

  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [lastTmux, setLastTmux] = useState(loadLastTmux);
  const update = usePWAUpdate();
  const [tabsRestored, setTabsRestored] = useState(false);
  // Message for the sign-in screen when the login ran out while the app was open
  const [signedOutNotice, setSignedOutNotice] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<string>('agents');
  const [immersive, setImmersive] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('display');
  const [toast, setToast] = useState<string | null>(null);
  const [pushLink, setPushLink] = useState(() => window.location.search);
  const [repoTab, setRepoTab] = useState<string | null>(null);
  const [quickConnectOpen, setQuickConnectOpen] = useState(false);
  const [filesHost, setFilesHost] = useState<HostSummary | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const paneRefs = useRef<Record<string, TerminalPaneHandle | null>>({});

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 1800);
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    try {
      const [hRes, sRes, lRes, setRes] = await Promise.all([
        api.getHosts(),
        api.getSnippets(),
        api.getLayouts(),
        api.getSettings(),
      ]);
      setHosts(hRes.hosts);
      setHostsLoaded(true);
      setSnippets(sRes.snippets);
      setLayouts(lRes.layouts);
      setSettings(setRes.settings);
    } catch {
      // handled gracefully
    }
  }, []);

  useEffect(() => {
    applyAppAccentTheme(settings.accentTheme);
  }, [settings.accentTheme]);

  useEffect(() => {
    let mounted = true;
    api
      .getAuthStatus()
      .then((status) => {
        if (!mounted) return;
        setAuthStatus(status);
        if (status.authenticated) {
          loadWorkspaceData();
          const restored = loadStoredTabs();
          if (restored.length > 0) {
            setSessions(restored);
            setActiveView(restored[restored.length - 1].id);
          }
        }
        setTabsRestored(true);
      })
      .finally(() => {
        if (mounted) setAuthLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [loadWorkspaceData]);

  // Keep the remembered tab list in sync (only tabs bound to a running shell)
  useEffect(() => {
    if (tabsRestored && authStatus.authenticated) saveStoredTabs(sessions);
  }, [sessions, tabsRestored, authStatus.authenticated]);

  // The server refused this browser's login (expired / revoked): go to the sign-in
  // screen right away. Terminals unmount without ending their shells, which keep
  // running on the server and re-attach after you sign in again.
  useEffect(() => {
    api.onUnauthorized((message) => {
      setSignedOutNotice(message);
      setSettingsOpen(false);
      setAuthStatus((prev) => ({ ...prev, authenticated: false, username: undefined }));
    });
  }, []);

  // Coming back to the app after a while: check the login is still good
  useEffect(() => {
    if (!authStatus.authenticated) return;
    const recheck = () => {
      if (document.visibilityState !== 'visible') return;
      api
        .getAuthStatus()
        .then((status) => {
          if (!status.authenticated && !api.isSignedOut()) {
            setSignedOutNotice(status.signedOutReason || 'Sign in again to continue.');
            setSettingsOpen(false);
            setAuthStatus(status);
          }
        })
        .catch(() => {
          // offline: the terminals show their own reconnect state
        });
    };
    document.addEventListener('visibilitychange', recheck);
    return () => document.removeEventListener('visibilitychange', recheck);
  }, [authStatus.authenticated]);

  const handleAuthenticated = (status: AuthStatus) => {
    api.markSignedIn();
    setSignedOutNotice(null);
    setAuthStatus(status);
    loadWorkspaceData();
    const restored = loadStoredTabs();
    if (restored.length > 0) {
      setSessions(restored);
      setActiveView(restored[restored.length - 1].id);
    }
    setTabsRestored(true);
  };

  /** Called after "sign out everywhere": the server already ended every shell. */
  const handleSignedOutEverywhere = async () => {
    clearStoredTabs();
    setSessions([]);
    setActiveView('hosts');
    setSettingsOpen(false);
    const status = await api.getAuthStatus();
    setAuthStatus(status);
  };

  const handleSessionKey = useCallback((sessionId: string, sessionKey: string | undefined) => {
    setSessions((prev) =>
      prev.map((s) => (s.id === sessionId && s.sessionKey !== sessionKey ? { ...s, sessionKey } : s))
    );
  }, []);

  /** Open a tab for a shell that is running on the server (e.g. started on another device). */
  const resumeShell = (info: ShellSessionInfo) => {
    const existing = sessions.find((s) => s.sessionKey === info.key);
    if (existing) {
      setActiveView(existing.id);
      setSettingsOpen(false);
      return;
    }
    const id = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setSessions((prev) => [
      ...prev,
      {
        id,
        title: info.label,
        subtitle: info.target,
        hostId: info.hostId,
        container: info.container,
        tmuxSession: info.tmuxSession,
        sessionKey: info.key,
        status: 'connecting',
        reconnectAttempt: 0,
        hostKeyPrompt: null,
      },
    ]);
    setActiveView(id);
    setSettingsOpen(false);
  };

  const handleLogout = async () => {
    await api.logout();
    clearStoredTabs();
    setSessions([]);
    setActiveView('hosts');
    setSettingsOpen(false);
    const status = await api.getAuthStatus();
    setAuthStatus(status);
  };

  const updateSettings = useCallback(async (partial: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...partial }));
    try {
      const res = await api.saveSettings(partial);
      setSettings(res.settings);
    } catch {
      // keep optimistic UI update
    }
  }, []);

  const openSavedHost = (host: HostSummary) => {
    const id = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newSession: TerminalSession = {
      id,
      title: host.name,
      subtitle: `${host.username}@${host.host}:${host.port}`,
      hostId: host.id,
      status: 'connecting',
      reconnectAttempt: 0,
      hostKeyPrompt: null,
    };
    setSessions((prev) => [...prev, newSession]);
    setActiveView(id);
  };

  const openTmuxSession = (host: HostSummary, name: string) => {
    const existing = sessions.find(item => item.hostId === host.id && item.tmuxSession === name);
    if (existing) { focusTerminalTab(existing); return; }
    const id = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newSession: TerminalSession = {
      id, title: `${host.name} · ${name}`,
      subtitle: `${host.username}@${host.host} · tmux: ${name}`,
      hostId: host.id, tmuxSession: name,
      status: 'connecting', reconnectAttempt: 0, hostKeyPrompt: null,
    };
    setSessions(prev => [...prev, newSession]);
    setActiveView(id);
  };

  const openContainer = (host: HostSummary, container: ContainerTerminalTarget) => {
    const existing = container.tmuxSession && sessions.find(item => item.hostId === host.id &&
      item.container?.id === container.id && item.container.tmuxSession === container.tmuxSession &&
      (item.container.username ?? 'root') === (container.username ?? 'root'));
    if (existing) { focusTerminalTab(existing); return; }
    const id = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const title = `LXC ${container.id}${container.tmuxSession ? ` · ${container.tmuxSession}` : ''}`;
    setSessions(prev => [...prev, {
      id, title, subtitle: `${host.name} · ${container.username ?? 'root'}`,
      hostId: host.id, container,
      status: 'connecting', reconnectAttempt: 0, hostKeyPrompt: null,
    }]);
    setActiveView(id);
  };

  function focusTerminalTab(tab: TerminalSession) {
    setActiveView(tab.id);
    if (tab.status === 'disconnected' || tab.status === 'error') paneRefs.current[tab.id]?.reconnect();
  }

  const openQuickConnect = (target: QuickConnectTarget) => {
    const id = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newSession: TerminalSession = {
      id,
      title: target.name || target.host,
      subtitle: `${target.username}@${target.host}:${target.port}`,
      quickTarget: target,
      status: 'connecting',
      reconnectAttempt: 0,
      hostKeyPrompt: null,
    };
    setSessions((prev) => [...prev, newSession]);
    setActiveView(id);
  };

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const receive = (event: MessageEvent) => {
      if (event.data?.type !== 'xlab-open-push' || typeof event.data.url !== 'string') return;
      const url = new URL(event.data.url, window.location.origin);
      if (url.origin === window.location.origin && url.pathname === '/') setPushLink(url.search);
    };
    navigator.serviceWorker.addEventListener('message', receive);
    return () => navigator.serviceWorker.removeEventListener('message', receive);
  }, []);

  useEffect(() => {
    if (!authStatus.authenticated || !pushLink || !hostsLoaded) return;
    const params = new URLSearchParams(pushLink);
    const host = hosts.find(item => item.id === params.get('host'));
    const name = params.get('session');
    const containerId = params.get('container');
    const username = params.get('user');
    setPushLink('');
    if (!name || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) return;
    if (window.location.search === pushLink) window.history.replaceState(null, '', window.location.pathname);
    if (!host) { setActiveView('agents'); showToast('The notification’s saved host is unavailable.'); return; }
    if (containerId && !username) return;
    if (params.has('approvalUnavailable')) showToast('The approval is unavailable. Check the prompt in the session.');
    void attachVerified({ hostId: host.id, containerId: containerId ?? undefined, username: username ?? host.username }, name);
  }, [authStatus.authenticated, pushLink, hosts, hostsLoaded]);

  function attachAgent(target: AgentTarget, name: string) {
    const host = hosts.find(item => item.id === target.hostId);
    if (!host) return;
    if (target.containerId) openContainer(host, { id: target.containerId, username: target.username, tmuxSession: name });
    else openTmuxSession(host, name);
  }

  async function attachVerified(target: AgentTarget, name: string) {
    const host = hosts.find(item => item.id === target.hostId);
    if (!host || !/^[A-Za-z0-9_-]{1,64}$/.test(name) ||
        (target.containerId && (!/^[1-9][0-9]{2,8}$/.test(target.containerId) || !/^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/.test(target.username))) ||
        (!target.containerId && target.username !== host.username)) {
      showToast('The saved session target is unavailable.');
      return;
    }
    try {
      const result = target.containerId
        ? await api.listContainerSessions(host.id, target.containerId, target.username)
        : await api.listTmuxSessions(host.id);
      if (!result.sessions.some(session => session.name === name)) {
        showToast('This tmux session no longer exists.');
        return;
      }
      attachAgent(target, name);
    } catch { showToast('Could not verify the tmux session.'); }
  }

  const closeSession = (sessionId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const session = sessions.find(item => item.id === sessionId);
    if (!session) return;
    if (!session.tmuxSession && !session.container?.tmuxSession && session.sessionKey &&
      !window.confirm(`End shell "${session.title}"?`)) return;

    delete paneRefs.current[sessionId];
    setSessions((prev) => {
      const idx = prev.findIndex((s) => s.id === sessionId);
      const next = prev.filter((s) => s.id !== sessionId);
      if (activeView === sessionId) {
        if (next.length === 0) {
          setActiveView('hosts');
        } else {
          const fallback = next[Math.max(0, idx - 1)] || next[0];
          setActiveView(fallback.id);
        }
      }
      return next;
    });
  };

  const handleStatusChange = useCallback(
    (
      sessionId: string,
      status: ConnectionState,
      extra?: { errorMessage?: string; reconnectAttempt?: number }
    ) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                status,
                errorMessage:
                  extra && 'errorMessage' in extra ? extra.errorMessage : s.errorMessage,
                reconnectAttempt:
                  extra && typeof extra.reconnectAttempt === 'number'
                    ? extra.reconnectAttempt
                    : s.reconnectAttempt,
              }
            : s
        )
      );
      if (status === 'connected') {
        // Refresh hosts list in case a new host key fingerprint was saved
        api
          .getHosts()
          .then((res) => setHosts(res.hosts))
          .catch(() => {});
      }
    },
    []
  );

  const handleHostKeyPrompt = useCallback(
    (sessionId: string, prompt: HostKeyPrompt | null) => {
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, hostKeyPrompt: prompt } : s))
      );
    },
    []
  );

  const activeSession = useMemo(
    () => (activeView === 'hosts' ? null : sessions.find((s) => s.id === activeView) || null),
    [activeView, sessions]
  );
  useEffect(() => {
    if (activeSession) lastTerminal.current = activeSession.id;
    const name = activeSession?.container?.tmuxSession ?? activeSession?.tmuxSession;
    const host = hosts.find(item => item.id === activeSession?.hostId);
    if (!name || !host || activeSession?.status !== 'connected') return;
    const entry = {
      hostId: host.id, containerId: activeSession.container?.id, session: name,
      username: activeSession.container ? activeSession.container.username ?? 'root' : host.username,
    };
    setLastTmux(entry);
    try { localStorage.setItem(LAST_TMUX_KEY, JSON.stringify(entry)); } catch { /* Storage is optional. */ }
  }, [activeSession, hosts]);


  const activeLayout = useMemo(() => {
    const found = layouts.find((l) => l.id === settings.activeLayoutId);
    return found?.layout || layouts[0]?.layout || DEFAULT_PC_6ROW_LAYOUT;
  }, [layouts, settings.activeLayoutId]);

  const sendToActiveTerminal = useCallback(
    (seq: string) => {
      if (!activeSession) return;
      paneRefs.current[activeSession.id]?.sendData(seq);
    },
    [activeSession]
  );

  const cycleKeyboardMode = () => {
    const order: KeyboardMode[] = ['dev', 'native', 'hidden'];
    const next = order[(order.indexOf(settings.keyboardMode) + 1) % order.length];
    updateSettings({ keyboardMode: next });
    if (activeSession) {
      window.setTimeout(() => {
        if (next === 'native') {
          paneRefs.current[activeSession.id]?.focusTerminal(true);
        } else {
          paneRefs.current[activeSession.id]?.fit();
        }
      }, 40);
    }
    showToast(
      next === 'dev'
        ? 'Built-in Dev Keyboard'
        : next === 'native'
        ? 'Native Phone Keyboard'
        : 'Keyboard Hidden'
    );
  };

  if (authLoading) {
    return (
      <div className="h-dvh w-full bg-black flex items-center justify-center">
        <div className="text-xs font-mono-term text-accent">Loading xlab-bash...</div>
      </div>
    );
  }

  const updateNotice = update.available && (
    <div role="status" className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 border-b border-zinc-800 bg-black px-3 text-sm text-zinc-300">
      <span>Update available</span>
      {sessions.length > 0 ? <span className="py-2 text-xs">Close or detach terminal tabs to update.</span>
        : <button type="button" className="min-h-11 px-2 font-semibold text-accent" onClick={update.apply}>Update now</button>}
    </div>
  );

  if (!authStatus.authenticated) {
    return (
      <>
        <OfflineIndicator />
        {updateNotice}
        <AuthScreen
          authStatus={authStatus}
          notice={signedOutNotice || authStatus.signedOutReason}
          onAuthenticated={handleAuthenticated}
        />
      </>
    );
  }

  const repoSession = activeSession?.container?.tmuxSession ?? activeSession?.tmuxSession;
  const repoHost = hosts.find(host => host.id === activeSession?.hostId);
  const isTerminalActive = Boolean(activeSession);
  const hideNavigation = immersive && isTerminalActive;

  function openQuickConnectForm() {
    setActiveView('hosts');
    setQuickConnectOpen(true);
  }

  function selectDestination(destination: WorkspaceDestination) {
    if (destination === 'settings') {
      setSettingsTab('display');
      setSettingsOpen(true);
    } else if (destination === 'terminal') {
      const recent = sessions.find(session => session.id === lastTerminal.current);
      setActiveView(recent?.id ?? sessions[0]?.id ?? 'terminal');
    } else {
      setActiveView(destination);
    }
  }

  const currentDestination = settingsOpen ? 'settings' : filesHost ? 'files'
    : activeView === 'agents' || activeView === 'hosts' || activeView === 'files' ? activeView : 'terminal';

  return (
    <div ref={workspaceRef} className="workspace relative flex w-full flex-col overflow-hidden bg-black text-zinc-100">
      <OfflineIndicator />
      {updateNotice}

      {!hideNavigation && <div className="hidden shrink-0 md:flex md:items-center md:justify-between md:gap-3 md:border-b md:border-zinc-800 md:px-5 md:py-2">
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2 font-display text-lg font-semibold md:border-0 md:p-0">
          <span className="btn-accent-soft grid size-9 place-items-center rounded-xl border"><Terminal size={18} /></span>
          XLab Bash
        </div>
        <WorkspaceNav current={currentDestination} select={selectDestination} />
        <button type="button" className="btn-accent inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl px-3 text-sm font-semibold"
          onClick={openQuickConnectForm}><Zap size={16} />Quick Connect</button>
      </div>}

      {isTerminalActive && <header className="w-full shrink-0 border-b border-zinc-800 bg-black">
        <div className="flex min-h-11 items-center gap-1 overflow-x-auto px-2 no-scrollbar" aria-label="Terminal sessions">
          {sessions.map((sess) => {
            const isTabActive = activeView === sess.id;
            const statusColor =
              sess.status === 'connected'
                ? 'bg-emerald-400'
                : sess.status === 'connecting' ||
                  sess.status === 'reconnecting' ||
                  sess.status === 'verifying'
                ? 'bg-amber-400'
                : 'bg-red-500';

            return (
              <div
                key={sess.id}
                className={`flex min-h-10 max-w-48 shrink-0 items-center rounded-xl border text-xs transition ${
                  isTabActive
                    ? 'bg-black border-zinc-700 text-zinc-100'
                    : 'bg-zinc-950/60 border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
                }`}
              >
                <button type="button" aria-pressed={isTabActive} onClick={() => setActiveView(sess.id)}
                  className="flex min-h-10 min-w-0 items-center gap-2 pl-3">
                  <span className={`size-1.5 shrink-0 rounded-full ${statusColor}`} aria-label={sess.status} />
                  <span className="truncate font-mono-term">{sess.title}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => closeSession(sess.id, e)}
                  className="w-10 h-10 rounded flex items-center justify-center text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800 shrink-0"
                  aria-label={`Close ${sess.title}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}

          {sessions.length > 0 && (
            <button
              type="button"
              onClick={() => setActiveView('hosts')}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 shrink-0"
              aria-label="New connection"
              title="New connection"
            >
              <Plus className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Right: Compact Terminal & App Controls */}
        <div className="flex min-h-11 flex-wrap items-center justify-end gap-1 border-t border-zinc-800 px-2">
          <button type="button" onClick={() => setImmersive(value => !value)}
            title={immersive ? 'Show navigation' : 'Immersive terminal'}
            className="mr-auto inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-xs text-zinc-300 hover:bg-zinc-900">
            {immersive ? <Minimize size={15} aria-hidden="true" /> : <Maximize size={15} aria-hidden="true" />}
            {immersive ? 'Show navigation' : 'Immersive'}
          </button>
          {(activeSession?.container?.tmuxSession || activeSession?.tmuxSession) && (
            <button type="button" onClick={() => closeSession(activeSession.id)}
              title="Disconnect from tmux" className="h-9 px-2 rounded-lg text-xs text-zinc-300 hover:bg-zinc-900">
              Detach
            </button>
          )}
          {repoSession && repoHost && <button type="button" aria-label="Session repository"
            onClick={() => setRepoTab(activeSession!.id)} className="min-h-11 rounded-lg px-2 text-xs hover:bg-zinc-900">Git</button>}
          {activeSession?.status === 'connected' && <VoicePrompt key={activeSession.id} send={sendToActiveTerminal} />}
          {isTerminalActive && (
            <>
              {/* Font size +/- controls */}
              <div className="hidden sm:flex items-center border border-zinc-800 rounded-lg bg-black mr-1">
                <button
                  type="button"
                  onClick={() =>
                    updateSettings({ fontSize: Math.max(9, settings.fontSize - 1) })
                  }
                  className="w-7 h-7 flex items-center justify-center text-zinc-400 hover:text-zinc-100"
                  aria-label="Decrease font size"
                  title="Smaller font"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <span className="px-1 text-[11px] font-mono-term text-zinc-300">
                  {settings.fontSize}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    updateSettings({ fontSize: Math.min(26, settings.fontSize + 1) })
                  }
                  className="w-7 h-7 flex items-center justify-center text-zinc-400 hover:text-zinc-100"
                  aria-label="Increase font size"
                  title="Larger font"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => activeSession && paneRefs.current[activeSession.id]?.toggleSearch()}
                className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 transition"
                aria-label="Search terminal"
                title="Search terminal"
              >
                <Search className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={cycleKeyboardMode}
                className={`h-8 px-2 rounded-lg inline-flex items-center gap-1 text-[11px] font-medium border transition ${
                  settings.keyboardMode === 'dev'
                    ? 'btn-accent-soft'
                    : settings.keyboardMode === 'native'
                    ? 'bg-zinc-800 text-zinc-100 border-zinc-700'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 border-transparent'
                }`}
                aria-label="Switch keyboard mode"
                title="Toggle Dev Keyboard / Phone Keyboard / Hidden"
              >
                {settings.keyboardMode === 'dev' ? (
                  <>
                    <Keyboard className="w-3.5 h-3.5" />
                    <span className="hidden xs:inline">Dev</span>
                  </>
                ) : settings.keyboardMode === 'native' ? (
                  <>
                    <Smartphone className="w-3.5 h-3.5" />
                    <span className="hidden xs:inline">Native</span>
                  </>
                ) : (
                  <KeyboardOff className="w-3.5 h-3.5" />
                )}
              </button>
            </>
          )}

        </div>
      </header>}

      {/* Main Workspace Area */}
      <main className="relative flex min-h-0 flex-1 flex-col bg-black">
        {/* Saved Hosts View */}
        {activeView === 'hosts' && (
          <HostsView
            hosts={hosts}
            encryptionKeyConfigured={authStatus.encryptionKeyConfigured}
            onHostsChange={setHosts}
            onConnectSaved={openSavedHost}
            onConnectTmux={openTmuxSession}
            onConnectContainer={openContainer}
            onConnectQuick={target => { setQuickConnectOpen(false); openQuickConnect(target); }}
            quickConnectOpen={quickConnectOpen}
            setQuickConnectOpen={setQuickConnectOpen}
            onOpenFiles={setFilesHost}
            onToast={showToast}
          />
        )}

        {activeView === 'agents' && <AgentsView hosts={hosts} quickConnect={openQuickConnectForm}
          openHosts={() => selectDestination('hosts')} openFiles={() => selectDestination('files')}
          attach={attachAgent} attachVerified={attachVerified}
          resume={lastTmux ? () => attachVerified(lastTmux, lastTmux.session) : undefined} />}

        {activeView === 'terminal' && <section className="m-auto space-y-3 p-5 text-center">
          <Terminal className="mx-auto text-accent" size={28} aria-hidden="true" />
          <h1 className="text-2xl font-semibold">Terminal</h1>
          <button className="btn-accent min-h-11 rounded-xl px-5 font-semibold"
            onClick={() => setActiveView('hosts')}>Open a connection</button>
        </section>}

        {activeView === 'files' && <section className="min-h-0 flex-1 overflow-auto p-4 sm:p-8">
          <div className="mx-auto max-w-5xl space-y-4">
            <h1 className="text-3xl font-semibold">Files</h1>
            {!hosts.length && <button className="btn-accent min-h-11 rounded-xl px-4"
              onClick={() => setActiveView('hosts')}>Set up an SSH host</button>}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {hosts.map(host => <button key={host.id} onClick={() => setFilesHost(host)}
                className="flex min-w-0 items-center gap-3 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 text-left hover:border-accent">
                <span className="btn-accent-soft grid size-10 shrink-0 place-items-center rounded-xl border">
                  <FolderOpen size={18} aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <strong className="block truncate">{host.name}</strong>
                  <span className="block truncate font-mono-term text-xs text-zinc-400">{host.username}@{host.host}</span>
                </span>
              </button>)}
            </div>
          </div>
        </section>}

        {/* Persistent Open Terminal Sessions */}
        {sessions.map((session) => (
          <TerminalPane
            key={session.id}
            ref={(el) => {
              paneRefs.current[session.id] = el;
            }}
            session={session}
            isActive={activeView === session.id}
            fontSize={settings.fontSize}
            terminalTheme={settings.terminalTheme}
            keyboardMode={settings.keyboardMode}
            onFontSizeChange={(next) => updateSettings({ fontSize: next })}
            onStatusChange={handleStatusChange}
            onHostKeyPrompt={handleHostKeyPrompt}
            onSessionKey={handleSessionKey}
            onToast={showToast}
          />
        ))}

        {activeSession && repoTab === activeSession.id && repoSession && repoHost && <RepositoryPanel
          key={activeSession.id}
          target={{ hostId: repoHost.id, containerId: activeSession.container?.id,
            username: activeSession.container ? activeSession.container.username ?? 'root' : repoHost.username }}
          session={repoSession} close={() => setRepoTab(null)} />}

        {/* Docked Quick Bar + Built-In Dev Keyboard when a terminal tab is active */}
        {isTerminalActive && settings.keyboardMode !== 'hidden' && (
          <QuickBar
            items={settings.quickBarItems}
            snippets={snippets}
            showSnippets={settings.showSnippets}
            hapticEnabled={settings.hapticEnabled}
            onSendSequence={sendToActiveTerminal}
            onOpenSnippetsSettings={() => {
              setSettingsTab('snippets');
              setSettingsOpen(true);
            }}
            onPaste={() => activeSession && paneRefs.current[activeSession.id]?.paste()}
            onCopyOutputs={() => activeSession && paneRefs.current[activeSession.id]?.copyLastOutputs(3)}
          />
        )}

        {isTerminalActive && settings.keyboardMode === 'dev' && (
          <DevKeyboard
            layout={activeLayout}
            height={settings.keyboardHeight}
            hapticEnabled={settings.hapticEnabled}
            showKeyPreview={settings.showKeyPreview}
            onSendSequence={sendToActiveTerminal}
          />
        )}
      </main>

      {!hideNavigation && <div className="shrink-0 md:hidden">
        <WorkspaceNav current={currentDestination} select={selectDestination} />
      </div>}

      {/* Host Key Fingerprint Verification Modal */}
      {activeSession?.hostKeyPrompt && (
        <HostKeyModal
          prompt={activeSession.hostKeyPrompt}
          onAccept={() => paneRefs.current[activeSession.id]?.respondHostKey(true)}
          onReject={() => paneRefs.current[activeSession.id]?.respondHostKey(false)}
        />
      )}

      {/* Dark Settings Panel */}
      {settingsOpen && (
        <SettingsModal
          initialTab={settingsTab}
          settings={settings}
          snippets={snippets}
          layouts={layouts}
          username={authStatus.username}
          envAuthActive={authStatus.envAuthActive}
          openSessionKeys={sessions.map((s) => s.sessionKey).filter(Boolean) as string[]}
          onResumeShell={resumeShell}
          onSignedOutEverywhere={handleSignedOutEverywhere}
          onClose={() => setSettingsOpen(false)}
          onUpdateSettings={updateSettings}
          onSnippetsChange={setSnippets}
          onLayoutsChange={setLayouts}
          onLogout={handleLogout}
          onToast={showToast}
        />
      )}

      {/* SFTP File Browser */}
      {filesHost && (
        <FilesView host={filesHost} onClose={() => setFilesHost(null)} onToast={showToast} />
      )}

      {/* Ephemeral Toast Feedback */}
      {toast && (
        <div
          role="status"
          className="fixed top-13 left-1/2 -translate-x-1/2 z-50 rounded-lg border border-zinc-700 bg-zinc-900/95 px-3 py-1.5 text-xs font-medium text-zinc-100 shadow-lg pointer-events-none"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
