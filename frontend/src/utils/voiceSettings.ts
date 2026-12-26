export interface VoiceSettings {
  voiceId: string;
  interactionMode: 'single' | 'live';
  speechRate: number;
  pitch: number;
  volume: number;
  inputLang: string;
  outputLang: string;
  autoSpeak: boolean;
}

export const VOICE_LANGUAGES: readonly string[] = [
  'en-US', 'en-GB', 'en-IN', 'en-AU', 'hi-IN', 'bn-IN', 'ta-IN', 'te-IN',
  'mr-IN', 'gu-IN', 'or-IN', 'es-ES', 'fr-FR', 'de-DE', 'it-IT', 'pt-BR',
  'ja-JP', 'ko-KR', 'zh-CN', 'ar-SA', 'ru-RU',
];

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  voiceId: 'auto',
  interactionMode: 'single',
  speechRate: 1,
  pitch: 1,
  volume: 1,
  inputLang: '',
  outputLang: '',
  autoSpeak: false,
};
export const SPEECH_RATES = [0.8, 1, 1.2, 1.5];

const SETTINGS_STORAGE_KEY = 'arc_voice_settings';
const LEGACY_SETTINGS_STORAGE_KEY = 'circuitsnap_voice_settings';
const VOICE_PREFIX = 'browser:';

export function browserVoiceId(voice: SpeechSynthesisVoice): string {
  return VOICE_PREFIX + voice.voiceURI;
}

function validBrowserId(id: unknown): id is string {
  return typeof id === 'string' && /^browser:[^\p{Cc}]{1,2048}$/u.test(id) && Boolean(id.slice(VOICE_PREFIX.length).trim());
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

export function validateVoiceSettings(value: unknown): VoiceSettings {
  if (typeof value !== 'object' || !value) return DEFAULT_VOICE_SETTINGS;
  const {
    voiceId, interactionMode, speechRate, pitch, volume, inputLang, outputLang, autoSpeak,
  } = value as Record<string, unknown>;
  return {
    voiceId: validBrowserId(voiceId) ? voiceId : DEFAULT_VOICE_SETTINGS.voiceId,
    interactionMode: interactionMode === 'live' ? 'live' : 'single',
    speechRate: clampFinite(speechRate, 0.5, 2, DEFAULT_VOICE_SETTINGS.speechRate),
    pitch: clampFinite(pitch, 0, 2, DEFAULT_VOICE_SETTINGS.pitch),
    volume: clampFinite(volume, 0, 1, DEFAULT_VOICE_SETTINGS.volume),
    inputLang: typeof inputLang === 'string' && VOICE_LANGUAGES.includes(inputLang) ? inputLang : '',
    outputLang: typeof outputLang === 'string' && VOICE_LANGUAGES.includes(outputLang) ? outputLang : '',
    autoSpeak: autoSpeak === true,
  };
}

export function loadVoiceSettings(): VoiceSettings {
  if (typeof window === 'undefined') return DEFAULT_VOICE_SETTINGS;
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw !== null) return validateVoiceSettings(JSON.parse(raw));
    const legacy = localStorage.getItem(LEGACY_SETTINGS_STORAGE_KEY);
    if (legacy === null) return DEFAULT_VOICE_SETTINGS;
    const settings = validateVoiceSettings(JSON.parse(legacy));
    saveVoiceSettings(settings);
    return settings;
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
}

export function saveVoiceSettings(settings: VoiceSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    localStorage.removeItem(LEGACY_SETTINGS_STORAGE_KEY);
  } catch {
    // Settings still apply for the current workbench when storage is unavailable.
  }
}

const language = (voice: SpeechSynthesisVoice) => voice.lang.toLowerCase().split(/[-_]/)[0];

export function listBrowserVoices(synth: SpeechSynthesis): SpeechSynthesisVoice[] {
  try {
    const voices = synth.getVoices();
    const ids = new Set<string>();
    return voices.filter(voice => {
      const id = browserVoiceId(voice);
      if (!validBrowserId(id) || ids.has(id)) return false;
      ids.add(id);
      return true;
    });
  } catch {
    return [];
  }
}

export function selectBrowserVoice(
  voices: SpeechSynthesisVoice[],
  id: string,
  outputLang = '',
): SpeechSynthesisVoice | undefined {
  const chosen = voices.find(voice => browserVoiceId(voice) === id);
  if (outputLang) {
    const targetBase = outputLang.toLowerCase().split(/[-_]/)[0];
    if (chosen && language(chosen) === targetBase) return chosen;
    const exact = voices.filter(voice => voice.lang.toLowerCase() === outputLang.toLowerCase());
    const baseMatch = voices.filter(voice => language(voice) === targetBase);
    const pool = exact.length > 0 ? exact : baseMatch;
    if (pool.length > 0) {
      return pool.find(v => v.localService && v.default)
        ?? pool.find(v => v.localService)
        ?? pool.find(v => v.default)
        ?? pool[0];
    }
  }
  if (chosen) return chosen;
  const english = voices.filter(voice => language(voice) === 'en');
  return english.find(voice => voice.localService && voice.default)
    ?? english.find(voice => voice.localService)
    ?? english.find(voice => voice.default)
    ?? english[0];
}

export function localVoiceFallback(voices: SpeechSynthesisVoice[], attempted?: SpeechSynthesisVoice): SpeechSynthesisVoice | undefined {
  const compatible = voices.filter(voice => voice.localService && language(voice) === (attempted ? language(attempted) : 'en')
    && (!attempted || browserVoiceId(voice) !== browserVoiceId(attempted)));
  return compatible.find(voice => voice.lang === attempted?.lang && voice.default)
    ?? compatible.find(voice => voice.lang === attempted?.lang)
    ?? compatible.find(voice => voice.default)
    ?? compatible[0];
}
