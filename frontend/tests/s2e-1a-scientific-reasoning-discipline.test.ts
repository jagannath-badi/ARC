import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ETC_CORE_SYSTEM_INSTRUCTIONS,
  assembleRuntimePrompt,
} from '../api/_lib/prompts/etcPrompts.js';
import {
  formatCommunicationPolicyGuidance,
  resolveCommunicationPolicy,
} from '../api/_lib/prompts/communicationPolicy.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';

/**
 * Stage 2E.1A — Offline Structural & Policy-Integration Regression Tests
 *
 * Scope boundary: These tests verify deterministic policy resolution,
 * prompt assembly, and mocked orchestrator integration. They do NOT
 * constitute live model evaluation or scientific correctness validation.
 */
test('ARC Stage 2E.1A — Scientific Reasoning Discipline (offline structural & policy integration)', async (t) => {
  await t.test('core system instructions encode all required domain-general scientific reasoning disciplines', () => {
    assert.match(
      ETC_CORE_SYSTEM_INSTRUCTIONS,
      /Separate observations, hypotheses, and confirmed conclusions/i
    );
    assert.match(
      ETC_CORE_SYSTEM_INSTRUCTIONS,
      /do not assert a definitive fault diagnosis or root cause when measurements are insufficient/i
    );
    assert.match(
      ETC_CORE_SYSTEM_INSTRUCTIONS,
      /do not present context-dependent design rules as universal engineering thresholds without stating their scope/i
    );
    assert.match(
      ETC_CORE_SYSTEM_INSTRUCTIONS,
      /operating-point \(DC\/large-signal\) vs\. incremental \(AC\/small-signal\)/i
    );
    assert.match(
      ETC_CORE_SYSTEM_INSTRUCTIONS,
      /Keep variable definitions, sign and input\/output conventions, and model assumptions consistent throughout any derivation/i
    );
    assert.match(
      ETC_CORE_SYSTEM_INSTRUCTIONS,
      /cross-check intermediate transitions against the stated model, final equation, and verbal conclusion/i
    );
    assert.match(
      ETC_CORE_SYSTEM_INSTRUCTIONS,
      /rely on supplied server calculation evidence rather than re-estimating/i
    );
    assert.match(
      ETC_CORE_SYSTEM_INSTRUCTIONS,
      /Label illustrative numerical examples as assumed rather than measured/i
    );
    assert.match(
      ETC_CORE_SYSTEM_INSTRUCTIONS,
      /do not claim exactness, approximation accuracy bounds, verification, or reference support without/i
    );
  });

  await t.test('communication policy integrates derivation and troubleshooting discipline without breaking existing modes', () => {
    const derivPolicy = resolveCommunicationPolicy({
      message: 'Derive the small-signal voltage gain of a common-emitter amplifier.',
      intent: 'concept_or_theory',
      preferences: { style: 'academic', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(derivPolicy.mode, 'derivation');
    const derivGuidance = formatCommunicationPolicyGuidance(derivPolicy);
    assert.match(derivGuidance, /consistent variable definitions and input\/output conventions/i);
    assert.match(derivGuidance, /cross-checked against the stated model and final result/i);

    const troublePolicy = resolveCommunicationPolicy({
      message: 'My regulator output is low and the pass transistor is overheating.',
      intent: 'troubleshooting',
      preferences: { style: 'engineer', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(troublePolicy.mode, 'troubleshooting');
    const troubleGuidance = formatCommunicationPolicyGuidance(troublePolicy);
    assert.match(troubleGuidance, /Separate observed symptoms from candidate fault hypotheses/i);
    assert.match(troubleGuidance, /discriminating measurements are needed before confirming a fault/i);
    assert.match(troubleGuidance, /mains or high-voltage precautions/i);
  });

  await t.test('mocked orchestrator preserves deterministic computation, topic isolation, and user preferences alongside updated policy', async () => {
    let capturedSystemPrompt = '';
    const mockGateway = {
      getCapabilities() {
        return [
          {
            channel: 'text' as const,
            protocol: 'openai-compatible' as const,
            configured: true,
            status: 'configured' as const,
            supportsText: true,
            supportsVision: false,
            supportsStreaming: false,
            supportsStrictStructuredOutputs: false,
            modelCount: 1,
          },
        ];
      },
      async executeText(req: { systemPrompt: string }) {
        capturedSystemPrompt = req.systemPrompt;
        return {
          status: 'success' as const,
          answer: 'Mocked qualitative explanation.',
          provider: 'MockProvider',
          modelId: 'mock-model',
          usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
          finishReason: 'stop',
          attempts: 1,
          fallbackUsed: false,
          completionState: 'completed' as const,
        };
      },
    };

    // 1. Deterministic calculation still routes without upstream inference
    const calcResult = await executeOrchestratedTurn(
      {
        message: 'Calculate the cutoff frequency of an RC low-pass filter with R = 1 kΩ and C = 100 nF.',
        preferences: { style: 'concise', depth: 'concise', presentation: 'text-only' },
      },
      { gateway: mockGateway }
    );
    assert.equal(calcResult.status, 'success');
    assert.equal(calcResult.attempts, 0);
    assert.match(calcResult.answer, /1\.59\s*kHz|1591\.5/i);

    // 2. Topic shift isolation + plain-language override + updated scientific discipline
    const shiftedResult = await executeOrchestratedTurn(
      {
        message: 'New topic: explain in simple words why a BJT small-signal model differs from its DC bias point.',
        context: {
          history: [
            { role: 'user', content: 'Voltage divider with 10 V and two 10 kΩ resistors.' },
            { role: 'assistant', content: 'The midpoint voltage is 5 V.' },
          ],
        },
        preferences: { style: 'academic', depth: 'detailed', presentation: 'text-only' },
      },
      { gateway: mockGateway }
    );
    assert.equal(shiftedResult.status, 'success');
    assert.match(capturedSystemPrompt, /starts a new subject/i);
    assert.match(capturedSystemPrompt, /simple, everyday words/i);
    assert.match(capturedSystemPrompt, /operating-point \(DC\/large-signal\) vs\. incremental \(AC\/small-signal\)/i);
    assert.match(capturedSystemPrompt, /Separate observations, hypotheses, and confirmed conclusions/i);
  });

  await t.test('assembleRuntimePrompt keeps core instructions free of creator biography and preserves untrusted delimiters', () => {
    const prompt = assembleRuntimePrompt({
      intent: 'concept_or_theory',
      style: 'natural',
      depth: 'auto',
      presentation: 'auto',
      message: 'Explain impedance matching.',
    });
    assert.doesNotMatch(ETC_CORE_SYSTEM_INSTRUCTIONS, /Jagannath Badi/);
    assert.match(prompt, /<<<BEGIN AUTHORITATIVE ARC IDENTITY>>>/);
    assert.match(prompt, /untrusted reference evidence/i);
  });
});
