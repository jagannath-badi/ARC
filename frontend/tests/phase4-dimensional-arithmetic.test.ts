import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { routeScientificCalculation } from '../api/_lib/computation/router.js';
import {
  areArithmeticDimensionsCompatible,
  findInconsistentArithmeticSubstitutions,
} from '../api/_lib/verification/claimExtractor.js';
import { verifyAssistantCalculationResponse } from '../api/_lib/verification/verifier.js';

describe('ARC Phase 4 Prerequisite — Dimensional Arithmetic Correction', () => {
  it('reproduces and validates inverse RC and electrical dimensional relationships via SI exponents', () => {
    // 1. Resistance * capacitance = time
    assert.equal(areArithmeticDimensionsCompatible('resistance', '*', 'capacitance', 'time'), true);
    assert.equal(areArithmeticDimensionsCompatible('capacitance', '*', 'resistance', 'time'), true);
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('The time constant is τ = 1 kΩ * 100 nF = 100 µs.'),
      []
    );

    // 2. Time / resistance = capacitance (previously rejected)
    assert.equal(areArithmeticDimensionsCompatible('time', '/', 'resistance', 'capacitance'), true);
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('C = 100 µs / 1 kΩ = 100 nF.'),
      []
    );

    // 3. Time / capacitance = resistance (previously rejected)
    assert.equal(areArithmeticDimensionsCompatible('time', '/', 'capacitance', 'resistance'), true);
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('R = 100 µs / 100 nF = 1 kΩ.'),
      []
    );

    // 4. Voltage / resistance = current
    assert.equal(areArithmeticDimensionsCompatible('voltage', '/', 'resistance', 'current'), true);
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('I = 12 V / 4 kΩ = 3 mA.'),
      []
    );

    // 5. Voltage / current = resistance
    assert.equal(areArithmeticDimensionsCompatible('voltage', '/', 'current', 'resistance'), true);
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('R = 12 V / 3 mA = 4 kΩ.'),
      []
    );

    // 6. Voltage * current = power
    assert.equal(areArithmeticDimensionsCompatible('voltage', '*', 'current', 'power'), true);
    assert.equal(areArithmeticDimensionsCompatible('current', '*', 'voltage', 'power'), true);
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('P = 12 V * 3 mA = 36 mW.'),
      []
    );

    // 7. Power / voltage = current and Power / current = voltage
    assert.equal(areArithmeticDimensionsCompatible('power', '/', 'voltage', 'current'), true);
    assert.equal(areArithmeticDimensionsCompatible('power', '/', 'current', 'voltage'), true);
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('I = 10 W / 5 V = 2 A, and V = 10 W / 2 A = 5 V.'),
      []
    );

    // 8. Additional valid derived relationships (current * resistance = voltage, frequency * time = dimensionless)
    assert.equal(areArithmeticDimensionsCompatible('current', '*', 'resistance', 'voltage'), true);
    assert.equal(areArithmeticDimensionsCompatible('frequency', '*', 'time', 'dimensionless'), true);
    assert.equal(areArithmeticDimensionsCompatible('dimensionless', '/', 'time', 'frequency'), true);
    assert.equal(areArithmeticDimensionsCompatible('dimensionless', '/', 'frequency', 'time'), true);
  });

  it('preserves same-dimension addition/subtraction and catches genuinely incompatible dimensions', () => {
    // Valid addition and subtraction
    assert.equal(areArithmeticDimensionsCompatible('resistance', '+', 'resistance', 'resistance'), true);
    assert.equal(areArithmeticDimensionsCompatible('voltage', '-', 'voltage', 'voltage'), true);
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('R_eq = 1 kΩ + 2 kΩ = 3 kΩ, and V_drop = 12 V - 4 V = 8 V.'),
      []
    );

    // Incompatible addition and subtraction
    assert.equal(areArithmeticDimensionsCompatible('voltage', '+', 'resistance', 'voltage'), false);
    assert.equal(areArithmeticDimensionsCompatible('voltage', '-', 'resistance', 'voltage'), false);
    assert.ok(findInconsistentArithmeticSubstitutions('V = 12 V + 4 kΩ = 16 V.').length > 0);
    assert.ok(findInconsistentArithmeticSubstitutions('V = 12 V - 4 kΩ = 8 V.').length > 0);

    // Incompatible multiplication and division
    assert.equal(areArithmeticDimensionsCompatible('voltage', '/', 'capacitance', 'current'), false);
    assert.equal(areArithmeticDimensionsCompatible('voltage', '*', 'voltage', 'power'), false);
    assert.equal(areArithmeticDimensionsCompatible('time', '*', 'resistance', 'capacitance'), false);
    assert.equal(areArithmeticDimensionsCompatible('power', '/', 'resistance', 'current'), false);

    assert.ok(findInconsistentArithmeticSubstitutions('I = 12 V / 4000 F = 3 mA.').length > 0);
    assert.ok(findInconsistentArithmeticSubstitutions('P = 10 V * 10 V = 100 W.').length > 0);
    assert.ok(findInconsistentArithmeticSubstitutions('C = 100 µs * 1 kΩ = 100 nF.').length > 0);
    assert.ok(findInconsistentArithmeticSubstitutions('I = 10 W / 2 Ω = 5 A.').length > 0);
  });

  it('distinguishes unsupported/incompletely parsed expressions and preserves prefix, div-zero, negation, and representation controls', () => {
    // Unsupported unit (Henries) is not falsely rejected as a dimensional inconsistency
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('τ = 1 H / 1 kΩ = 1 ms.'),
      []
    );

    // Mixed unitless/unitful expression (1 / 1 ms = 1 kHz) is not falsely rejected
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('f = 1 / 1 ms = 1 kHz.'),
      []
    );

    // Case-sensitive SI prefixes (mΩ vs MΩ)
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('I = 12 V / 4 MΩ = 3 µA.'),
      []
    );
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('I = 12 V / 4 mΩ = 3 kA.'),
      []
    );
    assert.ok(findInconsistentArithmeticSubstitutions('I = 12 V / 4 mΩ = 3 µA.').length > 0);
    assert.ok(findInconsistentArithmeticSubstitutions('I = 12 V / 4 MΩ = 3 kA.').length > 0);

    // Division by zero & negation controls
    assert.ok(findInconsistentArithmeticSubstitutions('I = 12/0 = 3 mA.').length > 0);
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('Avoid computing 12/0; I = 12 V / 4 kΩ = 3 mA.'),
      []
    );
    assert.deepEqual(
      findInconsistentArithmeticSubstitutions('Not I = 12 V / 400 F = 3 mA; rather I = 12 V / 4 kΩ = 3 mA.'),
      []
    );

    // Full end-to-end verification: RC time constant answer with inverse check passes; RMS representation mismatch still fails
    const rcPrompt = 'Calculate the RC time constant for R = 1 kΩ and C = 100 nF and explain how it works.';
    const route = routeScientificCalculation(rcPrompt);
    assert.equal(route.kind, 'ai_assisted');
    if (route.kind !== 'ai_assisted') return;

    const validCheck = verifyAssistantCalculationResponse({
      originalMessage: rcPrompt,
      answerText:
        'Using $\\tau = 1\\,\\text{k}\\Omega \\times 100\\,\\text{nF} = 100\\,\\mu\\text{s}$ (equivalently $C = 100\\,\\mu\\text{s} / 1\\,\\text{k}\\Omega = 100\\,\\text{nF}$ and $R = 100\\,\\mu\\text{s} / 100\\,\\text{nF} = 1\\,\\text{k}\\Omega$), the RC time constant is $\\tau = 100\\,\\mu\\text{s}$.',
      computationResults: route.results,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(validCheck.outcome, 'passed');

    const rmsFail = verifyAssistantCalculationResponse({
      originalMessage: rcPrompt,
      answerText: 'The time constant is τ = 100 µs (RMS).',
      computationResults: route.results,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(rmsFail.outcome, 'failed');
  });
});
