import { isImageFile, MAX_FILE_SIZE_BYTES, type ImageDraft } from './imageAttachments.ts';
import {
  ApiHttpError,
  analyzeVisualRequest as defaultAnalyzeVisualRequest,
  buildCleanHistory,
  getNonOverlappingContext,
  resolveRoutingDecision,
  streamChatMessage as defaultStreamChatMessage,
  type AnalyzeVisualOptions,
  type ArcResponseStyle,
  type ChatResponse,
  type CompletionState,
  type SessionArtifact,
  type StreamChatOptions,
} from '../api.ts';
import { resolveReferencedArtifacts } from '../../shared/attachmentRouting.ts';
import {
  REQUEST_LIMITS,
  type PresentationPreference,
  type ResponseNotice,
  type ResponsePreferences,
  type StructuredResponseBlock,
} from '../../shared/contracts.ts';
import {
  prepareImagePayloadForTransport as defaultPrepareImagePayloadForTransport,
} from './transportBudget.ts';
import {
  buildAttachmentReferences,
  buildVisionImagePayloads,
  combineEvidenceWithBudget,
  type VisionImageInput,
} from './multimodalEnvelope.ts';
import {
  createStableId,
  filterValidatedBlocks,
  hasVisibleAssistantOutput,
  reconcileNotices,
  reconcileStreamedAndFinalBlocks,
} from './workbenchState.ts';
import type { DisplayMessage } from '../components/DiagnosticFeed.tsx';
import {
  isNonStrictPrivacyMode,
  selectRelevantMemoryContext,
  type MemoryContextPayload,
  type PrivacyMode,
} from '../../shared/memory.ts';
import { getSharedMemoryStore, type MemoryStore } from './memoryStorage.ts';

/**
 * Production activation remains disabled until user-facing consent and management controls are approved.
 */
export const MEMORY_RUNTIME_INJECTION_ENABLED = false;

export interface WorkbenchTransport {
  readonly streamChatMessage: (
    message: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    options: StreamChatOptions
  ) => Promise<void>;
  readonly analyzeVisualRequest: (options: AnalyzeVisualOptions) => Promise<ChatResponse>;
  readonly prepareImagePayloadForTransport: typeof defaultPrepareImagePayloadForTransport;
}

const DEFAULT_TRANSPORT: WorkbenchTransport = {
  streamChatMessage: defaultStreamChatMessage,
  analyzeVisualRequest: defaultAnalyzeVisualRequest,
  prepareImagePayloadForTransport: defaultPrepareImagePayloadForTransport,
};

export interface ExecuteWorkbenchRequestParams {
  readonly prompt: string;
  readonly draftImages: readonly ImageDraft[];
  readonly unavailableAttachmentNames?: readonly string[];
  readonly sessionArtifacts: readonly SessionArtifact[];
  readonly activeArtifactId: string | null;
  readonly preferActiveArtifact?: boolean;
  readonly activeDutImage: string | null;
  readonly activeDutName: string | null;
  readonly messages: readonly DisplayMessage[];
  readonly sessionId: string | null;
  readonly responseStyle: ArcResponseStyle;
  readonly presentation?: PresentationPreference;
  readonly delivery?: ResponsePreferences['delivery'];
  readonly privacyMode?: 'strict' | 'guarded' | 'relaxed';
  readonly memoryStore?: MemoryStore;
  readonly sessionMemoryAuthorized?: boolean;
  readonly enableMemoryInjection?: boolean;

  readonly getSessionGen: () => number;
  readonly getActiveRequestId: () => string | null;
  readonly setActiveRequestId: (id: string | null) => void;
  readonly setAbortController: (ctrl: AbortController | null) => void;
  readonly setIsLoading: (loading: boolean) => void;
  readonly setErrorMessage: (msg: string | null) => void;
  readonly setCognitiveStep: (step: string | null) => void;
  readonly setStreamingMsgId: (id: string | null) => void;
  readonly clearComposerOnSubmit: (vision: boolean) => void;
  readonly restoreComposerOnFailure: (
    prompt: string, images: readonly ImageDraft[], userId: string, assistantId: string
  ) => void;
  readonly appendMessage: (msg: DisplayMessage) => void;
  readonly updateMessage: (id: string, updater: (msg: DisplayMessage) => DisplayMessage) => void;
  readonly pruneEmptyAssistantMessages: () => void;
  readonly transport?: Partial<WorkbenchTransport>;
}

export interface ExecuteWorkbenchRequestResult {
  readonly started: boolean;
  readonly reason?: 'already_in_flight' | 'empty_input' | 'unsupported_attachment';
  readonly requestId?: string;
  readonly assistantMessageId?: string;
  readonly completionState?: CompletionState;
  readonly speechText?: string;
}

function completedResponse(response: ChatResponse): Pick<ExecuteWorkbenchRequestResult, 'completionState' | 'speechText'> {
  const reportedState = response.completion_state;
  const completionState = response.status === 'error' && (!reportedState || reportedState === 'completed')
    ? 'unavailable'
    : reportedState ?? 'completed';
  return {
    completionState,
    speechText: completionState === 'completed' && response.status === 'success' ? response.answer.trim() : undefined,
  };
}

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError') {
    return true;
  }
  return false;
}

export async function executeWorkbenchRequest(
  params: ExecuteWorkbenchRequestParams
): Promise<ExecuteWorkbenchRequestResult> {
  const text = params.prompt.trim();
  const drafts = params.draftImages;

  if (!text && drafts.length === 0) {
    return { started: false, reason: 'empty_input' };
  }

  if (drafts.length > REQUEST_LIMITS.MAX_IMAGE_ATTACHMENTS ||
      drafts.some(({ file }) => !isImageFile(file) || file.size > MAX_FILE_SIZE_BYTES)) {
    params.setErrorMessage('Unsupported attachment. Use a JPG, PNG, WebP, or GIF image.');
    return { started: false, reason: 'unsupported_attachment' };
  }

  if (params.getActiveRequestId() !== null) {
    return { started: false, reason: 'already_in_flight' };
  }

  const transport: WorkbenchTransport = {
    ...DEFAULT_TRANSPORT,
    ...(params.transport ?? {}),
  };

  const requestId = createStableId('req');
  const genAtStart = params.getSessionGen();
  const presentation: PresentationPreference = params.presentation ?? 'auto';
  const ctrl = new AbortController();

  const isStale = (): boolean =>
    params.getSessionGen() !== genAtStart || params.getActiveRequestId() !== requestId;

  params.setActiveRequestId(requestId);
  params.setAbortController(ctrl);
  params.setErrorMessage(null);
  params.setIsLoading(true);

  const activeArtifact =
    params.sessionArtifacts.find((a) => a.id === params.activeArtifactId) || null;

  const lower = text.toLowerCase();
  const unavailableAttachment =
    params.unavailableAttachmentNames?.some((name) => name && lower.includes(name.toLowerCase())) ||
    /\b(?:attached|uploaded|archived|previous)\s+(?:pdf|document|text file|markdown file)\b/i.test(text);
  const routingDecision = resolveRoutingDecision(text, {
    hasNewAttachment: drafts.length > 0,
    preferActiveArtifact: params.preferActiveArtifact,
    hasActiveArtifact: Boolean(params.activeDutImage),
    activeArtifactName: params.activeDutName,
    hasUnavailableArtifacts: params.sessionArtifacts.some((a) => a.availability !== 'accessible') ||
      Boolean(params.unavailableAttachmentNames?.length),
    recentMessages: [...params.messages],
    activeArtifact,
    sessionArtifacts: params.sessionArtifacts,
  });

  const topicSwitched = routingDecision.relationship === 'topic_switch';
  const shouldRunVision = routingDecision.modality === 'vision';

  const visionInputs: VisionImageInput[] = [];
  let missingRequestedBytes = false;
  for (const { file, previewUrl } of drafts) {
    const artifact = params.sessionArtifacts.find((item) => item.previewUrl === previewUrl);
    visionInputs.push({ source: file, sourceArtifactId: artifact?.id, name: file.name });
  }
  const referenced = drafts.length ? null : resolveReferencedArtifacts(
    text, params.sessionArtifacts, params.activeArtifactId,
    params.preferActiveArtifact ? undefined : params.messages
  );
  if (referenced && routingDecision.requiresArtifact) {
    if (referenced.unavailableArtifactNames.length > 0 || referenced.ambiguous) {
      missingRequestedBytes = true;
    } else if (referenced.accessibleArtifactIds.length > 0) {
      for (const artifactId of referenced.accessibleArtifactIds) {
        const artifact = params.sessionArtifacts.find((item) => item.id === artifactId);
        const source =
          artifact?.file ??
          artifact?.dataUrl ??
          (artifactId === params.activeArtifactId ? params.activeDutImage : null);
        if (!artifact || !source) {
          missingRequestedBytes = true;
          visionInputs.length = 0;
          break;
        }
        visionInputs.push({
          source,
          sourceArtifactId: artifact.id,
          name: artifact.name,
        });
      }
    } else if (params.sessionArtifacts.length === 0 && params.activeDutImage) {
      visionInputs.push({
        source: params.activeDutImage,
        sourceArtifactId: activeArtifact?.id,
        name: activeArtifact?.name || params.activeDutName || 'uploaded_image',
      });
    } else {
      missingRequestedBytes = true;
    }
  }
  const isStrictPrivacy = params.privacyMode === 'strict';
  const references = buildAttachmentReferences(
    params.sessionArtifacts,
    visionInputs,
    params.activeArtifactId,
    { includeActiveArtifact: routingDecision.requiresArtifact && !missingRequestedBytes }
  );
  const attachments = isStrictPrivacy
    ? references.filter((ref) => ref.active && visionInputs.some((image) => image.sourceArtifactId === ref.id))
    : references;
  // Snapshot prior history before appending this turn (including for mutable callers).
  const historyPayload = isStrictPrivacy ? [] : buildCleanHistory(params.messages, topicSwitched, 12);
  let vaultContext =
    isStrictPrivacy || topicSwitched
      ? undefined
      : getNonOverlappingContext(params.messages, historyPayload);
  const userMsgId = createStableId('user');
  params.appendMessage({
    id: userMsgId,
    role: 'user',
    content: text || '(Analysis artifact)',
    ...(drafts.length > 0 ? {
      imagePreviewUrls: drafts.map((draft) => draft.previewUrl),
      imageArtifactIds: visionInputs.flatMap((image) => image.sourceArtifactId ?? []),
    } : {}),
  });

  params.clearComposerOnSubmit(shouldRunVision && visionInputs.length > 0);

  if (!isStrictPrivacy && unavailableAttachment && drafts.length > 0) {
    const notice = '[ARTIFACT STATUS: UNAVAILABLE] The archived attachment mentioned in the prompt is unavailable. Use the supplied images and state that limitation.';
    vaultContext = vaultContext ? `${notice}\n\n${vaultContext}` : notice;
  }

  const aId = createStableId('assistant');
  if (referenced?.ambiguous) {
    params.appendMessage({
      id: aId,
      role: 'assistant',
      content: 'Multiple attachments match that reference. Please specify which image you want to inspect.',
    });
    params.setAbortController(null);
    params.setActiveRequestId(null);
    params.setIsLoading(false);
    return { started: true, requestId, assistantMessageId: aId, completionState: 'completed' };
  }

  const unavailableImage =
    routingDecision.relationship === 'unavailable_artifact' || missingRequestedBytes;
  if ((unavailableAttachment || unavailableImage) && drafts.length === 0) {
    params.appendMessage({
      id: aId,
      role: 'assistant',
      content: unavailableAttachment
        ? 'That archived attachment is unavailable. Paste the relevant text or attach an image to continue.'
        : 'The referenced image is unavailable. Attach it again for visual inspection.',
      metadata: { status: 'error', completion_state: 'unavailable' },
    });
    params.setAbortController(null);
    params.setActiveRequestId(null);
    params.setIsLoading(false);
    return { started: true, requestId, assistantMessageId: aId, completionState: 'unavailable' };
  }

  const isVisionTurn = shouldRunVision && visionInputs.length > 0;
  let initialNotices: ResponseNotice[] = [];
  let preparedVisionImages: Awaited<ReturnType<typeof buildVisionImagePayloads>> | undefined;

  if (isVisionTurn) {
    try {
      preparedVisionImages = await buildVisionImagePayloads(
        visionInputs,
        transport.prepareImagePayloadForTransport,
        ctrl.signal
      );
      if (isStale()) return { started: true, requestId, assistantMessageId: aId };
      ctrl.signal.throwIfAborted();
    } catch (err: unknown) {
      if (isStale()) return { started: true, requestId, assistantMessageId: aId };
      const aborted = isAbortLikeError(err, ctrl.signal);
      if (aborted) {
        params.appendMessage({
          id: aId,
          role: 'assistant',
          content: '',
          notices: [{ kind: 'operational', message: 'Visual inspection cancelled by user.' }],
          metadata: {
            provider: 'ARC Core',
            model_id: 'auto',
            status: 'error',
            completion_state: 'interrupted',
            error_type: 'ABORTED',
          },
        });
      } else {
        params.setErrorMessage(err instanceof Error ? err.message : 'Error analyzing artifact.');
        params.restoreComposerOnFailure(text, drafts, userMsgId, aId);
      }
      if (!isStale()) {
        params.setIsLoading(false);
        params.setCognitiveStep(null);
        params.setAbortController(null);
        params.setActiveRequestId(null);
      }
      return { started: true, requestId, assistantMessageId: aId, completionState: aborted ? 'interrupted' : 'unavailable' };
    }
  }

  const combinedEvidence = combineEvidenceWithBudget([], vaultContext);
  initialNotices = isVisionTurn && preparedVisionImages
    ? reconcileNotices(combinedEvidence.notices, preparedVisionImages.notices)
    : combinedEvidence.notices;

  params.appendMessage({
    id: aId,
    role: 'assistant',
    content: '',
    ...(initialNotices.length > 0 ? { notices: initialNotices } : {}),
    metadata: {
      provider: 'ARC Core',
      model_id: 'auto',
      attempts: 1,
      fallback_used: false,
    },
  });
  params.setStreamingMsgId(aId);

  let terminal: Pick<ExecuteWorkbenchRequestResult, 'completionState' | 'speechText'> | undefined;
  let receivedVisibleStream = false;

  const reconcilePartialText = (existing: string, serverPartial?: string): string => {
    if (!serverPartial) return existing;
    if (!existing) return serverPartial;
    if (
      existing === serverPartial ||
      existing.startsWith(serverPartial) ||
      existing.includes(serverPartial)
    ) {
      return existing;
    }
    if (serverPartial.startsWith(existing)) {
      return serverPartial;
    }
    for (let overlap = Math.min(existing.length, serverPartial.length); overlap > 0; overlap--) {
      if (existing.endsWith(serverPartial.slice(0, overlap))) {
        return existing + serverPartial.slice(overlap);
      }
    }
    return serverPartial.length >= existing.length ? serverPartial : existing;
  };

  const handleStreamError = (error: unknown) => {
    if (isStale() || terminal) return;
    const aborted = isAbortLikeError(error, ctrl.signal);
    const serverCompletionState =
      error instanceof ApiHttpError && error.completionState ? error.completionState : undefined;
    const serverPartialText =
      error instanceof ApiHttpError && typeof error.partialText === 'string'
        ? error.partialText
        : undefined;
    const hasPartialOutput = receivedVisibleStream || Boolean(serverPartialText?.trim());
    const resolvedCompletionState: CompletionState =
      aborted || hasPartialOutput
        ? 'interrupted'
        : serverCompletionState === 'interrupted' || serverCompletionState === 'truncated'
        ? serverCompletionState
        : 'unavailable';
    terminal = { completionState: resolvedCompletionState };
    if (!aborted) {
      params.setErrorMessage(
        error instanceof Error
          ? error.message
          : isVisionTurn
          ? 'Error analyzing artifact.'
          : 'Streaming error.'
      );
    }
    params.setStreamingMsgId(null);
    const cancelNoticeText = isVisionTurn
      ? 'Visual inspection cancelled by user.'
      : 'Response stopped by user.';
    params.updateMessage(aId, (message) => {
      const nextContent = reconcilePartialText(message.content, serverPartialText);
      const candidateMessage: DisplayMessage = {
        ...message,
        content: nextContent,
      };
      if (!hasVisibleAssistantOutput(candidateMessage) && !aborted) {
        return message;
      }
      return {
        ...candidateMessage,
        ...(aborted
          ? {
              notices: reconcileNotices(message.notices, [
                { kind: 'operational', message: cancelNoticeText },
              ]),
            }
          : {}),
        metadata: {
          ...message.metadata,
          status: 'error',
          completion_state: resolvedCompletionState,
          error_type: aborted
            ? 'ABORTED'
            : error instanceof ApiHttpError && error.code
            ? error.code
            : 'STREAM_INTERRUPTED',
        },
      };
    });
    if (!aborted && !hasPartialOutput) {
      params.restoreComposerOnFailure(text, drafts, userMsgId, aId);
    }
  };

  const finalizeAssistantResponse = (res: ChatResponse) => {
    if (isStale() || terminal || ctrl.signal.aborted) return;
    if (!res.answer.trim() && !filterValidatedBlocks(res.blocks, presentation).length) {
      handleStreamError(new Error('The response ended without a final answer.'));
      return;
    }
    terminal = completedResponse(res);
    const completionState = terminal.completionState;
    params.setCognitiveStep(null);
    params.setStreamingMsgId(null);

    params.updateMessage(aId, (m) => {
      const finalBlocks = reconcileStreamedAndFinalBlocks(m.blocks, res.blocks, presentation);
      const finalNotices = reconcileNotices(m.notices, res.notices);
      return {
        ...m,
        content: res.answer,
        ...(finalBlocks.length > 0 ? { blocks: finalBlocks } : { blocks: undefined }),
        ...(finalNotices.length > 0 ? { notices: finalNotices } : { notices: undefined }),
        metadata: {
          provider: res.provider,
          model_id: res.model_id,
          attempts: res.attempts,
          fallback_used: res.fallback_used,
        status: completionState === 'interrupted' || completionState === 'unavailable' ? 'error' : res.status,
        completion_state: completionState,
          error_type: res.error_type,
          original_model: res.original_model,
          routing: {
            modality: routingDecision.modality,
            relationship: routingDecision.relationship,
            requires_artifact: routingDecision.requiresArtifact,
            reason: routingDecision.reason,
            ...(visionInputs.some((v) => v.sourceArtifactId)
              ? {
                  artifact_ids: visionInputs
                    .map((v) => v.sourceArtifactId)
                    .filter((id): id is string => Boolean(id)),
                }
              : {}),
          },
        },
      };
    });
  };

  const streamCallbacks = {
    onStep: (step: string) => {
      if (isStale() || terminal || ctrl.signal.aborted) return;
      params.setCognitiveStep(step);
    },
    onChunk: (chunk: string) => {
      if (isStale() || terminal || ctrl.signal.aborted) return;
      if (chunk.trim()) receivedVisibleStream = true;
      params.updateMessage(aId, (m) => ({ ...m, content: m.content + chunk }));
    },
    onBlock: (block: StructuredResponseBlock) => {
      if (isStale() || terminal || ctrl.signal.aborted) return;
      const validated = filterValidatedBlocks([block], presentation);
      if (validated.length === 0) return;
      receivedVisibleStream = true;
      params.updateMessage(aId, (m) => ({
        ...m,
        blocks: reconcileStreamedAndFinalBlocks(m.blocks, validated, presentation),
      }));
    },
    onNotice: (notice: ResponseNotice) => {
      if (isStale() || terminal || ctrl.signal.aborted) return;
      params.updateMessage(aId, (m) => ({
        ...m,
        notices: reconcileNotices(m.notices, [notice]),
      }));
    },
    onDone: finalizeAssistantResponse,
    onError: handleStreamError,
  };

async function resolveRequestMemoryContext(params: {
  readonly prompt: string;
  readonly privacyMode?: PrivacyMode;
  readonly memoryStore?: MemoryStore;
  readonly sessionMemoryAuthorized?: boolean;
  readonly enableMemoryInjection?: boolean;
}): Promise<MemoryContextPayload | undefined> {
  const injectionEnabled = params.enableMemoryInjection ?? MEMORY_RUNTIME_INJECTION_ENABLED;
  if (!injectionEnabled) return undefined;
  if (params.sessionMemoryAuthorized !== true) return undefined;
  if (!isNonStrictPrivacyMode(params.privacyMode)) return undefined;

  const store = params.memoryStore ?? getSharedMemoryStore();
  try {
    const inspection = await store.inspect();
    if (
      inspection.unsupportedFutureVersion ||
      inspection.recoveredFromCorruption ||
      inspection.hasUnresolvedPrivacyOperations ||
      !inspection.persistentConsentVerified ||
      !inspection.state.consent.enabled
    ) {
      return undefined;
    }

    const entries = await store.retrieveForRequest(params.privacyMode);
    const items = selectRelevantMemoryContext(entries, params.prompt);
    if (items.length === 0) return undefined;

    return {
      items,
      sessionAuthorized: true,
      privacyMode: params.privacyMode,
    };
  } catch {
    return undefined;
  }
}

  try {
    const injectionEnabled = params.enableMemoryInjection ?? MEMORY_RUNTIME_INJECTION_ENABLED;
    const memoryPayload =
      injectionEnabled &&
      params.sessionMemoryAuthorized === true &&
      isNonStrictPrivacyMode(params.privacyMode)
        ? await resolveRequestMemoryContext({
            prompt: text,
            privacyMode: params.privacyMode,
            memoryStore: params.memoryStore,
            sessionMemoryAuthorized: params.sessionMemoryAuthorized,
            enableMemoryInjection: params.enableMemoryInjection,
          })
        : undefined;

    ctrl.signal.throwIfAborted();
    if (isVisionTurn && preparedVisionImages) {
      const res = await transport.analyzeVisualRequest({
        message:
          text ||
          'Identify the main subject of this artifact and explain its relevant visible features. State any important uncertainty.',
        images: preparedVisionImages.images,
        attachments,
        evidence: combinedEvidence.evidence,
        history: historyPayload,
        sessionId: isStrictPrivacy ? undefined : params.sessionId ?? undefined,
        style: params.responseStyle,
        presentation,
        delivery: params.delivery,
        privacyMode: params.privacyMode,
        ...(memoryPayload ? { memory: memoryPayload, allowMemoryTransmission: injectionEnabled } : {}),
        stream: true,
        signal: ctrl.signal,
        ...streamCallbacks,
      });
      if (!terminal && !isStale() && !ctrl.signal.aborted) {
        finalizeAssistantResponse(res);
      }
    } else {
      await transport.streamChatMessage(text, historyPayload, {
        model: 'auto',
        provider: undefined,
        style: params.responseStyle,
        responseStyle: params.responseStyle,
        presentation,
        delivery: params.delivery,
        privacyMode: params.privacyMode,
        sessionId: isStrictPrivacy ? undefined : params.sessionId ?? undefined,
        attachments,
        evidence: combinedEvidence.evidence,
        vaultContext: undefined,
        ...(memoryPayload ? { memory: memoryPayload, allowMemoryTransmission: injectionEnabled } : {}),
        signal: ctrl.signal,
        ...streamCallbacks,
      });
    }
    if (ctrl.signal.aborted) handleStreamError(ctrl.signal.reason);
    else if (!terminal) handleStreamError(new Error('The response ended before completion.'));
  } catch (error) {
    handleStreamError(error);
  } finally {
    if (!isStale()) {
      params.setIsLoading(false);
      params.setCognitiveStep(null);
      params.setStreamingMsgId(null);
      params.setAbortController(null);
      params.setActiveRequestId(null);
      params.pruneEmptyAssistantMessages();
    }
  }

  return { started: true, requestId, assistantMessageId: aId, ...terminal };
}
