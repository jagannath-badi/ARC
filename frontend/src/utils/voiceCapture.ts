export interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  onend: (() => void) | null;
}

export function stripWakeWord(raw: string): string {
  return raw.trim().replace(/^(?:(?:hey|hi|hello|ok|okay)[\s,]+arc\b|arc(?=$|\s*[,.:!?-]))[\s,.:!?-]*/i, '').trim();
}

const recognitionErrors: Record<string, string> = {
  'not-allowed': 'Microphone permission denied. Allow microphone access in browser settings.',
  'audio-capture': 'Audio capture failed. Check your microphone connection.',
  network: 'Speech recognition lost its network connection.',
  'service-not-allowed': 'Speech recognition service is unavailable. Check browser settings.',
  'no-speech': 'No speech detected. Try again.',
};

const LIVE_QUIET_MS = 1500;
const CAPTURE_LIMIT_MS = 30000;
const FINISH_LIMIT_MS = 3000;
const END_GRACE_MS = 250;

export function createVoiceCapture(
  recognition: BrowserSpeechRecognition,
  options: {
    live: boolean;
    lang?: string;
    onFinalizing: () => void;
    onPreview: (text: string) => void;
    onFinish: (result: { finalText: string; canSubmit: boolean; notice?: string }) => void;
  },
) {
  let phase: 'listening' | 'finalizing' | 'ended' | 'closed' = 'listening';
  let speech: 'unknown' | 'active' | 'quiet' = 'unknown';
  let endRequested = false;
  let hitLimit = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  const finals = new Map<number, string>();
  const unresolved = new Set<number>();

  function release(abort: boolean) {
    phase = 'closed';
    clearTimeout(deadline);
    clearTimeout(silence);
    recognition.onresult = recognition.onerror = recognition.onend = null;
    recognition.onspeechstart = recognition.onspeechend = null;
    if (abort) {
      try { recognition.abort(); } catch { /* The browser may already have disconnected. */ }
    }
  }

  function finish(abort: boolean, failure?: string) {
    if (phase === 'closed') return;
    release(abort);
    const raw = [...finals].sort(([a], [b]) => a - b).map(([, text]) => text).join(' ');
    const finalText = stripWakeWord(raw);
    const notice = failure
      ?? (hitLimit ? 'The microphone reached its time limit.' : undefined)
      ?? (unresolved.size ? 'Some speech could not be finalized.' : undefined)
      ?? (!finalText ? (raw ? 'Say a question after the wake phrase.' : 'No finalized speech. Try again.') : undefined)
      ?? (options.live && !endRequested ? 'Recognition ended before the turn could be confirmed.' : undefined);
    options.onFinish({
      finalText,
      canSubmit: options.live && Boolean(finalText) && !notice,
      notice,
    });
  }

  function stop() {
    if (phase !== 'listening') return;
    phase = 'finalizing';
    endRequested = true;
    clearTimeout(deadline);
    clearTimeout(silence);
    options.onFinalizing();
    deadline = setTimeout(() => finish(true, 'Speech recognition did not finish in time.'), FINISH_LIMIT_MS);
    try {
      recognition.stop();
    } catch {
      finish(true, 'Speech recognition could not finish.');
    }
  }

  function scheduleEndpoint() {
    clearTimeout(silence);
    if (options.live && phase === 'listening' && (speech === 'quiet' || (speech === 'unknown' && finals.size))) {
      silence = setTimeout(stop, LIVE_QUIET_MS);
    }
  }

  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = options.lang || 'en-US';
  recognition.onresult = ({ results }) => {
    if (phase === 'closed') return;
    const interim: string[] = [];
    Array.from(results).forEach((result, index) => {
      const text = result[0]?.transcript.trim();
      if (!text) return;
      if (result.isFinal) {
        finals.set(index, text);
        unresolved.delete(index);
      } else {
        interim.push(text);
        unresolved.add(index);
      }
    });
    options.onPreview(stripWakeWord([...finals.values(), ...interim].join(' ')));
    scheduleEndpoint();
  };
  recognition.onspeechstart = () => {
    if (phase === 'closed') return;
    speech = 'active';
    clearTimeout(silence);
  };
  recognition.onspeechend = () => {
    if (phase === 'closed') return;
    speech = 'quiet';
    scheduleEndpoint();
  };
  recognition.onerror = ({ error }) => {
    finish(true, recognitionErrors[error] || 'Speech recognition was interrupted.');
  };
  recognition.onend = () => {
    if (phase === 'closed' || phase === 'ended') return;
    phase = 'ended';
    clearTimeout(deadline);
    clearTimeout(silence);
    options.onFinalizing();
    // Allow late results from the same capture before deciding what can be kept.
    deadline = setTimeout(() => finish(false), END_GRACE_MS);
  };

  return {
    start() {
      deadline = setTimeout(() => {
        hitLimit = true;
        stop();
      }, CAPTURE_LIMIT_MS);
      try {
        recognition.start();
      } catch (error) {
        const denied = error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
        finish(true, denied ? recognitionErrors['not-allowed'] : 'Speech recognition could not start.');
      }
    },
    stop,
    cancel() { if (phase !== 'closed') release(true); },
  };
}
