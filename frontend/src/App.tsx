import { isSupportedImageDataUrl, isSupportedImageMimeType, type ImageDraft } from './utils/imageAttachments';
import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AlertCircle, X } from 'lucide-react';
import {
  type ArcResponseStyle,
  type SessionArtifact,
} from './api';
import {
  deleteSessionFromStorage,
  listSessionsFromStorage,
  loadSessionFromStorage,
  type SessionDetail,
  type SessionSummary,
} from './utils/sessionStorage';
import { executeWorkbenchRequest, type ExecuteWorkbenchRequestResult } from './utils/requestLifecycle';
import { createStableId, hasVisibleAssistantOutput } from './utils/workbenchState';
import { ArcSessionRail } from './components/ArcSessionRail';
import { ArcHero } from './components/ArcHero';
import { ArcComposer } from './components/ArcComposer';

import { DiagnosticFeed, type DiagnosticFeedHandle, type DisplayMessage } from './components/DiagnosticFeed';
import { VaultDrawer } from './components/VaultDrawer';
import {
  ArcSettingsModal,
  type AtmosphereMode,
  type MotionMode,
  type SettingsTab,
} from './components/ArcSettingsModal';
import { useArcVoice } from './hooks/useArcVoice';
import { useFileAttachment } from './hooks/useFileAttachment';

const PRIVACY_KEY = 'arc_privacy_mode';
type WorkspacePrivacy = 'strict' | 'guarded';

function readPrivacyMode(): WorkspacePrivacy {
  try {
    const saved = localStorage.getItem(PRIVACY_KEY);
    if (sessionStorage.getItem(PRIVACY_KEY) === 'strict') return 'strict';
    return saved === null || saved === 'guarded' ? 'guarded' : 'strict';
  } catch {
    // An unreadable preference could be Strict.
    return 'strict';
  }
}

interface ComposerDraft {
  text: string;
  attachments: readonly ImageDraft[];
}

export default function App() {
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [inputPrompt, setInputPrompt] = useState('');
  const [activeDutImage, setActiveDutImage] = useState<string | null>(null);
  const [activeDutName, setActiveDutName] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isVaultOpen, setIsVaultOpen] = useState(false);
  const [cognitiveStep, setCognitiveStep] = useState<string | null>(null);
  const [streamingMsgId, setStreamingMsgId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');
  const [atmosphere, setAtmosphere] = useState<AtmosphereMode>(() => {
    try {
      const saved = localStorage.getItem('arc_atmosphere');
      if (saved === 'full' || saved === 'calm' || saved === 'off') return saved;
    } catch {
      // ignore
    }
    return 'full';
  });
  const [motionMode, setMotionMode] = useState<MotionMode>(() => {
    try {
      const saved = localStorage.getItem('arc_reduced_motion');
      if (saved === 'system' || saved === 'reduced') return saved;
    } catch {
      // ignore
    }
    return 'system';
  });
  const modalReturnFocusRef = useRef<HTMLElement | null>(null);
  const [privacyMode, setPrivacyMode] = useState(readPrivacyMode);
  const handlePrivacyChange = (mode: WorkspacePrivacy) => {
    setPrivacyMode(mode);
    try {
      localStorage.setItem(PRIVACY_KEY, mode);
      sessionStorage.removeItem(PRIVACY_KEY);
    } catch {
      try {
        if (mode === 'strict') sessionStorage.setItem(PRIVACY_KEY, mode);
      } catch {
        // Both storage mechanisms may be blocked.
      }
      setErrorMessage('Privacy mode changed for this page. Check the setting again after reload because browser storage is limited.');
    }
  };
  const [responseStyle, setResponseStyle] = useState<ArcResponseStyle>(() => {
    try {
      const saved = localStorage.getItem('arc_response_style');
      if (saved === 'guided' || saved === 'natural' || saved === 'concise' || saved === 'engineer' || saved === 'academic') {
        return saved as ArcResponseStyle;
      }
    } catch {
      // ignore
    }
    return 'natural';
  });

  const handleResponseStyleChange = (style: ArcResponseStyle) => {
    setResponseStyle(style);
    try {
      localStorage.setItem('arc_response_style', style);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const val = atmosphere === 'full' ? '1' : atmosphere === 'calm' ? '0.5' : '0';
    document.body.style.setProperty('--atm', val);
    try {
      localStorage.setItem('arc_atmosphere', atmosphere);
    } catch {
      // ignore
    }
  }, [atmosphere]);

  useEffect(() => {
    document.body.classList.toggle('rm', motionMode === 'reduced');
    try {
      localStorage.setItem('arc_reduced_motion', motionMode);
    } catch {
      // ignore
    }
  }, [motionMode]);

  useEffect(() => {
    const tp = document.getElementById('tp');
    if (!tp) return;
    const show = (el: EventTarget | null, mouse: boolean) => {
      const target = el instanceof Element ? el.closest<HTMLElement>('[data-tip]') : null;
      if (!target) return;
      if (!mouse && !target.matches(':focus-visible')) return;
      const sb = target.closest('.sb');
      const mobile = window.matchMedia('(max-width: 800px)').matches;
      if (sb && (!document.body.classList.contains('sbc') || mobile) && target.id !== 'rt') return;
      const r = target.getBoundingClientRect();
      tp.textContent = target.dataset.tip || '';
      tp.className = 'tip show';
      if (sb) {
        tp.style.left = `${r.right + 10}px`;
        tp.style.top = `${r.top + r.height / 2}px`;
        tp.style.transform = 'translateY(-50%)';
      } else {
        tp.style.left = `${r.left + r.width / 2}px`;
        tp.style.top = `${r.top - 8}px`;
        tp.style.transform = 'translate(-50%, -100%)';
      }
    };
    const hide = () => {
      tp.className = 'tip';
    };
    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') show(e.target, true);
    };
    const onFocus = (e: FocusEvent) => show(e.target, false);
    document.addEventListener('pointerover', onOver);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('pointerout', hide);
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', hide);
    return () => {
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('pointerout', hide);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('pointerdown', hide);
    };
  }, []);

  // Modular Workbench State
  const [isMobile, setIsMobile] = useState(
    () => (typeof window !== 'undefined' ? window.matchMedia('(max-width: 800px)').matches : false)
  );
  const [isRailOpen, setIsRailOpen] = useState(
    () => (typeof window !== 'undefined' ? !window.matchMedia('(max-width: 800px)').matches : true)
  );
  const [savedSessions, setSavedSessions] = useState<SessionSummary[]>([]);
  const [isLoadingSessions, setIsLoadingSessions] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionArtifacts, setSessionArtifacts] = useState<SessionArtifact[]>([]);
  const [unavailableAttachmentNames, setUnavailableAttachmentNames] = useState<string[]>([]);
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [showLatestBtn, setShowLatestBtn] = useState(false);
  const [stickSignal, setStickSignal] = useState(0);
  const [restoreSignal, setRestoreSignal] = useState(0);

  const feedScrollRef = useRef<HTMLDivElement | null>(null);
  const feedHandleRef = useRef<DiagnosticFeedHandle | null>(null);
  const activeObjectUrlsRef = useRef<Set<string>>(new Set());
  const draftsRef = useRef(new Map<string, ComposerDraft>());
  const [unsavedDraft, setUnsavedDraft] = useState<ComposerDraft | null>(null);
  const pendingRestore = useRef<{ id: string } | null>(null);
  const listVersion = useRef(0);
  const preferActiveArtifact = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);
  const sessionGenRef = useRef(0);
  const focusComposerOnIdle = useRef(true);

  const invalidateRequest = useCallback(() => {
    sessionGenRef.current += 1;
    focusComposerOnIdle.current = false;
    activeRequestIdRef.current = null;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, []);

  const registerImage = useCallback((_file: File, previewUrl: string) => {
    activeObjectUrlsRef.current.add(previewUrl);
    setErrorMessage(null);
  }, []);

  const {
    attachments,
    attachFiles,
    removeAttachment,
    clearAttachments,
    restoreAttachments,
    replaceAttachments,
  } = useFileAttachment({ onFileSelect: registerImage, onError: setErrorMessage });

  // Read the outgoing draft at the time a delayed restore commits.
  const current = useRef({ activeSessionId, inputPrompt, attachments, activeArtifactId });
  useLayoutEffect(() => {
    current.current = { activeSessionId, inputPrompt, attachments, activeArtifactId };
  }, [activeSessionId, inputPrompt, attachments, activeArtifactId]);

  const getLiveBlock = () => {
    if (activeRequestIdRef.current) return 'Wait for the active response to finish.';
    if (inputPrompt.trim() || attachments.length) return 'Send or clear your draft and attachments before starting Live.';
    return null;
  };

  const {
    isVoiceEnabled,
    voiceState,
    isLiveActive,
    speakingMessageId,
    voiceSettings,
    liveTranscript,
    voiceError,
    clearVoiceError,
    updateVoiceSettings,
    resetVoiceSettings,
    toggleVoiceMode,
    startLive,
    pauseLive,
    startListening,
    stopListening,
    cancelListening,
    playReply,
    pauseSpeech,
    resumeSpeech,
    cancelSpeech,
    hardResetVoice,
    previewVoice,
    stopPreview,
    previewStatus,
    systemVoices,
    synthesisSupported,
  } = useArcVoice({
    onTranscript: (transcript) => setInputPrompt((draft) =>
      draft.trim() && !draft.endsWith('\n') ? draft + '\n' + transcript : draft + transcript),
    onLiveTranscript: (transcript) => handleSendMessage(transcript, true),
    getLiveBlock,
  });

  const loadSessions = useCallback(async () => {
    const version = ++listVersion.current;
    setIsLoadingSessions(true);
    try {
      const sessions = await listSessionsFromStorage();
      if (version === listVersion.current) setSavedSessions(sessions);
    } catch {
      if (version === listVersion.current) setErrorMessage('Failed to load local session history.');
    } finally {
      if (version === listVersion.current) setIsLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void loadSessions(), 0);
    return () => clearTimeout(timer);
  }, [loadSessions]);

  useEffect(() => {
    const urls = activeObjectUrlsRef.current;
    return () => {
      pendingRestore.current = null;
      invalidateRequest();
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, [invalidateRequest]);

  // Sync Phase 6.3 body classes, status dataset, responsive mobile drawer, and .hv pointer tracking
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 800px)');
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
      setIsRailOpen(!e.matches);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useLayoutEffect(() => {
    const body = document.body;
    body.classList.toggle('chat', messages.length > 0);
    body.classList.toggle('sbc', !isMobile && !isRailOpen);
    body.classList.toggle('open', isMobile && isRailOpen);
    if (isLoading) {
      body.dataset.gen = 'true';
    } else {
      delete body.dataset.gen;
    }
  }, [messages.length, isMobile, isRailOpen, isLoading]);

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      const hv = target?.closest?.('.hv') as HTMLElement | null;
      if (hv) {
        const rect = hv.getBoundingClientRect();
        hv.style.setProperty('--mx', `${e.clientX - rect.left}px`);
        hv.style.setProperty('--my', `${e.clientY - rect.top}px`);
      }
    };
    document.addEventListener('pointermove', handlePointerMove);
    return () => document.removeEventListener('pointermove', handlePointerMove);
  }, []);

  // The hero composer is replaced on first send. Only return focus if the
  // user stayed in the composer workflow while the textarea was disabled.
  useLayoutEffect(() => {
    if (!focusComposerOnIdle.current) return;
    if (isLoading) {
      const relinquish = () => { focusComposerOnIdle.current = false; };
      document.addEventListener('focusin', relinquish);
      document.addEventListener('pointerdown', relinquish);
      return () => {
        document.removeEventListener('focusin', relinquish);
        document.removeEventListener('pointerdown', relinquish);
      };
    }
    focusComposerOnIdle.current = false;
    if (isMobile || window.matchMedia('(pointer: coarse)').matches || !document.hasFocus() ||
        showSettings || isVaultOpen || document.activeElement !== document.body) return;
    document.getElementById('arc-composer-prompt')?.focus({ preventScroll: true });
  }, [isLoading, isMobile, isVaultOpen, showSettings, messages.length]);

  const handleCancelRequest = useCallback(() => {
    if (abortControllerRef.current) {
      pauseLive('Response stopped. Resume Live when ready.');
      abortControllerRef.current.abort();
    }
  }, [pauseLive]);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
            showSettings || isVaultOpen || document.querySelector('[role="menu"], [role="dialog"]')) return;
        if (isMobile && isRailOpen) {
          e.preventDefault();
          setIsRailOpen(false);
          document.getElementById('mb')?.focus();
          return;
        }
        if (!abortControllerRef.current || (e.target instanceof HTMLElement &&
            (e.target.isContentEditable || e.target.matches('input, select, textarea, [role="textbox"]')))) return;
        e.preventDefault();
        handleCancelRequest();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setIsRailOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [handleCancelRequest, isMobile, isRailOpen, isVaultOpen, showSettings]);

  // Clipboard paste listener for images
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      if (!e.defaultPrevented && e.clipboardData?.files.length) {
        attachFiles(Array.from(e.clipboardData.files));
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [attachFiles]);

  // Drag and drop listener to capture files and prevent browser default navigation
  useEffect(() => {
    const handleDragOver = (e: DragEvent) => {
      e.preventDefault();
    };
    const handleDrop = (e: DragEvent) => {
      e.preventDefault();
      attachFiles(Array.from(e.dataTransfer?.files ?? []));
    };
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('drop', handleDrop);
    return () => {
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('drop', handleDrop);
    };
  }, [attachFiles]);

  const ejectImage = (id: string | null, url: string | null | undefined) => {
    if (url) {
      if (activeObjectUrlsRef.current.delete(url)) URL.revokeObjectURL(url);
      removeAttachment(url);
      setMessages((previous) => previous.map((message) => message.imagePreviewUrls?.includes(url)
        ? { ...message, imagePreviewUrls: message.imagePreviewUrls.filter((preview) => preview !== url) }
        : message
      ));
    }
    setSessionArtifacts((previous) => previous.map((artifact) => artifact.id === id
      ? { ...artifact, availability: 'ejected', previewUrl: undefined }
      : artifact
    ));
    if (id === activeArtifactId) {
      setActiveDutImage(null);
      setActiveDutName(null);
      setActiveArtifactId(null);
    }
  };

  const handleEjectDut = () => ejectImage(activeArtifactId, activeDutImage);

  const leaveSession = (preserveUnsaved: boolean) => {
    pendingRestore.current = null;
    preferActiveArtifact.current = false;
    invalidateRequest();
    hardResetVoice();
    setStreamingMsgId(null);
    setCognitiveStep(null);
    setIsLoading(false);

    const { activeSessionId: id, inputPrompt: text, attachments: images } = current.current;
    const draft = text || images.length ? { text, attachments: images } : null;
    let parked = unsavedDraft;
    if (id) {
      if (draft) draftsRef.current.set(id, draft);
      else draftsRef.current.delete(id);
    } else if (preserveUnsaved && draft) {
      parked = draft;
      setUnsavedDraft(draft);
    }

    const keep = new Set(parked?.attachments.map((item) => item.previewUrl));
    draftsRef.current.forEach((saved) => {
      saved.attachments.forEach((item) => keep.add(item.previewUrl));
    });
    activeObjectUrlsRef.current.forEach((url) => {
      if (!keep.has(url)) {
        URL.revokeObjectURL(url);
        activeObjectUrlsRef.current.delete(url);
      }
    });
  };

  const handleClearChat = (resume?: ComposerDraft) => {
    leaveSession(false);
    focusComposerOnIdle.current = !isMobile;
    if (resume) setUnsavedDraft(null);
    setInputPrompt(resume?.text ?? '');
    replaceAttachments(resume?.attachments ?? []);
    setActiveDutImage(null);
    setActiveDutName(null);
    setSessionArtifacts([]);
    setUnavailableAttachmentNames([]);
    setActiveArtifactId(null);
    setMessages([]);
    setShowLatestBtn(false);
    setErrorMessage(null);
    setActiveSessionId(null);
  };

  const rehydrateSessionDetail = (detail: SessionDetail) => {
    leaveSession(true);
    const nextDraft = draftsRef.current.get(detail.id);
    draftsRef.current.delete(detail.id);

    const restored: DisplayMessage[] = (detail.messages || [])
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m, idx) => {
        const meta =
          m.metadata && typeof m.metadata === 'object'
            ? (m.metadata as DisplayMessage['metadata'])
            : undefined;
        const blocks = Array.isArray(m.blocks)
          ? m.blocks
          : Array.isArray(meta?.blocks)
          ? meta.blocks
          : undefined;
        const notices = Array.isArray(m.notices)
          ? m.notices
          : Array.isArray(meta?.notices)
          ? meta.notices
          : undefined;
        return {
          id: m.id || `restored-${idx}-${Date.now()}`,
          role: m.role as 'user' | 'assistant',
          content: m.content,
          ...(blocks && blocks.length > 0 ? { blocks } : {}),
          ...(notices && notices.length > 0 ? { notices } : {}),
          metadata: meta,
          imageArtifactIds: Array.isArray(m.imageArtifactIds) ? m.imageArtifactIds : undefined,
          isHistorical: true,
        };
      });


    // Reconstruct SessionArtifact instances from persistent records
    const restoredArtifacts: SessionArtifact[] = [];
    const unavailableNames: string[] = [];
    if (Array.isArray(detail.artifacts) && detail.artifacts.length > 0) {
      for (const record of detail.artifacts) {
        if (record.type !== 'image' || !isSupportedImageMimeType(record.mimeType)) {
          unavailableNames.push(record.name);
          continue;
        }
        let reconstructedFile: File | undefined = undefined;
        let previewUrl: string | undefined = undefined;
        if (record.fileBlob && record.availability !== 'ejected') {
          try {
            reconstructedFile = new File([record.fileBlob], record.name, {
              type: record.mimeType,
              lastModified: record.createdAt || Date.now(),
            });
            previewUrl = URL.createObjectURL(reconstructedFile);
            activeObjectUrlsRef.current.add(previewUrl);
          } catch (e) {
            console.warn('[Restore] Failed to reconstruct file blob:', e);
          }
        }
        const dataUrl = isSupportedImageDataUrl(record.dataUrl) ? record.dataUrl
          : record.id === detail.active_artifact_id && !previewUrl && isSupportedImageDataUrl(detail.dut_image)
          ? detail.dut_image : undefined;
        const imageUrl = record.availability !== 'ejected' ? previewUrl ?? dataUrl : undefined;
        restoredArtifacts.push({
          id: record.id,
          name: record.name,
          type: record.type,
          mimeType: record.mimeType,
          size: record.size,
          availability: imageUrl ? 'accessible' : record.availability === 'ejected' ? 'ejected' : 'missing',
          createdAt: record.createdAt,
          file: reconstructedFile,
          dataUrl,
          previewUrl: imageUrl,
        });
      }
    } else if (detail.active_artifact_id && isSupportedImageDataUrl(detail.dut_image)) {
      // A limited snapshot retains only the active image. Keep its original identity.
      restoredArtifacts.push({
        id: detail.active_artifact_id, name: 'Saved image', type: 'image',
        mimeType: detail.dut_image.slice(5, detail.dut_image.indexOf(';')),
        availability: 'accessible', createdAt: Date.now(), size: 0,
        dataUrl: detail.dut_image, previewUrl: detail.dut_image,
      });
    }
    setSessionArtifacts(restoredArtifacts);
    const previews = new Map(restoredArtifacts.map((art) => [art.id, art.previewUrl]));
    setMessages(restored.map((message) => ({
      ...message,
      imagePreviewUrls: message.imageArtifactIds?.flatMap((id) => previews.get(id) ?? []),
    })));

    setUnavailableAttachmentNames(unavailableNames);
    setErrorMessage(unavailableNames.length > 0 ? 'Some archived attachments are unavailable. ARC supports image attachments.' : null);

    // Restore only the archived selection, never another available image.
    const activeArt = restoredArtifacts.find((a) => a.id === detail.active_artifact_id);
    if (activeArt) {
      setActiveArtifactId(activeArt.id);
      setActiveDutName(activeArt.name);
      setActiveDutImage(activeArt.previewUrl ?? null);
    } else if (isSupportedImageDataUrl(detail.dut_image) && !detail.artifacts?.length) {
      // Older archives and limited browser snapshots can carry the image directly.
      setActiveDutImage(detail.dut_image);
      setActiveDutName('Saved image');
      setActiveArtifactId(null);
    } else {
      setActiveDutImage(null);
      setActiveDutName(null);
      setActiveArtifactId(null);
    }

    setActiveSessionId(detail.id);
    setRestoreSignal((n) => n + 1);
    setStickSignal((n) => n + 1);
    setInputPrompt(nextDraft?.text ?? '');
    replaceAttachments(nextDraft?.attachments ?? []);
  };

  const handleRestoreSession = async (summary: SessionSummary): Promise<boolean> => {
    // Ignore late reads, including earlier requests for the same row.
    const selection = { id: summary.id };
    pendingRestore.current = selection;
    if (summary.id === activeSessionId) {
      pendingRestore.current = null;
      return true;
    }
    try {
      const detail = await loadSessionFromStorage(summary.id);
      if (pendingRestore.current !== selection) return false;
      rehydrateSessionDetail(detail);
      return true;
    } catch (err: unknown) {
      if (pendingRestore.current === selection) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to restore session.');
      }
      return false;
    } finally {
      if (pendingRestore.current === selection) pendingRestore.current = null;
    }
  };

  const handleDeleteSession = async (e: React.MouseEvent, sessionId: string) => {
    e.stopPropagation();
    if (!window.confirm('Delete this saved chat?')) return;
    if (pendingRestore.current?.id === sessionId) pendingRestore.current = null;
    try {
      if (!await deleteSessionFromStorage(sessionId)) {
        throw new Error('Failed to delete session from local storage.');
      }
      if (pendingRestore.current?.id === sessionId) pendingRestore.current = null;
      setSavedSessions((prev) => prev.filter((s) => s.id !== sessionId));
      void loadSessions();
      // Only this archive's parked draft belongs to the deletion.
      draftsRef.current.get(sessionId)?.attachments.forEach(({ previewUrl }) => {
        if (activeObjectUrlsRef.current.delete(previewUrl)) URL.revokeObjectURL(previewUrl);
      });
      draftsRef.current.delete(sessionId);
      setActiveSessionId((id) => id === sessionId ? null : id);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to delete session.');
    }
  };

  const handleSendMessage = async (overridePrompt?: string, liveTurn = false): Promise<ExecuteWorkbenchRequestResult> => {
    const promptToSend = overridePrompt !== undefined ? overridePrompt : inputPrompt;
    if (activeRequestIdRef.current || (!promptToSend.trim() && attachments.length === 0)) return { started: false };
    if (!liveTurn) {
      pauseLive('Live paused for a typed request.');
      cancelListening();
      cancelSpeech();
    }
    setStickSignal((n) => n + 1);
    const generation = sessionGenRef.current;
    pendingRestore.current = null;
    const submitted = attachments.map(({ file, previewUrl }): SessionArtifact => ({
      id: createStableId('image'), type: 'image', name: file.name,
      mimeType: file.type, size: file.size, availability: 'accessible',
      createdAt: Date.now(), file, previewUrl,
    }));
    const latest = submitted[submitted.length - 1];
    const result = await executeWorkbenchRequest({
      prompt: promptToSend,
      draftImages: attachments,
      sessionArtifacts: [...sessionArtifacts, ...submitted],
      unavailableAttachmentNames,
      activeArtifactId,
      preferActiveArtifact: preferActiveArtifact.current,
      activeDutImage,
      activeDutName,
      messages,
      sessionId: activeSessionId,
      responseStyle,
      presentation: 'auto',
      delivery: liveTurn ? 'live' : undefined,
      privacyMode,
      getSessionGen: () => sessionGenRef.current,
      getActiveRequestId: () => activeRequestIdRef.current,
      setActiveRequestId: (id) => {
        activeRequestIdRef.current = id;
      },
      setAbortController: (ctrl) => {
        abortControllerRef.current = ctrl;
      },
      setIsLoading,
      setErrorMessage,
      setCognitiveStep,
      setStreamingMsgId,
      clearComposerOnSubmit: (vision) => {
        focusComposerOnIdle.current = !liveTurn && !isMobile &&
          Boolean(document.activeElement?.matches('#arc-composer-prompt, #sd'));
        if (vision) preferActiveArtifact.current = false;
        if (latest) {
          setSessionArtifacts((previous) => [...previous, ...submitted]);
          setActiveArtifactId(latest.id);
          setActiveDutName(latest.name);
          setActiveDutImage(latest.previewUrl ?? null);
        }
        setInputPrompt('');
        clearAttachments();
      },
      restoreComposerOnFailure: (failedPrompt, failedImages, userId, assistantId) => {
        // Roll back exactly this optimistic pair, even for text-only retries.
        setMessages((previous) => previous.filter((m) => m.id !== userId && m.id !== assistantId));
        setInputPrompt((prev) => (prev.trim().length > 0 ? prev : failedPrompt));
        const recoverable = failedImages.filter((image) => activeObjectUrlsRef.current.has(image.previewUrl));
        if (!recoverable.length || !restoreAttachments(recoverable)) return;

        // A retry belongs to the composer again. Do not archive it or reuse its preview as history.
        const ids = new Set(submitted.map((art) => art.id));
        setSessionArtifacts((previous) => previous.filter((art) => !ids.has(art.id)));
        if (current.current.activeArtifactId === latest?.id) {
          setActiveArtifactId(activeArtifactId);
          setActiveDutName(activeDutName);
          setActiveDutImage(activeDutImage);
        }
      },
      appendMessage: (msg) => {
        setMessages((prev) => [...prev, msg]);
      },
      updateMessage: (id, updater) => {
        setMessages((prev) => prev.map((m) => (m.id === id ? updater(m) : m)));
      },
      pruneEmptyAssistantMessages: () => {
        setMessages((prev) =>
          prev.filter((m) => m.role !== 'assistant' || hasVisibleAssistantOutput(m))
        );
      },
    });
    if (!liveTurn && generation === sessionGenRef.current && !activeRequestIdRef.current &&
        result.assistantMessageId && result.speechText) {
      playReply(result.assistantMessageId, result.speechText);
    }
    return result;
  };

  const handleBeforeComposerFit = useCallback(() => {
    const ms = feedScrollRef.current;
    if (!ms) return false;
    return Math.max(0, ms.scrollHeight - ms.scrollTop - ms.clientHeight) <= 32;
  }, []);

  const handleAfterComposerFit = useCallback((wasBottom: boolean) => {
    const ms = feedScrollRef.current;
    if (!ms) return;
    if (wasBottom) {
      ms.scrollTop = ms.scrollHeight;
    }
    const distAfter = Math.max(0, ms.scrollHeight - ms.scrollTop - ms.clientHeight);
    setShowLatestBtn(document.body.classList.contains('chat') && distAfter > 32);
  }, []);

  const composerCommonProps = {
    inputPrompt,
    setInputPrompt,
    onSend: handleSendMessage,
    onCancel: handleCancelRequest,
    isLoading,
    isConversation: messages.length > 0,
    isMobile,
    onBeforeFit: handleBeforeComposerFit,
    onAfterFit: handleAfterComposerFit,
    attachments,
    onAttachFiles: attachFiles,
    onRemoveAttachment: (url: string) => {
      removeAttachment(url);
      if (activeObjectUrlsRef.current.delete(url)) URL.revokeObjectURL(url);
    },
    voiceState,
    isLiveActive,
    showLiveControl: voiceSettings.interactionMode === 'live',
    onStartLive: startLive,
    onStopLive: hardResetVoice,
    onStopSpeech: cancelSpeech,
    onToggleListening: () => {
      if (activeRequestIdRef.current) return;
      if (voiceState === 'listening') stopListening();
      else startListening();
    },
    onCancelListening: cancelListening,
    liveTranscript,
    voiceError,
    onClearVoiceError: clearVoiceError,
  };

  return (
    <>
      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
        <defs>
          <linearGradient id="sg" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0" stopColor="#a2b79c" />
            <stop offset=".4" stopColor="#b9df83" />
            <stop offset=".75" stopColor="#72cfd0" />
            <stop offset="1" stopColor="#00cfff" />
          </linearGradient>
        </defs>
      </svg>
      <div className="atm" aria-hidden="true"><i /><i /><i /></div>
      <div id="app">
        <ArcSessionRail
          isOpen={isRailOpen}
          isMobile={isMobile}
          onToggle={() => setIsRailOpen((prev) => !prev)}
          onNewSession={() => handleClearChat()}
          onResumeDraft={unsavedDraft && (activeSessionId || (!messages.length && !inputPrompt && !attachments.length))
            ? () => handleClearChat(unsavedDraft) : undefined}
          currentMessages={messages}
          currentDutImage={activeDutImage}
          savedSessions={savedSessions}
          onRestoreSession={handleRestoreSession}
          onDeleteSession={handleDeleteSession}
          activeSessionId={activeSessionId}
          isLoadingSessions={isLoadingSessions}
          vaultConceptsCount={savedSessions.length}
          onToggleVault={() => setIsVaultOpen(true)}
          isVoiceEnabled={isVoiceEnabled}
          onToggleVoice={toggleVoiceMode}
          onOpenSettings={(tab, trigger) => {
            modalReturnFocusRef.current = isMobile ? document.getElementById('mb') : trigger;
            setSettingsTab(tab);
            setShowSettings(true);
          }}
          voiceState={voiceState}
          isStreaming={isLoading}
          errorMessage={errorMessage}
        />

        <main className="main">
          {/* Error Alert Banner */}
          {errorMessage && (
            <div className="w-full max-w-[880px] mx-auto mb-3 px-3 sm:px-4 py-2 rounded-xl bg-[#18251c]/90 border border-[#e8a05a]/45 text-[#e8a05a] flex items-center justify-between gap-2 text-xs font-mono z-30">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <AlertCircle className="w-3.5 h-3.5 text-[#e8a05a] shrink-0" />
                <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-xs leading-normal">
                  {errorMessage
                    .replace(/^(?:ARC Intelligence Gateway Error|Visual Analysis Error):\s*/i, '')
                    .replace(/^(?:Unsupported Media Type|Malformed JSON payload):\s*/i, '')}
                </span>
              </div>
              <button
                onClick={() => setErrorMessage(null)}
                className="text-[#e8a05a] hover:text-[#e5eae1] p-1 rounded hover:bg-[#e8a05a]/15 cursor-pointer shrink-0 min-h-[44px] min-w-[44px] flex items-center justify-center focus-visible:ring-2 focus-visible:ring-[#72cfd0] focus-visible:outline-none"
                aria-label="Dismiss error notice"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {messages.length === 0 ? (
            <ArcHero composerProps={composerCommonProps} />
          ) : (
            <AnimatePresence mode="wait">
              <motion.div
                key="workspace-view"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                className="flex-1 min-h-0 overflow-hidden flex flex-col"
              >
                {/* Diagnostic & Study Feed */}
                <DiagnosticFeed
                  messages={messages}
                  isLoading={isLoading}
                  speakingMessageId={speakingMessageId}
                  voiceState={voiceState}
                  streamingMessageId={streamingMsgId}
                  onReadAloud={(id, text) => playReply(id, text, true)}
                  onPauseSpeech={pauseSpeech}
                  onResumeSpeech={resumeSpeech}
                  onStopSpeech={cancelSpeech}
                  cognitiveStep={cognitiveStep}
                  onLatestVisibilityChange={setShowLatestBtn}
                  scrollContainerRef={feedScrollRef}
                  stickSignal={stickSignal}
                  restoreSignal={restoreSignal}
                  feedHandleRef={feedHandleRef}
                />

                {/* Bottom Docked Composer */}
                <div className="cwrap" id="cw">
                  <button
                    className={`jl${showLatestBtn ? ' show' : ''}`}
                    id="jl"
                    type="button"
                    onClick={() => feedHandleRef.current?.jumpToLatest()}
                  >
                    ↓ Latest
                  </button>
                  {activeDutImage && !attachments.some((item) => item.previewUrl === activeDutImage) && (
                    <div className="active-scope-bar">
                      <div className="chip in">
                        <img src={activeDutImage} alt={activeDutName || 'Active image'} />
                        <span>{activeDutName || 'Active image'}</span>
                        <button
                          type="button"
                          onClick={handleEjectDut}
                          aria-label="Remove image from context"
                          title="Remove image from context"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}
                  <ArcComposer {...composerCommonProps} />
                </div>
              </motion.div>
            </AnimatePresence>
          )}
        </main>
      </div>

      {/* Zone 3: Slide-over Knowledge Vault Drawer */}
      <VaultDrawer
        isOpen={isVaultOpen}
        onClose={() => setIsVaultOpen(false)}
        currentMessages={messages}
        currentDutImage={activeDutImage}
        activeSessionId={activeSessionId}
        isGenerating={isLoading}
        sessionArtifacts={sessionArtifacts}
        activeArtifactId={activeArtifactId}
        onSelectArtifact={(id) => {
          const found = sessionArtifacts.find((a) => a.id === id);
          if (!found?.previewUrl || found.availability !== 'accessible') return;
          preferActiveArtifact.current = true;
          setActiveArtifactId(id);
          setActiveDutName(found.name);
          setActiveDutImage(found.previewUrl);
        }}
        onEjectArtifact={(id) => ejectImage(id, sessionArtifacts.find((item) => item.id === id)?.previewUrl)}
        savedSessions={savedSessions}
        isLoadingSessions={isLoadingSessions}
        onRestoreSession={handleRestoreSession}
        onDeleteSession={handleDeleteSession}
        onArchiveStart={() => {
          const owner = sessionGenRef.current;
          return (id) => {
            void loadSessions();
            if (sessionGenRef.current !== owner) return false;
            setActiveSessionId(id);
            return true;
          };
        }}
      />

      {/* Unified Settings Modal */}
      <ArcSettingsModal
        isOpen={showSettings}
        initialTab={settingsTab}
        onClose={() => {
          stopPreview();
          setShowSettings(false);
        }}
        atmosphere={atmosphere}
        onAtmosphereChange={setAtmosphere}
        motionMode={motionMode}
        onMotionModeChange={setMotionMode}
        privacyMode={privacyMode}
        onPrivacyModeChange={handlePrivacyChange}
        responseStyle={responseStyle}
        onResponseStyleChange={handleResponseStyleChange}
        voiceSettings={voiceSettings}
        onUpdateVoiceSettings={updateVoiceSettings}
        onResetVoiceSettings={resetVoiceSettings}
        onTestVoice={previewVoice}
        voiceError={voiceError}
        voiceState={voiceState}
        previewStatus={previewStatus}
        systemVoices={systemVoices}
        synthesisSupported={synthesisSupported}
        returnFocusToRef={modalReturnFocusRef}
      />
      <div className="tip" id="tp" role="tooltip" />
      <div className="sr" id="srst" role="status" aria-live="polite" />
    </>
  );
}
