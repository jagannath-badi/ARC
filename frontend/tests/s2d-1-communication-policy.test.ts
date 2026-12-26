import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCommunicationPolicy, formatCommunicationPolicyGuidance } from '../api/_lib/prompts/communicationPolicy.js';
import { assembleRuntimePrompt } from '../api/_lib/prompts/etcPrompts.js';
import { classifyRequestIntent } from '../api/_lib/context/contextAssembly.js';
import { isDependentFollowup } from '../shared/conversation.js';

test('ARC Stage 2D.1 — Communication Policy', async (t) => {
  await t.test('explicit user depth and plain-language instructions override preferences and advisory memory', () => {
    const policy = resolveCommunicationPolicy({
      message: 'Explain Thevenin equivalent briefly in plain English.',
      intent: 'concept_or_theory',
      preferences: {
        style: 'academic',
        depth: 'detailed',
        presentation: 'auto',
        delivery: 'standard',
      },
      hasMemory: true,
    });

    assert.equal(policy.depth, 'concise');
    assert.equal(policy.plainLanguage, true);
    assert.equal(policy.explicitOverrideApplied, true);

    const guidance = formatCommunicationPolicyGuidance(policy);
    assert.match(guidance, /Explicit user instructions.*override/i);
    assert.match(guidance, /brief/i);
    assert.match(guidance, /simple, everyday words/i);
  });

  await t.test('distinguishes definitions, conceptual explanations, derivations, calculations, and troubleshooting', () => {
    const defPolicy = resolveCommunicationPolicy({
      message: 'What is slew rate?',
      intent: 'beginner_definition',
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(defPolicy.mode, 'definition');

    const conceptPolicy = resolveCommunicationPolicy({
      message: 'How does negative feedback stabilize amplifier gain?',
      intent: 'concept_or_theory',
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(conceptPolicy.mode, 'conceptual');

    const derivPolicy = resolveCommunicationPolicy({
      message: 'Derive the cutoff frequency of an RC low-pass filter step by step.',
      intent: 'concept_or_theory',
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(derivPolicy.mode, 'derivation');
    assert.equal(derivPolicy.depth, 'detailed');

    const calcPolicy = resolveCommunicationPolicy({
      message: 'Calculate the current through a 2 kOhm resistor at 10 V.',
      intent: 'calculation',
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(calcPolicy.mode, 'calculation');

    const troublePolicy = resolveCommunicationPolicy({
      message: 'My op-amp circuit is oscillating and overheating.',
      intent: 'troubleshooting',
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(troublePolicy.mode, 'troubleshooting');
  });

  await t.test('does not assume user knowledge level without evidence', () => {
    const policy = resolveCommunicationPolicy({
      message: 'Explain impedance matching.',
      intent: 'concept_or_theory',
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });

    assert.equal(policy.assumedLevel, 'unspecified');
    const guidance = formatCommunicationPolicyGuidance(policy);
    assert.match(guidance, /Do not assume the user's knowledge level/i);
  });

  await t.test('supports concise answers without sacrificing scientific correctness', () => {
    const prompt = assembleRuntimePrompt({
      intent: 'calculation',
      style: 'concise',
      depth: 'concise',
      presentation: 'auto',
      message: 'Just the answer: RC cutoff for 1 kOhm and 100 nF.',
    });

    assert.match(prompt, /shortest complete, technically accurate/i);
    assert.match(prompt, /without sacrificing scientific correctness/i);
  });

  await t.test('handles follow-ups, rechecks, and ambiguous intent cleanly', () => {
    const followup = resolveCommunicationPolicy({
      message: 'Why does that happen?',
      intent: 'followup',
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(followup.mode, 'followup');

    const recheck = resolveCommunicationPolicy({
      message: 'Are you sure that is right?',
      intent: 'recheck',
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(recheck.mode, 'recheck');
  });

  await t.test('distinguishes theoretical subject terminology from actual troubleshooting symptoms', () => {
    assert.equal(classifyRequestIntent('What is thermal noise in a resistor?', false), 'beginner_definition');
    assert.equal(classifyRequestIntent('Derive the Barkhausen criterion for oscillation.', false), 'concept_or_theory');
    assert.equal(classifyRequestIntent('What is a short circuit?', false), 'beginner_definition');
    assert.equal(classifyRequestIntent('My op-amp circuit is oscillating and overheating.', false), 'troubleshooting');
  });

  await t.test('preserves explicit derivation and definition requests in dependent follow-ups', () => {
    const derivFollowup = resolveCommunicationPolicy({
      message: 'Now derive its cutoff frequency step by step.',
      intent: 'followup',
      preferences: { style: 'natural', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(derivFollowup.mode, 'derivation');
    assert.equal(derivFollowup.relationship, 'followup');
    assert.equal(derivFollowup.depth, 'detailed');
  });

  await t.test('plain-language instructions alone do not imply conversational dependency', () => {
    assert.equal(isDependentFollowup("Explain Ohm's law in plain English."), false);
    const intent = classifyRequestIntent("Explain Ohm's law in plain English.", true);
    assert.notEqual(intent, 'followup');
  });

  await t.test('never infers technical proficiency solely from response style', () => {
    const academicPolicy = resolveCommunicationPolicy({
      message: 'Explain impedance matching.',
      intent: 'concept_or_theory',
      preferences: { style: 'academic', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(academicPolicy.assumedLevel, 'unspecified');

    const engineerPolicy = resolveCommunicationPolicy({
      message: 'Explain impedance matching.',
      intent: 'concept_or_theory',
      preferences: { style: 'engineer', depth: 'auto', presentation: 'auto', delivery: 'standard' },
    });
    assert.equal(engineerPolicy.assumedLevel, 'unspecified');
  });
});
