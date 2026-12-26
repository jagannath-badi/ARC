import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X,
  Layers,
  Trash2,
  Loader2,
  Camera,
  MessageSquare,
  BookmarkPlus,
  Clock,
  FileText,
  AlertCircle,
  CheckCircle2,
  ExternalLink,
} from 'lucide-react';
import {
  saveSessionToStorage,
  type SessionSummary,
} from '../utils/sessionStorage';
import type { SessionArtifact } from '../api';
import type { DisplayMessage } from './DiagnosticFeed';

export interface VaultDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  currentMessages: DisplayMessage[];
  currentDutImage: string | null;
  activeSessionId: string | null;
  isGenerating: boolean;
  sessionArtifacts?: SessionArtifact[];
  activeArtifactId?: string | null;
  onSelectArtifact?: (id: string) => void;
  onEjectArtifact?: (id: string) => void;
  savedSessions: SessionSummary[];
  isLoadingSessions: boolean;
  onRestoreSession: (session: SessionSummary) => Promise<boolean>;
  onDeleteSession: (event: React.MouseEvent, id: string) => Promise<void>;
  onArchiveStart: () => (savedId: string) => boolean;
}

function formatRelativeTime(isoString: string): string {
  try {
    const date = new Date(isoString);
    const now = new Date();
    const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);
    if (diffSec < 60) return 'Just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return `${diffDay}d ago`;
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return 'Recent';
  }
}

export const VaultDrawer: React.FC<VaultDrawerProps> = ({
  isOpen,
  onClose,
  currentMessages,
  currentDutImage,
  activeSessionId,
  isGenerating,
  sessionArtifacts = [],
  activeArtifactId = null,
  onSelectArtifact,
  onEjectArtifact,
  savedSessions: sessions,
  isLoadingSessions: isLoading,
  onRestoreSession,
  onDeleteSession,
  onArchiveStart,
}) => {
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);
  const [actionSessionId, setActionSessionId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const latest = currentMessages.at(-1);
  const waitingForOutput = isGenerating &&
    (latest?.role !== 'assistant' || (!latest.content.trim() && !latest.blocks?.length));
  const canSave = !isSaving && !waitingForOutput && Boolean(currentMessages.length || currentDutImage);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen && !e.defaultPrevented && !e.isComposing && !e.repeat) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const handleArchiveCurrent = async () => {
    if (!canSave) return;

    setIsSaving(true);
    const finishArchive = onArchiveStart();
    setErrorMessage(null);
    setSaveSuccessMsg(null);
    try {
      let persistentDutImage: string | null = currentDutImage;
      if (currentDutImage && currentDutImage.startsWith('blob:')) {
        try {
          const res = await fetch(currentDutImage);
          const blob = await res.blob();
          persistentDutImage = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
        } catch {
          persistentDutImage = null;
        }
      }

      const saved = await saveSessionToStorage({
        id: activeSessionId ?? undefined,
        dut_image: persistentDutImage,
        active_artifact_id: activeArtifactId,
        artifacts: sessionArtifacts,
        messages: currentMessages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          ...(m.imageArtifactIds?.length ? { imageArtifactIds: m.imageArtifactIds } : {}),
          ...(m.blocks && m.blocks.length > 0 ? { blocks: m.blocks } : {}),
          ...(m.notices && m.notices.length > 0 ? { notices: m.notices } : {}),
          // A snapshot cannot resume the stream or certify its provisional text.
          metadata: isGenerating && m === latest && !m.metadata?.completion_state
            ? { ...m.metadata, status: 'error', completion_state: 'interrupted' }
            : m.metadata,
        })),
      });
      if (!finishArchive(saved.id)) return;
      setErrorMessage(null);
      setActionSessionId(saved.id);
      if (saved.persistence_status === 'volatile_memory') {
        setSaveSuccessMsg('Session saved in volatile memory (durable browser storage unavailable).');
      } else if (saved.persistence_status === 'local_storage') {
        setSaveSuccessMsg('Saved a limited snapshot. Full messages and attachments may be lost after reload.');
      } else {
        setSaveSuccessMsg('Chat saved locally.');
      }
      setTimeout(() => {
        setActionSessionId(null);
        setSaveSuccessMsg(null);
      }, 2500);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to archive run.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleLoadSession = async (sess: SessionSummary) => {
    setActionSessionId(sess.id);
    setErrorMessage(null);
    try {
      if (await onRestoreSession(sess)) onClose();
      else setErrorMessage('Unable to restore this session.');
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load session details.');
    } finally {
      setActionSessionId(null);
    }
  };

  const handleDeleteSession = async (e: React.MouseEvent, sessionId: string) => {
    setActionSessionId(sessionId);
    try {
      await onDeleteSession(e, sessionId);
    } finally {
      setActionSessionId(null);
    }
  };

  const activeArtifacts = sessionArtifacts.filter((a) => a.availability === 'accessible');

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex justify-end select-none">
          {/* Dimmed backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="fixed inset-0 bg-[#030705]/60 backdrop-blur-[6px]"
            onClick={onClose}
          />

          {/* Slide-over Knowledge Vault Drawer */}
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="arc-vault-drawer-title"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full sm:w-[440px] h-full bg-[#141915]/95 backdrop-blur-2xl [-webkit-backdrop-filter:blur(24px)] border-l border-[#2a3a2e] shadow-2xl flex flex-col text-[#e5eae1]"
          >
            {/* Header */}
            <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[#2a3a2e] bg-[#080f0c]/30 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="w-8 h-8 rounded-lg bg-[#18251c] border border-[#344638] flex items-center justify-center text-[#b9df83] shrink-0">
                  <Layers className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                    <h2 id="arc-vault-drawer-title" className="text-xs font-mono font-bold tracking-wider text-[#e5eae1] truncate">
                      Vault
                    </h2>
                  </div>
                  <p className="text-[11px] text-[#a0afa1] font-mono truncate">
                    Saved chats and session images
                  </p>
                </div>
              </div>

              <button
                onClick={onClose}
                type="button"
                aria-label="Close Knowledge Vault drawer"
                className="ib hv shrink-0"
                title="Close drawer (Esc)"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {/* Content Body */}
            <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4 diagnostic-feed-scrollbar">
              {errorMessage && (
                <div className="p-2.5 rounded-xl bg-rose-950/40 border border-rose-800/50 text-rose-300 text-xs font-mono flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
                  <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere] leading-normal">{errorMessage}</span>
                </div>
              )}

              {saveSuccessMsg && (
                <div className="p-2 rounded-xl bg-emerald-950/40 border border-emerald-800/50 text-emerald-300 text-xs font-mono flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                  <span>{saveSuccessMsg}</span>
                </div>
              )}

              {/* Active Session Artifacts Section */}
              <div className="flex flex-col gap-2">
                <span className="text-[10px] font-mono text-[#8a9b8c] tracking-wider px-1">
                  Session images ({activeArtifacts.length})
                </span>

                {activeArtifacts.length === 0 ? (
                  <div className="p-3.5 rounded-xl bg-[#080f0c]/45 border border-[#2a3a2e] text-xs font-mono text-[#a0afa1] flex items-center gap-2.5">
                    <FileText className="w-4 h-4 text-[#8a9b8c] shrink-0" />
                    <span>No active images.</span>
                  </div>
                ) : (
                  activeArtifacts.map((art) => {
                    const isSelected = activeArtifactId === art.id;
                    return (
                      <div
                        key={art.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectArtifact?.(art.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectArtifact?.(art.id);
                          }
                        }}
                        className={`p-3 rounded-xl border transition-all duration-150 cursor-pointer flex flex-col gap-1.5 focus-visible:ring-2 focus-visible:ring-[#72cfd0] focus-visible:outline-none ${
                          isSelected
                            ? 'bg-[#18251c] border-[#72cfd0]/45 text-[#e5eae1]'
                            : 'bg-[#080f0c]/45 hover:bg-[#18251c]/70 border-[#2a3a2e] text-[#a0afa1]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase tracking-wider bg-[#141915] border border-[#344638] text-[#72cfd0] shrink-0">
                              {art.type.toUpperCase()}
                            </span>
                            <span className="text-xs font-medium font-mono truncate text-[#e5eae1]">
                              {art.name}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {onEjectArtifact && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onEjectArtifact(art.id);
                                }}
                                aria-label={`Remove ${art.name} from context`}
                                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#8a9b8c] hover:text-[#e8a05a] p-1 rounded-lg hover:bg-[#18251c] transition-colors ml-1 cursor-pointer"
                                title="Remove image from context"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between text-[10px] font-mono text-[#8a9b8c]">
                          <span>
                            {(art.size / 1024).toFixed(1)} KB
                          </span>
                          {isSelected && (
                            <span className="text-[#b9df83] font-semibold">Active image</span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Archive Current Session Button */}
              <button
                type="button"
                onClick={handleArchiveCurrent}
                disabled={!canSave}
                className={`w-full min-h-[44px] p-3 rounded-xl border font-mono text-xs flex items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-[#72cfd0] focus-visible:outline-none ${
                  canSave
                    ? 'bg-[#18251c] hover:bg-[#223228] border-[#344638] hover:border-[#647c64] text-[#e5eae1] cursor-pointer'
                    : 'bg-[#080f0c]/35 border-[#2a3a2e] text-[#8a9b8c] opacity-60 cursor-not-allowed'
                }`}
              >
                <div className="flex items-center gap-2">
                  {isSaving ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#72cfd0]" />
                  ) : (
                    <BookmarkPlus className="w-4 h-4 text-[#b9df83]" />
                  )}
                  <span className="font-semibold tracking-wider">
                    {isSaving ? 'Saving…' : waitingForOutput ? 'Waiting for response…' : 'Save chat'}
                  </span>
                </div>
                <span className="text-[10px] text-[#a0afa1] flex items-center gap-1">
                  {currentDutImage && <Camera className="w-2.5 h-2.5 text-[#72cfd0]" />}
                  {currentMessages.length} msgs
                </span>
              </button>

              {/* Sessions List */}
              <div className="flex flex-col gap-2">
                <span className="text-[10px] font-mono text-[#8a9b8c] tracking-wider px-1">
                  Saved chats ({sessions.length})
                </span>

                {isLoading ? (
                  <div className="flex flex-col items-center justify-center py-12 gap-2 text-[#8a9b8c] font-mono text-xs">
                    <Loader2 className="w-5 h-5 animate-spin text-[#72cfd0]" />
                    <span>Loading saved chats…</span>
                  </div>
                ) : sessions.length === 0 ? (
                  <div className="p-8 rounded-2xl bg-[#080f0c]/45 border border-[#2a3a2e] flex flex-col items-center text-center gap-2.5 my-6">
                    <FileText className="w-8 h-8 text-[#8a9b8c]" />
                    <span className="text-xs font-mono font-medium text-[#e5eae1]">
                      No saved chats
                    </span>
                    <p className="text-[11px] text-[#a0afa1] max-w-[240px]">
                      Start a chat, then click &ldquo;Save chat&rdquo; to store it in this browser.
                    </p>
                  </div>
                ) : (
                  sessions.map((sess) => {
                    const isBusy = actionSessionId === sess.id;
                    return (
                      <div
                        key={sess.id}
                        tabIndex={0}
                        role="button"
                        aria-label={`Restore session: ${sess.title || 'Untitled Session'}`}
                        onClick={() => handleLoadSession(sess)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleLoadSession(sess);
                          }
                        }}
                        className="group p-3 rounded-xl bg-[#080f0c]/45 hover:bg-[#18251c]/75 border border-[#2a3a2e] hover:border-[#344638] transition-all duration-150 cursor-pointer flex flex-col gap-2 focus-visible:ring-2 focus-visible:ring-[#72cfd0] focus-visible:outline-none"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="text-xs font-medium text-[#e5eae1] group-hover:text-[#b9df83] transition-colors line-clamp-1 font-mono">
                            {sess.title}
                          </h4>
                          <button
                            type="button"
                            onClick={(e) => handleDeleteSession(e, sess.id)}
                            aria-label={`Delete saved chat ${sess.title}`}
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#8a9b8c] hover:text-[#e8a05a] p-1 rounded-lg hover:bg-[#18251c] transition-colors cursor-pointer shrink-0"
                            title="Delete saved chat"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>

                        <div className="flex items-center justify-between text-[10px] font-mono text-[#8a9b8c]">
                          <div className="flex items-center gap-2">
                            <span className="flex items-center gap-1">
                              <Clock className="w-3 h-3 text-[#8a9b8c]" />
                              <span>{formatRelativeTime(sess.updated_at)}</span>
                            </span>
                            <span className="flex items-center gap-1 bg-[#141915] px-1.5 py-0.5 rounded text-[#a0afa1] border border-[#2a3a2e]">
                              <MessageSquare className="w-2.5 h-2.5 text-[#72cfd0]" />
                              {sess.message_count}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5">
                            {sess.has_dut && (
                              <span className="flex items-center gap-1 text-[9px] font-semibold text-[#72cfd0] bg-[#72cfd0]/10 border border-[#72cfd0]/25 px-1.5 py-0.5 rounded">
                                <Camera className="w-2.5 h-2.5" />
                                Image
                              </span>
                            )}
                            <span className="text-[10px] text-[#b9df83] group-hover:underline flex items-center gap-0.5">
                              {isBusy ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <span>Restore →</span>
                              )}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-[#2a3a2e] text-[10px] font-mono text-[#8a9b8c] flex items-center justify-between bg-[#080f0c]/30 flex-shrink-0">
              <span className="flex items-center gap-1.5">
                <ExternalLink className="w-3 h-3 text-[#72cfd0]" />
                <span>Saved in this browser</span>
              </span>
              <span className="text-[#b9df83]">Local storage</span>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
