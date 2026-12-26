import type { AttachmentReference, EvidenceReference } from '../../../shared/contracts.js';
import type { ArtifactClassification, MultimodalArtifactCategory } from './types.js';

const COMPONENT_PHOTO_PATTERN =
  /\b(?:resistor|color\s*band|colour\s*band|smd|markings?|package|to-?220|to-?92|sot-?23|dip-?\d+|soic-?\d+|capacitor|inductor|diode|led|bjt|mosfet|jfet|transistor|ic|chip|sensor|module|connector|switch|pinout|part\s*number|identify\s+(?:this|the)\s+component)\b/i;

const SCHEMATIC_PATTERN =
  /\b(?:schematic|circuit\s*diagram|topology|node|loop|branch|op-?amp|negative\s+feedback|voltage\s+divider|amplifier|filter|oscillator|regulator|kcl|kvl|crossing\s+lines?|junction)\b/i;

const BREADBOARD_PCB_PATTERN =
  /\b(?:breadboard|pcb|perfboard|protoboard|stripboard|trace|traces|copper\s+pour|via|solder|jumper|wiring|wire\s+continuity)\b/i;

const INSTRUMENT_WAVEFORM_PATTERN =
  /\b(?:oscilloscope|scope|waveform|timebase|div|divisions?|vertical\s+scale|probe|10x|1x|attenuation|coupling|trigger|multimeter|dmm|function\s+generator|power\s+supply|dc\s+supply|vpp|v_?pp|peak-?to-?peak|vrms|v_?rms|duty\s+cycle|phase\s+(?:shift|difference)|channel\s*[1-4]|ch\s*[1-4])\b/i;

const DATASHEET_PATTERN =
  /\b(?:datasheet|absolute\s+maximum|recommended\s+operating|typical\s+spec|guaranteed\s+min|min\/max|test\s+condition|derating|thermal\s+resistance|r_?theta|package\s+variant|revision|tolerance|interchangeable)\b/i;

const LAB_MANUAL_OR_EXAM_PATTERN =
  /\b(?:lab\s+manual|laboratory\s+manual|experiment|exam(?:ination)?|assignment|homework|question\s*\d+|problem\s*\d+|pre-?lab|procedure)\b/i;

const TROUBLESHOOTING_PATTERN =
  /\b(?:not\s+working|debug|troubleshoot|fault|clipping|clipped|distort(?:ed|ion)|wrong\s+bias|dc\s+offset|no\s+(?:dc\s+|ac\s+|measurable\s+)?output|missing\s+supply|not\s+oscillating|mismatch|inconsistent|overheat|smoke|burnt|burned|shorted|short\s+circuit|unexpected\s+(?:output|reading|voltage|current))\b/i;

const SAFETY_SENSITIVE_PATTERN =
  /\b(?:mains|ac\s+line|line\s+voltage|110\s*v|120\s*v|220\s*v|230\s*v|240\s*v|high\s+voltage|hv\b|safe\s+to\s+touch|touch(?:ing)?\s+(?:the\s+)?circuit|energized|live\s+(?:circuit|wire|chassis)|ground\s+clip|earth\s+ground|isolation\s+transformer|capacitor\s+discharge|psu|smps|offline\s+converter|shock\s+hazard)\b/i;

export function classifyMultimodalContext(input: {
  readonly message: string;
  readonly hasImages: boolean;
  readonly attachments: readonly AttachmentReference[];
  readonly evidence: readonly EvidenceReference[];
}): ArtifactClassification {
  const combinedArtifactNames = input.attachments.map((a) => a.name).join(' ');
  const combinedEvidenceText = input.evidence.map((e) => `${e.artifactName} ${e.excerpt}`).join(' ');
  const signalText = `${input.message}\n${combinedArtifactNames}`;
  const academicSignalText = `${signalText}\n${combinedEvidenceText}`;

  const isComponentRecognition = COMPONENT_PHOTO_PATTERN.test(signalText);
  const isSchematicOrCircuit = SCHEMATIC_PATTERN.test(signalText);
  const isBreadboardOrPcb = BREADBOARD_PCB_PATTERN.test(signalText);
  const isInstrumentOrWaveform = INSTRUMENT_WAVEFORM_PATTERN.test(signalText);
  const isDatasheetQuery = DATASHEET_PATTERN.test(academicSignalText);
  const isLabManualOrExam = LAB_MANUAL_OR_EXAM_PATTERN.test(academicSignalText);
  const isTroubleshooting = TROUBLESHOOTING_PATTERN.test(input.message);
  const isSafetySensitive = SAFETY_SENSITIVE_PATTERN.test(input.message);

  const categories: MultimodalArtifactCategory[] = [];
  if (isComponentRecognition && input.hasImages) categories.push('component_photo');
  if (isSchematicOrCircuit) categories.push('schematic_diagram');
  if (isBreadboardOrPcb) categories.push('breadboard_pcb');
  if (isInstrumentOrWaveform) categories.push('instrument_waveform');
  if (isDatasheetQuery) categories.push('datasheet');
  if (isLabManualOrExam) categories.push('lab_manual_or_exam');
  if (input.hasImages && categories.length === 0) categories.push('general_visual');

  return {
    categories,
    isComponentRecognition,
    isSchematicOrCircuit,
    isBreadboardOrPcb,
    isInstrumentOrWaveform,
    isDatasheetQuery,
    isTroubleshooting,
    isSafetySensitive,
  };
}
