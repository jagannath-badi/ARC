import type { StructuredResponseBlock } from '../../../shared/contracts.js';
import { validateStructuredBlock, VISUAL_LIMITS } from '../../../shared/visualContracts.js';
import type { JsonSchemaResponseFormat } from '../providers/types.js';
import type { ConceptualProviderVisualCategory } from './visualSelector.js';

type JsonSchemaObject = Readonly<Record<string, unknown>>;

const NULLABLE_STRING: JsonSchemaObject = { type: ['string', 'null'] };
const NULLABLE_NUMBER: JsonSchemaObject = { type: ['number', 'null'] };
const NULLABLE_STRING_ARRAY: JsonSchemaObject = {
  anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }],
};

function buildFlowchartBlockSchema(): JsonSchemaObject {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['id', 'category', 'title', 'payload', 'fallbackText'],
    properties: {
      id: { type: 'string' },
      category: { type: 'string', enum: ['flowchart'] },
      title: NULLABLE_STRING,
      fallbackText: { type: 'string' },
      payload: {
        type: 'object',
        additionalProperties: false,
        required: ['schemaVersion', 'diagramKind', 'direction', 'nodes', 'edges', 'notes'],
        properties: {
          schemaVersion: { type: 'string', enum: ['1.0'] },
          diagramKind: { type: 'string', enum: ['flowchart'] },
          direction: { type: 'string', enum: ['TD', 'LR'] },
          nodes: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'label', 'kind', 'subtitle'],
              properties: {
                id: { type: 'string' },
                label: { type: 'string' },
                kind: {
                  anyOf: [
                    { type: 'string', enum: ['stage', 'sum', 'process', 'decision', 'start_end', 'io'] },
                    { type: 'null' },
                  ],
                },
                subtitle: NULLABLE_STRING,
              },
            },
          },
          edges: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'from', 'to', 'label', 'style'],
              properties: {
                id: { type: 'string' },
                from: { type: 'string' },
                to: { type: 'string' },
                label: NULLABLE_STRING,
                style: {
                  anyOf: [{ type: 'string', enum: ['solid', 'dashed'] }, { type: 'null' }],
                },
              },
            },
          },
          notes: NULLABLE_STRING_ARRAY,
        },
      },
    },
  };
}

function buildSignalWaveformBlockSchema(): JsonSchemaObject {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['id', 'category', 'title', 'payload', 'fallbackText'],
    properties: {
      id: { type: 'string' },
      category: { type: 'string', enum: ['signal_waveform'] },
      title: NULLABLE_STRING,
      fallbackText: { type: 'string' },
      payload: {
        type: 'object',
        additionalProperties: false,
        required: ['schemaVersion', 'representation', 'provenance', 'xAxis', 'yAxis', 'signals', 'assumptions'],
        properties: {
          schemaVersion: { type: 'string', enum: ['1.0'] },
          representation: { type: 'string', enum: ['continuous_sampled', 'discrete_stem'] },
          provenance: { type: 'string', enum: ['illustrative_model'] },
          xAxis: {
            type: 'object',
            additionalProperties: false,
            required: ['label', 'unit'],
            properties: {
              label: { type: 'string' },
              unit: { type: 'string' },
            },
          },
          yAxis: {
            type: 'object',
            additionalProperties: false,
            required: ['label', 'unit'],
            properties: {
              label: { type: 'string' },
              unit: { type: 'string' },
            },
          },
          signals: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: [
                'id',
                'label',
                'colorToken',
                'amplitude',
                'frequencyHz',
                'period',
                'phaseDeg',
                'dcOffset',
                'quantityKind',
                'samples',
              ],
              properties: {
                id: { type: 'string' },
                label: { type: 'string' },
                colorToken: {
                  anyOf: [
                    { type: 'string', enum: ['indigo', 'mint', 'amber', 'rose', 'slate'] },
                    { type: 'null' },
                  ],
                },
                amplitude: NULLABLE_NUMBER,
                frequencyHz: NULLABLE_NUMBER,
                period: NULLABLE_NUMBER,
                phaseDeg: NULLABLE_NUMBER,
                dcOffset: NULLABLE_NUMBER,
                quantityKind: {
                  anyOf: [
                    { type: 'string', enum: ['peak', 'rms', 'instantaneous'] },
                    { type: 'null' },
                  ],
                },
                samples: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['t', 'y'],
                    properties: {
                      t: { type: 'number' },
                      y: { type: 'number' },
                    },
                  },
                },
              },
            },
          },
          assumptions: NULLABLE_STRING_ARRAY,
        },
      },
    },
  };
}

function buildComparisonCardBlockSchema(): JsonSchemaObject {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['id', 'category', 'title', 'payload', 'fallbackText'],
    properties: {
      id: { type: 'string' },
      category: { type: 'string', enum: ['comparison_card'] },
      title: NULLABLE_STRING,
      fallbackText: { type: 'string' },
      payload: {
        type: 'object',
        additionalProperties: false,
        required: ['schemaVersion', 'columns', 'rows', 'caveats'],
        properties: {
          schemaVersion: { type: 'string', enum: ['1.0'] },
          columns: { type: 'array', items: { type: 'string' } },
          rows: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['criterion', 'values'],
              properties: {
                criterion: { type: 'string' },
                values: { type: 'array', items: { type: 'string' } },
              },
            },
          },
          caveats: NULLABLE_STRING_ARRAY,
        },
      },
    },
  };
}

function schemaForCategory(category: ConceptualProviderVisualCategory): JsonSchemaObject {
  switch (category) {
    case 'flowchart':
      return buildFlowchartBlockSchema();
    case 'signal_waveform':
      return buildSignalWaveformBlockSchema();
    case 'comparison_card':
      return buildComparisonCardBlockSchema();
  }
}

/**
 * Builds a Groq-strict-compatible JSON Schema response_format for dynamic
 * conceptual visual generation (`answer` + optional `visual`).
 */
export function buildStrictVisualResponseFormat(
  categories: ReadonlySet<ConceptualProviderVisualCategory>
): JsonSchemaResponseFormat | undefined {
  if (categories.size === 0) return undefined;
  const categoryList = [...categories];
  const visualVariants = categoryList.map(schemaForCategory);
  const schemaName =
    categoryList.length === 1
      ? `arc_${categoryList[0]}_response`
      : 'arc_conceptual_visual_response';

  return {
    type: 'json_schema',
    json_schema: {
      name: schemaName,
      strict: true,
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['answer', 'visual'],
        properties: {
          answer: { type: 'string' },
          visual: {
            anyOf: [...visualVariants, { type: 'null' }],
          },
        },
      },
    },
  };
}

function stripNullFields(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    return value.map(stripNullFields).filter((item) => item !== undefined);
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = stripNullFields(v);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    return out;
  }
  return value;
}

export interface ParsedStructuredVisualResponse {
  readonly ok: boolean;
  readonly answer: string;
  readonly blocks: readonly StructuredResponseBlock[];
  readonly degradedCandidates: readonly StructuredResponseBlock[];
  readonly visualMissing: boolean;
  readonly invalidVisualReason?: string;
}

/**
 * Parses and locally validates a strict structured JSON response from the provider
 * into ARC's existing StructuredResponseBlock contracts without trusting model output blindly.
 */
export function parseStrictVisualResponse(
  rawText: string,
  allowedCategories: ReadonlySet<ConceptualProviderVisualCategory>
): ParsedStructuredVisualResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      answer: '',
      blocks: [],
      degradedCandidates: [],
      visualMissing: true,
      invalidVisualReason: 'Structured visual response was not valid JSON.',
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      answer: '',
      blocks: [],
      degradedCandidates: [],
      visualMissing: true,
      invalidVisualReason: 'Structured visual response must be a JSON object.',
    };
  }

  const record = parsed as Record<string, unknown>;
  const answer = typeof record.answer === 'string' ? record.answer.trimEnd() : '';

  if (record.visual === null || record.visual === undefined) {
    return {
      ok: answer.trim().length > 0,
      answer,
      blocks: [],
      degradedCandidates: [],
      visualMissing: true,
    };
  }

  const cleanedVisual = stripNullFields(record.visual);
  const validation = validateStructuredBlock(cleanedVisual);

  if (validation.ok) {
    if (!allowedCategories.has(validation.block.category as ConceptualProviderVisualCategory)) {
      return {
        ok: answer.trim().length > 0 || Boolean(validation.block.fallbackText),
        answer,
        blocks: [],
        degradedCandidates: [
          {
            id: validation.block.id,
            category: validation.block.category,
            ...(validation.block.title ? { title: validation.block.title } : {}),
            payload: {},
            fallbackText: validation.block.fallbackText,
          },
        ],
        visualMissing: true,
        invalidVisualReason: `Returned visual category "${validation.block.category}" was not requested.`,
      };
    }

    const sanitizedBlock: StructuredResponseBlock =
      validation.block.category === 'signal_waveform'
        ? {
            ...validation.block,
            payload: {
              ...validation.block.payload,
              provenance: 'illustrative_model',
            },
          }
        : validation.block;

    return {
      ok: true,
      answer,
      blocks: [sanitizedBlock],
      degradedCandidates: [],
      visualMissing: false,
    };
  }

  // Local validation failed: preserve safe fallbackText if present
  const rawRec =
    typeof cleanedVisual === 'object' && cleanedVisual !== null && !Array.isArray(cleanedVisual)
      ? (cleanedVisual as Record<string, unknown>)
      : null;
  const fallbackText =
    rawRec && typeof rawRec.fallbackText === 'string'
      ? rawRec.fallbackText.trim().slice(0, VISUAL_LIMITS.MAX_FALLBACK_CHARS)
      : '';

  const degradedCandidates: StructuredResponseBlock[] = fallbackText
    ? [
        {
          id: rawRec && typeof rawRec.id === 'string' ? rawRec.id : 'degraded-visual-1',
          category: (rawRec && typeof rawRec.category === 'string'
            ? rawRec.category
            : 'comparison_card') as StructuredResponseBlock['category'],
          ...(rawRec && typeof rawRec.title === 'string' ? { title: rawRec.title } : {}),
          payload: {},
          fallbackText,
        },
      ]
    : [];

  return {
    ok: answer.trim().length > 0 || degradedCandidates.length > 0,
    answer,
    blocks: [],
    degradedCandidates,
    visualMissing: true,
    invalidVisualReason: validation.reason,
  };
}
