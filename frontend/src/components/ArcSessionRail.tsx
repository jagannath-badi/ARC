import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Trash2, Volume2, VolumeX, SlidersHorizontal, Settings, Check } from 'lucide-react';
import type { SessionSummary } from '../utils/sessionStorage';
import type { DisplayMessage } from './DiagnosticFeed';
import type { VoiceState } from '../hooks/useArcVoice';
import type { SettingsTab } from './ArcSettingsModal';
import { ArcGeometricMark } from './ArcGeometricMark';

export interface ArcSessionRailProps {
  isOpen: boolean;
  isMobile: boolean;
  onToggle: () => void;
  onNewSession: () => void;
  onResumeDraft?: () => void;
  currentMessages: DisplayMessage[];
  currentDutImage?: string | null;
  savedSessions: SessionSummary[];
  onRestoreSession: (session: SessionSummary) => void;
  onDeleteSession: (e: React.MouseEvent, sessionId: string) => void;
  activeSessionId?: string | null;
  isLoadingSessions?: boolean;
  // Transferred from ArcTopBar
  vaultConceptsCount: number;
  onToggleVault: () => void;
  isVoiceEnabled: boolean;
  onToggleVoice: () => void;
  onOpenSettings: (tab: SettingsTab, trigger: HTMLElement | null) => void;
  voiceState: VoiceState;
  isStreaming: boolean;
  errorMessage?: string | null;
}

const STATUS_LABELS: Record<'idle' | 'listen' | 'proc' | 'ready' | 'err' | 'pending' | 'speaking' | 'paused', string> = {
  idle: 'Ready',
  listen: 'Listening',
  proc: 'Thinking…',
  ready: 'Done',
  err: 'Error',
  pending: 'Starting audio',
  speaking: 'Speaking',
  paused: 'Paused',
};

function mapArcStatusKey(params: {
  voiceState: VoiceState;
  isStreaming: boolean;
  errorMessage?: string | null;
}): keyof typeof STATUS_LABELS {
  const { voiceState, isStreaming, errorMessage } = params;
  if (voiceState === 'listening' || voiceState === 'finalizing' || voiceState === 'rearm') return 'listen';
  if (voiceState === 'starting') return 'pending';
  if (voiceState === 'speaking') return 'speaking';
  if (voiceState === 'paused') return 'paused';
  if (isStreaming || voiceState === 'waiting') return 'proc';
  if (errorMessage) return 'err';
  return 'idle';
}

const SidebarIcon: React.FC<{ name: 'panel' | 'plus' | 'layers' | 'sliders' | 'search' | 'chat'; size?: number }> = ({
  name,
  size = 20,
}) => {
  return (
    <svg
      className="ic"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {name === 'panel' && (
        <>
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M9 4v16" />
        </>
      )}
      {name === 'plus' && <path d="M12 5v14M5 12h14" />}
      {name === 'layers' && (
        <>
          <path d="m12 3 9 5-9 5-9-5 9-5Z" />
          <path d="m3 13 9 5 9-5" />
        </>
      )}
      {name === 'sliders' && (
        <>
          <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
          <circle cx="16" cy="6" r="2" />
          <circle cx="10" cy="12" r="2" />
          <circle cx="18" cy="18" r="2" />
        </>
      )}
      {name === 'search' && (
        <>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </>
      )}
      {name === 'chat' && <path d="M4 5h16v11H9l-5 4z" />}
    </svg>
  );
};

export const ArcSessionRail: React.FC<ArcSessionRailProps> = ({
  isOpen,
  isMobile,
  onToggle,
  onNewSession,
  onResumeDraft,
  currentMessages,
  savedSessions,
  onRestoreSession,
  onDeleteSession,
  activeSessionId,
  isLoadingSessions,
  vaultConceptsCount,
  onToggleVault,
  isVoiceEnabled,
  onToggleVoice,
  onOpenSettings,
  voiceState,
  isStreaming,
  errorMessage,
}) => {
  const [isPopoverOpen, setIsPopoverOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{ left: number; top: number }>({ left: 278, top: 80 });
  const rtRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const indRef = useRef<HTMLDivElement>(null);
  const wasIndVisibleRef = useRef(false);

  const statusKey = mapArcStatusKey({ voiceState, isStreaming, errorMessage });
  const statusLabel = STATUS_LABELS[statusKey];
  const isCollapsedDesktop = !isMobile && !isOpen;
  const isDrawerOpenMobile = isMobile && isOpen;

  useEffect(() => {
    document.body.dataset.st = statusKey;
    const srst = document.getElementById('srst');
    if (srst && !['idle', 'proc', 'err'].includes(statusKey)) {
      srst.textContent = statusLabel;
    }
  }, [statusKey, statusLabel]);

  const hasUnsavedActive = currentMessages.length > 0 && !activeSessionId;
  const activeSavedIndex = savedSessions.findIndex((s) => s.id === activeSessionId);
  const indicatorIndex = hasUnsavedActive ? 0 : activeSavedIndex >= 0 ? activeSavedIndex : -1;

  useLayoutEffect(() => {
    const ind = indRef.current;
    if (!ind) return;
    if (indicatorIndex < 0) {
      ind.style.opacity = '0';
      wasIndVisibleRef.current = false;
      return;
    }
    const wasVisible = wasIndVisibleRef.current;
    if (!wasVisible) ind.style.transition = 'none';
    ind.style.transform = `translateY(${indicatorIndex * 42}px)`;
    if (!wasVisible) {
      void ind.offsetWidth;
      ind.style.transition = '';
    }
    ind.style.opacity = '1';
    wasIndVisibleRef.current = true;
  }, [indicatorIndex, hasUnsavedActive, savedSessions.length]);

  const openPopover = () => {
    if (isPopoverOpen) {
      setIsPopoverOpen(false);
      return;
    }
    const r = rtRef.current?.getBoundingClientRect();
    if (r) {
      setPopoverPos({
        left: isMobile ? r.left : r.right + 10,
        top: isMobile ? r.bottom + 8 : r.top,
      });
    }
    setIsPopoverOpen(true);
  };

  useEffect(() => {
    if (!isPopoverOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !popRef.current?.contains(target) &&
        !rtRef.current?.contains(target)
      ) {
        setIsPopoverOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !e.repeat) {
        e.preventDefault();
        setIsPopoverOpen(false);
        rtRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPopoverOpen]);

  const handleCloseDrawerThen = (fn: () => void) => {
    setIsPopoverOpen(false);
    if (isMobile && isOpen) {
      onToggle();
    }
    fn();
  };

  return (
    <>
      <button
        type="button"
        className="ib mb hv"
        id="mb"
        aria-label="Open menu"
        aria-expanded={isDrawerOpenMobile}
        onClick={onToggle}
      >
        <SidebarIcon name="panel" />
      </button>

      <div
        className="scrim"
        id="sc"
        onClick={isDrawerOpenMobile ? onToggle : undefined}
        aria-hidden="true"
      />

      <aside
        className="sb"
        id="sb"
        aria-label="ARC navigation"
        aria-hidden={isMobile && !isOpen ? true : undefined}
      >
        <div className="hd">
          <div className="brand lbl">
            <ArcGeometricMark />
            <div className="bn">
              <b>ARC</b>
              <span>Engineering Intelligence</span>
            </div>
          </div>
          <button
            type="button"
            className="ib hv"
            id="tg"
            onClick={onToggle}
            aria-label={isCollapsedDesktop ? 'Expand sidebar (Ctrl+B)' : 'Collapse sidebar (Ctrl+B)'}
            aria-expanded={!isCollapsedDesktop}
            data-tip={isCollapsedDesktop ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <SidebarIcon name="panel" />
          </button>
        </div>

        <button
          ref={rtRef}
          type="button"
          className="st hv"
          id="rt"
          aria-label="Response mode: Auto routing"
          aria-haspopup="menu"
          aria-expanded={isPopoverOpen}
          onClick={openPopover}
          data-tip="Response mode: Auto routing"
        >
          <svg className="sym" viewBox="0 0 32 32" aria-hidden="true">
            <circle cx="16" cy="16" r="14" pathLength={100} />
            <path className="gl" d="M9.5 24 16 8l6.5 16M12.2 18.5h7.6" />
          </svg>
          <span className="lbl stx">
            <b id="stl">{statusLabel}</b>
            <em id="rtl">Auto routing</em>
          </span>
        </button>

        <button
          type="button"
          className="it new hv"
          id="ns"
          onClick={() => handleCloseDrawerThen(onNewSession)}
          aria-label="Start fresh session"
          data-tip="New chat"
        >
          <SidebarIcon name="plus" />
          <span className="lbl">New chat</span>
        </button>

        <div className="sl lbl">Chats</div>

        <nav className="sess" id="ss" aria-label="Chats">
          <div
            ref={indRef}
            className="ind"
            id="ind"
            aria-hidden="true"
            style={{ opacity: 0 }}
          />

          {hasUnsavedActive && (
            <button
              type="button"
              className="it sit hv act"
              aria-current="true"
              onClick={() => {
                if (isMobile && isOpen) onToggle();
              }}
            >
              <SidebarIcon name="chat" size={18} />
              <span className="lbl">{currentMessages[0]?.content || 'Active Session'}</span>
            </button>
          )}

          {isLoadingSessions ? (
            <p className="emp lbl">Loading chats…</p>
          ) : !hasUnsavedActive && savedSessions.length === 0 ? (
            <p className="emp lbl">No chats yet.</p>
          ) : (
            savedSessions.map((sess) => {
              const isActive = !hasUnsavedActive && activeSessionId === sess.id;
              return (
                <div key={sess.id} className="group relative flex items-center sit">
                  <button
                    type="button"
                    onClick={() => handleCloseDrawerThen(() => onRestoreSession(sess))}
                    aria-current={isActive ? 'true' : undefined}
                    aria-label={`Restore session: ${sess.title || 'Untitled Session'}`}
                    className={`it sit hv pr-8 ${isActive ? 'act' : ''}`}
                  >
                    <SidebarIcon name="chat" size={18} />
                    <span className="lbl">{sess.title || 'Untitled Session'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteSession(e, sess.id);
                    }}
                    aria-label={`Delete archived session: ${sess.title || 'Untitled'}`}
                    title="Delete session"
                    className="lbl absolute right-1 top-1/2 -translate-y-1/2 z-10 min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-[var(--mut)] hover:text-[#e8a05a] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              );
            })
          )}
          {onResumeDraft && (
            <button className="it sit hv" type="button" aria-label="Resume unsaved draft"
              onClick={() => handleCloseDrawerThen(onResumeDraft)}>
              <SidebarIcon name="chat" size={18} />
              <span className="lbl">Resume unsaved draft</span>
            </button>
          )}
        </nav>

        <div className="bt">
          <button
            type="button"
            className="it hv"
            id="vt"
            onClick={() => handleCloseDrawerThen(onToggleVault)}
            aria-label="Open Knowledge Vault & Session History"
            data-tip={vaultConceptsCount > 0 ? `Vault (${vaultConceptsCount})` : 'Vault'}
          >
            <SidebarIcon name="layers" />
            <span className="lbl">Vault</span>
            {vaultConceptsCount > 0 && (
              <kbd className="lbl tabular-nums">{vaultConceptsCount}</kbd>
            )}
          </button>

          <button
            type="button"
            className="it hv"
            id="se"
            onClick={(e) => handleCloseDrawerThen(() => onOpenSettings('appearance', e.currentTarget))}
            aria-label="Workspace Settings"
            data-tip="Settings"
          >
            <SidebarIcon name="sliders" />
            <span className="lbl">Settings</span>
          </button>
        </div>
      </aside>

      {isPopoverOpen && (
        <div
          ref={popRef}
          className="pop"
          role="menu"
          aria-label="Routing and audio controls"
          style={{ left: `${popoverPos.left}px`, top: `${popoverPos.top}px` }}
        >
          <div className="pt">Modality Router</div>
          <button type="button" role="menuitemradio" aria-checked="true" onClick={() => setIsPopoverOpen(false)}>
            <Check className="w-4 h-4" aria-hidden="true" />
            <span>Auto routing (active)</span>
          </button>
          <p>
            Text and calculations are routed automatically; attached or active images use visual analysis.
          </p>
          <div className="pt">Voice &amp; Preferences</div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onToggleVoice();
            }}
            aria-label={isVoiceEnabled ? 'Mute voice responses' : 'Enable voice responses'}
          >
            {isVoiceEnabled ? (
              <Volume2 className="w-4 h-4 !opacity-100 !text-[var(--lime)]" aria-hidden="true" />
            ) : (
              <VolumeX className="w-4 h-4 !opacity-100 !text-[var(--tx2)]" aria-hidden="true" />
            )}
            <span>{isVoiceEnabled ? 'Voice responses: On' : 'Voice responses: Off'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => handleCloseDrawerThen(() => onOpenSettings('voice', rtRef.current))}
            aria-label="Configure playback voice, rate, and auto-speak"
          >
            <SlidersHorizontal className="w-4 h-4 !opacity-100 !text-[var(--mc)]" aria-hidden="true" />
            <span>Voice &amp; Audio settings</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => handleCloseDrawerThen(() => onOpenSettings('engine', rtRef.current))}
          >
            <Settings className="w-4 h-4 !opacity-100 !text-[var(--tx2)]" aria-hidden="true" />
            <span>Engine &amp; Privacy settings</span>
          </button>
        </div>
      )}
    </>
  );
};
