import type { StructuredResponseBlock } from '../../shared/contracts';
import { VISUAL_SCHEMA_VERSION } from '../../shared/visualContracts';
import {
  buildInvertingOpAmpSchematic,
  buildRcLowPassSchematic,
  generateRcLowPassResponse,
  generateSinusoidalWaveform,
} from '../../shared/scientificVisuals';
import { VisualBlockRenderer } from '../components/visuals/VisualBlockRenderer';

const PREVIEW_BLOCKS: readonly StructuredResponseBlock[] = [
  {
    id: 'preview-rc-chart',
    category: 'scientific_chart',
    title: 'First-Order RC Low-Pass Response (R = 1 kΩ, C = 100 nF)',
    payload: generateRcLowPassResponse(1_000, 100e-9) as unknown as Record<string, unknown>,
    fallbackText: 'Ideal RC low-pass cutoff at fc = 1.592 kHz.',
  },
  {
    id: 'preview-waveform',
    category: 'signal_waveform',
    title: 'Sampled 1 kHz Sinusoid (5 V Peak)',
    payload: generateSinusoidalWaveform({
      amplitude: 5,
      frequencyHz: 1_000,
      cycles: 2,
      representation: 'continuous_sampled',
    }) as unknown as Record<string, unknown>,
    fallbackText: '5 V peak, 1 kHz sine wave.',
  },
  {
    id: 'preview-calculator',
    category: 'engineering_calculator',
    title: 'RC Cutoff Frequency Calculator',
    payload: {
      schemaVersion: VISUAL_SCHEMA_VERSION,
      formulaId: 'elec_rc_cutoff_frequency',
      initialInputs: { R: '1 kΩ', C: '100 nF' },
    },
    fallbackText: 'fc = 1 / (2π R C).',
  },
  {
    id: 'preview-rc-schematic',
    category: 'circuit_diagram',
    title: 'RC Low-Pass Filter Schematic',
    payload: buildRcLowPassSchematic('1 kΩ', '100 nF') as unknown as Record<string, unknown>,
    fallbackText: 'Series R = 1 kΩ, shunt C = 100 nF.',
  },
  {
    id: 'preview-opamp-schematic',
    category: 'circuit_diagram',
    title: 'Inverting Op-Amp Stage',
    payload: buildInvertingOpAmpSchematic('1 kΩ', '10 kΩ') as unknown as Record<string, unknown>,
    fallbackText: 'Inverting op-amp with Rin = 1 kΩ, Rf = 10 kΩ.',
  },
  {
    id: 'preview-block-diagram',
    category: 'block_diagram',
    title: 'Superheterodyne Receiver Chain',
    payload: {
      schemaVersion: VISUAL_SCHEMA_VERSION,
      diagramKind: 'block_diagram',
      direction: 'LR',
      nodes: [
        { id: 'ant', label: 'RF Filter', kind: 'io' },
        { id: 'lna', label: 'RF Amp', kind: 'stage' },
        { id: 'mix', label: 'Mixer', kind: 'sum' },
        { id: 'if', label: 'IF Amp', kind: 'stage' },
      ],
      edges: [
        { id: 'e1', from: 'ant', to: 'lna' },
        { id: 'e2', from: 'lna', to: 'mix', label: 'f_RF' },
        { id: 'e3', from: 'mix', to: 'if', label: 'f_IF' },
      ],
    },
    fallbackText: 'RF Filter -> RF Amp -> Mixer -> IF Amp.',
  },
  {
    id: 'preview-flowchart',
    category: 'flowchart',
    title: 'Signal Integrity Troubleshooting Flow',
    payload: {
      schemaVersion: VISUAL_SCHEMA_VERSION,
      diagramKind: 'flowchart',
      direction: 'TD',
      nodes: [
        { id: 'start', label: 'Inspect Supply Rails', kind: 'start_end' },
        { id: 'check', label: 'Within Tolerance?', kind: 'decision' },
        { id: 'fix', label: 'Check Regulator Load', kind: 'process' },
        { id: 'done', label: 'Proceed to AC Test', kind: 'start_end' },
      ],
      edges: [
        { id: 'e1', from: 'start', to: 'check' },
        { id: 'e2', from: 'check', to: 'done', label: 'Yes' },
        { id: 'e3', from: 'check', to: 'fix', label: 'No' },
      ],
      notes: ['Verify DC bias stability before applying AC test signals.'],
    },
    fallbackText: 'Inspect Supply Rails -> Within Tolerance? -> Yes: Proceed to AC Test / No: Check Regulator Load.',
  },
  {
    id: 'preview-comparison',
    category: 'comparison_card',
    title: 'BJT vs MOSFET',
    payload: {
      schemaVersion: VISUAL_SCHEMA_VERSION,
      columns: ['BJT', 'MOSFET'],
      rows: [
        { criterion: 'Control Mechanism', values: ['Base current (IB)', 'Gate-source voltage (VGS)'] },
        { criterion: 'Input Impedance', values: ['Moderate', 'Very High (insulated gate)'] },
      ],
    },
    fallbackText: 'BJT is current-controlled; MOSFET is voltage-controlled.',
  },
];

export function VisualGalleryPreview() {
  return (
    <main className="min-h-screen bg-[#060c09] px-4 py-8 text-[#e5eae1]">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="border-b border-[#2a3a2e] pb-4">
          <p className="font-mono text-xs uppercase tracking-widest text-[#72cfd0]">
            ARC Phase 5 — Dev Visual Gallery
          </p>
          <h1 className="mt-1 text-2xl font-semibold">Isolated Visual Component Harness</h1>
        </header>
        {PREVIEW_BLOCKS.map((block) => (
          <VisualBlockRenderer key={block.id} block={block} />
        ))}
      </div>
    </main>
  );
}
