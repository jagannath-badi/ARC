import type { ArtifactClassification } from './types.js';

/**
 * Builds concise, conditional practical engineering and multimodal guidance
 * without static prompt bloat or rigid response templates.
 */
export function buildMultimodalReasoningGuidance(input: {
  readonly hasImages: boolean;
  readonly classification: ArtifactClassification;
}): string {
  const sections: string[] = [];
  const c = input.classification;

  if (input.hasImages) {
    sections.push(
      'Visual grounding: Distinguish directly visible markings, labels, and connections from inferred interpretations. Never invent unreadable part numbers, obscured markings, pinouts from package appearance alone, or unprinted component ratings. Treat visual recognition as fallible observation rather than proof of component functionality or verified physical measurement.'
    );
  }

  if (input.hasImages && (c.isSchematicOrCircuit || c.isBreadboardOrPcb)) {
    sections.push(
      'Circuit & physical wiring: Distinguish visible connections from hidden breadboard rails or concealed PCB traces. Never assume crossing schematic lines are connected without a clear junction indicator, and distinguish an intended schematic from actual physical wiring. State how circuit topology affects formula applicability (e.g., loaded vs. unloaded dividers, feedback and rail limits) and never claim SPICE simulation or continuity testing occurred.'
    );
  }

  if (c.isInstrumentOrWaveform) {
    sections.push(
      'Instrument & waveform interpretation: Account for vertical scale, horizontal timebase, divisions, channel selection, probe attenuation (e.g., 1x vs. 10x), coupling mode (AC/DC/GND), and DC offset before computing V_pk, V_pp, V_rms, period, frequency, duty cycle, or phase. Never invent unreadable settings, and never assume V_rms = V_pk / sqrt(2) unless sinusoidal shape and zero-offset conditions are established. Distinguish displayed readings, visual estimates, and deterministic calculations.'
    );
  }

  if (c.isDatasheetQuery) {
    sections.push(
      'Datasheet integrity: Preserve supplied source identifiers and distinguish visible text, model interpretation, and deterministic calculations. For datasheets, keep Absolute Maximum Ratings strictly separate from Recommended Operating Conditions, distinguish typical vs. guaranteed min/max specifications, test conditions, temperature ranges, package variants, device revisions, tolerances, and derating, and never assume two parts are interchangeable from package or prefix similarity alone.'
    );
  }

  if (c.isTroubleshooting) {
    sections.push(
      'Practical troubleshooting: Adapt naturally to the symptoms; separate observed behavior from plausible fault mechanisms, prioritize non-destructive low-risk checks, request essential missing measurements only when needed, and connect observations to electronics theory.'
    );
  }

  if (c.isSafetySensitive || c.isTroubleshooting || (input.hasImages && c.isInstrumentOrWaveform)) {
    sections.push(
      'Electrical safety: Never infer a circuit is safe to touch merely because a calculated current or nominal voltage looks small. Warn against energized probing on mains, high-voltage, or high-energy circuits, and note earth-referenced benchtop oscilloscope ground-clip hazards when relevant.'
    );
  }

  return sections.join('\n\n');
}
