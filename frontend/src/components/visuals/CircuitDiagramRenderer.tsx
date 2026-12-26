import type {
  CircuitComponentSpec,
  CircuitDiagramPayload,
} from '../../../shared/visualContracts';
import { VisualFrame } from './VisualFrame';

export interface CircuitDiagramRendererProps {
  readonly title?: string;
  readonly payload: CircuitDiagramPayload;
  readonly fallbackText: string;
}

const PROVENANCE_META: Readonly<
  Record<CircuitDiagramPayload['provenance'], { readonly label: string; readonly tone: 'mint' | 'indigo' | 'amber' }>
> = {
  canonical_educational: { label: 'Canonical Schematic', tone: 'indigo' },
  illustrative_example: { label: 'Illustrative Schematic', tone: 'indigo' },
  uncertain_image_reconstruction: { label: 'Uncertain Image Reconstruction', tone: 'amber' },
};

function renderComponentSymbol(comp: CircuitComponentSpec) {
  const rot = comp.rotation ?? 0;
  const transform = `translate(${comp.x}, ${comp.y}) rotate(${rot})`;
  const stroke = '#e5eae1';

  switch (comp.type) {
    case 'resistor':
      return (
        <g transform={transform}>
          <line x1={-40} y1={0} x2={-24} y2={0} stroke={stroke} strokeWidth={2} />
          <polyline
            fill="none"
            stroke={stroke}
            strokeWidth={2}
            points="-24,0 -20,-8 -12,8 -4,-8 4,8 12,-8 20,8 24,0"
          />
          <line x1={24} y1={0} x2={40} y2={0} stroke={stroke} strokeWidth={2} />
        </g>
      );

    case 'capacitor':
      return (
        <g transform={transform}>
          <line x1={-30} y1={0} x2={-5} y2={0} stroke={stroke} strokeWidth={2} />
          <line x1={-5} y1={-14} x2={-5} y2={14} stroke="#72cfd0" strokeWidth={2.5} />
          <line x1={5} y1={-14} x2={5} y2={14} stroke="#72cfd0" strokeWidth={2.5} />
          <line x1={5} y1={0} x2={30} y2={0} stroke={stroke} strokeWidth={2} />
        </g>
      );

    case 'inductor':
      return (
        <g transform={transform}>
          <line x1={-36} y1={0} x2={-24} y2={0} stroke={stroke} strokeWidth={2} />
          <path
            d="M -24,0 A 6,6 0 0,1 -12,0 A 6,6 0 0,1 0,0 A 6,6 0 0,1 12,0 A 6,6 0 0,1 24,0"
            fill="none"
            stroke={stroke}
            strokeWidth={2}
          />
          <line x1={24} y1={0} x2={36} y2={0} stroke={stroke} strokeWidth={2} />
        </g>
      );

    case 'diode':
    case 'led':
      return (
        <g transform={transform}>
          <line x1={-30} y1={0} x2={-10} y2={0} stroke={stroke} strokeWidth={2} />
          <polygon points="-10,-10 -10,10 10,0" fill="none" stroke={stroke} strokeWidth={2} />
          <line x1={10} y1={-10} x2={10} y2={10} stroke={stroke} strokeWidth={2} />
          <line x1={10} y1={0} x2={30} y2={0} stroke={stroke} strokeWidth={2} />
          {comp.type === 'led' && (
            <>
              <line x1={-2} y1={-14} x2={6} y2={-22} stroke="#72cfd0" strokeWidth={1.5} />
              <line x1={5} y1={-12} x2={13} y2={-20} stroke="#72cfd0" strokeWidth={1.5} />
            </>
          )}
        </g>
      );

    case 'voltage_source':
      return (
        <g transform={transform}>
          <line x1={0} y1={-35} x2={0} y2={-18} stroke={stroke} strokeWidth={2} />
          <circle cx={0} cy={0} r={18} fill="#080f0c" stroke={stroke} strokeWidth={2} />
          <text x={0} y={-5} textAnchor="middle" className="fill-[#72cfd0] font-mono text-[11px]">+</text>
          <text x={0} y={11} textAnchor="middle" className="fill-[#a0afa1] font-mono text-[11px]">−</text>
          <line x1={0} y1={18} x2={0} y2={35} stroke={stroke} strokeWidth={2} />
        </g>
      );

    case 'current_source':
      return (
        <g transform={transform}>
          <line x1={0} y1={-35} x2={0} y2={-18} stroke={stroke} strokeWidth={2} />
          <circle cx={0} cy={0} r={18} fill="#080f0c" stroke={stroke} strokeWidth={2} />
          <line x1={0} y1={10} x2={0} y2={-10} stroke="#72cfd0" strokeWidth={2} />
          <polyline points="-5,-5 0,-11 5,-5" fill="none" stroke="#72cfd0" strokeWidth={2} />
          <line x1={0} y1={18} x2={0} y2={35} stroke={stroke} strokeWidth={2} />
        </g>
      );

    case 'ground':
      return (
        <g transform={transform}>
          <line x1={0} y1={-5} x2={0} y2={4} stroke={stroke} strokeWidth={2} />
          <line x1={-14} y1={4} x2={14} y2={4} stroke={stroke} strokeWidth={2} />
          <line x1={-9} y1={9} x2={9} y2={9} stroke={stroke} strokeWidth={2} />
          <line x1={-4} y1={14} x2={4} y2={14} stroke={stroke} strokeWidth={2} />
        </g>
      );

    case 'switch':
      return (
        <g transform={transform}>
          <line x1={-28} y1={0} x2={-12} y2={0} stroke={stroke} strokeWidth={2} />
          <circle cx={-12} cy={0} r={2.5} fill={stroke} />
          <line x1={-10} y1={-1} x2={12} y2={-12} stroke="#72cfd0" strokeWidth={2} />
          <circle cx={12} cy={0} r={2.5} fill={stroke} />
          <line x1={12} y1={0} x2={28} y2={0} stroke={stroke} strokeWidth={2} />
        </g>
      );

    case 'bjt_npn':
      return (
        <g transform={transform}>
          <circle cx={0} cy={0} r={20} fill="none" stroke="#2a3a2e" strokeWidth={1.5} />
          <line x1={-24} y1={0} x2={-6} y2={0} stroke={stroke} strokeWidth={2} />
          <line x1={-6} y1={-12} x2={-6} y2={12} stroke={stroke} strokeWidth={2.5} />
          <line x1={-6} y1={-6} x2={12} y2={-18} stroke={stroke} strokeWidth={2} />
          <line x1={-6} y1={6} x2={12} y2={18} stroke={stroke} strokeWidth={2} />
          <polygon points="8,11 12,18 4,17" fill="#72cfd0" />
        </g>
      );

    case 'nmos':
      return (
        <g transform={transform}>
          <line x1={-24} y1={0} x2={-10} y2={0} stroke={stroke} strokeWidth={2} />
          <line x1={-10} y1={-12} x2={-10} y2={12} stroke={stroke} strokeWidth={2} />
          <line x1={-4} y1={-14} x2={-4} y2={-6} stroke={stroke} strokeWidth={2} />
          <line x1={-4} y1={-4} x2={-4} y2={4} stroke={stroke} strokeWidth={2} />
          <line x1={-4} y1={6} x2={-4} y2={14} stroke={stroke} strokeWidth={2} />
          <line x1={-4} y1={-10} x2={12} y2={-10} stroke={stroke} strokeWidth={2} />
          <line x1={-4} y1={10} x2={12} y2={10} stroke={stroke} strokeWidth={2} />
          <line x1={12} y1={-18} x2={12} y2={-10} stroke={stroke} strokeWidth={2} />
          <line x1={12} y1={10} x2={12} y2={18} stroke={stroke} strokeWidth={2} />
        </g>
      );

    case 'opamp':
      return (
        <g transform={transform}>
          <polygon points="-40,-30 -40,30 50,0" fill="#141915" stroke={stroke} strokeWidth={2} />
          <text x={-30} y={-11} className="fill-[#e5eae1] font-mono text-[12px]">−</text>
          <text x={-30} y={19} className="fill-[#72cfd0] font-mono text-[12px]">+</text>
        </g>
      );

    case 'terminal':
      return (
        <g transform={transform}>
          <circle cx={0} cy={0} r={4.5} fill="#080f0c" stroke="#72cfd0" strokeWidth={2} />
        </g>
      );
  }
}

export function CircuitDiagramRenderer({ title, payload, fallbackText }: CircuitDiagramRendererProps) {
  const terminalCoords = new Map<string, { x: number; y: number }>();
  for (const comp of payload.components) {
    for (const term of comp.terminals) {
      terminalCoords.set(`${comp.id}:${term.id}`, { x: term.x, y: term.y });
    }
  }

  const prov = PROVENANCE_META[payload.provenance];

  return (
    <VisualFrame
      title={title}
      categoryLabel="Circuit Schematic"
      provenanceLabel={prov.label}
      provenanceTone={prov.tone}
      fallbackText={fallbackText}
      notes={payload.notes}
    >
      <svg
        viewBox={`0 0 ${payload.viewBox.width} ${payload.viewBox.height}`}
        className="h-auto w-full min-w-[300px] max-w-[640px] rounded-lg bg-[#080f0c]"
        role="img"
        aria-label={title ?? 'Circuit schematic'}
      >
        {/* Wires (non-connected crossings do NOT receive junction dots) */}
        {payload.wires.map((wire) => {
          const start = terminalCoords.get(`${wire.from.componentId}:${wire.from.terminalId}`);
          const end = terminalCoords.get(`${wire.to.componentId}:${wire.to.terminalId}`);
          if (!start || !end) return null;
          const pts = [start, ...(wire.waypoints ?? []), end]
            .map((p) => `${p.x},${p.y}`)
            .join(' ');
          return (
            <polyline
              key={wire.id}
              fill="none"
              stroke="#5c6f60"
              strokeWidth={2}
              strokeLinejoin="round"
              points={pts}
            />
          );
        })}

        {/* Components */}
        {payload.components.map((comp) => (
          <g key={comp.id}>
            {renderComponentSymbol(comp)}
            {(comp.label || comp.value) && comp.type !== 'ground' && (
              <text
                x={comp.x}
                y={
                  comp.type === 'terminal'
                    ? comp.y - 12
                    : comp.type === 'opamp'
                    ? comp.y - 36
                    : comp.rotation === 90
                    ? comp.y + 4
                    : comp.y - 20
                }
                textAnchor={comp.rotation === 90 ? 'start' : 'middle'}
                dx={comp.rotation === 90 ? 18 : 0}
                className="fill-[#e5eae1] font-mono text-[11px]"
              >
                {[comp.label, comp.value].filter(Boolean).join(' = ')}
              </text>
            )}
          </g>
        ))}

        {/* Explicit electrical junctions */}
        {payload.junctions?.map((junc, idx) => (
          <circle key={`j-${idx}`} cx={junc.x} cy={junc.y} r={4} fill="#72cfd0" />
        ))}
      </svg>
    </VisualFrame>
  );
}
