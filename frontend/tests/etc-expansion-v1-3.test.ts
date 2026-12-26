import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_KNOWLEDGE_BUDGET,
  getDefaultKnowledgeIndex,
  getDefaultKnowledgePack,
  isLicenseCategoryPromptEligible,
  retrieveAcademicKnowledge,
  summarizePackLicensing,
  validateKnowledgePack,
} from '../api/_lib/knowledge/index.js';
import { routeScientificCalculation } from '../api/_lib/computation/router.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import { readServerProviderConfig } from '../api/_lib/providers/config.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import { createOpenAiCompatibleAdapter } from '../api/_lib/providers/openaiCompatibleAdapter.js';

function createMockGateway(reply = 'Grounded ETC response.') {
  let calls = 0;
  let lastMessages: Array<{ role: string; content: string }> = [];
  const config = readServerProviderConfig({
    ARC_TEXT_API_KEY: 'synthetic-exp-key',
    ARC_TEXT_BASE_URL: 'https://exp.example.test/v1',
    ARC_TEXT_MODEL: 'synthetic-exp-model',
  });
  const adapter = createOpenAiCompatibleAdapter(config.text, {
    fetchImpl: async (_url, init) => {
      calls += 1;
      lastMessages = (JSON.parse(String(init?.body)) as { messages?: Array<{ role: string; content: string }> }).messages ?? [];
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: reply }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });
  return {
    gateway: createProviderGateway({ config, textAdapters: [adapter] }),
    getCalls: () => calls,
    getLastMessages: () => lastMessages,
  };
}

describe('ARC Stage 2.2 — ETC Knowledge Expansion (EM, Digital, Embedded)', () => {
  it('validates pack v1.3.0 with separate documentation_sharealike category and zero NC-SA entries', () => {
    const pack = getDefaultKnowledgePack();
    const validation = validateKnowledgePack(pack);
    assert.equal(validation.ok, true, `Validation failed: ${validation.errors.join('; ')}`);

    const licCounts = summarizePackLicensing(pack.entries);
    assert.equal(licCounts.documentation_open_license, 37);
    assert.equal(licCounts.documentation_sharealike, 11);
    assert.equal(licCounts.documentation_noncommercial_sharealike, 0);
    assert.equal(licCounts.public_domain_government, 1);
    assert.equal(licCounts.dataset_open_license, 1);
    assert.equal(licCounts.publicly_accessible_unverified, 0);

    // Distinct license category permissions remain strictly enforced
    assert.equal(isLicenseCategoryPromptEligible('documentation_open_license'), true);
    assert.equal(isLicenseCategoryPromptEligible('documentation_sharealike'), true);
    assert.equal(isLicenseCategoryPromptEligible('documentation_noncommercial_sharealike'), false);
    assert.equal(isLicenseCategoryPromptEligible('publicly_accessible_unverified'), false);
    assert.equal(isLicenseCategoryPromptEligible('software_license'), false);
  });

  it('retrieves all 15 newly added entries across Electromagnetics, Digital Electronics, and Embedded Systems', () => {
    const index = getDefaultKnowledgeIndex();

    const cases: Array<{ query: string; expectedId: string }> = [
      // Electromagnetics (6)
      { query: 'Explain the divergence theorem and Stokes theorem in cylindrical coordinates.', expectedId: 'em_vector_calculus_coordinates' },
      { query: 'Compare Gauss law in electrostatics with Biot-Savart in magnetostatics.', expectedId: 'em_electrostatics_magnetostatics' },
      { query: 'What are Maxwell equations boundary conditions for tangential H and surface current?', expectedId: 'em_maxwells_equations_boundaries' },
      { query: 'Explain plane wave skin depth and circular polarization.', expectedId: 'em_wave_propagation_polarization' },
      { query: 'How do reflection coefficient and VSWR relate on a transmission line?', expectedId: 'em_transmission_lines_vswr' },
      { query: 'What is the dominant TE10 cutoff frequency of a rectangular waveguide?', expectedId: 'em_waveguides_cutoff' },
      // Digital Electronics (5)
      { query: 'Compare ripple counters and synchronous counters with shift registers.', expectedId: 'dig_counters_shift_registers' },
      { query: 'Compare Moore and Mealy FSM timing with setup time and hold time.', expectedId: 'dig_fsm_design_timing' },
      { query: 'Compare SAR ADC and delta-sigma ADC ENOB and SQNR.', expectedId: 'dig_adc_dac_converters' },
      { query: 'Explain SRAM vs DRAM refresh and FPGA LUT fabric.', expectedId: 'dig_memory_pld_fpga_basics' },
      { query: 'In VHDL, what is the difference between signals and variables inside a process?', expectedId: 'dig_vhdl_hdl_fundamentals' },
      // Embedded Systems (4)
      { query: 'Compare Harvard and von Neumann microcontroller architecture and memory-mapped I/O.', expectedId: 'emb_mcu_architecture' },
      { query: 'Explain open-drain GPIO, ISR interrupt latency, and timer PWM duty cycle.', expectedId: 'emb_gpio_interrupts_timers' },
      { query: 'Compare UART, SPI CPOL/CPHA, and I2C pull-up resistors and arbitration.', expectedId: 'emb_serial_interfaces' },
      { query: 'Explain RTOS Rate Monotonic Scheduling, priority inversion, and mutex vs semaphore.', expectedId: 'emb_rtos_scheduling_concurrency' },
    ];

    let maxCharsObserved = 0;
    for (const tc of cases) {
      const res = retrieveAcademicKnowledge(tc.query, index);
      assert.ok(res.entries.length >= 1, `Expected >=1 match for "${tc.query}"`);
      assert.equal(
        res.entries[0]?.id,
        tc.expectedId,
        `Expected top "${tc.expectedId}" for "${tc.query}", got "${res.entries[0]?.id}"`
      );
      assert.ok(
        res.totalChars <= DEFAULT_KNOWLEDGE_BUDGET.maxChars,
        `Exceeded default budget on "${tc.query}": ${res.totalChars} chars`
      );
      if (res.totalChars > maxCharsObserved) maxCharsObserved = res.totalChars;
      // Internal IDs must never leak into formatted prompt context
      assert.doesNotMatch(res.formattedContext, new RegExp(tc.expectedId));
    }
    assert.ok(maxCharsObserved > 0 && maxCharsObserved <= DEFAULT_KNOWLEDGE_BUDGET.maxChars);
  });

  it('rejects irrelevant and out-of-scope queries without false retrieval from expanded domains', () => {
    const index = getDefaultKnowledgeIndex();
    const rejects = [
      'How do I catch a wave while surfing in Hawaii?',
      'What time does the city bus arrive at the terminal?',
      'Explain sourdough bread fermentation recipes.',
      'Who won the world cup final?',
      'Summarize the Treaty of Westphalia.',
      'Explain compiler garbage collection in Java.',
    ];
    for (const q of rejects) {
      const res = retrieveAcademicKnowledge(q, index);
      assert.equal(
        res.entries.length,
        0,
        `Out-of-scope query "${q}" should retrieve 0 entries, got [${res.entries.map((e) => e.id).join(', ')}]`
      );
    }
  });

  it('injects ShareAlike attribution cleanly via orchestrator while keeping deterministic routing separate', async () => {
    const mock = createMockGateway('TE10 cutoff frequency depends on the broader wall dimension a.');
    const res = await executeOrchestratedTurn(
      { message: 'Explain rectangular waveguide TE10 cutoff frequency.' },
      { gateway: mock.gateway }
    );
    assert.equal(res.status, 'success');
    assert.equal(mock.getCalls(), 1);
    const sys = mock.getLastMessages().find((m) => m.role === 'system')?.content ?? '';
    assert.match(sys, /<<<BEGIN TRUSTED ACADEMIC KNOWLEDGE>>>/);
    assert.match(sys, /Steven W\. Ellingson/);
    assert.match(sys, /CC BY-SA 4\.0/);
    assert.doesNotMatch(sys, /em_waveguides_cutoff|CC BY-NC-SA/i);

    // Knowledge entries do NOT manufacture deterministic calculators
    assert.notEqual(routeScientificCalculation('Calculate VSWR for Z_L = 100 Ω and Z_0 = 50 Ω.').kind, 'direct_answer');
    assert.equal(routeScientificCalculation('Calculate cutoff frequency for R = 1 kΩ and C = 100 nF.').kind, 'direct_answer');
  });

  it('verifies representative numerical formulas referenced by new entries independently', () => {
    // 1. WR-90 rectangular waveguide (a = 22.86 mm, air) dominant TE10 cutoff ~6.557 GHz
    const c = 299_792_458;
    const fcTe10 = c / (2 * 0.02286);
    assert.ok(Math.abs(fcTe10 / 1e9 - 6.557) < 0.01);

    // 2. Skin depth in copper (sigma = 5.8e7 S/m, mu_r = 1) at 1 GHz ~2.09 µm
    const mu0 = 4 * Math.PI * 1e-7;
    const delta = 1 / Math.sqrt(Math.PI * 1e9 * mu0 * 5.8e7);
    assert.ok(Math.abs(delta * 1e6 - 2.09) < 0.05);

    // 3. Transmission line Z0 = 50 Ω, ZL = 100 Ω -> Gamma = 1/3, VSWR = 2, RL ~9.54 dB, Zqw ~70.71 Ω
    const gamma = (100 - 50) / (100 + 50);
    const vswr = (1 + Math.abs(gamma)) / (1 - Math.abs(gamma));
    const rlDb = -20 * Math.log10(Math.abs(gamma));
    const zQw = Math.sqrt(50 * 100);
    assert.ok(Math.abs(vswr - 2.0) < 1e-12);
    assert.ok(Math.abs(rlDb - 9.5424) < 0.01);
    assert.ok(Math.abs(zQw - 70.7107) < 0.01);

    // 4. Ideal 12-bit ADC full-scale sine SQNR ~74.0 dB
    const sqnr12 = 6.02 * 12 + 1.76;
    assert.ok(Math.abs(sqnr12 - 74.0) < 0.05);

    // 5. Mod-10 counter requires ceil(log2(10)) = 4 flip-flops
    assert.equal(Math.ceil(Math.log2(10)), 4);

    // 6. RMS Liu-Layland sufficient bound for n = 3 tasks ~0.7798
    const rmsBound3 = 3 * (Math.pow(2, 1 / 3) - 1);
    assert.ok(Math.abs(rmsBound3 - 0.7798) < 0.001);
  });
});
