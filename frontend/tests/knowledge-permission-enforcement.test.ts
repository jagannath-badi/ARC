import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyKnowledgeContextBudget,
  buildKnowledgeIndex,
  formatKnowledgeEntryForContext,
  getDefaultKnowledgeIndex,
  getDefaultKnowledgePack,
  getDefaultKnowledgePackStats,
  getPromptEligibleSources,
  isSourceEligibleForPromptIngestion,
  retrieveAcademicKnowledge,
  validateKnowledgePack,
  type AcademicKnowledgeEntry,
  type AcademicKnowledgePack,
  type KnowledgeIndex,
  type KnowledgeSourceReference,
} from '../api/_lib/knowledge/index.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import { readServerProviderConfig } from '../api/_lib/providers/config.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import { createOpenAiCompatibleAdapter } from '../api/_lib/providers/openaiCompatibleAdapter.js';
import { verifyAssistantCalculationResponse } from '../api/_lib/verification/verifier.js';
import { routeScientificCalculation } from '../api/_lib/computation/router.js';

function makeBaseSource(overrides: Partial<KnowledgeSourceReference> = {}): KnowledgeSourceReference {
  return {
    id: 'src_open',
    title: 'Sample Open Source',
    authorOrOrg: 'Open Author',
    locator: 'Ch. 1',
    url: 'https://example.org/open',
    license: 'CC BY 4.0',
    licenseCategory: 'documentation_open_license',
    redistributionPermitted: true,
    aiIngestionPermitted: true,
    usageScope: 'prompt_and_display',
    verifiedDate: '2026-11-25',
    ...overrides,
  };
}

function makeEntry(overrides: Partial<AcademicKnowledgeEntry> = {}): AcademicKnowledgeEntry {
  return {
    id: 'perm_test_entry',
    subject: 'network_theory',
    topic: 'Circuit Laws',
    title: 'Permitted Nodal Law',
    aliases: ['nodal law'],
    keywords: ['nodal', 'law', 'current', 'permissiontest'],
    explanation: 'Sum of currents entering a lumped node equals sum leaving.',
    applicabilityConditions: ['Lumped circuit regime.'],
    assumptionsAndLimitations: ['Neglects distributed RF effects.'],
    sources: [makeBaseSource()],
    reviewStatus: 'reviewed',
    contentVersion: '1.0.0',
    ...overrides,
  };
}

function createMockGateway(reply = 'OK') {
  let calls = 0;
  let lastMessages: Array<{ role: string; content: string }> = [];
  const config = readServerProviderConfig({
    ARC_TEXT_API_KEY: 'synthetic-perm-key',
    ARC_TEXT_BASE_URL: 'https://perm.example.test/v1',
    ARC_TEXT_MODEL: 'synthetic-perm-model',
  });
  const adapter = createOpenAiCompatibleAdapter(config.text, {
    fetchImpl: async (_url, init) => {
      calls += 1;
      lastMessages = (JSON.parse(String(init?.body)) as { messages?: Array<{ role: string; content: string }> }).messages ?? [];
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: reply }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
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

describe('ARC Knowledge-Pack Permission Enforcement (Stage 2/6)', () => {
  it('fails closed for missing, unknown, reference_only, restricted_excluded, and NC-SA permissions', () => {
    // Valid open prompt_and_display source passes
    assert.equal(isSourceEligibleForPromptIngestion(makeBaseSource()), true);

    // Missing permission fields fail closed
    assert.equal(
      isSourceEligibleForPromptIngestion(makeBaseSource({ aiIngestionPermitted: undefined })),
      false
    );
    assert.equal(
      isSourceEligibleForPromptIngestion(makeBaseSource({ usageScope: undefined })),
      false
    );
    assert.equal(
      isSourceEligibleForPromptIngestion(makeBaseSource({ verifiedDate: undefined })),
      false
    );

    // Explicit denials & reference-only scopes
    assert.equal(
      isSourceEligibleForPromptIngestion(makeBaseSource({ aiIngestionPermitted: false })),
      false
    );
    assert.equal(
      isSourceEligibleForPromptIngestion(makeBaseSource({ usageScope: 'reference_only' })),
      false
    );
    assert.equal(
      isSourceEligibleForPromptIngestion(makeBaseSource({ usageScope: 'restricted_excluded' })),
      false
    );
    assert.equal(
      isSourceEligibleForPromptIngestion(makeBaseSource({ redistributionPermitted: false })),
      false
    );

    // Restricted license categories cannot become eligible even with true flags
    assert.equal(
      isSourceEligibleForPromptIngestion(
        makeBaseSource({ licenseCategory: 'documentation_noncommercial_sharealike' })
      ),
      false
    );
    assert.equal(
      isSourceEligibleForPromptIngestion(
        makeBaseSource({ licenseCategory: 'publicly_accessible_unverified' })
      ),
      false
    );
    assert.equal(
      isSourceEligibleForPromptIngestion(
        makeBaseSource({ licenseCategory: 'software_license' })
      ),
      false
    );
  });

  it('rejects contradictory permission declarations in validateKnowledgePack', () => {
    const contradictoryCases: Array<{ label: string; src: KnowledgeSourceReference }> = [
      {
        label: 'NC-SA claiming aiIngestionPermitted:true',
        src: makeBaseSource({
          licenseCategory: 'documentation_noncommercial_sharealike',
          license: 'CC BY-NC-SA 4.0',
          aiIngestionPermitted: true,
          usageScope: 'prompt_and_display',
          redistributionPermitted: true,
        }),
      },
      {
        label: 'open license with aiIngestionPermitted:true but usageScope:reference_only',
        src: makeBaseSource({
          aiIngestionPermitted: true,
          usageScope: 'reference_only',
        }),
      },
      {
        label: 'open license with usageScope:prompt_and_display but redistributionPermitted:false',
        src: makeBaseSource({
          redistributionPermitted: false,
          aiIngestionPermitted: true,
          usageScope: 'prompt_and_display',
        }),
      },
    ];

    for (const tc of contradictoryCases) {
      const pack: AcademicKnowledgePack = {
        packId: 'bad-perm',
        packVersion: '1.0.0',
        schemaVersion: '1.0.0',
        entries: [makeEntry({ sources: [tc.src] })],
      };
      const result = validateKnowledgePack(pack);
      assert.equal(result.ok, false, `Expected validation failure for: ${tc.label}`);
    }
  });

  it('blocks restricted entries at buildKnowledgeIndex, retrieveAcademicKnowledge, and applyKnowledgeContextBudget (defense-in-depth)', () => {
    const restricted = makeEntry({
      id: 'restricted_entry',
      title: 'Restricted Textbook Topic',
      keywords: ['restrictedtopic', 'voltage'],
      sources: [
        makeBaseSource({
          id: 'openstax_blocked',
          authorOrOrg: 'OpenStax / Rice University',
          license: 'CC BY-NC-SA 4.0',
          licenseCategory: 'documentation_noncommercial_sharealike',
          redistributionPermitted: false,
          aiIngestionPermitted: false,
          usageScope: 'reference_only',
        }),
      ],
    });
    const missingPerm = makeEntry({
      id: 'missing_perm_entry',
      title: 'Legacy Unmarked Source Topic',
      keywords: ['legacyunmarked', 'resistor'],
      sources: [
        makeBaseSource({
          id: 'legacy_src',
          aiIngestionPermitted: undefined,
          usageScope: undefined,
        }),
      ],
    });

    // 1. Indexer excludes both
    const idx = buildKnowledgeIndex({
      packId: 'p',
      packVersion: '1.0.0',
      schemaVersion: '1.0.0',
      entries: [makeEntry(), restricted, missingPerm],
    });
    assert.equal(idx.reviewedCount, 1);
    assert.equal(idx.excludedRestrictedCount, 2);

    // 2. Even a forged KnowledgeIndex bypassing buildKnowledgeIndex cannot retrieve restricted entries
    const forgedIndex: KnowledgeIndex = {
      packId: 'forged',
      packVersion: '1.0.0',
      reviewedCount: 2,
      excludedPendingCount: 0,
      excludedRestrictedCount: 0,
      records: [
        {
          entry: restricted,
          normalizedTitle: 'restricted textbook topic',
          titleTokens: ['restricted', 'textbook', 'topic'],
          normalizedAliases: [],
          aliasTokenSets: [],
          normalizedKeywords: ['restrictedtopic', 'voltage'],
          keywordTokens: ['restrictedtopic', 'voltage'],
          topicTokens: ['circuit', 'laws'],
          subjectTokens: ['network', 'theory'],
          exactSymbols: [],
        },
        {
          entry: missingPerm,
          normalizedTitle: 'legacy unmarked source topic',
          titleTokens: ['legacy', 'unmarked', 'source', 'topic'],
          normalizedAliases: [],
          aliasTokenSets: [],
          normalizedKeywords: ['legacyunmarked', 'resistor'],
          keywordTokens: ['legacyunmarked', 'resistor'],
          topicTokens: ['circuit', 'laws'],
          subjectTokens: ['network', 'theory'],
          exactSymbols: [],
        },
      ],
    };

    const r1 = retrieveAcademicKnowledge('Explain restricted textbook topic restrictedtopic', forgedIndex);
    assert.equal(r1.entries.length, 0);
    assert.equal(r1.formattedContext, '');

    const r2 = retrieveAcademicKnowledge('Explain legacy unmarked source topic legacyunmarked', forgedIndex);
    assert.equal(r2.entries.length, 0);
    assert.equal(r2.formattedContext, '');

    // 3. Direct budget & formatter calls also block restricted entries
    assert.equal(formatKnowledgeEntryForContext(restricted), '');
    assert.equal(formatKnowledgeEntryForContext(missingPerm), '');
    const budgeted = applyKnowledgeContextBudget([
      { entry: restricted, score: 100, matchedFields: ['title_exact'], matchedTerms: ['restricted'] },
      { entry: missingPerm, score: 90, matchedFields: ['title_exact'], matchedTerms: ['legacy'] },
    ]);
    assert.equal(budgeted.entries.length, 0);
    assert.equal(budgeted.formattedContext, '');
  });

  it('filters synthetic mixed-source entries so only permitted open-license citations enter LLM prompts', async () => {
    const mixedEntry = makeEntry({
      id: 'mixed_ohms_law',
      title: "Ohm's Law",
      keywords: ['ohm', 'ohms', 'voltage', 'current', 'resistor'],
      sources: [
        makeBaseSource({
          id: 'openstax_blocked_mixed',
          authorOrOrg: 'OpenStax / Rice University',
          title: 'University Physics Volume 2',
          license: 'CC BY-NC-SA 4.0',
          licenseCategory: 'documentation_noncommercial_sharealike',
          redistributionPermitted: false,
          aiIngestionPermitted: false,
          usageScope: 'reference_only',
        }),
        makeBaseSource({
          id: 'kuphaldt_allowed_mixed',
          authorOrOrg: 'Tony R. Kuphaldt',
          title: 'Lessons In Electric Circuits, Vol. I (DC)',
          license: 'CC BY 4.0',
          licenseCategory: 'documentation_open_license',
          redistributionPermitted: true,
          aiIngestionPermitted: true,
          usageScope: 'prompt_and_display',
        }),
      ],
    });
    const mixedIndex = buildKnowledgeIndex({
      packId: 'mixed-pack',
      packVersion: '1.0.0',
      schemaVersion: '1.0.0',
      entries: [mixedEntry],
    });
    const res = retrieveAcademicKnowledge("What is Ohm's Law?", mixedIndex);
    assert.ok(res.entries.some((e) => e.id === 'mixed_ohms_law'));
    assert.match(res.formattedContext, /Tony R\. Kuphaldt/i);
    assert.match(res.formattedContext, /CC BY 4\.0/i);
    assert.doesNotMatch(res.formattedContext, /OpenStax \/ Rice University/i);
    assert.doesNotMatch(res.formattedContext, /CC BY-NC-SA/i);

    // Full orchestrator boundary check using mixed index via DI
    const mock = createMockGateway("Ohm's law relates V, I, and R.");
    const turn = await executeOrchestratedTurn(
      { message: "Explain Ohm's Law." },
      { gateway: mock.gateway, loadKnowledgeIndex: () => mixedIndex }
    );
    assert.equal(turn.status, 'success');
    assert.equal(mock.getCalls(), 1);
    const sys = mock.getLastMessages().find((m) => m.role === 'system')?.content ?? '';
    assert.match(sys, /<<<BEGIN TRUSTED ACADEMIC KNOWLEDGE>>>/);
    assert.match(sys, /Tony R\. Kuphaldt/);
    assert.doesNotMatch(sys, /OpenStax \/ Rice University|Fiore|CC BY-NC-SA/i);
  });

  it('blocks any NC-SA-only entry from entering runtime retrieval and LLM prompts', async () => {
    const ncsaOnly = makeEntry({
      id: 'ncsa_only_entry',
      title: 'Restricted MOSFET Notes',
      keywords: ['restrictedmosfet', 'threshold'],
      sources: [
        makeBaseSource({
          id: 'fiore_blocked',
          authorOrOrg: 'James M. Fiore',
          title: 'Semiconductor Devices',
          license: 'CC BY-NC-SA 4.0',
          licenseCategory: 'documentation_noncommercial_sharealike',
          redistributionPermitted: false,
          aiIngestionPermitted: false,
          usageScope: 'reference_only',
        }),
      ],
    });
    const idx = buildKnowledgeIndex({
      packId: 'ncsa-pack',
      packVersion: '1.0.0',
      schemaVersion: '1.0.0',
      entries: [ncsaOnly],
    });
    assert.equal(idx.records.length, 0);
    assert.equal(idx.excludedRestrictedCount, 1);

    const mock = createMockGateway('Answer without restricted context.');
    await executeOrchestratedTurn(
      { message: 'Explain restrictedmosfet threshold.' },
      { gateway: mock.gateway, loadKnowledgeIndex: () => idx }
    );
    const sys = mock.getLastMessages().find((m) => m.role === 'system')?.content ?? '';
    assert.doesNotMatch(sys, /<<<BEGIN TRUSTED ACADEMIC KNOWLEDGE>>>/);
    assert.doesNotMatch(sys, /James M\. Fiore|CC BY-NC-SA/i);
  });

  it('verifies expanded v1.3.0 default knowledge-pack contains zero NC-SA sources and full 43-entry coverage', () => {
    const pack = getDefaultKnowledgePack();
    const stats = getDefaultKnowledgePackStats();
    const index = getDefaultKnowledgeIndex();

    assert.equal(pack.packVersion, '1.3.0');
    assert.equal(stats.totalEntries, 45);
    assert.equal(stats.reviewedCount, 43);
    assert.equal(stats.pendingReviewCount, 2);
    assert.equal(stats.promptEligibleCount, 43);
    assert.equal(stats.restrictedExcludedCount, 0);
    assert.equal(index.reviewedCount, 43);
    assert.equal(index.excludedPendingCount, 2);
    assert.equal(index.excludedRestrictedCount, 0);

    const allOccurrences = pack.entries.flatMap((e) => e.sources);
    assert.equal(allOccurrences.length, 50);
    assert.equal(
      allOccurrences.filter((s) => s.usageScope === 'prompt_and_display' && s.aiIngestionPermitted === true && s.redistributionPermitted === true).length,
      50
    );
    assert.equal(
      allOccurrences.filter((s) => s.licenseCategory === 'documentation_noncommercial_sharealike').length,
      0
    );
    assert.equal(
      allOccurrences.filter((s) => s.licenseCategory === 'documentation_sharealike').length,
      11
    );

    // Every indexed record must expose only open/ShareAlike/PD eligible sources (zero OpenStax Rice UP2 or Fiore)
    for (const rec of index.records) {
      const eligible = getPromptEligibleSources(rec.entry);
      assert.equal(eligible.length, rec.entry.sources.length, `All sources on ${rec.entry.id} must be eligible`);
      for (const s of eligible) {
        assert.doesNotMatch(s.license, /NC-SA|NonCommercial/i);
        assert.doesNotMatch(s.authorOrOrg, /OpenStax \/ Rice University|James M\. Fiore/i);
      }
    }
  });

  it('preserves deterministic scientific computation and verification independent of excluded knowledge entries', async () => {
    // Even though ana_rc_cutoff_frequency is excluded from LLM prompts, deterministic RC cutoff works with 0 provider calls
    const mock = createMockGateway();
    const direct = await executeOrchestratedTurn(
      { message: 'Calculate the cutoff frequency for R = 1 kΩ and C = 100 nF.' },
      { gateway: mock.gateway }
    );
    assert.equal(direct.status, 'success');
    assert.equal(direct.provider, 'ARC Deterministic Computation');
    assert.equal(mock.getCalls(), 0);

    // Deterministic verifier still detects wrong voltage divider result
    const route = routeScientificCalculation('Calculate Vout across R2 for voltage divider with Vin = 15 V, R1 = 6 kΩ, R2 = 10 kΩ');
    assert.equal(route.kind, 'direct_answer');
    const ver = verifyAssistantCalculationResponse({
      originalMessage: 'Calculate Vout across R2 for voltage divider with Vin = 15 V, R1 = 6 kΩ, R2 = 10 kΩ',
      answerText: 'Vout = 5.625 V.',
      isSupportedCalculation: true,
      computationResults: [...route.results],
      responseStatus: 'success',
      completionState: 'completed',
      inputOrigin: 'natural_language',
    });
    assert.equal(ver.outcome, 'failed');
    assert.equal(ver.correctionApplied, true);
  });
});
