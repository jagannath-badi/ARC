import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { executeComputation } from '../api/_lib/computation/engine.js';
import { ETC_FORMULAS } from '../api/_lib/computation/formulas.js';
import type { InputProvenance, ScientificQuantity } from '../api/_lib/computation/types.js';
import {
  areQuantitiesEquivalent,
  convertQuantity,
  createQuantity,
  formatQuantity,
  parseQuantity,
} from '../api/_lib/computation/units.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');

function mustParse(raw: string, expectedDimension?: ScientificQuantity['dimension']): ScientificQuantity {
  const res = parseQuantity(raw, { kind: 'user_input', sourceLabel: 'test-input' }, { expectedDimension });
  if (!res.ok) {
    assert.fail(`Expected "${raw}" to parse cleanly: ${res.message}`);
  }
  return res.quantity;
}

describe('ARC Phase 2A — Scientific Computation Foundation', () => {
  it('computes all eight initial ETC formulas accurately against independent reference values', () => {
    // 1. Ohm's law: 12 V / 4 kΩ = 3 mA (and voltage / resistance variants)
    const iRes = executeComputation({
      formulaId: 'elec_ohms_law_current',
      inputs: { V: { raw: '12 V' }, R: { raw: '4 kΩ' } },
    });
    assert.equal(iRes.outcome, 'success');
    assert.ok(Math.abs((iRes.result?.siValue ?? 0) - 0.003) < 1e-12);
    assert.equal(iRes.formattedResult, '3 mA');

    const vRes = executeComputation({
      formulaId: 'elec_ohms_law_voltage',
      inputs: { I: { raw: '3 mA' }, R: { raw: '4 kΩ' } },
    });
    assert.equal(vRes.outcome, 'success');
    assert.ok(Math.abs((vRes.result?.siValue ?? 0) - 12) < 1e-12);
    assert.equal(vRes.formattedResult, '12 V');

    const rRes = executeComputation({
      formulaId: 'elec_ohms_law_resistance',
      inputs: { V: { raw: '12 V' }, I: { raw: '3 mA' } },
    });
    assert.equal(rRes.outcome, 'success');
    assert.ok(Math.abs((rRes.result?.siValue ?? 0) - 4000) < 1e-9);
    assert.equal(rRes.formattedResult, '4 kΩ');

    // 2. Resistive power: 12 V across 4 kΩ dissipates 36 mW (also I^2*R and V*I)
    const pVrRes = executeComputation({
      formulaId: 'elec_power_resistive_vr',
      inputs: { V: { raw: '12 V' }, R: { raw: '4 kΩ' } },
    });
    assert.equal(pVrRes.outcome, 'success');
    assert.ok(Math.abs((pVrRes.result?.siValue ?? 0) - 0.036) < 1e-12);
    assert.equal(pVrRes.formattedResult, '36 mW');

    const pIrRes = executeComputation({
      formulaId: 'elec_power_resistive_ir',
      inputs: { I: { raw: '3 mA' }, R: { raw: '4 kΩ' } },
    });
    assert.equal(pIrRes.outcome, 'success');
    assert.ok(Math.abs((pIrRes.result?.siValue ?? 0) - 0.036) < 1e-12);
    assert.equal(pIrRes.formattedResult, '36 mW');

    const pViRes = executeComputation({
      formulaId: 'elec_power_resistive_vi',
      inputs: { V: { raw: '12 V' }, I: { raw: '3 mA' } },
    });
    assert.equal(pViRes.outcome, 'success');
    assert.ok(Math.abs((pViRes.result?.siValue ?? 0) - 0.036) < 1e-12);

    // 3. Series equivalent resistance: 1 kΩ + 2 kΩ = 3 kΩ
    const seriesRes = executeComputation({
      formulaId: 'elec_series_resistance',
      inputs: { resistors: [{ raw: '1 kΩ' }, { raw: '2 kΩ' }] },
    });
    assert.equal(seriesRes.outcome, 'success');
    assert.equal(seriesRes.result?.siValue, 3000);
    assert.equal(seriesRes.formattedResult, '3 kΩ');

    // 4. Parallel equivalent resistance: two 2 kΩ resistors in parallel = 1 kΩ (and three 3 kΩ = 1 kΩ)
    const parallel2Res = executeComputation({
      formulaId: 'elec_parallel_resistance',
      inputs: { resistors: [{ raw: '2 kΩ' }, { raw: '2 kΩ' }] },
    });
    assert.equal(parallel2Res.outcome, 'success');
    assert.equal(parallel2Res.result?.siValue, 1000);
    assert.equal(parallel2Res.formattedResult, '1 kΩ');

    const parallel3Res = executeComputation({
      formulaId: 'elec_parallel_resistance',
      inputs: { resistors: [{ raw: '3 kΩ' }, { raw: '3 kΩ' }, { raw: '3 kΩ' }] },
    });
    assert.equal(parallel3Res.outcome, 'success');
    assert.ok(Math.abs((parallel3Res.result?.siValue ?? 0) - 1000) < 1e-9);

    // 5. Unloaded resistive voltage divider: 12 V with equal resistors = 6 V
    const divRes = executeComputation({
      formulaId: 'elec_voltage_divider_unloaded',
      inputs: { Vin: { raw: '12 V' }, R1: { raw: '10 kΩ' }, R2: { raw: '10 kΩ' } },
    });
    assert.equal(divRes.outcome, 'success');
    assert.equal(divRes.result?.siValue, 6);
    assert.equal(divRes.formattedResult, '6 V');

    // 6. RC time constant: 1 kΩ * 100 nF = 100 µs
    const tauRes = executeComputation({
      formulaId: 'elec_rc_time_constant',
      inputs: { R: { raw: '1 kΩ' }, C: { raw: '100 nF' } },
    });
    assert.equal(tauRes.outcome, 'success');
    assert.ok(Math.abs((tauRes.result?.siValue ?? 0) - 1e-4) < 1e-15);
    assert.equal(tauRes.formattedResult, '100 µs');

    // 7. First-order RC cutoff frequency: 1 kΩ and 100 nF ≈ 1591.55 Hz = 1.59155 kHz
    const fcHzRes = executeComputation({
      formulaId: 'elec_rc_cutoff_frequency',
      inputs: { R: { raw: '1 kΩ' }, C: { raw: '100 nF' } },
      preferredOutputUnit: 'Hz',
    });
    assert.equal(fcHzRes.outcome, 'success');
    assert.ok(Math.abs((fcHzRes.result?.siValue ?? 0) - 1591.5494309189535) < 1e-9);
    assert.equal(fcHzRes.formattedResult, '1591.55 Hz');

    const fcKhzRes = executeComputation({
      formulaId: 'elec_rc_cutoff_frequency',
      inputs: { R: { raw: '1 kΩ' }, C: { raw: '100 nF' } },
    });
    assert.equal(fcKhzRes.outcome, 'success');
    assert.equal(fcKhzRes.formattedResult, '1.59155 kHz');
    assert.equal(areQuantitiesEquivalent(fcHzRes.result!, fcKhzRes.result!).equivalent, true);

    // 8. Ideal inverting op-amp voltage gain: Rf = 10 kΩ, Rin = 1 kΩ -> -10
    const gainRes = executeComputation({
      formulaId: 'elec_inverting_opamp_gain',
      inputs: { Rf: { raw: '10 kΩ' }, Rin: { raw: '1 kΩ' } },
    });
    assert.equal(gainRes.outcome, 'success');
    assert.equal(gainRes.result?.dimension, 'dimensionless');
    assert.equal(gainRes.result?.siValue, -10);
    assert.equal(gainRes.formattedResult, '-10');
  });

  it('preserves case-sensitive SI prefixes (mΩ vs MΩ, mA vs MA) and micro-symbol aliases', () => {
    const milliohm = mustParse('10 mΩ');
    const megohm = mustParse('10 MΩ');
    assert.equal(milliohm.siValue, 0.01);
    assert.equal(megohm.siValue, 10_000_000);
    assert.equal(megohm.siValue / milliohm.siValue, 1e9);

    const milliamp = mustParse('25 mA');
    const megaamp = mustParse('25 MA');
    assert.equal(milliamp.siValue, 0.025);
    assert.equal(megaamp.siValue, 25_000_000);

    const hz = mustParse('1500000 Hz');
    const khz = mustParse('1500 kHz');
    const mhz = mustParse('1.5 MHz');
    assert.equal(areQuantitiesEquivalent(hz, khz).equivalent, true);
    assert.equal(areQuantitiesEquivalent(khz, mhz).equivalent, true);

    const capMicroSign = mustParse('4.7 µF'); // U+00B5
    const capGreekMu = mustParse('4.7 μF');   // U+03BC
    const capAsciiU = mustParse('4.7 uF');
    assert.ok(Math.abs(capMicroSign.siValue - 4.7e-6) < 1e-18);
    assert.equal(areQuantitiesEquivalent(capMicroSign, capGreekMu).equivalent, true);
    assert.equal(areQuantitiesEquivalent(capMicroSign, capAsciiU).equivalent, true);

    const converted = convertQuantity(mustParse('1591.549431 Hz'), 'kHz');
    assert.equal(converted.ok, true);
    if (converted.ok) {
      assert.ok(Math.abs(converted.quantity.value - 1.591549431) < 1e-9);
      assert.equal(formatQuantity(converted.quantity), '1.59155 kHz');
    }
  });

  it('rejects invalid dimensions, ambiguous unitless quantities, missing params, and unsupported formulas/units', () => {
    // Invalid dimensions
    const wrongDim = executeComputation({
      formulaId: 'elec_ohms_law_current',
      inputs: { V: { raw: '12 A' }, R: { raw: '4 kΩ' } },
    });
    assert.equal(wrongDim.outcome, 'invalid');
    assert.equal(wrongDim.failure?.code, 'DIMENSION_MISMATCH');

    const badConvert = convertQuantity(mustParse('10 V'), 'Ω');
    assert.equal(badConvert.ok, false);
    if (!badConvert.ok) assert.equal(badConvert.outcome, 'invalid');

    // Ambiguous unitless inputs (NEVER silently assumed to be kΩ)
    const unitlessR = executeComputation({
      formulaId: 'elec_ohms_law_current',
      inputs: { V: { raw: '12 V' }, R: { raw: '4' } },
    });
    assert.equal(unitlessR.outcome, 'ambiguous');
    assert.equal(unitlessR.failure?.code, 'AMBIGUOUS_UNITLESS_INPUT');

    // Missing parameters
    const missingParam = executeComputation({
      formulaId: 'elec_rc_cutoff_frequency',
      inputs: { R: { raw: '1 kΩ' } },
    });
    assert.equal(missingParam.outcome, 'invalid');
    assert.equal(missingParam.failure?.code, 'MISSING_INPUT');

    // Unsupported formula ID
    const unknownFormula = executeComputation({
      formulaId: 'elec_full_spice_transient',
      inputs: {},
    });
    assert.equal(unknownFormula.outcome, 'unsupported');
    assert.equal(unknownFormula.failure?.code, 'UNSUPPORTED_FORMULA');

    // Unsupported unit categories in Phase 2A (dB, RMS/peak, temperature, compound, complex, length, Siemens)
    for (const raw of ['20 dB', '12 Vrms', '5 Vpp', '25 °C', '10 V/m', '3+4j Ω', 'j5 Ω', '10 m', '10 S', '10 KΩ']) {
      const parsed = parseQuantity(raw);
      assert.equal(parsed.ok, false, `Expected "${raw}" to be rejected`);
      if (!parsed.ok) {
        assert.equal(parsed.outcome, 'unsupported', `Expected "${raw}" to fail as unsupported`);
      }
    }
  });

  it('handles singular, non-finite, signed, and applicability-restricted cases accurately', () => {
    // Singular cases
    assert.equal(
      executeComputation({
        formulaId: 'elec_ohms_law_current',
        inputs: { V: { raw: '12 V' }, R: { raw: '0 Ω' } },
      }).outcome,
      'inapplicable'
    );
    assert.equal(
      executeComputation({
        formulaId: 'elec_ohms_law_resistance',
        inputs: { V: { raw: '12 V' }, I: { raw: '0 A' } },
      }).outcome,
      'inapplicable'
    );
    assert.equal(
      executeComputation({
        formulaId: 'elec_power_resistive_vr',
        inputs: { V: { raw: '12 V' }, R: { raw: '0 Ω' } },
      }).outcome,
      'inapplicable'
    );
    assert.equal(
      executeComputation({
        formulaId: 'elec_parallel_resistance',
        inputs: { resistors: [{ raw: '0 Ω' }, { raw: '1 kΩ' }] },
      }).outcome,
      'inapplicable'
    );
    assert.equal(
      executeComputation({
        formulaId: 'elec_voltage_divider_unloaded',
        inputs: { Vin: { raw: '12 V' }, R1: { raw: '0 Ω' }, R2: { raw: '0 Ω' } },
      }).outcome,
      'inapplicable'
    );
    assert.equal(
      executeComputation({
        formulaId: 'elec_inverting_opamp_gain',
        inputs: { Rf: { raw: '10 kΩ' }, Rin: { raw: '0 Ω' } },
      }).outcome,
      'inapplicable'
    );

    // Non-finite and overflow inputs
    const nanQty = createQuantity({
      value: Number.NaN,
      unit: 'V',
      provenance: { kind: 'user_input' },
    });
    assert.equal(nanQty.ok, false);
    if (!nanQty.ok) assert.equal(nanQty.outcome, 'invalid');

    const infQty = createQuantity({
      value: Number.POSITIVE_INFINITY,
      unit: 'Ω',
      provenance: { kind: 'user_input' },
    });
    assert.equal(infQty.ok, false);
    if (!infQty.ok) assert.equal(infQty.outcome, 'invalid');

    const overflowRes = executeComputation({
      formulaId: 'elec_ohms_law_voltage',
      inputs: { I: { raw: '1e300 TA' }, R: { raw: '1e300 TΩ' } },
    });
    assert.equal(overflowRes.outcome, 'invalid');

    // Physically valid signed and zero cases must NOT suffer generic positivity bans
    const signedDivider = executeComputation({
      formulaId: 'elec_voltage_divider_unloaded',
      inputs: { Vin: { raw: '-12 V' }, R1: { raw: '10 kΩ' }, R2: { raw: '10 kΩ' } },
    });
    assert.equal(signedDivider.outcome, 'success');
    assert.equal(signedDivider.result?.siValue, -6);

    const signedCurrent = executeComputation({
      formulaId: 'elec_ohms_law_current',
      inputs: { V: { raw: '-12 V' }, R: { raw: '4 kΩ' } },
    });
    assert.equal(signedCurrent.outcome, 'success');
    assert.equal(signedCurrent.result?.siValue, -0.003);

    const sameSignNegativeResistance = executeComputation({
      formulaId: 'elec_ohms_law_resistance',
      inputs: { V: { raw: '-12 V' }, I: { raw: '-3 mA' } },
    });
    assert.equal(sameSignNegativeResistance.outcome, 'success');
    assert.equal(sameSignNegativeResistance.result?.siValue, 4000);

    // Opposite-sign V/I violates passive ohmic resistor domain
    const activePolarity = executeComputation({
      formulaId: 'elec_ohms_law_resistance',
      inputs: { V: { raw: '12 V' }, I: { raw: '-3 mA' } },
    });
    assert.equal(activePolarity.outcome, 'inapplicable');

    // Negative passive resistance rejected
    const negativeR = executeComputation({
      formulaId: 'elec_rc_cutoff_frequency',
      inputs: { R: { raw: '-1 kΩ' }, C: { raw: '100 nF' } },
    });
    assert.equal(negativeR.outcome, 'inapplicable');
  });

  it('preserves original input provenance, rejects AI-derived inputs, and remains independent of legacy modules', () => {
    const userProvenance: InputProvenance = {
      kind: 'user_input',
      sourceLabel: 'bench-problem-1',
    };
    const res = executeComputation({
      formulaId: 'elec_ohms_law_current',
      inputs: {
        V: { raw: '12 V', provenance: userProvenance },
        R: { raw: '4 kΩ', provenance: userProvenance },
      },
    });
    assert.equal(res.outcome, 'success');

    const preservedR = res.inputs.R as ScientificQuantity;
    assert.equal(preservedR.value, 4);
    assert.equal(preservedR.unit, 'kΩ');
    assert.equal(preservedR.siValue, 4000);
    assert.equal(preservedR.provenance.kind, 'user_input');
    assert.equal(preservedR.provenance.sourceLabel, 'bench-problem-1');
    assert.equal(preservedR.provenance.rawInput, '4 kΩ');
    assert.equal(res.result?.provenance.kind, 'derived_internal');
    assert.ok(res.appliedAssumptions.length > 0);
    assert.ok(res.referenceProvenance);

    // Reject fabricated / AI-derived input provenance
    const fakeAiQty = {
      ...preservedR,
      provenance: { kind: 'model_generated' } as unknown as InputProvenance,
    };
    const rejectedAi = executeComputation({
      formulaId: 'elec_ohms_law_current',
      inputs: {
        V: { raw: '12 V', provenance: userProvenance },
        R: fakeAiQty,
      },
    });
    assert.equal(rejectedAi.outcome, 'invalid');
    assert.equal(rejectedAi.failure?.code, 'INVALID_PROVENANCE');

    // Confirm all initial formulas carry required contract metadata
    assert.equal(Object.keys(ETC_FORMULAS).length, 12);
    for (const formula of Object.values(ETC_FORMULAS)) {
      assert.ok(formula.id);
      assert.ok(formula.scientificMeaning);
      assert.ok(formula.applicabilityConditions.length > 0);
      assert.ok(formula.domainRestrictions.length > 0);
      assert.ok(formula.assumptions.length > 0);
      assert.ok(formula.referenceProvenance);
    }

    // Confirm zero imports of legacy verification/ or provider.ts inside computation/
    const compDir = path.join(FRONTEND_ROOT, 'api', '_lib', 'computation');
    const files = fs.readdirSync(compDir).filter((f) => f.endsWith('.ts'));
    assert.deepEqual(files.sort(), [
      'engine.ts',
      'formulas.ts',
      'nlExtractor.ts',
      'router.ts',
      'types.ts',
      'units.ts',
    ]);

    for (const file of files) {
      const src = fs.readFileSync(path.join(compDir, file), 'utf8');
      assert.doesNotMatch(src, /verification\//, `${file} must not import legacy verification/`);
      assert.doesNotMatch(src, /provider(?:\.js|\.ts)?['"]/, `${file} must not import legacy provider.ts`);
      assert.doesNotMatch(src, /@google\/genai|fetch\(/, `${file} must remain completely offline`);
    }
  });
});
