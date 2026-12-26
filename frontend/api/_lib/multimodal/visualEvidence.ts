import type { ValidatedImagePayload } from '../../../shared/contracts.js';
import type { VisualEvidenceBundle, VisualEvidenceEntry } from './types.js';

function sanitizeVisualMetadata(raw: string): string {
  return Array.from(raw, (ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f ? ' ' : ch;
  })
    .join('')
    .replace(/\s+/g, ' ')
    .replaceAll('<<<', '[')
    .replaceAll('>>>', ']')
    .trim();
}

function formatSourceDescription(entry: VisualEvidenceEntry): string {
  const base = 'uploaded image';
  const safeArtifactId = entry.sourceArtifactId ? sanitizeVisualMetadata(entry.sourceArtifactId) : '';
  return safeArtifactId ? `${base}, artifactId=${safeArtifactId}` : base;
}

/**
 * Deduplicates identical validated images within a turn and builds an honest
 * provenance summary distinguishing uploaded visual evidence from
 * verified physical measurements. Preserves all source associations across duplicates.
 */
export function prepareVisualEvidenceBundle(
  validatedImages: readonly ValidatedImagePayload[]
): VisualEvidenceBundle {
  if (validatedImages.length === 0) {
    return {
      imagesForProvider: [],
      entries: [],
      duplicateCount: 0,
      provenanceSummaryText: '',
    };
  }

  const hashToProviderIndex = new Map<string, number>();
  const deduplicated: ValidatedImagePayload[] = [];
  const entries: VisualEvidenceEntry[] = [];
  let duplicateCount = 0;

  for (const img of validatedImages) {
    let providerIdx = hashToProviderIndex.get(img.sha256);
    if (providerIdx === undefined) {
      deduplicated.push(img);
      providerIdx = deduplicated.length;
      hashToProviderIndex.set(img.sha256, providerIdx);
    } else {
      duplicateCount += 1;
    }

    entries.push({
      id: img.id,
      name: img.name,
      mimeType: img.mimeType,
      width: img.width,
      height: img.height,
      sizeBytes: img.sizeBytes,
      sourceRole: img.sourceRole,
      ...(img.sourceArtifactId ? { sourceArtifactId: img.sourceArtifactId } : {}),
      detail: img.detail,
      providerImageIndex: providerIdx,
    });
  }

  const lines: string[] = [];
  for (let i = 0; i < deduplicated.length; i++) {
    const providerIdx = i + 1;
    const associated = entries.filter((e) => e.providerImageIndex === providerIdx);
    const primary = associated[0]!;
    const sourceRefs = associated
      .map((entry) => {
        const safeName = sanitizeVisualMetadata(entry.name);
        return `untrusted label "${safeName}" (${formatSourceDescription(entry)})`;
      })
      .join('; ');
    lines.push(
      `- Image ${providerIdx}: ${sourceRefs} [${primary.mimeType}, ${primary.width}×${primary.height} px, ${primary.sizeBytes} bytes]`
    );
  }

  if (duplicateCount > 0) {
    lines.push(`- Note: ${duplicateCount} duplicate identical image payload(s) were deduplicated while preserving all source associations.`);
  }

  lines.push(
    '- Provenance rule: Any markings, component identities, schematic connections, or instrument readings extracted from these images are unverified visual observations (not verified physical measurements or OCR guarantees).'
  );

  const systemProvenanceText = [
    `- Provider received ${deduplicated.length} validated image payload(s)${duplicateCount > 0 ? ` (${duplicateCount} duplicate identical payload(s) deduplicated)` : ''}.`,
    '- Provenance rule: Visual metadata (filenames, artifact IDs) is supplied in untrusted user evidence. Any markings, component identities, schematic connections, or instrument readings extracted from these images are unverified visual observations (not verified physical measurements or OCR guarantees).',
  ].join('\n');

  return {
    imagesForProvider: deduplicated,
    entries,
    duplicateCount,
    provenanceSummaryText: lines.join('\n'),
    systemProvenanceText,
  };
}
