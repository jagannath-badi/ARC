import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ArcResponseStyle } from '../api';
import type { VoicePreviewStatus, VoiceState } from '../hooks/useArcVoice';
import {
  browserVoiceId,
  selectBrowserVoice,
  VOICE_LANGUAGES,
  type VoiceSettings,
} from '../utils/voiceSettings';

export type SettingsTab = 'appearance' | 'voice' | 'engine' | 'access';
export type AtmosphereMode = 'full' | 'calm' | 'off';
export type MotionMode = 'system' | 'reduced';

export interface ArcSettingsModalProps {
  isOpen: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  atmosphere: AtmosphereMode;
  onAtmosphereChange: (mode: AtmosphereMode) => void;
  motionMode: MotionMode;
  onMotionModeChange: (mode: MotionMode) => void;
  privacyMode: 'strict' | 'guarded';
  onPrivacyModeChange: (mode: 'strict' | 'guarded') => void;
  responseStyle: ArcResponseStyle;
  onResponseStyleChange: (style: ArcResponseStyle) => void;
  voiceSettings: VoiceSettings;
  onUpdateVoiceSettings: (settings: Partial<VoiceSettings>) => void;
  onResetVoiceSettings: () => void;
  onTestVoice: () => void;
  voiceError: string | null;
  voiceState: VoiceState;
  previewStatus: VoicePreviewStatus | null;
  systemVoices: SpeechSynthesisVoice[];
  synthesisSupported: boolean;
  returnFocusToRef?: React.MutableRefObject<HTMLElement | null>;
}

const previewLabels: Record<VoicePreviewStatus['phase'], string> = {
  loading: 'Starting preview…',
  speaking: 'Playing preview…',
  finished: 'Preview finished.',
  stopped: 'Preview stopped.',
  error: 'Preview failed.',
};

const TABS: ReadonlyArray<{ id: SettingsTab; label: string; icon: 'layers' | 'mic' | 'sliders' | 'cpu' }> = [
  { id: 'appearance', label: 'Appearance', icon: 'layers' },
  { id: 'voice', label: 'Voice & Audio', icon: 'mic' },
  { id: 'engine', label: 'Engine & Privacy', icon: 'cpu' },
  { id: 'access', label: 'Accessibility', icon: 'sliders' },
];

const RESPONSE_STYLES: ReadonlyArray<{ id: ArcResponseStyle; label: string; desc: string }> = [
  { id: 'natural', label: 'Natural', desc: 'Office-hours mentor' },
  { id: 'academic', label: 'Academic', desc: 'Rigor & proof' },
  { id: 'guided', label: 'Guided Tutor', desc: 'Scaffolded steps' },
  { id: 'engineer', label: 'Engineer', desc: 'Trade-offs & limits' },
  { id: 'concise', label: 'Concise', desc: 'High density' },
];

const SettingsIcon: React.FC<{
  name: 'layers' | 'mic' | 'sliders' | 'cpu' | 'x' | 'search' | 'check' | 'chevron';
  size?: number;
}> = ({ name, size = 17 }) => (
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
    {name === 'layers' && (
      <>
        <path d="m12 3 9 5-9 5-9-5 9-5Z" />
        <path d="m3 13 9 5 9-5" />
      </>
    )}
    {name === 'mic' && (
      <>
        <rect x="9" y="3" width="6" height="12" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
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
    {name === 'cpu' && (
      <>
        <rect x="6" y="6" width="12" height="12" rx="2" />
        <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
      </>
    )}
    {name === 'x' && <path d="M6 6l12 12M18 6 6 18" />}
    {name === 'search' && (
      <>
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </>
    )}
    {name === 'check' && <path d="m5 12 5 5 9-10" />}
    {name === 'chevron' && <path d="m6 9 6 6 6-6" />}
  </svg>
);

const langDisplayName = (() => {
  try {
    return typeof Intl !== 'undefined' && Intl.DisplayNames
      ? new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' })
      : null;
  } catch {
    return null;
  }
})();

function formatLangName(code: string): string {
  try {
    return langDisplayName?.of(code.replace('_', '-')) || code;
  } catch {
    return code;
  }
}

export const ArcSettingsModal: React.FC<ArcSettingsModalProps> = ({
  isOpen,
  initialTab = 'appearance',
  onClose,
  atmosphere,
  onAtmosphereChange,
  motionMode,
  onMotionModeChange,
  privacyMode,
  onPrivacyModeChange,
  responseStyle,
  onResponseStyleChange,
  voiceSettings,
  onUpdateVoiceSettings,
  onResetVoiceSettings,
  onTestVoice,
  voiceError,
  voiceState,
  previewStatus,
  systemVoices,
  synthesisSupported,
  returnFocusToRef,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceSearch, setVoiceSearch] = useState('');

  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const voicePickRef = useRef<HTMLDivElement>(null);
  const voiceTriggerRef = useRef<HTMLButtonElement>(null);
  const voiceSearchRef = useRef<HTMLInputElement>(null);
  const voiceListRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Record<SettingsTab, HTMLButtonElement | null>>({
    appearance: null,
    voice: null,
    engine: null,
    access: null,
  });

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      wasOpenRef.current = true;
      setActiveTab(initialTab);
      setVoiceOpen(false);
      setVoiceSearch('');
      const explicitReturnTarget = returnFocusToRef?.current;
      previousFocusRef.current =
        explicitReturnTarget && explicitReturnTarget.isConnected
          ? explicitReturnTarget
          : document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
      const timer = setTimeout(() => {
        closeButtonRef.current?.focus();
      }, 0);
      return () => clearTimeout(timer);
    }
    if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      setVoiceOpen(false);
      const target = previousFocusRef.current;
      const fallbackTarget = document.getElementById('ta') || document.getElementById('arc-composer-prompt');
      const focusTarget = target && target.isConnected ? target : fallbackTarget;
      if (returnFocusToRef) {
        returnFocusToRef.current = null;
      }
      requestAnimationFrame(() => focusTarget?.focus());
    }
  }, [isOpen, initialTab, returnFocusToRef]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !e.repeat) {
        if (voiceOpen) {
          e.preventDefault();
          setVoiceOpen(false);
          voiceTriggerRef.current?.focus({ preventScroll: true });
          return;
        }
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, voiceOpen, onClose]);

  useEffect(() => {
    if (!voiceOpen) return;
    const onOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && !voicePickRef.current?.contains(target)) {
        setVoiceOpen(false);
      }
    };
    document.addEventListener('pointerdown', onOutside);
    return () => document.removeEventListener('pointerdown', onOutside);
  }, [voiceOpen]);

  const sortedVoices = useMemo(() => {
    return [...systemVoices].sort(
      (a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name)
    );
  }, [systemVoices]);

  const groupedVoices = useMemo(() => {
    const term = voiceSearch.trim().toLocaleLowerCase();
    const groups = new Map<string, { label: string; voices: SpeechSynthesisVoice[] }>();
    for (const v of sortedVoices) {
      const langLabel = formatLangName(v.lang);
      const haystack = `${v.name} ${langLabel} ${v.lang}`.toLocaleLowerCase();
      if (term && !haystack.includes(term)) continue;
      const existing = groups.get(v.lang);
      if (existing) existing.voices.push(v);
      else groups.set(v.lang, { label: langLabel, voices: [v] });
    }
    return Array.from(groups.entries());
  }, [sortedVoices, voiceSearch]);

  if (!isOpen) return null;

  const previewActive = previewStatus?.phase === 'loading' || previewStatus?.phase === 'speaking';
  const savedVoiceMissing =
    voiceSettings.voiceId !== 'auto' &&
    !systemVoices.some((voice) => browserVoiceId(voice) === voiceSettings.voiceId);
  const automatic = selectBrowserVoice(systemVoices, 'auto', voiceSettings.outputLang);
  const selectedVoice = systemVoices.find(
    (voice) => browserVoiceId(voice) === voiceSettings.voiceId
  );

  const selectedVoiceLabel = selectedVoice
    ? `${selectedVoice.name}${selectedVoice.localService ? '' : ' · online'}`
    : automatic
      ? `Automatic · ${automatic.name}${automatic.localService ? '' : ' · online'}`
      : 'Browser default';

  const autoMatchesSearch =
    !voiceSearch.trim() ||
    `automatic browser default system default ${automatic?.name ?? ''}`
      .toLocaleLowerCase()
      .includes(voiceSearch.trim().toLocaleLowerCase());

  const totalVoiceOptions =
    (autoMatchesSearch ? 1 : 0) +
    groupedVoices.reduce((sum, [, g]) => sum + g.voices.length, 0);

  const selectTab = (tabId: SettingsTab, focusTab = false) => {
    if (tabId !== 'voice') {
      setVoiceOpen(false);
    }
    setActiveTab(tabId);
    if (contentRef.current) contentRef.current.scrollTop = 0;
    if (focusTab) {
      tabRefs.current[tabId]?.focus();
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent) => {
    const idx = TABS.findIndex((t) => t.id === activeTab);
    if (idx < 0) return;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = TABS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      selectTab(TABS[nextIdx].id, true);
    }
  };

  const handleVoicePanelKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && !e.nativeEvent.isComposing && !e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      setVoiceOpen(false);
      voiceTriggerRef.current?.focus({ preventScroll: true });
      return;
    }
    const list = voiceListRef.current;
    if (!list) return;
    const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>('button'));
    if (!buttons.length) return;
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const j =
        i < 0
          ? e.key === 'ArrowDown'
            ? 0
            : buttons.length - 1
          : Math.max(0, Math.min(buttons.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
      buttons[j].focus();
    } else if (i >= 0 && (e.key === 'Home' || e.key === 'End')) {
      e.preventDefault();
      buttons[e.key === 'Home' ? 0 : buttons.length - 1].focus();
    }
  };

  return (
    <div
      className="ov show"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="dlg settingsDlg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="setTitle"
        tabIndex={-1}
      >
        <div className="dh">
          <div>
            <h2 id="setTitle">Settings</h2>
            <small>Customize ARC</small>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ib hv"
            onClick={onClose}
            aria-label="Close settings"
          >
            <SettingsIcon name="x" size={20} />
          </button>
        </div>

        <div className="setShell">
          <div
            className="setNav"
            role="tablist"
            aria-label="Settings categories"
            onKeyDown={handleTabKeyDown}
          >
            {TABS.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[tab.id] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`set-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls={`set-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => selectTab(tab.id)}
                >
                  <SettingsIcon name={tab.icon} size={17} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="setContent" ref={contentRef}>
            {/* Appearance */}
            <section
              id="set-appearance"
              role="tabpanel"
              aria-labelledby="set-tab-appearance"
              hidden={activeTab !== 'appearance'}
            >
              <h3>Appearance</h3>
              <p className="setIntro">Adjust your workspace lighting.</p>
              <div className="row">
                <div>
                  Ambient lighting
                  <small>Background glow</small>
                </div>
                <div className="seg" role="group" aria-label="Ambient lighting">
                  {(['full', 'calm', 'off'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={atmosphere === mode}
                      onClick={() => onAtmosphereChange(mode)}
                    >
                      {mode[0].toUpperCase() + mode.slice(1)}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            {/* Voice & Audio */}
            <section
              id="set-voice"
              role="tabpanel"
              aria-labelledby="set-tab-voice"
              hidden={activeTab !== 'voice'}
            >
              <h3>Voice &amp; Audio</h3>
              <p className="setIntro">
                Your browser or operating system may use remote services for speech recognition and playback.
              </p>

              <section className="asec" aria-label="Voice and audio preferences">
                <h4 className="ah">Voice</h4>
                {!synthesisSupported && (
                  <p className="fine" role="status">
                    Speech playback isn&apos;t supported in this browser. Voice input may still work.
                  </p>
                )}

                <div className="row voiceRow">
                  <label id="avlabel" htmlFor="avtrigger">
                    Playback voice
                    <small id="avh">
                      {!synthesisSupported
                        ? 'Speech playback is unavailable in this browser.'
                        : systemVoices.length === 0
                          ? 'No playback voices reported. The browser default may still work.'
                          : savedVoiceMissing
                            ? 'Saved voice unavailable. Using Automatic selection.'
                            : `${systemVoices.length} playback voice${systemVoices.length === 1 ? '' : 's'} reported.`}
                    </small>
                  </label>

                  <div className="voicePick" ref={voicePickRef}>
                    <button
                      ref={voiceTriggerRef}
                      type="button"
                      className="voiceTrigger"
                      id="avtrigger"
                      disabled={!synthesisSupported}
                      aria-expanded={voiceOpen}
                      aria-controls="avpanel"
                      aria-labelledby="avlabel avvalue"
                      aria-describedby="avh"
                      onClick={() => {
                        if (voiceOpen) {
                          setVoiceOpen(false);
                          return;
                        }
                        setVoiceSearch('');
                        setVoiceOpen(true);
                        requestAnimationFrame(() => voiceSearchRef.current?.focus());
                      }}
                    >
                      <span id="avvalue">{selectedVoiceLabel}</span>
                      <SettingsIcon name="chevron" size={16} />
                    </button>

                    <div
                      className="voicePanel"
                      id="avpanel"
                      hidden={!voiceOpen}
                      onKeyDown={handleVoicePanelKeyDown}
                    >
                      <div className="voiceSearch">
                        <SettingsIcon name="search" size={16} />
                        <input
                          ref={voiceSearchRef}
                          id="avsearch"
                          type="search"
                          value={voiceSearch}
                          onChange={(e) => setVoiceSearch(e.target.value)}
                          placeholder="Search voices…"
                          aria-label="Search voices or languages"
                          autoComplete="off"
                        />
                      </div>

                      <div
                        ref={voiceListRef}
                        className="voiceList"
                        id="avlist"
                        role="group"
                        aria-label="Available voices"
                      >
                        {autoMatchesSearch && (
                          <button
                            type="button"
                            className="voiceOption"
                            aria-pressed={voiceSettings.voiceId === 'auto'}
                            onClick={() => {
                              onUpdateVoiceSettings({ voiceId: 'auto' });
                              setVoiceOpen(false);
                              voiceTriggerRef.current?.focus({ preventScroll: true });
                            }}
                          >
                            <span>
                              Automatic
                              <small>
                                {automatic
                                  ? `${automatic.name} · ${automatic.localService ? 'On device' : 'Online service'}`
                                  : 'System default'}
                              </small>
                            </span>
                            {voiceSettings.voiceId === 'auto' && <SettingsIcon name="check" size={16} />}
                          </button>
                        )}

                        {groupedVoices.map(([lang, group]) => (
                          <React.Fragment key={lang}>
                            <div className="voiceGroup">{group.label}</div>
                            {group.voices.map((voice) => {
                              const id = browserVoiceId(voice);
                              const pressed = voiceSettings.voiceId === id;
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  className="voiceOption"
                                  aria-pressed={pressed}
                                  onClick={() => {
                                    onUpdateVoiceSettings({ voiceId: id });
                                    setVoiceOpen(false);
                                    voiceTriggerRef.current?.focus({ preventScroll: true });
                                  }}
                                >
                                  <span>
                                    {voice.name}
                                    <small>
                                      {voice.lang} · {voice.localService ? 'On device' : 'Online service'}
                                    </small>
                                  </span>
                                  {pressed && <SettingsIcon name="check" size={16} />}
                                </button>
                              );
                            })}
                          </React.Fragment>
                        ))}

                        {totalVoiceOptions === 0 && (
                          <p className="voiceEmpty">No matching voices.</p>
                        )}
                      </div>

                      <div
                        id="avcount"
                        role="status"
                        className="voiceEmpty"
                        style={{ padding: '4px 10px 8px', fontSize: '11px' }}
                      >
                        {totalVoiceOptions} option{totalVoiceOptions === 1 ? '' : 's'}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="row arow">
                  <div>
                    Voice preview
                    <small id="apt" role="status" aria-live="polite">
                      {previewStatus
                        ? `${previewLabels[previewStatus.phase]}${previewStatus.voiceName ? ` · ${previewStatus.voiceName}` : ''}${previewStatus.locality ? ` · ${previewStatus.locality === 'unknown' ? 'processing location unknown' : previewStatus.locality}` : ''}${previewStatus.fallback ? ' · fallback voice' : ''}`
                        : 'Listen to your selected voice.'}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    id="apv"
                    disabled={!synthesisSupported}
                    aria-pressed={previewActive}
                    onClick={onTestVoice}
                  >
                    {previewActive ? 'Stop' : 'Preview'}
                  </button>
                </div>

                <h4 className="ah">Languages</h4>

                <div className="row arow">
                  <label htmlFor="rl">
                    Voice input language
                    <small>Language for voice input. Availability varies by browser.</small>
                  </label>
                  <select
                    id="rl"
                    className="sel"
                    value={voiceSettings.inputLang}
                    onChange={(e) => onUpdateVoiceSettings({ inputLang: e.target.value })}
                  >
                    <option value="">
                      Browser default ({typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US'})
                    </option>
                    {VOICE_LANGUAGES.map((code) => (
                      <option key={code} value={code}>
                        {formatLangName(code)} ({code})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="row arow">
                  <label htmlFor="outlang">
                    Read aloud language
                    <small>Sets the playback language, not the response language. Uses a matching voice when available.</small>
                  </label>
                  <select
                    id="outlang"
                    className="sel"
                    disabled={!synthesisSupported}
                    value={voiceSettings.outputLang}
                    onChange={(e) => onUpdateVoiceSettings({ outputLang: e.target.value })}
                  >
                    <option value="">Automatic</option>
                    {VOICE_LANGUAGES.map((code) => (
                      <option key={code} value={code}>
                        {formatLangName(code)} ({code})
                      </option>
                    ))}
                  </select>
                </div>

                <h4 className="ah">Playback</h4>

                <div className="row arow">
                  <label htmlFor="ar">
                    Speed
                    <small id="arv">{voiceSettings.speechRate.toFixed(2)}×</small>
                  </label>
                  <input
                    type="range"
                    id="ar"
                    min={0.5}
                    max={2}
                    step={0.05}
                    disabled={!synthesisSupported}
                    value={voiceSettings.speechRate}
                    aria-valuetext={`${voiceSettings.speechRate.toFixed(2)} times`}
                    style={{
                      ['--fill' as string]: `${((voiceSettings.speechRate - 0.5) / 1.5) * 100}%`,
                    }}
                    onChange={(e) => onUpdateVoiceSettings({ speechRate: Number(e.target.value) })}
                  />
                </div>

                <div className="row arow">
                  <label htmlFor="ap">
                    Pitch
                    <small id="apv2">{voiceSettings.pitch.toFixed(2)}</small>
                  </label>
                  <input
                    type="range"
                    id="ap"
                    min={0}
                    max={2}
                    step={0.05}
                    disabled={!synthesisSupported}
                    value={voiceSettings.pitch}
                    aria-valuetext={voiceSettings.pitch.toFixed(2)}
                    style={{
                      ['--fill' as string]: `${(voiceSettings.pitch / 2) * 100}%`,
                    }}
                    onChange={(e) => onUpdateVoiceSettings({ pitch: Number(e.target.value) })}
                  />
                </div>

                <div className="row arow">
                  <label htmlFor="al">
                    Volume
                    <small id="alv">{Math.round(voiceSettings.volume * 100)}%</small>
                  </label>
                  <input
                    type="range"
                    id="al"
                    min={0}
                    max={1}
                    step={0.05}
                    disabled={!synthesisSupported}
                    value={voiceSettings.volume}
                    aria-valuetext={`${Math.round(voiceSettings.volume * 100)} percent`}
                    style={{
                      ['--fill' as string]: `${voiceSettings.volume * 100}%`,
                    }}
                    onChange={(e) => onUpdateVoiceSettings({ volume: Number(e.target.value) })}
                  />
                </div>

                <div className="row arow">
                  <div>
                    Interaction mode
                    <small>
                      {voiceSettings.interactionMode === 'live'
                        ? 'Turn-taking Live mode. Start Live from the composer with an empty draft, no draft attachments, and voice responses and Auto-Speak enabled.'
                        : 'Push-to-Talk inserts recognized speech into an editable draft.'}
                    </small>
                  </div>
                  <div className="seg" role="group" aria-label="Voice interaction mode">
                    <button
                      type="button"
                      aria-pressed={voiceSettings.interactionMode === 'single'}
                      onClick={() => onUpdateVoiceSettings({ interactionMode: 'single' })}
                    >
                      Push-to-Talk
                    </button>
                    <button
                      type="button"
                      aria-pressed={voiceSettings.interactionMode === 'live'}
                      onClick={() => onUpdateVoiceSettings({ interactionMode: 'live' })}
                    >
                      Live
                    </button>
                  </div>
                </div>

                <div className="row arow">
                  <label htmlFor="autoSpeak">
                    Read replies aloud automatically
                    <small>Play new replies aloud when your browser allows it.</small>
                  </label>
                  <input
                    type="checkbox"
                    role="switch"
                    className="audio-toggle"
                    id="autoSpeak"
                    disabled={!synthesisSupported}
                    checked={voiceSettings.autoSpeak}
                    onChange={(e) => onUpdateVoiceSettings({ autoSpeak: e.target.checked })}
                  />
                </div>

                <div className="row arow">
                  <div>
                    <small id="ast" role="status" aria-live="polite" style={{ margin: 0 }}>
                      Saved in this browser.
                    </small>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    id="arst"
                    onClick={onResetVoiceSettings}
                  >
                    Reset defaults
                  </button>
                </div>

                {(voiceState === 'listening' || voiceState === 'finalizing') && (
                  <p role="status" className="fine" style={{ color: 'var(--mc)' }}>
                    {voiceState === 'listening' ? 'Microphone listening' : 'Finalizing speech'}
                  </p>
                )}
                {voiceError && (
                  <p role="alert" className="fine" style={{ color: '#e8a05a' }}>
                    {voiceError}
                  </p>
                )}
              </section>
            </section>

            {/* Engine & Privacy */}
            <section
              id="set-engine"
              role="tabpanel"
              aria-labelledby="set-tab-engine"
              hidden={activeTab !== 'engine'}
            >
              <h3>Engine &amp; Privacy</h3>
              <p className="setIntro">
                Autonomous multi-discipline routing policies, study style, and local session privacy guards.
              </p>

              <section className="asec" aria-label="Cognitive engine and privacy preferences">
                <h4 className="ah">Study &amp; Interaction Style</h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 py-3">
                  {RESPONSE_STYLES.map((style) => {
                    const selected = responseStyle === style.id;
                    return (
                      <button
                        key={style.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => onResponseStyleChange(style.id)}
                        className="p-2.5 rounded-xl border text-left transition-all cursor-pointer"
                        style={{
                          background: selected
                            ? 'linear-gradient(135deg, rgba(185, 223, 131, .16), rgba(114, 207, 208, .1))'
                            : 'rgba(8, 15, 12, .45)',
                          borderColor: selected ? 'rgba(185, 223, 131, .35)' : 'var(--bd)',
                          color: selected ? 'var(--tx)' : 'var(--tx2)',
                        }}
                      >
                        <div className="font-semibold text-xs leading-none truncate">{style.label}</div>
                        <div className="text-[11px] mt-1 truncate" style={{ color: 'var(--mut)' }}>
                          {style.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <h4 className="ah">Workspace Privacy Mode</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 py-3">
                  {([
                    {
                      id: 'strict',
                      label: 'Strict (Context Isolation)',
                      desc: 'Omits prior conversation history, older session context, and session ID from AI requests. Current prompt and relevant images are still sent when needed.',
                    },
                    {
                      id: 'guarded',
                      label: 'Guarded (Local)',
                      desc: 'Includes recent conversation context in AI requests. Saved sessions stay in this browser profile.',
                    },
                  ] as const).map((mode) => {
                    const selected = privacyMode === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => onPrivacyModeChange(mode.id)}
                        className="p-3 rounded-xl border text-left transition-all cursor-pointer"
                        style={{
                          background: selected
                            ? 'linear-gradient(135deg, rgba(185, 223, 131, .16), rgba(114, 207, 208, .1))'
                            : 'rgba(8, 15, 12, .45)',
                          borderColor: selected ? 'rgba(185, 223, 131, .35)' : 'var(--bd)',
                          color: selected ? 'var(--tx)' : 'var(--tx2)',
                        }}
                      >
                        <div className="font-semibold text-xs leading-none">{mode.label}</div>
                        <div className="text-[11px] mt-1.5 leading-snug" style={{ color: 'var(--tx2)' }}>
                          {mode.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
                <p className="fine" style={{ marginTop: 4 }}>
                  Saved sessions stay in this browser profile for the current site. During local inference, upstream AI providers may process and retain submitted requests according to their own policies.
                </p>

                <h4 className="ah">Modality Routing</h4>
                <div className="row">
                  <div>
                    Text Modality
                    <small>Text queries and derivations stream automatically.</small>
                  </div>
                  <kbd>AUTO</kbd>
                </div>
                <div className="row">
                  <div>
                    Vision Modality
                    <small>Attached or active images are analysed with visual models.</small>
                  </div>
                  <kbd>AUTO</kbd>
                </div>
              </section>
            </section>

            {/* Accessibility */}
            <section
              id="set-access"
              role="tabpanel"
              aria-labelledby="set-tab-access"
              hidden={activeTab !== 'access'}
            >
              <h3>Accessibility</h3>
              <p className="setIntro">Adjust motion and animations.</p>
              <div className="row">
                <div>
                  Animations
                  <small>Follow your system settings or reduce motion.</small>
                </div>
                <div className="seg" role="group" aria-label="Animations">
                  {(['system', 'reduced'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={motionMode === mode}
                      onClick={() => onMotionModeChange(mode)}
                    >
                      {mode === 'system' ? 'System' : 'Reduced'}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          </div>
        </div>

        <div className="setFoot">
          <span>Preferences are saved in this browser.</span>
          <span className="mono" />
        </div>
      </div>
    </div>
  );
};
