import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { IMAGE_ACCEPT, type ImageDraft } from '../utils/imageAttachments';
import type { VoiceState } from '../hooks/useArcVoice';

export interface ArcComposerProps {
  inputPrompt: string;
  setInputPrompt: (val: string) => void;
  onSend: (override?: string) => void;
  onCancel?: () => void;
  isLoading: boolean;
  isConversation?: boolean;
  isMobile?: boolean;
  onBeforeFit?: () => boolean;
  onAfterFit?: (wasBottom: boolean) => void;
  attachments: readonly ImageDraft[];
  onAttachFiles: (files: readonly File[]) => void;
  onRemoveAttachment: (previewUrl: string) => void;
  voiceState: VoiceState;
  isLiveActive: boolean;
  showLiveControl: boolean;
  onStartLive: () => void;
  onStopLive: () => void;
  onStopSpeech: () => void;
  onToggleListening: () => void;
  onCancelListening: () => void;
  liveTranscript?: string;
  voiceError?: string | null;
  onClearVoiceError?: () => void;
  placeholder?: string;
}

const voiceLabels: Record<VoiceState, string> = {
  idle: '',
  listening: 'Listening',
  finalizing: 'Finalizing',
  waiting: 'Thinking',
  starting: 'Starting speech',
  speaking: 'Speaking',
  rearm: 'Ready to listen',
  paused: 'Paused',
};

const HOME_PROMPT = 'Ask ARC anything…';

const ComposerIcon: React.FC<{ name: 'clip' | 'mic' | 'up' | 'stop' | 'x'; size?: number }> = ({
  name,
  size = 20,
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
    {name === 'clip' && (
      <path d="m20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7" />
    )}
    {name === 'mic' && (
      <>
        <rect x="9" y="3" width="6" height="12" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </>
    )}
    {name === 'up' && <path d="M12 19V5M5 12l7-7 7 7" />}
    {name === 'stop' && <rect x="6" y="6" width="12" height="12" rx="2.5" />}
    {name === 'x' && <path d="M6 6l12 12M18 6 6 18" />}
  </svg>
);

export const ArcComposer: React.FC<ArcComposerProps> = ({
  inputPrompt,
  setInputPrompt,
  onSend,
  onCancel,
  isLoading,
  isConversation = false,
  isMobile = false,
  onBeforeFit,
  onAfterFit,
  attachments,
  onAttachFiles,
  onRemoveAttachment,
  voiceState,
  isLiveActive,
  showLiveControl,
  onStartLive,
  onStopLive,
  onStopSpeech,
  onToggleListening,
  onCancelListening,
  liveTranscript,
  voiceError,
  onClearVoiceError,
  placeholder,
}) => {
  const compRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);

  const effectivePlaceholder = placeholder ?? (isConversation || isMobile ? 'Ask ARC…' : HOME_PROMPT);

  const fit = useCallback(() => {
    const comp = compRef.current;
    const ta = textareaRef.current;
    if (!comp || !ta) return;

    const wasBottom = isConversation && Boolean(onBeforeFit?.());

    if (!isConversation && !isMobile) {
      comp.classList.remove('expanded');
      ta.style.overflowY = '';
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
      return;
    }

    comp.classList.remove('expanded');
    ta.style.height = 'auto';
    ta.style.overflowY = 'hidden';

    if (isConversation) {
      const line = parseFloat(getComputedStyle(ta).lineHeight);
      if (
        attachments.length > 0 ||
        inputPrompt.includes('\n') ||
        (inputPrompt.length > 0 && ta.scrollHeight > line + 2)
      ) {
        comp.classList.add('expanded');
      }
    }

    const cs = getComputedStyle(ta);
    const cap = parseFloat(cs.maxHeight);
    const min = parseFloat(cs.minHeight) || 0;
    const needed = ta.scrollHeight;
    ta.style.height = `${Math.min(Number.isFinite(cap) ? cap : 200, Math.max(min, needed))}px`;
    ta.style.overflowY = needed > ta.clientHeight + 1 ? 'auto' : 'hidden';

    if (isConversation) {
      onAfterFit?.(wasBottom);
    }
  }, [attachments.length, inputPrompt, isConversation, isMobile, onAfterFit, onBeforeFit]);

  useLayoutEffect(() => {
    fit();
  }, [fit]);

  useEffect(() => {
    const comp = compRef.current;
    if (!comp) return;
    let mounted = true;
    let fitWidth = -1;
    let fitFrame = 0;
    const queueFit = () => {
      if (!mounted) return;
      cancelAnimationFrame(fitFrame);
      fitFrame = requestAnimationFrame(fit);
    };

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const w = entries[0]?.contentRect.width ?? 0;
            if (Math.abs(w - fitWidth) > 0.5) {
              fitWidth = w;
              queueFit();
            }
          })
        : null;
    ro?.observe(comp);
    window.addEventListener('resize', queueFit, { passive: true });
    void document.fonts?.ready?.then(queueFit);

    return () => {
      mounted = false;
      cancelAnimationFrame(fitFrame);
      ro?.disconnect();
      window.removeEventListener('resize', queueFit);
    };
  }, [fit]);

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
    };
  }, []);

  const triggerPulse = () => {
    const comp = compRef.current;
    if (!comp) return;
    comp.classList.remove('pulse');
    void comp.offsetWidth;
    comp.classList.add('pulse');
    if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = setTimeout(() => {
      compRef.current?.classList.remove('pulse');
    }, 700);
  };

  const submitSend = () => {
    if (isLoading || (!inputPrompt.trim() && attachments.length === 0)) return;
    triggerPulse();
    onSend();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (!e.repeat) submitSend();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length > 0) {
      e.preventDefault();
      onAttachFiles(files);
      return;
    }

    const rawText = e.clipboardData?.getData('text/plain');
    if (rawText) {
      e.preventDefault();
      const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const textarea = textareaRef.current;
      if (textarea) {
        const start = textarea.selectionStart ?? 0;
        const end = textarea.selectionEnd ?? 0;
        const currentVal = textarea.value;
        const nextVal = currentVal.substring(0, start) + normalized + currentVal.substring(end);
        setInputPrompt(nextVal);

        const nextCursor = start + normalized.length;
        requestAnimationFrame(() => {
          if (textareaRef.current) {
            textareaRef.current.selectionStart = nextCursor;
            textareaRef.current.selectionEnd = nextCursor;
          }
        });
      } else {
        setInputPrompt(normalized);
      }
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onAttachFiles(Array.from(e.target.files ?? []));
    e.target.value = '';
  };

  const isListening = voiceState === 'listening';
  const isFinalizing = voiceState === 'finalizing';
  const isSpeaking = voiceState === 'starting' || voiceState === 'speaking';
  const canSend = !isLoading && (inputPrompt.trim().length > 0 || attachments.length > 0);
  const showVoiceBar = voiceState !== 'idle' || Boolean(voiceError) || showLiveControl || isLiveActive;

  const hasChips = attachments.length > 0;

  return (
    <>
      {showVoiceBar && (
        <div className="comp-voice">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {voiceState !== 'idle' && (
              <span role="status" className="text-[var(--mc)]">
                {voiceLabels[voiceState]}
              </span>
            )}
            {voiceError && (
              <span role="alert" className="text-[#e8a05a] truncate">
                {voiceError}
              </span>
            )}
            {(isListening || isFinalizing) && liveTranscript && (
              <span className="text-[var(--tx)] italic truncate font-sans">{liveTranscript}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {voiceError && onClearVoiceError && (
              <button
                type="button"
                onClick={onClearVoiceError}
                aria-label="Dismiss voice notice"
                className="comp-live-btn text-[#e8a05a]"
              >
                Dismiss
              </button>
            )}
            {isListening && (
              <button
                type="button"
                onClick={onToggleListening}
                aria-label="Finish voice dictation"
                className="comp-live-btn"
              >
                Done
              </button>
            )}
            {(isListening || isFinalizing) && (
              <button
                type="button"
                onClick={onCancelListening}
                aria-label="Cancel voice dictation"
                className="comp-live-btn"
              >
                Cancel
              </button>
            )}
            {isSpeaking && (
              <button
                type="button"
                onClick={onStopSpeech}
                className="comp-live-btn"
              >
                Stop speech
              </button>
            )}
            {(showLiveControl || isLiveActive || voiceState === 'paused') && (
              <button
                type="button"
                onClick={isLiveActive || (!showLiveControl && voiceState === 'paused') ? onStopLive : onStartLive}
                disabled={!isLiveActive && (isLoading || isListening || isFinalizing || isSpeaking)}
                aria-describedby="arc-speech-processing"
                className="comp-live-btn"
              >
                {isLiveActive ? 'Stop Live' : !showLiveControl ? 'End Live' : voiceState === 'paused' ? 'Resume Live' : 'Start Live'}
              </button>
            )}
          </div>
        </div>
      )}

      <div
        ref={compRef}
        className={`comp${isDragActive ? ' drag' : ''}`}
        id="comp"
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragActive(true);
        }}
        onDragLeave={() => setIsDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragActive(false);
          onAttachFiles(Array.from(e.dataTransfer?.files ?? []));
        }}
      >
        <div className={`atts${hasChips ? ' has' : ''}`} id="atts">
          <div id="attl">
            {attachments.map(({ file, previewUrl }) => (
              <div key={previewUrl} className="chip in">
                <img src={previewUrl} alt="" />
                <span>{file.name}</span>
                <button
                  type="button"
                  onClick={() => {
                    onRemoveAttachment(previewUrl);
                    textareaRef.current?.focus();
                  }}
                  aria-label={`Remove ${file.name}`}
                  title={`Remove ${file.name}`}
                >
                  <ComposerIcon name="x" size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>

        <textarea
          ref={textareaRef}
          id="arc-composer-prompt"
          name="prompt"
          rows={1}
          placeholder={effectivePlaceholder}
          aria-label="Message ARC"
          autoComplete="off"
          spellCheck={false}
          value={inputPrompt}
          onChange={(e) => setInputPrompt(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          disabled={isLoading}
        />

        <div className="crow">
          <button
            type="button"
            className="ib"
            id="att"
            onClick={() => fileInputRef.current?.click()}
            disabled={isLoading}
            aria-label="Attach images"
            data-tip="Attach image or circuit diagram"
          >
            <ComposerIcon name="clip" size={20} />
          </button>

          <button
            type="button"
            className={`ib${isListening ? ' on' : ''}`}
            id="mic"
            onClick={onToggleListening}
            disabled={isLoading || isFinalizing || isSpeaking || (isLiveActive && !isListening)}
            aria-pressed={isListening}
            aria-label={isListening ? 'Stop listening' : 'Voice input'}
            aria-describedby="arc-speech-processing"
            data-tip="Voice input · may use online speech services"
          >
            <ComposerIcon name="mic" size={20} />
          </button>

          <span className="hint">Enter to send · Shift+Enter for a new line</span>

          <button
            type="button"
            className={`send${isLoading ? ' stop' : ''}`}
            id="sd"
            disabled={!isLoading && !canSend}
            onClick={() => (isLoading ? onCancel?.() : submitSend())}
            aria-label={isLoading ? 'Stop active response' : 'Send message'}
            data-tip={isLoading ? 'Stop response (Esc)' : 'Send (Enter)'}
          >
            <ComposerIcon name={isLoading ? 'stop' : 'up'} size={18} />
          </button>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        id="fi"
        name="attachment"
        multiple
        accept={IMAGE_ACCEPT}
        onChange={handleFileInputChange}
        aria-label="Upload image attachment"
        hidden
      />
      <p className="note" id="arc-speech-processing">
        ARC can make mistakes. Verify important results.
      </p>
    </>
  );
};
