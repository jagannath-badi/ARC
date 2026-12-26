import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import type { ExecuteWorkbenchRequestResult } from '../utils/requestLifecycle.ts';
import { createVoiceCapture, type BrowserSpeechRecognition } from '../utils/voiceCapture.ts';
import { prepareSpeech } from '../utils/speechText.ts';
import {
  browserVoiceId, DEFAULT_VOICE_SETTINGS, listBrowserVoices, loadVoiceSettings, localVoiceFallback,
  saveVoiceSettings, selectBrowserVoice, validateVoiceSettings, type VoiceSettings,
} from '../utils/voiceSettings.ts';

export { stripWakeWord } from '../utils/voiceCapture.ts';
export { cleanTextForSpeech, splitIntoSpeechChunks } from '../utils/speechText.ts';
export { loadVoiceSettings, type VoiceSettings } from '../utils/voiceSettings.ts';

export type VoiceState = 'idle' | 'listening' | 'finalizing' | 'waiting' | 'starting' | 'speaking' | 'rearm' | 'paused';

export interface VoicePreviewStatus {
  phase: 'loading' | 'speaking' | 'finished' | 'stopped' | 'error';
  voiceName?: string;
  locality?: 'local' | 'potentially remote' | 'unknown';
  fallback?: boolean;
}

const VOICE_ENABLED_STORAGE_KEY = 'arc_voice_enabled';
const LEGACY_VOICE_ENABLED_STORAGE_KEY = 'circuitsnap_voice_enabled';

export function loadVoiceEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    let saved = localStorage.getItem(VOICE_ENABLED_STORAGE_KEY);
    if (saved === null) {
      const legacySaved = localStorage.getItem(LEGACY_VOICE_ENABLED_STORAGE_KEY);
      if (legacySaved !== null) {
        saved = legacySaved;
        localStorage.setItem(VOICE_ENABLED_STORAGE_KEY, legacySaved);
        localStorage.removeItem(LEGACY_VOICE_ENABLED_STORAGE_KEY);
      }
    }
    return saved === 'true';
  } catch {
    return false;
  }
}

export function saveVoiceEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(VOICE_ENABLED_STORAGE_KEY, String(enabled));
    localStorage.removeItem(LEGACY_VOICE_ENABLED_STORAGE_KEY);
  } catch {
    // ignore
  }
}

interface UseArcVoiceOptions {
  onTranscript: (transcript: string) => void;
  onLiveTranscript: (transcript: string) => Promise<ExecuteWorkbenchRequestResult>;
  getLiveBlock: () => string | null;
}

function recognitionConstructor() {
  const browser = window as Window & {
    SpeechRecognition?: new () => BrowserSpeechRecognition;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
  };
  return browser.SpeechRecognition || browser.webkitSpeechRecognition;
}

interface LiveSession {
  turn: object | null;
  spoken: string[];
}

type RestingVoiceState = 'idle' | 'paused';

const VOICE_ENUMERATION_MS = 350;
const PREVIEW_TEXT = 'The output is likely minus 2.5 millivolts. Check the input before measuring.';
const RETRYABLE_SPEECH_ERRORS: ReadonlySet<string> = new Set([
  'voice-unavailable', 'language-unavailable', 'synthesis-unavailable', 'synthesis-failed', 'network',
]);
const SPEECH_ERROR_DETAILS: Partial<Record<SpeechSynthesisErrorCode, string>> = {
  'voice-unavailable': 'The browser voice is unavailable.',
  'language-unavailable': 'The playback language is unavailable.',
  'synthesis-unavailable': 'The browser speech service is unavailable.',
  'synthesis-failed': 'The browser could not synthesize speech.',
  'network': 'The browser speech service reported a network error.',
  'not-allowed': 'The browser blocked speech playback. Try starting it manually.',
  'audio-busy': 'The audio device is busy.',
  'audio-hardware': 'The browser reported an audio device error.',
  'interrupted': 'The browser interrupted the utterance.',
  'canceled': 'The browser canceled the utterance.',
  'text-too-long': 'The browser rejected the utterance length.',
  'invalid-argument': 'The browser rejected the speech settings.',
};

function workspaceIsActive() {
  return document.visibilityState === 'visible' && document.hasFocus();
}

function normalizeSpokenText(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function useArcVoice(options: UseArcVoiceOptions) {
  const [isVoiceEnabled, setIsVoiceEnabled] = useState(loadVoiceEnabled);
  const [voiceSettings, setVoiceSettings] = useState(loadVoiceSettings);
  const [status, setStatus] = useState<{ phase: VoiceState; live: boolean }>({ phase: 'idle', live: false });
  const [liveTranscript, setLiveTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [previewStatus, setPreviewStatus] = useState<VoicePreviewStatus | null>(null);
  const [systemVoices, setSystemVoices] = useState<SpeechSynthesisVoice[]>(() =>
    typeof window === 'undefined' || !window.speechSynthesis ? [] : listBrowserVoices(window.speechSynthesis),
  );

  const callbacks = useRef(options);
  const settings = useRef(voiceSettings);
  const voiceEnabled = useRef(isVoiceEnabled);
  const live = useRef<LiveSession | null>(null);
  const restingState = useRef<RestingVoiceState>('idle');
  const capture = useRef<ReturnType<typeof createVoiceCapture> | null>(null);
  const playback = useRef<{
    cancel: () => void;
    pause: () => void;
    resume: () => void;
    preview: boolean;
    messageId?: string;
  } | null>(null);
  const rearm = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useLayoutEffect(() => {
    callbacks.current = options;
  }, [options]);

  useEffect(() => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const handleVoicesChanged = () => setSystemVoices(listBrowserVoices(synth));
    synth.addEventListener?.('voiceschanged', handleVoicesChanged);
    handleVoicesChanged();
    return () => synth.removeEventListener?.('voiceschanged', handleVoicesChanged);
  }, []);

  const showPhase = useCallback((phase: VoiceState) => {
    setStatus({ phase, live: Boolean(live.current) });
  }, []);

  const clearVoiceError = useCallback(() => setVoiceError(null), []);

  const releaseCapture = useCallback(() => {
    const current = capture.current;
    capture.current = null;
    current?.cancel();
    setLiveTranscript('');
  }, []);

  const endLive = useCallback((phase: RestingVoiceState, notice: string | null = null) => {
    live.current = null;
    clearTimeout(rearm.current);
    rearm.current = undefined;
    releaseCapture();
    playback.current?.cancel();
    restingState.current = phase;
    setVoiceError(notice);
    showPhase(phase);
  }, [releaseCapture, showPhase]);

  const hardResetVoice = useCallback(() => endLive('idle'), [endLive]);

  const pauseLive = useCallback((notice: string) => {
    if (live.current) endLive('paused', notice);
  }, [endLive]);

  const cancelListening = useCallback(() => {
    if (live.current) {
      endLive('paused', 'Listening cancelled.');
    } else if (capture.current) {
      releaseCapture();
      showPhase(restingState.current);
    }
  }, [endLive, releaseCapture, showPhase]);

  const cancelSpeech = useCallback(() => {
    if (live.current) {
      endLive('paused', 'Playback stopped. Resume Live when ready.');
    } else if (playback.current) {
      playback.current.cancel();
      showPhase(restingState.current);
    }
  }, [endLive, showPhase]);

  const stopPreview = useCallback(() => {
    if (playback.current?.preview) cancelSpeech();
  }, [cancelSpeech]);

  const canAutoSpeak = useCallback(() => voiceEnabled.current && settings.current.autoSpeak, []);
  const liveBlock = useCallback(() => {
    if (!workspaceIsActive()) return 'Return to the workbench to resume Live.';
    if (settings.current.interactionMode !== 'live') return 'Select Live in Voice Settings.';
    if (!canAutoSpeak()) return 'Enable voice responses and Auto-Speak to use Live.';
    return callbacks.current.getLiveBlock();
  }, [canAutoSpeak]);

  const updateVoiceSettings = useCallback((partial: Partial<VoiceSettings>) => {
    const next = validateVoiceSettings({ ...settings.current, ...partial });
    if (
      next.voiceId !== settings.current.voiceId ||
      next.speechRate !== settings.current.speechRate ||
      next.pitch !== settings.current.pitch ||
      next.volume !== settings.current.volume ||
      next.outputLang !== settings.current.outputLang
    ) stopPreview();
    settings.current = next;
    setVoiceSettings(next);
    saveVoiceSettings(next);
    if (!next.autoSpeak || next.interactionMode !== 'live') {
      pauseLive(!next.autoSpeak ? 'Auto-Speak is off.' : 'Push-to-Talk is selected.');
    }
  }, [pauseLive, stopPreview]);

  const resetVoiceSettings = useCallback(() => {
    cancelSpeech();
    settings.current = DEFAULT_VOICE_SETTINGS;
    setVoiceSettings(DEFAULT_VOICE_SETTINGS);
    saveVoiceSettings(DEFAULT_VOICE_SETTINGS);
  }, [cancelSpeech]);

  const pauseSpeech = useCallback(() => {
    playback.current?.pause();
  }, []);

  const resumeSpeech = useCallback(() => {
    playback.current?.resume();
  }, []);

  const toggleVoiceMode = useCallback(() => {
    const next = !voiceEnabled.current;
    voiceEnabled.current = next;
    setIsVoiceEnabled(next);
    saveVoiceEnabled(next);
    if (next) {
      updateVoiceSettings({ autoSpeak: true });
    } else {
      pauseLive('Voice responses are muted.');
      playback.current?.cancel();
      if (!capture.current) showPhase(restingState.current);
    }
  }, [pauseLive, showPhase, updateVoiceSettings]);

  const play = useCallback((chunks: string[], options: {
    messageId?: string;
    preview?: boolean;
    onComplete?: () => void;
    onFailure?: (notice: string) => void;
  }) => {
    const synth = window.speechSynthesis;
    let preview: VoicePreviewStatus = { phase: 'loading' };
    const reportPreview = (update: Partial<VoicePreviewStatus>) => {
      if (!options.preview) return;
      preview = { ...preview, ...update };
      setPreviewStatus(preview);
    };
    const fail = (notice: string) => {
      reportPreview({ phase: 'error' });
      if (options.onFailure) options.onFailure(notice);
      else {
        setVoiceError(notice);
        showPhase(restingState.current);
      }
    };
    if (!synth || typeof SpeechSynthesisUtterance !== 'function') {
      fail('Speech playback is not supported in this browser.');
      return;
    }

    const { voiceId, speechRate, pitch, volume, outputLang } = settings.current;
    const label = options.preview ? 'Speech preview' : 'Speech playback';
    let voice: SpeechSynthesisVoice | undefined;
    let clearVoiceWait: (() => void) | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let utterance: SpeechSynthesisUtterance | null = null;
    let chunkIndex = 0;
    let madeProgress = false;
    let announcedPlayback = false;
    let usedFallback = false;
    let isPaused = false;

    const clearUtterance = () => {
      clearTimeout(deadline);
      if (utterance) {
        utterance.onstart = utterance.onboundary = utterance.onend = utterance.onerror = null;
        utterance.onpause = utterance.onresume = null;
      }
      utterance = null;
    };

    const scheduleDeadline = (chunk: string) => {
      clearTimeout(deadline);
      if (playback.current !== operation || isPaused || !utterance) return;
      const activeUtterance = utterance;
      const chunkLimit = Math.max(12000, Math.min(90000, 6000 + chunk.length * 200 / speechRate));
      deadline = setTimeout(() => {
        if (playback.current === operation && utterance === activeUtterance && !isPaused) {
          release(true);
          fail(`${label} did not ${madeProgress ? 'finish' : 'start'} in time.`);
        }
      }, chunkLimit);
    };

    const release = (cancel: boolean) => {
      if (playback.current !== operation) return;
      playback.current = null;
      clearVoiceWait?.();
      const queued = Boolean(utterance);
      clearUtterance();
      if (cancel && queued) synth.cancel();
      setSpeakingMessageId(null);
    };

    const operation = {
      cancel: () => {
        release(true);
        reportPreview({ phase: 'stopped' });
      },
      pause: () => {
        if (playback.current !== operation || isPaused || !utterance) return;
        isPaused = true;
        clearTimeout(deadline);
        try {
          synth.pause();
          showPhase('paused');
        } catch {
          release(true);
          fail(`${label} could not pause.`);
        }
      },
      resume: () => {
        if (playback.current !== operation || !isPaused) return;
        isPaused = false;
        if (!utterance) {
          showPhase('starting');
          speakNext();
          return;
        }
        try {
          synth.resume();
          scheduleDeadline(chunks[chunkIndex] ?? '');
          showPhase('speaking');
        } catch {
          release(true);
          fail(`${label} could not resume.`);
        }
      },
      preview: options.preview === true,
      messageId: options.messageId,
    };
    playback.current = operation;
    setVoiceError(null);
    showPhase('starting');
    setSpeakingMessageId(options.messageId ?? null);
    reportPreview({ phase: 'loading' });

    const speakNext = () => {
      if (playback.current !== operation || isPaused) return;
      const chunk = chunks[chunkIndex];
      if (!chunk) {
        release(false);
        reportPreview({ phase: 'finished' });
        if (options.onComplete) options.onComplete();
        else showPhase(restingState.current);
        return;
      }
      const failed = (notice: string) => {
        release(true);
        fail(notice);
      };
      const handleSpeechError = (event?: SpeechSynthesisErrorEvent) => {
        // Chromium's elapsed time includes work before speech starts.
        const mayHaveSpoken = madeProgress || (event?.charIndex ?? 0) > 0;
        const fallback = !mayHaveSpoken && !usedFallback && event?.error && RETRYABLE_SPEECH_ERRORS.has(event.error)
          ? localVoiceFallback(listBrowserVoices(synth), voice) : undefined;
        if (fallback) {
          usedFallback = true;
          setVoice(fallback);
          clearUtterance();
          synth.cancel();
          speakNext();
          return;
        }
        const detail = event?.error ? SPEECH_ERROR_DETAILS[event.error] : undefined;
        failed(`${label} failed.${detail ? ` ${detail}` : ''}`);
      };
      try {
        const next = new SpeechSynthesisUtterance(chunk);
        utterance = next;
        next.rate = speechRate;
        next.pitch = pitch;
        next.volume = volume;
        next.lang = outputLang || voice?.lang || document.documentElement.lang || navigator.language || 'en-US';
        if (voice) next.voice = voice;
        const started = () => {
          if (utterance !== next || isPaused) return;
          scheduleDeadline(chunk);
          if (announcedPlayback) return;
          madeProgress = true;
          announcedPlayback = true;
          showPhase('speaking');
          reportPreview({ phase: 'speaking' });
        };
        next.onstart = next.onboundary = started;
        next.onpause = () => {
          if (utterance === next && isPaused) showPhase('paused');
        };
        next.onresume = () => {
          if (utterance === next && !isPaused) showPhase('speaking');
        };
        next.onend = () => {
          if (utterance !== next) return;
          madeProgress = true;
          clearUtterance();
          chunkIndex++;
          if (!isPaused) speakNext();
        };
        next.onerror = (event) => {
          if (utterance === next) handleSpeechError(event);
        };
        scheduleDeadline(chunk);
        if (synth.paused) synth.resume();
        synth.speak(next);
      } catch {
        handleSpeechError();
      }
    };

    const setVoice = (candidate?: SpeechSynthesisVoice) => {
      voice = candidate;
      reportPreview({
        voiceName: voice?.name || 'Browser default',
        locality: voice ? voice.localService ? 'local' : 'potentially remote' : 'unknown',
        fallback: usedFallback || (voiceId !== 'auto' && (!voice || browserVoiceId(voice) !== voiceId)),
      });
    };
    const start = (voices: SpeechSynthesisVoice[]) => {
      if (playback.current !== operation) return;
      clearVoiceWait?.();
      setSystemVoices(voices);
      setVoice(selectBrowserVoice(voices, voiceId, outputLang));
      speakNext();
    };
    const ready = (voices: SpeechSynthesisVoice[]) => voiceId === 'auto'
      ? voices.length > 0 : voices.some(candidate => browserVoiceId(candidate) === voiceId);
    const voices = listBrowserVoices(synth);
    if (ready(voices)) {
      start(voices);
    } else {
      const changed = () => {
        const updated = listBrowserVoices(synth);
        if (ready(updated)) start(updated);
      };
      const timer = setTimeout(() => start(listBrowserVoices(synth)), VOICE_ENUMERATION_MS);
      clearVoiceWait = () => {
        clearTimeout(timer);
        synth.removeEventListener('voiceschanged', changed);
        clearVoiceWait = undefined;
      };
      synth.addEventListener('voiceschanged', changed);
    }
  }, [showPhase]);

  const startCapture = useCallback(function beginCapture(session: LiveSession | null) {
    if (capture.current) return;
    const synth = window.speechSynthesis;
    const blocked = session ? liveBlock() : !workspaceIsActive() ? 'Return to the workbench to dictate.' : null;
    const SpeechRecognition = recognitionConstructor();
    const notice = blocked || (playback.current || synth?.speaking || synth?.pending
      ? 'Wait for audio playback to finish, then try again.'
      : !SpeechRecognition ? 'Speech recognition is not supported in this browser.' : null);
    if (notice || !SpeechRecognition) {
      if (session) endLive('paused', notice);
      else setVoiceError(notice);
      return;
    }

    const turn = {};
    if (session) session.turn = turn;
    const currentLiveTurn = () => session && live.current === session && session.turn === turn;
    const pauseWithDraft = (text: string, reason: string) => {
      if (text) callbacks.current.onTranscript(text);
      endLive('paused', text ? reason + ' Finalized speech was added to your draft.' : reason);
    };

    let recognition: BrowserSpeechRecognition;
    try {
      recognition = new SpeechRecognition();
    } catch {
      if (session) endLive('paused', 'Speech recognition could not start.');
      else setVoiceError('Speech recognition could not start.');
      return;
    }

    const current = createVoiceCapture(recognition, {
      live: Boolean(session),
      lang: settings.current.inputLang || (typeof navigator !== 'undefined' ? navigator.language : '') || 'en-US',
      onFinalizing: () => showPhase('finalizing'),
      onPreview: setLiveTranscript,
      onFinish: ({ finalText, canSubmit, notice }) => {
        if (capture.current !== current) return;
        capture.current = null;
        setLiveTranscript('');
        if (!session) {
          if (finalText) callbacks.current.onTranscript(finalText);
          if (notice) setVoiceError(finalText ? notice + ' Finalized speech was added to your draft.' : notice);
          showPhase(restingState.current);
          return;
        }
        if (!currentLiveTurn()) return;
        const blocked = liveBlock();
        if (!canSubmit || blocked) {
          pauseWithDraft(finalText, notice ?? blocked ?? 'Review your transcript before sending.');
          return;
        }
        if (session.spoken.includes(normalizeSpokenText(finalText))) {
          pauseWithDraft(finalText, 'The microphone picked up text matching the last playback. Review it before sending.');
          return;
        }

        showPhase('waiting');
        void (async () => {
          try {
            const result = await callbacks.current.onLiveTranscript(finalText);
            if (!currentLiveTurn()) return;
            const speechText = result.speechText;
            if (!result.assistantMessageId || !speechText) {
              const reason = result.completionState === 'completed' ? 'The response has no text to read aloud.'
                : result.completionState === 'truncated' ? 'The response was truncated.'
                : result.completionState === 'interrupted' ? 'The response was interrupted.'
                : 'The response is unavailable.';
              endLive('paused', reason);
              return;
            }
            const blocked = liveBlock();
            if (blocked) {
              endLive('paused', blocked);
              return;
            }
            const chunks = prepareSpeech(speechText);
            session.spoken = [chunks.join(' '), ...chunks].map(normalizeSpokenText);
            play(chunks, {
              messageId: result.assistantMessageId,
              onComplete: () => {
                if (!currentLiveTurn()) return;
                showPhase('rearm');
                rearm.current = setTimeout(() => {
                  rearm.current = undefined;
                  if (currentLiveTurn()) beginCapture(session);
                }, 800);
              },
              onFailure: (notice) => {
                if (currentLiveTurn()) endLive('paused', notice);
              },
            });
          } catch {
            if (currentLiveTurn()) endLive('paused', 'The response could not be completed.');
          }
        })();
      },
    });

    capture.current = current;
    setVoiceError(null);
    showPhase('listening');
    current.start();
  }, [endLive, liveBlock, play, showPhase]);

  const startLive = useCallback(() => {
    if (live.current || capture.current) return;
    const session: LiveSession = { turn: null, spoken: [] };
    live.current = session;
    restingState.current = 'idle';
    startCapture(session);
  }, [startCapture]);

  const startListening = useCallback(() => startCapture(null), [startCapture]);
  const stopListening = useCallback(() => capture.current?.stop(), []);

  const playReply = useCallback((id: string, text: string, manual = false) => {
    if (manual) {
      if (playback.current?.messageId === id) {
        cancelSpeech();
        return;
      }
      pauseLive('Live paused for manual playback.');
      cancelListening();
      cancelSpeech();
    } else if (!canAutoSpeak() || !workspaceIsActive() || capture.current || playback.current || live.current) {
      return;
    }
    play(prepareSpeech(text), { messageId: id });
  }, [canAutoSpeak, cancelListening, cancelSpeech, pauseLive, play]);

  const previewVoice = useCallback(() => {
    if (playback.current?.preview) {
      stopPreview();
      return;
    }
    pauseLive('Live paused for voice preview.');
    cancelListening();
    cancelSpeech();
    play([PREVIEW_TEXT], { preview: true });
  }, [cancelListening, cancelSpeech, pauseLive, play, stopPreview]);

  useLayoutEffect(() => {
    const leaveWorkspace = () => {
      if (live.current) endLive('paused', 'Live paused while the workbench was inactive.');
      else if (capture.current) cancelListening();
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') leaveWorkspace();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', leaveWorkspace);
    window.addEventListener('pagehide', leaveWorkspace);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', leaveWorkspace);
      window.removeEventListener('pagehide', leaveWorkspace);
      hardResetVoice();
    };
  }, [cancelListening, endLive, hardResetVoice]);

  return {
    isVoiceEnabled, voiceState: status.phase, isLiveActive: status.live,
    voiceSettings, liveTranscript, voiceError, clearVoiceError, updateVoiceSettings, resetVoiceSettings, toggleVoiceMode,
    startLive, pauseLive, startListening, stopListening, cancelListening, playReply, pauseSpeech, resumeSpeech, cancelSpeech,
    hardResetVoice, previewVoice, stopPreview, speakingMessageId, previewStatus, systemVoices,
    synthesisSupported: typeof window !== 'undefined' && !!window.speechSynthesis &&
      typeof SpeechSynthesisUtterance === 'function',
  };
}
