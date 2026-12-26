import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ResponseNotice, StructuredResponseBlock } from '../../shared/contracts';
import type { VoiceState } from '../hooks/useArcVoice';
import { VisualBlockRenderer } from './visuals/VisualBlockRenderer';
import { ArcGeometricMark } from './ArcGeometricMark';
import { Info } from 'lucide-react';
import { stripDuplicatedCorrectionNotices } from '../utils/mathNormalizer';
import { suppressHistoricalLiveAnnouncements } from '../utils/workbenchState';

const ResponseMarkdown = lazy(() => import('./ResponseMarkdown'));

class MarkdownErrorBoundary extends React.Component<
  { readonly fallbackText: string; readonly children: React.ReactNode },
  { readonly hasError: boolean }
> {
  override state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  override render() {
    if (this.state.hasError) {
      return <p className="whitespace-pre-wrap leading-relaxed">{this.props.fallbackText}</p>;
    }
    return this.props.children;
  }
}

export interface DisplayMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  isHistorical?: boolean;
  imagePreviewUrls?: readonly string[];
  imageArtifactIds?: readonly string[];
  blocks?: readonly StructuredResponseBlock[];
  notices?: readonly ResponseNotice[];
  metadata?: {
    provider?: string;
    model_id?: string;
    attempts?: number;
    fallback_used?: boolean;
    status?: 'success' | 'error';
    completion_state?: 'completed' | 'truncated' | 'interrupted' | 'unavailable';
    error_type?: string | null;
    original_model?: string | null;
    blocks?: readonly StructuredResponseBlock[];
    notices?: readonly ResponseNotice[];
    routing?: {
      modality: 'vision' | 'text';
      relationship: string;
      requires_artifact: boolean;
      reason: string;
      artifact_ids?: readonly string[];
    };
    [key: string]: unknown;
  };
}

export interface DiagnosticFeedHandle {
  jumpToLatest: () => void;
  scrollToBottom: (force?: boolean) => void;
}

export interface DiagnosticFeedProps {
  messages: DisplayMessage[];
  isLoading: boolean;
  speakingMessageId?: string | null;
  voiceState?: VoiceState;
  streamingMessageId?: string | null;
  onReadAloud?: (id: string, text: string) => void;
  onPauseSpeech?: () => void;
  onResumeSpeech?: () => void;
  onStopSpeech?: () => void;
  cognitiveStep?: string | null;
  onLatestVisibilityChange?: (show: boolean) => void;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
  stickSignal?: number;
  restoreSignal?: number;
  feedHandleRef?: React.MutableRefObject<DiagnosticFeedHandle | null>;
}

const ActionIcon: React.FC<{ name: 'copy' | 'check' | 'volume' | 'pause' | 'play' | 'stop'; size?: number }> = ({
  name,
  size = 14,
}) => (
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
    {name === 'copy' && (
      <>
        <rect x="9" y="9" width="11" height="11" rx="2.5" />
        <path d="M5 15V6a2 2 0 0 1 2-2h8" />
      </>
    )}
    {name === 'check' && <path d="m5 12 5 5 9-10" />}
    {name === 'volume' && (
      <path d="M3 9v6h4l5 4V5L7 9H3zM15 9a4 4 0 0 1 0 6M18 6a8 8 0 0 1 0 12" />
    )}
    {name === 'pause' && <path d="M9 5v14M15 5v14" />}
    {name === 'play' && <path d="m8 5 12 7-12 7z" />}
    {name === 'stop' && <rect x="6" y="6" width="12" height="12" rx="2.5" />}
  </svg>
);

function serializeMathMl(node: Element): string {
  const tag = node.localName;
  if (tag === 'annotation' || tag === 'annotation-xml') return '';
  const kids = () => Array.from(node.children, serializeMathMl).join('');
  if (tag === 'mfrac' && node.children.length >= 2) {
    const a = serializeMathMl(node.children[0]).trim();
    const b = serializeMathMl(node.children[1]).trim();
    return `${/^[\w.]+$/.test(a) ? a : `(${a})`} / (${b})`;
  }
  if (tag === 'msup' && node.children.length >= 2) {
    return `${serializeMathMl(node.children[0])}^(${serializeMathMl(node.children[1]).trim()})`;
  }
  if (tag === 'msub' && node.children.length >= 2) {
    return `${serializeMathMl(node.children[0])}_${serializeMathMl(node.children[1]).trim()}`;
  }
  if (tag === 'msqrt') {
    return `√(${kids().trim()})`;
  }
  if (tag === 'mi' || tag === 'mn' || tag === 'mo' || tag === 'mtext') {
    return node.textContent ?? '';
  }
  if (node.children.length === 0) return node.textContent ?? '';
  return kids();
}

function serializeRenderedResponse(ab: HTMLElement | null, fallbackText: string): string {
  if (!ab) return fallbackText;
  const walk = (n: Node): string => {
    if (n.nodeType === 3) return n.nodeValue ?? '';
    if (n.nodeType !== 1) return '';
    const el = n as Element;
    const t = el.tagName.toLowerCase();
    const children = () => Array.from(el.childNodes, walk).join('');
    if (el.matches('button,[aria-hidden=true],.acts,.ch,.katex-html')) return '';
    if (el.matches('.katex-mathml math, math')) return serializeMathMl(el);
    if (el.matches('.fr') && el.children.length >= 2) {
      const a = walk(el.children[0]).trim();
      const b = walk(el.children[1]).trim();
      return `${/^[\w.]+$/.test(a) ? a : `(${a})`} / (${b})`;
    }
    if (el.matches('.sq')) {
      const span = el.querySelector('span');
      return `√(${span ? walk(span) : children()})`;
    }
    if (t === 'sub') return `_${children()}`;
    if (t === 'sup') return `^(${children()})`;
    if (t === 'svg') return `${el.getAttribute('aria-label') || ''}\n`;
    if (t === 'pre') return `\n${el.textContent ?? ''}\n`;
    if (t === 'tr') return `${Array.from((el as HTMLTableRowElement).cells, walk).join(' | ')}\n`;
    if (t === 'li') {
      const parent = el.parentElement;
      const idx = parent ? Array.from(parent.children).indexOf(el) + 1 : 1;
      const prefix = parent?.tagName.toLowerCase() === 'ol' ? `${idx}. ` : '• ';
      return `${prefix}${children().trim()}\n`;
    }
    if (['div', 'p', 'h1', 'h2', 'h3', 'h4', 'figure', 'figcaption', 'ol', 'ul', 'table', 'section'].includes(t)) {
      return `\n${children()}\n`;
    }
    return children();
  };
  const out = walk(ab).replace(/\n{3,}/g, '\n\n').trim();
  return out || fallbackText;
}

function markScrollable(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>('.tw,.eq,.katex-display,pre').forEach((e) => {
    const sc = e.scrollWidth > e.clientWidth + 1;
    if (sc && !e.hasAttribute('tabindex')) {
      e.tabIndex = 0;
      if (!e.matches('.eq,.katex-display')) {
        e.setAttribute('role', 'region');
        e.setAttribute('aria-label', e.matches('pre') ? 'Code, scrollable' : 'Table, scrollable');
      }
    } else if (!sc && e.hasAttribute('tabindex')) {
      e.removeAttribute('tabindex');
      if (!e.matches('.eq,.katex-display')) {
        e.removeAttribute('role');
        e.removeAttribute('aria-label');
      }
    }
  });
}

function applyMathLabels(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>('.eq,.res>span').forEach((e) => {
    if (e.querySelector('.katex-mathml,math') || e.hasAttribute('role') || e.hasAttribute('aria-label')) {
      return;
    }
    const label = serializeRenderedResponse(e, e.textContent ?? '')
      .replace(/\s+/g, ' ')
      .replace(/\s+([.,])/g, '$1')
      .trim();
    if (label) {
      e.setAttribute('role', 'math');
      e.setAttribute('aria-label', label);
    }
  });
}

export const DiagnosticFeed: React.FC<DiagnosticFeedProps> = ({
  messages,
  isLoading,
  speakingMessageId,
  voiceState = 'idle',
  streamingMessageId,
  onReadAloud,
  onPauseSpeech,
  onResumeSpeech,
  onStopSpeech,
  cognitiveStep,
  onLatestVisibilityChange,
  scrollContainerRef: externalRef,
  stickSignal = 0,
  restoreSignal = 0,
  feedHandleRef,
}) => {
  const msRef = useRef<HTMLDivElement>(null);
  const colRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const autoUntilRef = useRef(0);
  const lastStickSignalRef = useRef(stickSignal);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const syncLatestAndGutter = useCallback(() => {
    const ms = msRef.current;
    if (!ms) return;
    const distance = Math.max(0, ms.scrollHeight - ms.scrollTop - ms.clientHeight);
    onLatestVisibilityChange?.(document.body.classList.contains('chat') && distance > 32);
    const cw = document.getElementById('cw');
    if (cw) {
      cw.style.setProperty('--chat-gutter', `${Math.max(0, ms.offsetWidth - ms.clientWidth)}px`);
    }
  }, [onLatestVisibilityChange]);

  const scrollToBottom = useCallback(
    (force = false) => {
      const ms = msRef.current;
      if (!ms) return;
      if (force) stickRef.current = true;
      if (stickRef.current) {
        autoUntilRef.current = 0;
        ms.scrollTo({ top: ms.scrollHeight, behavior: 'instant' as ScrollBehavior });
      }
      syncLatestAndGutter();
    },
    [syncLatestAndGutter]
  );

  const jumpToLatest = useCallback(() => {
    const ms = msRef.current;
    if (!ms) return;
    const reducedMotion =
      document.body.classList.contains('rm') ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    stickRef.current = true;
    autoUntilRef.current = performance.now() + 1000;
    ms.scrollTo({
      top: ms.scrollHeight,
      behavior: (reducedMotion ? 'instant' : 'smooth') as ScrollBehavior,
    });
    syncLatestAndGutter();
  }, [syncLatestAndGutter]);

  useLayoutEffect(() => {
    if (externalRef) {
      externalRef.current = msRef.current;
    }
    if (feedHandleRef) {
      feedHandleRef.current = { jumpToLatest, scrollToBottom };
    }
    return () => {
      if (externalRef) externalRef.current = null;
      if (feedHandleRef) feedHandleRef.current = null;
    };
  }, [externalRef, feedHandleRef, jumpToLatest, scrollToBottom]);

  useLayoutEffect(() => {
    return suppressHistoricalLiveAnnouncements(msRef.current, restoreSignal);
  }, [restoreSignal]);

  const syncDomAccessibility = useCallback(() => {
    const col = colRef.current;
    if (!col) return;
    applyMathLabels(col);
    markScrollable(col);
  }, []);

  useEffect(() => {
    if (stickSignal !== lastStickSignalRef.current) {
      lastStickSignalRef.current = stickSignal;
      stickRef.current = true;
    }
    scrollToBottom();
    syncDomAccessibility();
  }, [messages, isLoading, cognitiveStep, stickSignal, scrollToBottom, syncDomAccessibility]);

  useEffect(() => {
    const ms = msRef.current;
    const col = colRef.current;
    if (!ms) return;
    let msFrame = 0;
    const handleResize = () => {
      if (stickRef.current) {
        autoUntilRef.current = 0;
        ms.scrollTo({ top: ms.scrollHeight, behavior: 'instant' as ScrollBehavior });
      }
      syncLatestAndGutter();
      if (col) {
        cancelAnimationFrame(msFrame);
        msFrame = requestAnimationFrame(() => markScrollable(col));
      }
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
    ro?.observe(ms);
    if (col) ro?.observe(col);
    window.addEventListener('resize', syncLatestAndGutter, { passive: true });
    return () => {
      cancelAnimationFrame(msFrame);
      ro?.disconnect();
      window.removeEventListener('resize', syncLatestAndGutter);
    };
  }, [syncLatestAndGutter]);

  const handleScroll = () => {
    const ms = msRef.current;
    if (!ms) return;
    const distance = Math.max(0, ms.scrollHeight - ms.scrollTop - ms.clientHeight);
    if (performance.now() >= autoUntilRef.current) {
      stickRef.current = distance < 96;
    }
    syncLatestAndGutter();
  };

  const interruptScroll = () => {
    const ms = msRef.current;
    if (!ms) return;
    autoUntilRef.current = 0;
    const distance = Math.max(0, ms.scrollHeight - ms.scrollTop - ms.clientHeight);
    stickRef.current = distance < 96;
  };

  const handleCopy = (id: string, fallbackText: string, messageEl: HTMLElement | null) => {
    const ab = messageEl?.querySelector<HTMLElement>('.ab') ?? null;
    const text = serializeRenderedResponse(ab, fallbackText);
    const markCopied = () => {
      setCopiedMsgId(id);
      setTimeout(() => setCopiedMsgId((prev) => (prev === id ? null : prev)), 1600);
    };
    const fallbackCopy = () => {
      const prev = document.activeElement as HTMLElement | null;
      const ta = document.createElement('textarea');
      ta.value = text;
      Object.assign(ta.style, { position: 'fixed', left: '-9999px', top: '0' });
      document.body.appendChild(ta);
      ta.select();
      try {
        if (document.execCommand('copy')) markCopied();
      } catch {
        // ignore
      } finally {
        ta.remove();
        prev?.focus({ preventScroll: true });
      }
    };
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(markCopied, fallbackCopy);
    } else {
      fallbackCopy();
    }
  };

  return (
    <div
      ref={msRef}
      id="ms"
      role="log"
      aria-label="Conversation"
      onScroll={handleScroll}
      onWheel={(e) => {
        interruptScroll();
        if (e.deltaY < 0) stickRef.current = false;
      }}
      onTouchStart={interruptScroll}
      onPointerDown={interruptScroll}
      onKeyDown={interruptScroll}
      className="msgs"
    >
      <div className="col" id="col" ref={colRef}>
        {messages
          .filter((msg) => {
            if (msg.role !== 'assistant') return true;
            const blocks = msg.blocks ?? msg.metadata?.blocks;
            const notices = msg.notices ?? msg.metadata?.notices;
            return (
              msg.content.trim().length > 0 ||
              (blocks && blocks.length > 0) ||
              (notices && notices.length > 0) ||
              isLoading
            );
          })
          .map((msg) => {
            const isActiveStreaming = isLoading && msg.id === streamingMessageId;
            const blocks = msg.blocks ?? msg.metadata?.blocks ?? [];
            const notices = msg.notices ?? msg.metadata?.notices ?? [];
            const displayContent = stripDuplicatedCorrectionNotices(msg.content, notices);

            if (msg.role === 'user') {
              return (
                <div key={msg.id} className={msg.isHistorical ? 'um' : 'um in'}>
                  {msg.imagePreviewUrls && msg.imagePreviewUrls.length > 0 && (
                    <div className="uf">
                      {msg.imagePreviewUrls.map((url) => (
                        <img key={url} src={url} alt="Uploaded image" />
                      ))}
                    </div>
                  )}
                  {msg.content && <p>{msg.content}</p>}
                </div>
              );
            }

            return (
              <div key={msg.id} className={msg.isHistorical ? 'am' : 'am in'}>
                <div className="who">
                  <ArcGeometricMark />
                  <span>ARC</span>
                </div>

                {!msg.content && blocks.length === 0 && isActiveStreaming ? (
                  <div className="proc" role="status">
                    <span className="bar" />
                    <span>{cognitiveStep || 'Thinking…'}</span>
                  </div>
                ) : (
                  <div className="ab">
                    {displayContent && (
                      <MarkdownErrorBoundary key={msg.id} fallbackText={displayContent}>
                        <Suspense fallback={<p className="whitespace-pre-wrap">{displayContent}</p>}>
                          <ResponseMarkdown
                            content={displayContent}
                            isStreaming={isActiveStreaming}
                            onRendered={syncDomAccessibility}
                          />
                        </Suspense>
                      </MarkdownErrorBoundary>
                    )}
                    {isActiveStreaming && <span className="streaming-cursor" />}

                    {blocks.length > 0 && (
                      <div className="mt-4 space-y-4">
                        {blocks.map((block) => (
                          <VisualBlockRenderer key={block.id} block={block} />
                        ))}
                      </div>
                    )}

                    {notices.length > 0 && (
                      <div className="mt-4 space-y-2">
                        {notices.map((notice, idx) => (
                          <div
                            key={`${msg.id}-notice-${idx}`}
                            className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                              notice.kind === 'correction'
                                ? 'border-[#e8a05a]/45 bg-[#e8a05a]/10 text-[#f3c492]'
                                : notice.kind === 'operational'
                                ? 'border-[#e8a05a]/40 bg-[#e8a05a]/10 text-[#e8a05a]'
                                : 'border-[#3a4e3d] bg-[rgba(185,223,131,0.06)] text-[#a0afa1]'
                            }`}
                          >
                            <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                            <span className="leading-relaxed">{notice.message}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {!isActiveStreaming && (msg.content || blocks.length > 0 || notices.length > 0) && (
                  <>
                    {(msg.metadata?.completion_state === 'truncated' ||
                      msg.metadata?.completion_state === 'interrupted' ||
                      msg.metadata?.completion_state === 'unavailable' ||
                      msg.metadata?.status === 'error' ||
                      msg.metadata?.routing?.relationship === 'unavailable_artifact') && (
                      <div className="stp flex flex-wrap items-center gap-2">
                        {msg.metadata?.completion_state === 'truncated' && <span>Response truncated.</span>}
                        {msg.metadata?.completion_state === 'interrupted' && <span>Response stopped.</span>}
                        {(msg.metadata?.completion_state === 'unavailable' || msg.metadata?.status === 'error') &&
                          msg.metadata?.completion_state !== 'interrupted' && (
                            <span>
                              {msg.metadata?.completion_state === 'unavailable'
                                ? 'Response unavailable.'
                                : 'Something went wrong.'}
                            </span>
                          )}
                        {msg.metadata?.routing?.relationship === 'unavailable_artifact' && (
                          <span>Attachment unavailable.</span>
                        )}
                      </div>
                    )}

                    <div className="acts">
                      <button
                        type="button"
                        className="tb"
                        onClick={(e) => handleCopy(msg.id, msg.content, e.currentTarget.closest('.am'))}
                        aria-label="Copy full response to clipboard"
                        title="Copy response"
                      >
                        <ActionIcon name={copiedMsgId === msg.id ? 'check' : 'copy'} size={14} />
                        <span>{copiedMsgId === msg.id ? 'Copied' : 'Copy response'}</span>
                      </button>

                      {onReadAloud &&
                        msg.content.trim() &&
                        msg.metadata?.status === 'success' &&
                        (!msg.metadata?.completion_state || msg.metadata.completion_state === 'completed') && (() => {
                          const isOwner = speakingMessageId === msg.id && voiceState !== 'idle';
                          const statusLabel = isOwner
                            ? voiceState === 'starting'
                              ? 'Starting audio…'
                              : voiceState === 'speaking'
                                ? 'Speaking'
                                : voiceState === 'paused'
                                  ? 'Paused'
                                  : ''
                            : '';
                          return (
                            <>
                              <button
                                type="button"
                                className="tb"
                                data-audio="read"
                                hidden={isOwner}
                                onClick={() => onReadAloud(msg.id, msg.content)}
                                aria-label="Read response aloud with ARC Voice"
                                title="Read this response aloud"
                              >
                                <ActionIcon name="volume" size={16} />
                                <span>Read aloud</span>
                              </button>
                              {onPauseSpeech && (
                                <button
                                  type="button"
                                  className="tb"
                                  data-audio="pause"
                                  hidden={!isOwner || voiceState !== 'speaking'}
                                  onClick={onPauseSpeech}
                                  aria-label="Pause speech playback"
                                  title="Pause audio"
                                >
                                  <ActionIcon name="pause" size={16} />
                                  <span>Pause</span>
                                </button>
                              )}
                              {onResumeSpeech && (
                                <button
                                  type="button"
                                  className="tb"
                                  data-audio="resume"
                                  hidden={!isOwner || voiceState !== 'paused'}
                                  onClick={onResumeSpeech}
                                  aria-label="Resume speech playback"
                                  title="Resume audio"
                                >
                                  <ActionIcon name="play" size={16} />
                                  <span>Resume</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="tb"
                                data-audio="stop"
                                hidden={!isOwner}
                                onClick={() => (onStopSpeech ? onStopSpeech() : onReadAloud(msg.id, msg.content))}
                                aria-label="Stop speech playback"
                                title="Stop audio"
                              >
                                <ActionIcon name="stop" size={16} />
                                <span>Stop</span>
                              </button>
                              <span className="audio-status" role="status">
                                {statusLabel}
                              </span>
                            </>
                          );
                        })()}
                    </div>
                  </>
                )}
              </div>
            );
          })}

        {isLoading && !messages.some((m) => m.role === 'assistant' && m.id === streamingMessageId) && (
          <div className="am in">
            <div className="who">
              <ArcGeometricMark />
              <span>ARC</span>
            </div>
            <div className="proc" role="status">
              <span className="bar" />
              <span>{cognitiveStep || 'Thinking…'}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
