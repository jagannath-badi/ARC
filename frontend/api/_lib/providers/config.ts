import type {
  ServerProviderConfig,
  TextEndpointConfig,
  VisionEndpointConfig,
} from './types.js';

function cleanEnvValue(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateHttpBaseUrl(
  rawUrl: string
): { readonly ok: true; readonly normalized: string } | { readonly ok: false; readonly reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'must be a valid HTTP/HTTPS URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'must use http: or https: protocol' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'must not embed credentials in the endpoint URL' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, reason: 'must not include query parameters or URL fragments' };
  }
  return { ok: true, normalized: rawUrl.replace(/\/+$/, '') };
}

function parseOrderedModelList(rawModels: string | undefined): readonly string[] {
  if (!rawModels) return [];
  const seen = new Set<string>();
  const models: string[] = [];
  for (const part of rawModels.split(',')) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      models.push(trimmed);
    }
  }
  return models;
}

function resolveTextConfig(
  env: Readonly<Record<string, string | undefined>>,
  warnings: string[]
): TextEndpointConfig {
  const canonicalKey = cleanEnvValue(env.ARC_TEXT_API_KEY);
  const canonicalUrl = cleanEnvValue(env.ARC_TEXT_BASE_URL);
  const canonicalModel = cleanEnvValue(env.ARC_TEXT_MODEL);
  const hasAnyCanonical = Boolean(canonicalKey || canonicalUrl || canonicalModel);

  const legacyKey = cleanEnvValue(env.OPENAI_API_KEY);
  const legacyUrl = cleanEnvValue(env.OPENAI_BASE_URL);
  const legacyModel = cleanEnvValue(env.OPENAI_MODEL);
  const hasAnyLegacy = Boolean(legacyKey || legacyUrl || legacyModel);

  if (hasAnyCanonical) {
    const missingCanonical: string[] = [];
    if (!canonicalKey) missingCanonical.push('ARC_TEXT_API_KEY');
    if (!canonicalUrl) missingCanonical.push('ARC_TEXT_BASE_URL');
    if (!canonicalModel) missingCanonical.push('ARC_TEXT_MODEL');

    if (missingCanonical.length > 0) {
      const conflictNote = hasAnyLegacy
        ? ' Legacy OPENAI_* values will not be mixed with partial ARC_TEXT_* settings.'
        : '';
      return {
        channel: 'text',
        protocol: 'openai-compatible',
        configured: false,
        status: hasAnyLegacy ? 'conflict' : 'incomplete',
        source: 'canonical',
        issue: `Incomplete canonical text configuration (missing ${missingCanonical.join(', ')}).${conflictNote}`,
      };
    }

    const urlCheck = validateHttpBaseUrl(canonicalUrl!);
    if (!urlCheck.ok) {
      return {
        channel: 'text',
        protocol: 'openai-compatible',
        configured: false,
        status: 'invalid',
        source: 'canonical',
        issue: `Invalid ARC_TEXT_BASE_URL: ${urlCheck.reason}.`,
      };
    }

    if (hasAnyLegacy) {
      warnings.push(
        'Both canonical ARC_TEXT_* and legacy OPENAI_* variables are set; canonical ARC_TEXT_* takes precedence.'
      );
    }

    return {
      channel: 'text',
      protocol: 'openai-compatible',
      configured: true,
      status: 'configured',
      source: 'canonical',
      apiKey: canonicalKey,
      baseUrl: urlCheck.normalized,
      model: canonicalModel,
    };
  }

  if (!hasAnyLegacy) {
    return {
      channel: 'text',
      protocol: 'openai-compatible',
      configured: false,
      status: 'unconfigured',
    };
  }

  const missingLegacy: string[] = [];
  if (!legacyKey) missingLegacy.push('OPENAI_API_KEY');
  if (!legacyUrl) missingLegacy.push('OPENAI_BASE_URL');
  if (!legacyModel) missingLegacy.push('OPENAI_MODEL');

  if (missingLegacy.length > 0) {
    return {
      channel: 'text',
      protocol: 'openai-compatible',
      configured: false,
      status: 'incomplete',
      source: 'legacy',
      issue: `Incomplete legacy text configuration (missing ${missingLegacy.join(', ')}).`,
    };
  }

  const legacyUrlCheck = validateHttpBaseUrl(legacyUrl!);
  if (!legacyUrlCheck.ok) {
    return {
      channel: 'text',
      protocol: 'openai-compatible',
      configured: false,
      status: 'invalid',
      source: 'legacy',
      issue: `Invalid OPENAI_BASE_URL: ${legacyUrlCheck.reason}.`,
    };
  }

  return {
    channel: 'text',
    protocol: 'openai-compatible',
    configured: true,
    status: 'configured',
    source: 'legacy',
    apiKey: legacyKey,
    baseUrl: legacyUrlCheck.normalized,
    model: legacyModel,
  };
}

function resolveVisionConfig(
  env: Readonly<Record<string, string | undefined>>,
  warnings: string[]
): VisionEndpointConfig {
  const canonicalKey = cleanEnvValue(env.ARC_VISION_API_KEY);
  const canonicalUrl = cleanEnvValue(env.ARC_VISION_BASE_URL);
  const canonicalModels = parseOrderedModelList(cleanEnvValue(env.ARC_VISION_MODELS));
  const hasAnyCanonical = Boolean(canonicalKey || canonicalUrl || canonicalModels.length > 0);

  const legacyKey = cleanEnvValue(env.OPENROUTER_API_KEY);
  const legacyUrl = cleanEnvValue(env.OPENROUTER_BASE_URL);
  const legacyModels = parseOrderedModelList(
    cleanEnvValue(env.OPENROUTER_VISION_MODELS) ?? cleanEnvValue(env.OPENROUTER_VISION_MODEL)
  );
  const hasAnyLegacy = Boolean(legacyKey || legacyUrl || legacyModels.length > 0);

  if (hasAnyCanonical) {
    const missingCanonical: string[] = [];
    if (!canonicalKey) missingCanonical.push('ARC_VISION_API_KEY');
    if (!canonicalUrl) missingCanonical.push('ARC_VISION_BASE_URL');
    if (canonicalModels.length === 0) missingCanonical.push('ARC_VISION_MODELS');

    if (missingCanonical.length > 0) {
      const conflictNote = hasAnyLegacy
        ? ' Legacy OPENROUTER_* values will not be mixed with partial ARC_VISION_* settings.'
        : '';
      return {
        channel: 'vision',
        protocol: 'openai-compatible',
        configured: false,
        status: hasAnyLegacy ? 'conflict' : 'incomplete',
        source: 'canonical',
        models: [],
        issue: `Incomplete canonical vision configuration (missing ${missingCanonical.join(', ')}).${conflictNote}`,
      };
    }

    const urlCheck = validateHttpBaseUrl(canonicalUrl!);
    if (!urlCheck.ok) {
      return {
        channel: 'vision',
        protocol: 'openai-compatible',
        configured: false,
        status: 'invalid',
        source: 'canonical',
        models: [],
        issue: `Invalid ARC_VISION_BASE_URL: ${urlCheck.reason}.`,
      };
    }

    if (hasAnyLegacy) {
      warnings.push(
        'Both canonical ARC_VISION_* and legacy OPENROUTER_* variables are set; canonical ARC_VISION_* takes precedence.'
      );
    }

    return {
      channel: 'vision',
      protocol: 'openai-compatible',
      configured: true,
      status: 'configured',
      source: 'canonical',
      apiKey: canonicalKey,
      baseUrl: urlCheck.normalized,
      models: canonicalModels,
    };
  }

  if (!hasAnyLegacy) {
    return {
      channel: 'vision',
      protocol: 'openai-compatible',
      configured: false,
      status: 'unconfigured',
      models: [],
    };
  }

  const missingLegacy: string[] = [];
  if (!legacyKey) missingLegacy.push('OPENROUTER_API_KEY');
  if (!legacyUrl) missingLegacy.push('OPENROUTER_BASE_URL');
  if (legacyModels.length === 0) missingLegacy.push('OPENROUTER_VISION_MODELS');

  if (missingLegacy.length > 0) {
    return {
      channel: 'vision',
      protocol: 'openai-compatible',
      configured: false,
      status: 'incomplete',
      source: 'legacy',
      models: [],
      issue: `Incomplete legacy vision configuration (missing ${missingLegacy.join(', ')}).`,
    };
  }

  const legacyUrlCheck = validateHttpBaseUrl(legacyUrl!);
  if (!legacyUrlCheck.ok) {
    return {
      channel: 'vision',
      protocol: 'openai-compatible',
      configured: false,
      status: 'invalid',
      source: 'legacy',
      models: [],
      issue: `Invalid OPENROUTER_BASE_URL: ${legacyUrlCheck.reason}.`,
    };
  }

  return {
    channel: 'vision',
    protocol: 'openai-compatible',
    configured: true,
    status: 'configured',
    source: 'legacy',
    apiKey: legacyKey,
    baseUrl: legacyUrlCheck.normalized,
    models: legacyModels,
  };
}

/**
 * Resolves independent server-side text and vision endpoint configurations.
 * Canonical ARC_* variables always take precedence; partial/conflicting groups
 * never mix credentials across endpoints, and no default endpoints/models are hardcoded.
 */
export function readServerProviderConfig(
  env: Readonly<Record<string, string | undefined>> = typeof process !== 'undefined' ? process.env : {}
): ServerProviderConfig {
  const warnings: string[] = [];
  const text = resolveTextConfig(env, warnings);
  const vision = resolveVisionConfig(env, warnings);

  return {
    text,
    vision,
    warnings,
  };
}
