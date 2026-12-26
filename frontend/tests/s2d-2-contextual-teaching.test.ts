import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveCommunicationPolicy,
  formatCommunicationPolicyGuidance,
} from '../api/_lib/prompts/communicationPolicy.js';
import { assembleRuntimePrompt } from '../api/_lib/prompts/etcPrompts.js';
import { classifyRequestIntent } from '../api/_lib/context/contextAssembly.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';

test('ARC Stage 2D.2 — Contextual Teaching Adaptation', async (t) => {
  await t.test('reuses pre-resolved communicationPolicy in assembleRuntimePrompt', () => {
    const policy = resolveCommunicationPolicy({
      message: 'Derive the RC cutoff frequency step by step.',
      intent: 'followup',
      preferences: {
        style: 'natural',
        depth: 'auto',
        presentation: 'auto',
        delivery: 'standard',
      },
    });

    const prompt = assembleRuntimePrompt({
      intent: 'followup',
      style: 'natural',
      depth: 'auto',
      presentation: 'auto',
      communicationPolicy: policy,
    });

    assert.match(prompt, /Present the derivation/i);
    assert.match(prompt, /Continue from the active context/i);
  });

  await t.test('relationship contributes to runtime guidance alongside derivation, calculation, and recheck modes', () => {
    const derivFollowup = resolveCommunicationPolicy({
      message: 'Now derive its cutoff frequency.',
      intent: 'followup',
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    const derivGuidance = formatCommunicationPolicyGuidance(derivFollowup);
    assert.equal(derivFollowup.mode, 'derivation');
    assert.equal(derivFollowup.relationship, 'followup');
    assert.match(derivGuidance, /Present the derivation/i);
    assert.match(derivGuidance, /Continue from the active context/i);

    const recheckGuidance = formatCommunicationPolicyGuidance(
      resolveCommunicationPolicy({
        message: 'Are you sure that gain is right?',
        intent: 'recheck',
        preferences: { style: 'natural', depth: 'auto', presentation: 'auto' },
      })
    );
    assert.match(recheckGuidance, /Recheck from the original facts/i);
  });

  await t.test('adapts to confusion and next-step requests without assuming proficiency', () => {
    const confusionPolicy = resolveCommunicationPolicy({
      message: "I'm confused about why the phase lags by 90 degrees.",
      intent: 'followup',
      preferences: { style: 'academic', depth: 'auto', presentation: 'auto', delivery: 'standard' },
      plainLanguage: true,
    });
    assert.equal(confusionPolicy.assumedLevel, 'unspecified');
    const confusionGuidance = formatCommunicationPolicyGuidance(confusionPolicy);
    assert.match(confusionGuidance, /clarify the sticking point/i);

    const nextStepPolicy = resolveCommunicationPolicy({
      message: 'What is the next step?',
      intent: 'followup',
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    const nextStepGuidance = formatCommunicationPolicyGuidance(nextStepPolicy);
    assert.match(nextStepGuidance, /next step/i);
  });

  await t.test('classifier-to-policy-to-prompt: integrates teaching requests, preserves tasks in follow-ups, and distinguishes negated confusion', () => {
    const confusionIntent = classifyRequestIntent("I'm confused about that step.", true);
    assert.equal(confusionIntent, 'followup');

    const negatedConfusion = resolveCommunicationPolicy({
      message: "I'm not confused, just calculate the gain.",
      intent: classifyRequestIntent("I'm not confused, just calculate the gain.", true),
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(negatedConfusion.needsConfusionClarification, false);

    const calcFollowup = resolveCommunicationPolicy({
      message: 'Now calculate it for 10 kOhm.',
      intent: classifyRequestIntent('Now calculate it for 10 kOhm.', true),
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(calcFollowup.relationship, 'followup');
    assert.equal(calcFollowup.mode, 'calculation');
  });

  await t.test('mocked provider integration: multi-turn teaching adaptation through executeOrchestratedTurn', async () => {
    let capturedSystemPrompt = '';
    let capturedHistoryLength = 0;
    let providerCalls = 0;
    const result = await executeOrchestratedTurn(
      {
        message: "I'm confused about why the phase shifts.",
        context: {
          history: [
            { role: 'user', content: 'Explain an RC low-pass filter.' },
            { role: 'assistant', content: 'An RC low-pass filter attenuates high frequencies and introduces phase lag.' },
          ],
        },
        preferences: { style: 'natural', depth: 'auto', presentation: 'auto' },
      },
      {
        gateway: {
          getCapabilities() {
            return [
              { channel: 'text', configured: true, supportsStreaming: false, supportsStructuredOutput: false },
            ];
          },
          async executeText(req) {
            providerCalls += 1;
            capturedSystemPrompt = req.systemPrompt;
            capturedHistoryLength = req.history?.length ?? 0;
            return {
              status: 'success',
              answer: 'The capacitor resists sudden voltage changes, so output voltage lags input.',
              provider: 'Mock',
              modelId: 'mock-model',
              usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
              finishReason: 'stop',
              attempts: 1,
              fallbackUsed: false,
              completionState: 'completed',
            };
          },
        },
        knowledgeStatus: 'unavailable',
      }
    );

    assert.equal(providerCalls, 1);
    assert.equal(capturedHistoryLength, 2);
    assert.equal(result.completionState, 'completed', JSON.stringify(result));
    assert.match(capturedSystemPrompt, /clarify the sticking point/i);
  });
});
