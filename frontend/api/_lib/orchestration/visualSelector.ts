import type {
  PresentationPreference,
  ResponseDepth,
  StructuredResponseBlock,
} from '../../../shared/contracts.js';
import {
  SUPPORTED_CALCULATOR_FORMULA_IDS,
  validateStructuredBlock,
  VISUAL_LIMITS,
  VISUAL_SCHEMA_VERSION,
  type SupportedCalculatorFormulaId,
} from '../../../shared/visualContracts.js';
import {
  buildInvertingOpAmpSchematic,
  buildRcHighPassSchematic,
  buildRcLowPassSchematic,
  buildVoltageDividerSchematic,
  generateRcHighPassResponse,
  generateRcLowPassResponse,
} from '../../../shared/scientificVisuals.js';
import { hasInvertingTopology } from '../computation/nlExtractor.js';
import type { ComputationResult } from '../computation/types.js';
import type { RequestIntent } from '../prompts/etcPrompts.js';

export interface VisualSelectionInput {
  readonly message: string;
  readonly intent: RequestIntent;
  readonly presentation: PresentationPreference;
  readonly depth: ResponseDepth;
  readonly computationResults?: readonly ComputationResult[];
}

export interface ExtractedVisualBlocksResult {
  readonly cleanText: string;
  readonly blocks: readonly StructuredResponseBlock[];
  readonly degradedCandidates: readonly StructuredResponseBlock[];
  readonly sawVisualTag: boolean;
  readonly malformedBlockCount: number;
  readonly unclosedTagTruncated: boolean;
}

const EXPLICIT_VISUAL_REQUEST_PATTERN =
  /\b(?:plot|graph|chart|waveforms?|schematic|circuit\s+diagram|block\s+diagram|flowcharts?|visual(?:ize|ise)?|interactive\s+calculator|calculator|frequency\s+response|bode|how\s+(?:does\s+)?(?:it|the\s+\w+)\s+chang(?:e|es)\s+with|sweep)\b/i;

const SCHEMATIC_REQUEST_PATTERN =
  /\b(?:circuit\s+diagram|schematic|circuit\s+schematic|topology\s+diagram)\b/i;

const CHART_REQUEST_PATTERN =
  /\b(?:plot|graph|chart|frequency\s+response|bode|magnitude\s+response|sweep|how\s+(?:does\s+)?(?:it|the\s+\w+)\s+chang(?:e|es)\s+with)\b/i;

const CALCULATOR_REQUEST_PATTERN = /\b(?:interactive\s+calculator|calculator)\b/i;

const NON_CALC_OR_UNSUPPORTED_VISUAL_PATTERN =
  /\b(?:flowcharts?|block\s+diagrams?|waveforms?|oscilloscope|smith\s+chart|3d|pcb\s+layout|comparison\s+cards?)\b/i;

const EXPLICIT_TEXT_ONLY_PATTERN =
  /\b(?:text[-\s]?only|no\s+(?:diagrams?|charts?|graphs?|visuals?|plots?)|plain\s+text)\b/i;

export type ConceptualProviderVisualCategory = 'signal_waveform' | 'flowchart' | 'comparison_card';

export const BOUNDED_CONCEPTUAL_VISUAL_CATEGORIES: ReadonlySet<ConceptualProviderVisualCategory> = new Set([
  'signal_waveform',
  'flowchart',
  'comparison_card',
]);

const WAVEFORM_REQUEST_PATTERN =
  /\b(?:waveforms?|oscillograms?|oscilloscope|timing\s+diagrams?|time[-\s]?domain|(?:square|sine|triangle|sawtooth)\s+waves?|pwm|duty\s+cycle)\b/i;

const FLOWCHART_REQUEST_PATTERN =
  /\b(?:flowcharts?|flow\s+charts?|decision\s+(?:flows?|trees?)|diagnostic\s+flows?|troubleshooting\s+flows?)\b/i;

const COMPARISON_CARD_REQUEST_PATTERN =
  /\b(?:comparison\s+cards?|side[-\s]?by[-\s]?side|compare\b.*\b(?:cards?|tables?|visuals?))\b/i;

const GENERAL_COMPARE_PATTERN = /\b(?:compare|versus|vs\.?|differences?\s+between)\b/i;

const EXPLICIT_CODE_GENERATION_PATTERN =
  /\b(?:python|matplotlib|numpy|scipy|javascript|typescript|matlab|octave|gnuplot|verilog|vhdl|spice|netlist)\b|\b(?:write|give|show|generate|create|provide)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:\w+\s+){0,2}(?:code|script|program|snippet)\b/i;

export function requestedConceptualVisualCategories(
  message: string,
  presentation: PresentationPreference,
  intent: RequestIntent
): ReadonlySet<ConceptualProviderVisualCategory> {
  if (
    presentation === 'text-only' ||
    EXPLICIT_TEXT_ONLY_PATTERN.test(message) ||
    EXPLICIT_CODE_GENERATION_PATTERN.test(message) ||
    intent === 'greeting' ||
    intent === 'acknowledgment' ||
    intent === 'casual'
  ) {
    return new Set();
  }
  const categories = new Set<ConceptualProviderVisualCategory>();
  if (WAVEFORM_REQUEST_PATTERN.test(message)) categories.add('signal_waveform');
  if (FLOWCHART_REQUEST_PATTERN.test(message)) categories.add('flowchart');
  if (
    COMPARISON_CARD_REQUEST_PATTERN.test(message) ||
    (presentation === 'visual' && GENERAL_COMPARE_PATTERN.test(message))
  ) {
    categories.add('comparison_card');
  }
  return categories;
}

export function filterBoundedProviderVisualBlocks(
  blocks: readonly StructuredResponseBlock[],
  allowedCategories: ReadonlySet<ConceptualProviderVisualCategory>
): readonly StructuredResponseBlock[] {
  if (allowedCategories.size === 0) return [];
  return blocks.filter((b) => allowedCategories.has(b.category as ConceptualProviderVisualCategory));
}

export function hasExplicitTextOnlyPreference(message: string): boolean {
  return EXPLICIT_TEXT_ONLY_PATTERN.test(message);
}

function sanitizeProviderProvenance(
  block: StructuredResponseBlock,
  hasImages = false
): StructuredResponseBlock {
  if (block.category === 'scientific_chart' || block.category === 'signal_waveform') {
    return {
      ...block,
      payload: {
        ...block.payload,
        provenance: 'illustrative_model',
      },
    };
  }
  if (block.category === 'circuit_diagram') {
    return {
      ...block,
      payload: {
        ...block.payload,
        provenance: hasImages ? 'uncertain_image_reconstruction' : 'illustrative_example',
      },
    };
  }
  return block;
}

function isSupportedCalculatorId(id: string): id is SupportedCalculatorFormulaId {
  return SUPPORTED_CALCULATOR_FORMULA_IDS.has(id as SupportedCalculatorFormulaId);
}

function formatInputRecordForCalculator(result: ComputationResult): Record<string, string> {
  const out: Record<string, string> = {};
  // Calculator fields accept SI symbols. A source quantity may use a spoken unit alias.
  for (const [key, val] of Object.entries(result.inputs)) {
    if (Array.isArray(val)) {
      out[key] = val.map((q) => `${q.value} ${q.prefix}${q.baseUnit}`.trim()).join(', ');
    } else if (val && 'value' in val) {
      out[key] = `${val.value} ${val.prefix}${val.baseUnit}`.trim();
    }
  }
  return out;
}

/**
 * Unified O(n) visual-tag state machine shared by both streaming filtering and
 * finalized extraction so streamed, finalized, and interrupted outputs match.
 */
const OPEN_TAG_NAME = '<arc_visual_block';
const CLOSE_TAG_NAME = '</arc_visual_block';

function createVisualTagParser(options: {
  readonly onSafeChunk: (delta: string) => void;
  readonly onTopLevelBlockBody?: (innerBody: string) => void;
  readonly onFlushState?: (info: { readonly sawStrippedTag: boolean; readonly unclosedTagTruncated: boolean }) => void;
}): {
  push: (delta: string) => void;
  flush: () => void;
} {
  type State = 'prose' | 'maybe_tag' | 'in_open_tag_attrs' | 'in_close_tag_ws' | 'in_block_body';
  let state: State = 'prose';
  let tagDepth = 0;
  let tagBuffer = '';
  let proseBuffer = '';
  let topLevelBody = '';
  let attrQuote: '"' | "'" | null = null;
  let sawStrippedTag = false;

  const flushProse = () => {
    if (proseBuffer) {
      options.onSafeChunk(proseBuffer);
      proseBuffer = '';
    }
  };

  const appendBody = (text: string) => {
    if (options.onTopLevelBlockBody && tagDepth >= 1 && text) {
      topLevelBody += text;
    }
  };

  const closeTag = () => {
    if (tagDepth > 0) {
      tagDepth -= 1;
    }
    if (tagDepth === 0) {
      if (options.onTopLevelBlockBody && topLevelBody) {
        options.onTopLevelBlockBody(topLevelBody);
      }
      topLevelBody = '';
      state = 'prose';
    } else {
      state = 'in_block_body';
    }
  };

  return {
    push(delta: string) {
      if (!delta) return;

      for (let i = 0; i < delta.length; i++) {
        const ch = delta[i]!;

        if (state === 'prose') {
          if (ch === '<') {
            flushProse();
            tagBuffer = '<';
            state = 'maybe_tag';
          } else {
            proseBuffer += ch;
          }
          continue;
        }

        if (state === 'in_block_body') {
          if (ch === '<') {
            tagBuffer = '<';
            state = 'maybe_tag';
          } else {
            appendBody(ch);
          }
          continue;
        }

        if (state === 'in_open_tag_attrs') {
          if (attrQuote) {
            if (ch === attrQuote) {
              attrQuote = null;
            }
          } else if (ch === '"' || ch === "'") {
            attrQuote = ch;
          } else if (ch === '>') {
            tagDepth += 1;
            sawStrippedTag = true;
            state = 'in_block_body';
          }
          continue;
        }

        if (state === 'in_close_tag_ws') {
          if (attrQuote) {
            if (ch === attrQuote) {
              attrQuote = null;
            }
          } else if (ch === '"' || ch === "'") {
            attrQuote = ch;
          } else if (ch === '>') {
            sawStrippedTag = true;
            closeTag();
          }
          continue;
        }

        // state === 'maybe_tag'
        if (ch === '<') {
          if (tagDepth === 0) {
            proseBuffer += tagBuffer;
          } else {
            appendBody(tagBuffer);
          }
          tagBuffer = '<';
          continue;
        }

        const lowerBuf = tagBuffer.toLowerCase();
        if (lowerBuf === OPEN_TAG_NAME) {
          if (ch === '>') {
            tagDepth += 1;
            sawStrippedTag = true;
            tagBuffer = '';
            state = 'in_block_body';
            continue;
          }
          if (/\s/.test(ch)) {
            tagBuffer = '';
            attrQuote = null;
            sawStrippedTag = true;
            state = 'in_open_tag_attrs';
            continue;
          }
          // Not a real <arc_visual_block> tag (e.g., <arc_visual_blocks>)
          if (tagDepth === 0) {
            proseBuffer += tagBuffer + ch;
            state = 'prose';
          } else {
            appendBody(tagBuffer + ch);
            state = 'in_block_body';
          }
          tagBuffer = '';
          continue;
        }

        if (lowerBuf === CLOSE_TAG_NAME) {
          if (ch === '>') {
            sawStrippedTag = true;
            tagBuffer = '';
            closeTag();
            continue;
          }
          if (/\s/.test(ch)) {
            tagBuffer = '';
            attrQuote = null;
            sawStrippedTag = true;
            state = 'in_close_tag_ws';
            continue;
          }
          if (tagDepth === 0) {
            proseBuffer += tagBuffer + ch;
            state = 'prose';
          } else {
            appendBody(tagBuffer + ch);
            state = 'in_block_body';
          }
          tagBuffer = '';
          continue;
        }

        const candidate = tagBuffer + ch;
        const candidateLower = candidate.toLowerCase();
        if (OPEN_TAG_NAME.startsWith(candidateLower) || CLOSE_TAG_NAME.startsWith(candidateLower)) {
          tagBuffer = candidate;
        } else {
          if (tagDepth === 0) {
            proseBuffer += candidate;
            state = 'prose';
          } else {
            appendBody(candidate);
            state = 'in_block_body';
          }
          tagBuffer = '';
        }
      }

      flushProse();
    },
    flush() {
      flushProse();
      if (tagDepth === 0 && state === 'maybe_tag' && tagBuffer) {
        const lowerBuf = tagBuffer.toLowerCase();
        if (lowerBuf !== OPEN_TAG_NAME && lowerBuf !== CLOSE_TAG_NAME) {
          options.onSafeChunk(tagBuffer);
        } else {
          sawStrippedTag = true;
        }
      }
      const unclosedTagTruncated =
        tagDepth > 0 || state === 'in_open_tag_attrs' || state === 'in_block_body';
      options.onFlushState?.({ sawStrippedTag, unclosedTagTruncated });
      tagBuffer = '';
      proseBuffer = '';
      topLevelBody = '';
      attrQuote = null;
      tagDepth = 0;
      state = 'prose';
    },
  };
}

export function extractAndStripVisualBlocks(
  rawText: string,
  options: { readonly hasImages?: boolean } = {}
): ExtractedVisualBlocksResult {
  if (!/<\/?arc_visual_block\b/i.test(rawText)) {
    return {
      cleanText: rawText,
      blocks: [],
      degradedCandidates: [],
      sawVisualTag: false,
      malformedBlockCount: 0,
      unclosedTagTruncated: false,
    };
  }

  const validBlocks: StructuredResponseBlock[] = [];
  const degradedCandidates: StructuredResponseBlock[] = [];
  let cleanText = '';
  let sawVisualTag = false;
  let malformedBlockCount = 0;
  let unclosedTagTruncated = false;

  const parser = createVisualTagParser({
    onSafeChunk(delta) {
      cleanText += delta;
    },
    onTopLevelBlockBody(innerBody) {
      sawVisualTag = true;
      if (validBlocks.length >= VISUAL_LIMITS.MAX_BLOCKS_PER_RESPONSE) {
        return;
      }
      // Strip any nested <arc_visual_block>...</arc_visual_block> segments before JSON.parse
      const candidateJson = innerBody
        .replace(/<arc_visual_block\b[\s\S]*?<\/arc_visual_block\s*>/gi, '')
        .trim();
      if (!candidateJson) {
        malformedBlockCount += 1;
        return;
      }
      try {
        const parsed: unknown = JSON.parse(candidateJson);
        const validated = validateStructuredBlock(parsed);
        if (validated.ok) {
          validBlocks.push(sanitizeProviderProvenance(validated.block, options.hasImages));
        } else if (
          typeof parsed === 'object' &&
          parsed !== null &&
          !Array.isArray(parsed) &&
          typeof (parsed as Record<string, unknown>).fallbackText === 'string' &&
          ((parsed as Record<string, unknown>).fallbackText as string).trim().length > 0 &&
          degradedCandidates.length < VISUAL_LIMITS.MAX_BLOCKS_PER_RESPONSE
        ) {
          const rawRec = parsed as Record<string, unknown>;
          degradedCandidates.push({
            id: typeof rawRec.id === 'string' ? rawRec.id : `degraded-${degradedCandidates.length + 1}`,
            category: (typeof rawRec.category === 'string' ? rawRec.category : 'educational_demo') as StructuredResponseBlock['category'],
            ...(typeof rawRec.title === 'string' ? { title: rawRec.title } : {}),
            payload: {},
            fallbackText: (rawRec.fallbackText as string).trim().slice(0, VISUAL_LIMITS.MAX_FALLBACK_CHARS),
          });
        } else {
          malformedBlockCount += 1;
        }
      } catch {
        // Malformed JSON is stripped safely; track count so orchestrator can surface limitation notice.
        malformedBlockCount += 1;
      }
    },
    onFlushState(info) {
      if (info.sawStrippedTag) sawVisualTag = true;
      if (info.unclosedTagTruncated) unclosedTagTruncated = true;
    },
  });

  parser.push(rawText);
  parser.flush();

  return {
    cleanText: cleanText.replace(/\n{3,}/g, '\n\n').trimEnd(),
    blocks: validBlocks,
    degradedCandidates,
    sawVisualTag,
    malformedBlockCount,
    unclosedTagTruncated,
  };
}

/**
 * Deterministic O(1)-memory streaming state machine that strips <arc_visual_block>
 * tags (including extra leading <, arbitrary-length attributes, nested tags, stray closing tags,
 * and interrupted prefixes) so raw JSON visual specifications never leak into user-visible prose chunks.
 */
export function createVisualTagStreamFilter(onSafeChunk: (delta: string) => void): {
  push: (delta: string) => void;
  flush: () => void;
} {
  return createVisualTagParser({ onSafeChunk });
}

function formatScalarInputForVisual(
  result: ComputationResult,
  key: string,
  fallback: string
): string {
  const val = result.inputs[key];
  if (val && !Array.isArray(val) && typeof val === 'object' && 'value' in val && 'unit' in val) {
    return `${val.value} ${val.unit}`.trim();
  }
  return fallback;
}

/**
 * Lightweight hybrid visual selector (zero extra LLM calls).
 * Selects deterministic calculators, theoretical charts, or canonical diagrams
 * only when genuinely useful and permitted by user presentation preferences.
 */
export function selectVisualBlocksForTurn(input: VisualSelectionInput): StructuredResponseBlock[] {
  if (input.presentation === 'text-only' || EXPLICIT_TEXT_ONLY_PATTERN.test(input.message)) {
    return [];
  }

  if (input.intent === 'greeting' || input.intent === 'acknowledgment' || input.intent === 'casual' || input.intent === 'beginner_definition') {
    if (input.presentation !== 'visual' && !EXPLICIT_VISUAL_REQUEST_PATTERN.test(input.message)) {
      return [];
    }
  }

  const blocks: StructuredResponseBlock[] = [];
  const wantsVisual =
    input.presentation === 'visual' || EXPLICIT_VISUAL_REQUEST_PATTERN.test(input.message);
  const wantsSchematic =
    input.presentation === 'visual' || SCHEMATIC_REQUEST_PATTERN.test(input.message);
  const wantsChart =
    input.presentation === 'visual' || CHART_REQUEST_PATTERN.test(input.message);
  const wantsCalculator =
    input.presentation === 'visual' || CALCULATOR_REQUEST_PATTERN.test(input.message);
  const hasNonCalcVisualOnlyCue =
    NON_CALC_OR_UNSUPPORTED_VISUAL_PATTERN.test(input.message) &&
    !wantsCalculator &&
    !wantsSchematic &&
    !wantsChart;

  // 1. Deterministic calculation visual augmentation (supports combining compatible categories)
  const primaryResult = input.computationResults?.find((r) => r.outcome === 'success');
  if (primaryResult && wantsVisual) {
    if (
      primaryResult.formulaId === 'elec_rc_cutoff_frequency' ||
      primaryResult.formulaId === 'elec_rc_time_constant'
    ) {
      const rInput = primaryResult.inputs.R;
      const cInput = primaryResult.inputs.C;
      if (rInput && 'siValue' in rInput && cInput && 'siValue' in cInput) {
        const rVal = rInput.siValue;
        const cVal = cInput.siValue;
        const rLabel = formatScalarInputForVisual(primaryResult, 'R', 'R');
        const cLabel = formatScalarInputForVisual(primaryResult, 'C', 'C');
        const isHighPass = /\bhigh[-\s]?pass\b/i.test(input.message);
        const isLowPass = /\blow[-\s]?pass\b/i.test(input.message);

        if (wantsSchematic && isHighPass !== isLowPass) {
          blocks.push({
            id: isHighPass ? 'rc-hp-schematic' : 'rc-lp-schematic',
            category: 'circuit_diagram',
            title: isHighPass ? 'First-Order RC High-Pass Filter' : 'First-Order RC Low-Pass Filter',
            payload: (isHighPass
              ? buildRcHighPassSchematic(rLabel, cLabel)
              : buildRcLowPassSchematic(rLabel, cLabel)) as unknown as Record<string, unknown>,
            fallbackText: isHighPass
              ? `Series capacitor C (${cLabel}) from Vin to Vout, with shunt resistor R (${rLabel}) from Vout to GND.`
              : `Series resistor R (${rLabel}) from Vin to Vout, with shunt capacitor C (${cLabel}) from Vout to GND.`,
          });
        }

        if (
          wantsChart &&
          primaryResult.formulaId === 'elec_rc_cutoff_frequency' &&
          isHighPass !== isLowPass
        ) {
          try {
            const chartPayload = isHighPass
              ? generateRcHighPassResponse(rVal, cVal)
              : generateRcLowPassResponse(rVal, cVal);
            blocks.push({
              id: isHighPass ? 'rc-hp-freq' : 'rc-lp-freq',
              category: 'scientific_chart',
              title: isHighPass
                ? 'First-Order RC Frequency Response (High-Pass)'
                : 'First-Order RC Frequency Response (Low-Pass)',
              payload: chartPayload as unknown as Record<string, unknown>,
              fallbackText: `Theoretical -3 dB ${isHighPass ? 'high-pass' : 'low-pass'} cutoff at fc = ${primaryResult.formattedResult ?? ''}.`,
            });
          } catch {
            // Omit graph if parameters exceed finite chart bounds; calculator/text remain intact.
          }
        }
      }
    } else if (primaryResult.formulaId === 'elec_voltage_divider_unloaded' && wantsSchematic) {
      const r1Label = formatScalarInputForVisual(primaryResult, 'R1', 'R1');
      const r2Label = formatScalarInputForVisual(primaryResult, 'R2', 'R2');
      const vinLabel = formatScalarInputForVisual(primaryResult, 'Vin', 'Vin');
      blocks.push({
        id: 'voltage-divider-schematic',
        category: 'circuit_diagram',
        title: 'Unloaded Resistive Voltage Divider',
        payload: buildVoltageDividerSchematic(r1Label, r2Label, vinLabel) as unknown as Record<string, unknown>,
        fallbackText: `Series R1 (${r1Label}) and R2 (${r2Label}) across Vin (${vinLabel}) to GND, with Vout taken between R1 and R2.`,
      });
    } else if (primaryResult.formulaId === 'elec_inverting_opamp_gain' && wantsSchematic) {
      const rinLabel = formatScalarInputForVisual(primaryResult, 'Rin', 'Rin');
      const rfLabel = formatScalarInputForVisual(primaryResult, 'Rf', 'Rf');
      blocks.push({
        id: 'inverting-opamp-schematic',
        category: 'circuit_diagram',
        title: 'Ideal Inverting Operational Amplifier',
        payload: buildInvertingOpAmpSchematic(rinLabel, rfLabel) as unknown as Record<string, unknown>,
        fallbackText: `Input resistor Rin (${rinLabel}) to inverting (-) input, feedback resistor Rf (${rfLabel}) from output to (-) input, non-inverting (+) input grounded.`,
      });
    }

    if (
      isSupportedCalculatorId(primaryResult.formulaId) &&
      (wantsCalculator || !hasNonCalcVisualOnlyCue)
    ) {
      const calcInputs = formatInputRecordForCalculator(primaryResult);
      if (Object.keys(calcInputs).length > 0) {
        blocks.push({
          id: `calc-${primaryResult.formulaId}`,
          category: 'engineering_calculator',
          title: primaryResult.formulaName ?? 'Interactive Engineering Calculator',
          payload: {
            schemaVersion: VISUAL_SCHEMA_VERSION,
            formulaId: primaryResult.formulaId,
            initialInputs: calcInputs,
            assumptions: primaryResult.appliedAssumptions.slice(0, VISUAL_LIMITS.MAX_ASSUMPTIONS),
          },
          fallbackText: `${primaryResult.formulaName ?? primaryResult.formulaId}: ${primaryResult.formattedResult ?? ''}.`,
        });
      }
    }
    return blocks.slice(0, VISUAL_LIMITS.MAX_BLOCKS_PER_RESPONSE);
  }

  // 2. Canonical ETC conceptual visuals when requested or clearly helpful (non-mutually-exclusive)
  const lower = input.message.toLowerCase();
  const explicitCategoryOnly =
    NON_CALC_OR_UNSUPPORTED_VISUAL_PATTERN.test(lower) &&
    !SCHEMATIC_REQUEST_PATTERN.test(lower);

  if (
    !explicitCategoryOnly &&
    /\brc\s+low[-\s]?pass\b/.test(lower) &&
    (wantsSchematic || ((wantsVisual || /\bexplain\b|\bworking\b/.test(lower)) && input.depth !== 'concise'))
  ) {
    blocks.push({
      id: 'canonical-rc-lowpass',
      category: 'circuit_diagram',
      title: 'First-Order RC Low-Pass Filter',
      payload: buildRcLowPassSchematic() as unknown as Record<string, unknown>,
      fallbackText: 'Series resistor R from Vin to Vout, with shunt capacitor C from Vout to GND.',
    });
  }
  if (
    !explicitCategoryOnly &&
    /\brc\s+high[-\s]?pass\b/.test(lower) &&
    (wantsSchematic || ((wantsVisual || /\bexplain\b|\bworking\b/.test(lower)) && input.depth !== 'concise'))
  ) {
    blocks.push({
      id: 'canonical-rc-highpass',
      category: 'circuit_diagram',
      title: 'First-Order RC High-Pass Filter',
      payload: buildRcHighPassSchematic() as unknown as Record<string, unknown>,
      fallbackText: 'Series capacitor C from Vin to Vout, with shunt resistor R from Vout to GND.',
    });
  }
  if (!explicitCategoryOnly && /\bvoltage\s+divider\b/.test(lower) && (wantsSchematic || wantsVisual)) {
    blocks.push({
      id: 'canonical-voltage-divider',
      category: 'circuit_diagram',
      title: 'Unloaded Resistive Voltage Divider',
      payload: buildVoltageDividerSchematic() as unknown as Record<string, unknown>,
      fallbackText: 'Series R1 (top) and R2 (bottom) across Vin to GND, with Vout taken between R1 and R2.',
    });
  }
  if (!explicitCategoryOnly && /\binverting\s+op[-\s]?amp\b/.test(lower) && hasInvertingTopology(lower) && (wantsSchematic || wantsVisual)) {
    blocks.push({
      id: 'canonical-inverting-opamp',
      category: 'circuit_diagram',
      title: 'Ideal Inverting Operational Amplifier',
      payload: buildInvertingOpAmpSchematic() as unknown as Record<string, unknown>,
      fallbackText: 'Input resistor Rin to inverting (-) input, feedback resistor Rf from output to (-) input, non-inverting (+) input grounded.',
    });
  }
  if (
    /\bsuperheterodyne\b/.test(lower) &&
    (wantsVisual || /\bexplain\b|\bworking\b/.test(lower))
  ) {
    blocks.push({
      id: 'canonical-superhet-block',
      category: 'block_diagram',
      title: 'Superheterodyne Receiver Architecture',
      payload: {
        schemaVersion: VISUAL_SCHEMA_VERSION,
        diagramKind: 'block_diagram',
        direction: 'LR',
        nodes: [
          { id: 'ant', label: 'Antenna & RF Filter', kind: 'io' },
          { id: 'lna', label: 'RF Amplifier', kind: 'stage' },
          { id: 'mix', label: 'Mixer', kind: 'sum' },
          { id: 'lo', label: 'Local Oscillator', kind: 'stage' },
          { id: 'if_amp', label: 'IF Filter & Amp', kind: 'stage' },
          { id: 'demod', label: 'Detector / Demodulator', kind: 'stage' },
          { id: 'out', label: 'Audio / Baseband Out', kind: 'io' },
        ],
        edges: [
          { id: 'e1', from: 'ant', to: 'lna' },
          { id: 'e2', from: 'lna', to: 'mix', label: 'f_RF' },
          { id: 'e3', from: 'lo', to: 'mix', label: 'f_LO' },
          { id: 'e4', from: 'mix', to: 'if_amp', label: 'f_IF' },
          { id: 'e5', from: 'if_amp', to: 'demod' },
          { id: 'e6', from: 'demod', to: 'out' },
        ],
        notes: ['Signal-flow block diagram: f_IF = |f_LO - f_RF|.'],
      },
      fallbackText: 'Signal chain: Antenna/RF Filter -> RF Amplifier -> Mixer (with Local Oscillator) -> IF Filter & Amp -> Demodulator -> Output.',
    });
  }

  return blocks.slice(0, VISUAL_LIMITS.MAX_BLOCKS_PER_RESPONSE);
}
