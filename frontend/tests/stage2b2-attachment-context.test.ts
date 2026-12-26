import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assembleRequestContext } from '../api/_lib/context/contextAssembly.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import type {
  GatewayExecutionResult,
  ProviderTextRequest,
  ProviderVisionRequest,
  TextProviderGateway,
} from '../api/_lib/providers/types.js';
import { validateRequestEnvelope } from '../api/_lib/security/validation.js';
import type { ConversationTurn } from '../shared/contracts.js';
import {
  resolveRoutingDecision,
  type ChatResponse,
  type SessionArtifact,
} from '../src/api.ts';
import type { DisplayMessage } from '../src/components/DiagnosticFeed.tsx';
import type { ImageDraft } from '../src/utils/imageAttachments.ts';
import { buildAttachmentReferences } from '../src/utils/multimodalEnvelope.ts';
import { executeWorkbenchRequest } from '../src/utils/requestLifecycle.ts';

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function makeFile(name: string, bytes = 64, type = 'image/png'): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

function createCapturingGateway(answer = 'Mock engineering reply.') {
  const textRequests: ProviderTextRequest[] = [];
  const visionRequests: ProviderVisionRequest[] = [];
  const result: GatewayExecutionResult = {
    status: 'success',
    answer,
    completionState: 'completed',
    provider: 'Mock Gateway',
    modelId: 'mock-model',
    attempts: 1,
    fallbackUsed: false,
  };
  const gateway: TextProviderGateway = {
    getCapabilities: () => [
      {
        channel: 'text',
        protocol: 'openai-compatible',
        configured: true,
        status: 'configured',
        supportsText: true,
        supportsVision: true,
        supportsStreaming: true,
        supportsStrictStructuredOutputs: false,
        modelCount: 1,
      },
      {
        channel: 'vision',
        protocol: 'openai-compatible',
        configured: true,
        status: 'configured',
        supportsText: false,
        supportsVision: true,
        supportsStreaming: true,
        supportsStrictStructuredOutputs: false,
        modelCount: 1,
      },
    ],
    async executeText(request) {
      textRequests.push(request);
      return result;
    },
    async executeVision(request) {
      visionRequests.push(request);
      return result;
    },
  };
  return { gateway, textRequests, visionRequests };
}

function createWorkbenchHarness(options: {
  sessionArtifacts?: SessionArtifact[];
  activeArtifactId?: string | null;
  activeDutImage?: string | null;
  activeDutName?: string | null;
  messages?: DisplayMessage[];
  privacyMode?: 'strict' | 'guarded' | 'relaxed';
  gateway?: TextProviderGateway;
}) {
  let activeRequestId: string | null = null;
  let messages: DisplayMessage[] = [...(options.messages ?? [])];
  const sentTextCalls: Array<{ message: string; attachments: unknown; history: unknown; sessionId?: string }> = [];
  const sentVisionCalls: Array<{ message: string; images: unknown[]; attachments: unknown; history: unknown; sessionId?: string }> = [];

  const runTurn = async (prompt: string, draftImages: ImageDraft[] = []) => {
    return executeWorkbenchRequest({
      prompt,
      draftImages,
      sessionArtifacts: options.sessionArtifacts ?? [],
      activeArtifactId: options.activeArtifactId ?? null,
      activeDutImage: options.activeDutImage ?? null,
      activeDutName: options.activeDutName ?? null,
      messages,
      sessionId: 'sess-2b2',
      responseStyle: 'academic',
      presentation: 'auto',
      privacyMode: options.privacyMode ?? 'guarded',
      getSessionGen: () => 1,
      getActiveRequestId: () => activeRequestId,
      setActiveRequestId: (id) => {
        activeRequestId = id;
      },
      setAbortController: () => {},
      setIsLoading: () => {},
      setErrorMessage: () => {},
      setCognitiveStep: () => {},
      setStreamingMsgId: () => {},
      clearComposerOnSubmit: () => {},
      restoreComposerOnFailure: () => {},
      appendMessage: (msg) => {
        messages = [...messages, msg];
      },
      updateMessage: (id, updater) => {
        messages = messages.map((m) => (m.id === id ? updater(m) : m));
      },
      pruneEmptyAssistantMessages: () => {
        messages = messages.filter(
          (m) => m.role !== 'assistant' || Boolean(m.content?.trim()) || Boolean(m.blocks?.length)
        );
      },
      transport: {
        prepareImagePayloadForTransport: async (source) => ({
          dataUrl: typeof source === 'string' ? source : TINY_PNG_DATA_URL,
          mimeType: 'image/png',
          sizeBytes: 68,
        }),
        analyzeVisualRequest: async (req) => {
          sentVisionCalls.push({
            message: req.message,
            images: [...req.images],
            attachments: req.attachments,
            history: req.history,
            sessionId: req.sessionId,
          });
          const res: ChatResponse = {
            answer: 'Visual inspection: R1 is 10 kΩ.',
            provider: 'Mock Vision',
            model_id: 'vision-mock',
            status: 'success',
            completion_state: 'completed',
            fallback_used: false,
            attempts: 1,
          };
          req.onDone?.(res);
          return res;
        },
        streamChatMessage: async (message, history, opts) => {
          sentTextCalls.push({
            message,
            attachments: opts.attachments,
            history,
            sessionId: opts.sessionId,
          });
          if (options.gateway) {
            const orchestrated = await executeOrchestratedTurn(
              {
                message,
                modality: 'text',
                model: 'auto',
                context: {
                  ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
                  history,
                },
                attachments: opts.attachments,
                evidence: opts.evidence,
                stream: false,
              },
              { gateway: options.gateway }
            );
            opts.onDone?.({
              answer: orchestrated.answer,
              provider: orchestrated.provider,
              model_id: orchestrated.modelId,
              status: orchestrated.status,
              completion_state: orchestrated.completionState,
              fallback_used: orchestrated.fallbackUsed,
              attempts: orchestrated.attempts,
            });
            return;
          }
          opts.onDone?.({
            answer: 'Text reply.',
            provider: 'Mock Text',
            model_id: 'text-mock',
            status: 'success',
            completion_state: 'completed',
            fallback_used: false,
            attempts: 1,
          });
        },
      },
    });
  };

  return { runTurn, getMessages: () => messages, sentTextCalls, sentVisionCalls };
}

describe('ARC Stage 2B.2 — Attachment and Context Intelligence', () => {
  it('distinguishes fresh visual inspection, historical recall, theoretical questions, and new subjects', () => {
    const activeArtifact: SessionArtifact = {
      id: 'art-1',
      name: 'divider_board.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 1,
      dataUrl: TINY_PNG_DATA_URL,
    };
    const visionHistory = [
      { role: 'user', content: 'Inspect R1 in this schematic.' },
      {
        role: 'assistant',
        content: 'R1 is labeled 10 kΩ.',
        metadata: { routing: { modality: 'vision' as const, requires_artifact: true } },
      },
    ];

    const freshInspection = resolveRoutingDecision('Calculate the current through R1', {
      hasActiveArtifact: true,
      activeArtifactName: 'divider_board.png',
      activeArtifact,
      recentMessages: visionHistory,
    });
    assert.equal(freshInspection.modality, 'vision');
    assert.equal(freshInspection.requiresArtifact, true);

    for (const recallPrompt of [
      'Earlier you said R1 was 10 kΩ, remind me what value you found?',
      'In your previous answer, what did you identify?',
    ]) {
      const recall = resolveRoutingDecision(recallPrompt, {
        hasActiveArtifact: true,
        activeArtifactName: 'divider_board.png',
        activeArtifact,
        recentMessages: visionHistory,
      });
      assert.equal(recall.modality, 'text', `Expected text for recall: "${recallPrompt}"`);
      assert.equal(recall.requiresArtifact, false);
    }

    for (const theoryPrompt of [
      'What is a 555 timer?',
      'Compare BJT and MOSFET.',
      'How does a voltage divider work?',
    ]) {
      const theory = resolveRoutingDecision(theoryPrompt, {
        hasActiveArtifact: true,
        activeArtifactName: 'divider_board.png',
        activeArtifact,
        recentMessages: visionHistory,
      });
      assert.equal(theory.modality, 'text', `Expected text for theory: "${theoryPrompt}"`);
      assert.equal(theory.requiresArtifact, false);
    }

    const newSubject = resolveRoutingDecision('New topic: explain aliasing in ADC sampling.', {
      hasActiveArtifact: true,
      activeArtifactName: 'divider_board.png',
      activeArtifact,
      recentMessages: visionHistory,
    });
    assert.equal(newSubject.modality, 'text');
    assert.equal(newSubject.relationship, 'topic_switch');
    assert.equal(newSubject.requiresArtifact, false);
  });

  it('preserves relevant image continuity without unnecessary image retransmission', async () => {
    const art: SessionArtifact = {
      id: 'art-1',
      name: 'board.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 1,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:board',
    };
    const harness = createWorkbenchHarness({
      sessionArtifacts: [art],
      activeArtifactId: 'art-1',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'board.png',
    });

    // Turn 1: fresh visual inspection
    await harness.runTurn('What is R1 in this schematic?');
    assert.equal(harness.sentVisionCalls.length, 1);

    // Turn 2: implicit visual follow-up (continues vision)
    await harness.runTurn('What is its color band?');
    assert.equal(harness.sentVisionCalls.length, 2);

    // Turn 3: historical recall (no image retransmission)
    await harness.runTurn('What did you identify earlier?');
    assert.equal(harness.sentVisionCalls.length, 2);
    assert.equal(harness.sentTextCalls.length, 1);

    // Turn 4: theoretical question (no image retransmission)
    await harness.runTurn('How does a voltage divider work?');
    assert.equal(harness.sentVisionCalls.length, 2);
    assert.equal(harness.sentTextCalls.length, 2);

    // Turn 5: explicit return to active image
    await harness.runTurn('Look at R2 in the schematic again.');
    assert.equal(harness.sentVisionCalls.length, 3);
  });

  it('handles replaced, inactive, missing, and multiple attachments honestly', async () => {
    const oldArt: SessionArtifact = {
      id: 'art-old',
      name: 'old_board.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 1,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:old',
    };
    const newArt: SessionArtifact = {
      id: 'art-new',
      name: 'new_board.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 2,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:new',
    };

    // Replaced attachment: sending new draft must NOT mark old activeArtifactId as active
    const replacedRefs = buildAttachmentReferences(
      [oldArt, newArt],
      [{ source: makeFile('new_board.png'), sourceArtifactId: 'art-new', name: 'new_board.png' }],
      'art-old'
    );
    assert.equal(replacedRefs.find((r) => r.id === 'art-new')?.active, true);
    assert.equal(replacedRefs.find((r) => r.id === 'art-old')?.active, false);

    // Inactive accessible artifact referenced by name must select that artifact, not the active one
    const inactiveHarness = createWorkbenchHarness({
      sessionArtifacts: [oldArt, newArt],
      activeArtifactId: 'art-new',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'new_board.png',
    });
    await inactiveHarness.runTurn('Inspect old_board.png.');
    assert.equal(inactiveHarness.sentVisionCalls.length, 1);
    assert.equal(
      (inactiveHarness.sentVisionCalls[0]!.images[0] as { sourceArtifactId?: string }).sourceArtifactId,
      'art-old'
    );

    // Ejected / missing inactive artifact referenced by name must report unavailable_artifact
    const ejectedArt: SessionArtifact = { ...oldArt, availability: 'ejected', dataUrl: null };
    const missingHarness = createWorkbenchHarness({
      sessionArtifacts: [ejectedArt, newArt],
      activeArtifactId: 'art-new',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'new_board.png',
    });
    await missingHarness.runTurn('Inspect old_board.png.');
    assert.equal(missingHarness.sentVisionCalls.length, 0);
    assert.equal(missingHarness.sentTextCalls.length, 0);
    const lastMsg = missingHarness.getMessages().at(-1);
    assert.match(lastMsg?.content ?? '', /unavailable/i);

    // Multiple attachments in a single turn
    const multiHarness = createWorkbenchHarness({
      sessionArtifacts: [oldArt, newArt],
      activeArtifactId: 'art-new',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'new_board.png',
    });
    await multiHarness.runTurn('Compare these two boards.', [
      { file: makeFile('old_board.png'), previewUrl: 'blob:old' },
      { file: makeFile('new_board.png'), previewUrl: 'blob:new' },
    ]);
    assert.equal(multiHarness.sentVisionCalls.length, 1);
    assert.equal(multiHarness.sentVisionCalls[0]!.images.length, 2);

    // Server missing image bytes with active attachment and visual question
    const serverGateway = createCapturingGateway('I cannot inspect the image because no image bytes were provided.');
    const serverRes = await executeOrchestratedTurn(
      {
        message: 'What color are the bands?',
        attachments: [{ id: 'art-1', name: 'resistor.png', type: 'image', active: true }],
      },
      { gateway: serverGateway.gateway }
    );
    assert.match(serverGateway.textRequests[0]!.systemPrompt, /VISUAL_EVIDENCE_UNAVAILABLE/);
    assert.ok(serverRes.notices?.some((n) => n.kind === 'limitation'));
  });

  it('allows independent calculations despite unrelated active images', async () => {
    const activeArt: SessionArtifact = {
      id: 'art-1',
      name: 'scope_trace.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 1,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:scope',
    };
    const gw = createCapturingGateway();
    const harness = createWorkbenchHarness({
      sessionArtifacts: [activeArt],
      activeArtifactId: 'art-1',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'scope_trace.png',
      gateway: gw.gateway,
    });

    const res = await harness.runTurn('Calculate current for V = 12 V and R = 4 kΩ.');
    assert.equal(res.completionState, 'completed');
    assert.equal(harness.sentVisionCalls.length, 0);
    assert.equal(harness.sentTextCalls.length, 1);
    assert.equal(gw.textRequests.length, 0);
    assert.equal(gw.visionRequests.length, 0);
    const assistantMsg = harness.getMessages().at(-1);
    assert.equal(assistantMsg?.metadata?.provider, 'ARC Deterministic Computation');
    assert.match(assistantMsg?.content ?? '', /3\s*mA/);
  });

  it('treats uncertain topic-shift and missing-context as advisory while preserving explicit boundaries and evidence gates', async () => {
    const priorHistory: readonly ConversationTurn[] = [
      { role: 'user', content: 'A 10 V source feeds a 2 kΩ resistor R1.' },
      { role: 'assistant', content: 'The current is 5 mA.' },
    ];

    // Uncertain implicit shift must keep bounded history and mark topicShiftConfidence as advisory
    const implicitShiftValidated = validateRequestEnvelope({
      message: 'Explain how a Zener diode regulates voltage.',
      context: { history: priorHistory },
      evidence: [
        {
          artifactId: 'session-context-note',
          artifactName: 'session_context',
          excerpt: '[Older conversation user]: Earlier we discussed R1.',
        },
      ],
    });
    assert.equal(implicitShiftValidated.ok, true);
    if (!implicitShiftValidated.ok) return;
    const implicitCtx = assembleRequestContext(implicitShiftValidated.request);
    assert.equal(implicitCtx.topicShifted, true);
    assert.equal(implicitCtx.topicShiftConfidence, 'advisory');
    assert.equal(implicitCtx.history.length, 2);
    assert.equal(implicitCtx.evidence.length, 1);

    // Explicit topic switch is a hard boundary
    const explicitShiftValidated = validateRequestEnvelope({
      message: 'New topic: explain how a Zener diode regulates voltage.',
      context: { history: priorHistory },
      evidence: [
        {
          artifactId: 'session-context-note',
          artifactName: 'session_context',
          excerpt: '[Older conversation user]: Earlier we discussed R1.',
        },
      ],
    });
    assert.equal(explicitShiftValidated.ok, true);
    if (!explicitShiftValidated.ok) return;
    const explicitCtx = assembleRequestContext(explicitShiftValidated.request);
    assert.equal(explicitCtx.topicShifted, true);
    assert.equal(explicitCtx.topicShiftConfidence, 'explicit');
    assert.equal(explicitCtx.history.length, 0);
    assert.equal(explicitCtx.evidence.length, 0);

    // Context-dependent calculation must NOT bypass required evidence
    const gw = createCapturingGateway('Using the active circuit context...');
    await executeOrchestratedTurn(
      {
        message: 'Calculate current for V = 12 V and R = 4 kΩ in this circuit.',
        attachments: [{ id: 'art-1', name: 'board.png', type: 'image', active: true }],
      },
      { gateway: gw.gateway }
    );
    assert.equal(gw.textRequests.length, 1);

    // Privacy strict mode isolates history and sessionId even on visual follow-ups
    const activeArt: SessionArtifact = {
      id: 'art-1',
      name: 'board.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 1,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:board',
    };
    const strictHarness = createWorkbenchHarness({
      sessionArtifacts: [activeArt],
      activeArtifactId: 'art-1',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'board.png',
      privacyMode: 'strict',
      messages: [
        { id: 'u1', role: 'user', content: 'Inspect R1 in this schematic.' },
        { id: 'a1', role: 'assistant', content: 'R1 is 10 kΩ.' },
      ],
    });
    await strictHarness.runTurn('What is its color band?');
    assert.equal(strictHarness.sentVisionCalls.length, 1);
    assert.deepEqual(strictHarness.sentVisionCalls[0]!.history, []);
    assert.equal(strictHarness.sentVisionCalls[0]!.sessionId, undefined);
  });

  it('enforces exact filename precedence, rejects ambiguous token matches, and never substitutes unrelated active images', async () => {
    const artV1: SessionArtifact = {
      id: 'art-v1',
      name: 'board_v1.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 1,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:v1',
    };
    const artV2: SessionArtifact = {
      id: 'art-v2',
      name: 'board_v2.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 2,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:v2',
    };

    // 1. Exact filename must select ONLY board_v1.png (not board_v2.png via shared "board" token)
    const exactHarness = createWorkbenchHarness({
      sessionArtifacts: [artV1, artV2],
      activeArtifactId: 'art-v2',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'board_v2.png',
    });
    await exactHarness.runTurn('Inspect board_v1.png.');
    assert.equal(exactHarness.sentVisionCalls.length, 1);
    assert.equal(exactHarness.sentVisionCalls[0]!.images.length, 1);
    assert.equal(
      (exactHarness.sentVisionCalls[0]!.images[0] as { id?: string }).id,
      'img-art-v1-0'
    );
    assert.equal(
      (exactHarness.sentVisionCalls[0]!.images[0] as { sourceArtifactId?: string }).sourceArtifactId,
      'art-v1'
    );
    const exactAtts = exactHarness.sentVisionCalls[0]!.attachments as Array<{ id: string; active?: boolean }>;
    assert.equal(exactAtts.find((a) => a.id === 'art-v1')?.active, true);
    assert.equal(exactAtts.find((a) => a.id === 'art-v2')?.active, false);

    // 2. Ambiguous shared-token reference ("Inspect the board") must NOT transmit any image
    const ambiguousHarness = createWorkbenchHarness({
      sessionArtifacts: [artV1, artV2],
      activeArtifactId: 'art-v2',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'board_v2.png',
    });
    await ambiguousHarness.runTurn('Inspect the board.');
    assert.equal(ambiguousHarness.sentVisionCalls.length, 0);

    // 3. Exact filename to unavailable artifact must NOT match accessible sibling via shared token
    const ejectedV1: SessionArtifact = { ...artV1, availability: 'ejected', dataUrl: null };
    const ejectedHarness = createWorkbenchHarness({
      sessionArtifacts: [ejectedV1, artV2],
      activeArtifactId: 'art-v2',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'board_v2.png',
    });
    await ejectedHarness.runTurn('Inspect board_v1.png.');
    assert.equal(ejectedHarness.sentVisionCalls.length, 0);
    assert.equal(ejectedHarness.sentTextCalls.length, 0);
    assert.match(ejectedHarness.getMessages().at(-1)?.content ?? '', /unavailable/i);

    // 4. Accessible inactive artifact lacking bytes must NOT silently substitute activeDutImage
    const noBytesV1: SessionArtifact = { ...artV1, dataUrl: null, file: undefined, previewUrl: undefined };
    const noBytesHarness = createWorkbenchHarness({
      sessionArtifacts: [noBytesV1, artV2],
      activeArtifactId: 'art-v2',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'board_v2.png',
    });
    await noBytesHarness.runTurn('Inspect board_v1.png.');
    assert.equal(noBytesHarness.sentVisionCalls.length, 0);
    assert.equal(noBytesHarness.sentTextCalls.length, 0);
    assert.match(noBytesHarness.getMessages().at(-1)?.content ?? '', /unavailable/i);
  });

  it('preserves actual inspected artifact IDs for visual follow-ups and prioritizes explicit inspection over mixed-intent cues', async () => {
    const artA: SessionArtifact = {
      id: 'art-a',
      name: 'alpha_schematic.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 1,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:alpha',
    };
    const artB: SessionArtifact = {
      id: 'art-b',
      name: 'beta_pcb.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 2,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:beta',
    };

    const harness = createWorkbenchHarness({
      sessionArtifacts: [artA, artB],
      activeArtifactId: 'art-b',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'beta_pcb.png',
    });

    // Turn 1: inspect inactive alpha_schematic.png
    await harness.runTurn('Inspect alpha_schematic.png.');
    assert.equal(harness.sentVisionCalls.length, 1);
    assert.equal(
      (harness.sentVisionCalls[0]!.images[0] as { sourceArtifactId?: string }).sourceArtifactId,
      'art-a'
    );

    // Turn 2: implicit visual follow-up must keep art-a, NOT fall back to activeArtifactId (art-b)
    await harness.runTurn('What is its value?');
    assert.equal(harness.sentVisionCalls.length, 2);
    assert.equal(harness.sentVisionCalls[1]!.images.length, 1);
    assert.equal(
      (harness.sentVisionCalls[1]!.images[0] as { sourceArtifactId?: string }).sourceArtifactId,
      'art-a'
    );

    // Mixed-intent requests: explicit fresh inspection must win over theory, recall, and topic-switch cues
    for (const mixedPrompt of [
      'New topic: look at R1 in this schematic.',
      'Earlier you said R1 was 10 kΩ; check the schematic again.',
      'How does a voltage divider work? Look at R1 in this schematic.',
    ]) {
      const decision = resolveRoutingDecision(mixedPrompt, {
        hasActiveArtifact: true,
        activeArtifactName: 'beta_pcb.png',
        activeArtifact: artB,
        sessionArtifacts: [artA, artB],
      });
      assert.equal(decision.modality, 'vision', `Expected vision for mixed prompt: "${mixedPrompt}"`);
      assert.equal(decision.relationship, 'explicit_visual');
      assert.equal(decision.requiresArtifact, true);
    }
  });

  it('requires disambiguation for duplicate exact filenames, blocks missing history ID fallback, and lets explicit active-image requests override continuity', async () => {
    const dup1: SessionArtifact = {
      id: 'art-dup-1',
      name: 'board.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 1,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:dup1',
    };
    const dup2: SessionArtifact = {
      id: 'art-dup-2',
      name: 'board.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 2,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:dup2',
    };

    // 1. Duplicate exact filenames must produce an honest clarification without transmitting any image or calling text model
    const dupHarness = createWorkbenchHarness({
      sessionArtifacts: [dup1, dup2],
      activeArtifactId: 'art-dup-2',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'board.png',
    });
    await dupHarness.runTurn('Inspect board.png.');
    assert.equal(dupHarness.sentVisionCalls.length, 0);
    assert.equal(dupHarness.sentTextCalls.length, 0);
    assert.match(dupHarness.getMessages().at(-1)?.content ?? '', /multiple|ambiguous|specify|clarif/i);

    // 2. Missing historical artifact ID must never silently fall back to unrelated active image
    const activeNew: SessionArtifact = {
      id: 'art-new',
      name: 'new_board.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 3,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:new',
    };
    const missingHistHarness = createWorkbenchHarness({
      sessionArtifacts: [activeNew],
      activeArtifactId: 'art-new',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'new_board.png',
      messages: [
        { id: 'u1', role: 'user', content: 'Inspect deleted_old.png.' },
        {
          id: 'a1',
          role: 'assistant',
          content: 'R1 is 10 kΩ.',
          metadata: {
            routing: {
              modality: 'vision',
              relationship: 'explicit_visual',
              requires_artifact: true,
              artifact_ids: ['art-deleted'],
            },
          },
        },
      ],
    });
    await missingHistHarness.runTurn('What is its value?');
    assert.equal(missingHistHarness.sentVisionCalls.length, 0);
    assert.equal(missingHistHarness.sentTextCalls.length, 0);
    assert.match(missingHistHarness.getMessages().at(-1)?.content ?? '', /unavailable/i);

    // 3. Explicit active-image request overrides historical continuity
    const oldArt: SessionArtifact = {
      id: 'art-old',
      name: 'old_board.png',
      type: 'image',
      mimeType: 'image/png',
      size: 68,
      availability: 'accessible',
      createdAt: 1,
      dataUrl: TINY_PNG_DATA_URL,
      previewUrl: 'blob:old',
    };
    const overrideHarness = createWorkbenchHarness({
      sessionArtifacts: [oldArt, activeNew],
      activeArtifactId: 'art-new',
      activeDutImage: TINY_PNG_DATA_URL,
      activeDutName: 'new_board.png',
      messages: [
        { id: 'u1', role: 'user', content: 'Inspect old_board.png.' },
        {
          id: 'a1',
          role: 'assistant',
          content: 'R1 is 10 kΩ.',
          metadata: {
            routing: {
              modality: 'vision',
              relationship: 'explicit_visual',
              requires_artifact: true,
              artifact_ids: ['art-old'],
            },
          },
        },
      ],
    });
    await overrideHarness.runTurn('Inspect the active image.');
    assert.equal(overrideHarness.sentVisionCalls.length, 1);
    assert.equal(overrideHarness.sentVisionCalls[0]!.images.length, 1);
    assert.equal(
      (overrideHarness.sentVisionCalls[0]!.images[0] as { id?: string }).id,
      'img-art-new-0'
    );
    assert.equal(
      (overrideHarness.sentVisionCalls[0]!.images[0] as { sourceArtifactId?: string }).sourceArtifactId,
      'art-new'
    );
  });
});
