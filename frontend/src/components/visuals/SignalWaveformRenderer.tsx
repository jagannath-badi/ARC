import type { SignalWaveformPayload, VisualColorToken } from '../../../shared/visualContracts';
import { VisualFrame } from './VisualFrame';

export interface SignalWaveformRendererProps {
  readonly title?: string;
  readonly payload: SignalWaveformPayload;
  readonly fallbackText: string;
}

const SIGNAL_COLORS: Readonly<Record<VisualColorToken, string>> = {
  mint: '#72cfd0',
  indigo: '#b9df83',
  amber: '#F59E0B',
  rose: '#F43F5E',
  slate: '#a0afa1',
};

function formatTick(val: number): string {
  if (Math.abs(val) < 1e-9) return '0';
  if (Math.abs(val) >= 1e6) return `${(val / 1e6).toPrecision(3)}M`;
  if (Math.abs(val) >= 1e3) return `${(val / 1e3).toPrecision(3)}k`;
  if (Math.abs(val) > 0 && Math.abs(val) < 1e-2) return val.toExponential(1);
  return Number(val.toPrecision(3)).toString();
}

export function SignalWaveformRenderer({ title, payload, fallbackText }: SignalWaveformRendererProps) {
  const width = 560;
  const height = 240;
  const pad = { top: 20, right: 24, bottom: 44, left: 58 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const allSamples = payload.signals.flatMap((s) => s.samples);
  const tMin = Math.min(...allSamples.map((s) => s.t));
  const tMax = Math.max(...allSamples.map((s) => s.t));
  const rawYMin = Math.min(...allSamples.map((s) => s.y), 0);
  const rawYMax = Math.max(...allSamples.map((s) => s.y), 0);
  const yPad = rawYMin === rawYMax ? 1 : (rawYMax - rawYMin) * 0.12;
  const yMin = rawYMin - yPad;
  const yMax = rawYMax + yPad;

  const safeTSpan = Math.max(1e-12, tMax - tMin);
  const safeYSpan = Math.max(1e-12, yMax - yMin);
  const mapT = (t: number) => pad.left + ((t - tMin) / safeTSpan) * plotW;
  const mapY = (y: number) => pad.top + plotH - ((y - yMin) / safeYSpan) * plotH;
  const zeroY = mapY(0);

  const xTicks = Array.from({ length: 5 }, (_, i) => tMin + (i / 4) * (tMax - tMin));
  const yTicks = Array.from({ length: 5 }, (_, i) => yMin + (i / 4) * (yMax - yMin));

  const provLabel =
    payload.provenance === 'theoretical_computed'
      ? 'Theoretical Waveform'
      : payload.provenance === 'user_measured'
        ? 'Measured Waveform'
        : 'Illustrative Waveform';

  return (
    <VisualFrame
      title={title}
      categoryLabel={payload.representation === 'discrete_stem' ? 'Discrete-Time Signal' : 'Signal Waveform'}
      provenanceLabel={provLabel}
      provenanceTone={payload.provenance === 'illustrative_model' ? 'amber' : 'mint'}
      fallbackText={fallbackText}
      notes={payload.assumptions}
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full min-w-[300px] max-w-[680px]"
        role="img"
        aria-label={title ?? 'Signal waveform'}
      >
        <rect x={pad.left} y={pad.top} width={plotW} height={plotH} fill="#080f0c" stroke="#2a3a2e" />

        {yTicks.map((tick, idx) => {
          const py = mapY(tick);
          return (
            <g key={`wy-${idx}`}>
              <line x1={pad.left} y1={py} x2={pad.left + plotW} y2={py} stroke="#2a3a2e" strokeDasharray="3 3" />
              <text
                x={pad.left - 8}
                y={py + 3}
                textAnchor="end"
                className="fill-[#a0afa1] font-mono text-[10px]"
              >
                {formatTick(tick)}
              </text>
            </g>
          );
        })}

        {xTicks.map((tick, idx) => {
          const px = mapT(tick);
          const hideOnNarrow = idx === 1 || idx === 3;
          return (
            <g key={`wx-${idx}`}>
              <line x1={px} y1={pad.top} x2={px} y2={pad.top + plotH} stroke="#2a3a2e" strokeDasharray="3 3" />
              <text
                x={px}
                y={pad.top + plotH + 15}
                textAnchor="middle"
                className={`fill-[#a0afa1] font-mono text-[10px] ${hideOnNarrow ? 'hidden sm:inline' : ''}`}
              >
                {formatTick(tick)}
              </text>
            </g>
          );
        })}

        <line x1={pad.left} y1={zeroY} x2={pad.left + plotW} y2={zeroY} stroke="#344638" strokeWidth={1} />

        {payload.signals.map((sig, idx) => {
          const color = SIGNAL_COLORS[sig.colorToken ?? (idx === 0 ? 'mint' : 'indigo')];
          if (payload.representation === 'discrete_stem') {
            return (
              <g key={sig.id}>
                {sig.samples.map((pt, pIdx) => {
                  const cx = mapT(pt.t);
                  const cy = mapY(pt.y);
                  return (
                    <g key={pIdx}>
                      <line x1={cx} y1={zeroY} x2={cx} y2={cy} stroke={color} strokeWidth={1.75} />
                      <circle cx={cx} cy={cy} r={3.2} fill={color} />
                    </g>
                  );
                })}
              </g>
            );
          }

          const pts = sig.samples.map((pt) => `${mapT(pt.t).toFixed(2)},${mapY(pt.y).toFixed(2)}`).join(' ');
          return (
            <polyline key={sig.id} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" points={pts} />
          );
        })}

        <text x={pad.left + plotW / 2} y={height - 8} textAnchor="middle" className="fill-[#a0afa1] font-sans text-[11px]">
          {payload.xAxis.unit ? `${payload.xAxis.label} (${payload.xAxis.unit})` : payload.xAxis.label}
        </text>
        <text
          x={14}
          y={pad.top + plotH / 2}
          textAnchor="middle"
          transform={`rotate(-90 14 ${pad.top + plotH / 2})`}
          className="fill-[#a0afa1] font-sans text-[11px]"
        >
          {payload.yAxis.unit ? `${payload.yAxis.label} (${payload.yAxis.unit})` : payload.yAxis.label}
        </text>
      </svg>

      <div className="mt-2 flex flex-wrap gap-3 text-xs text-[#a0afa1]">
        {payload.signals.map((sig, idx) => {
          const color = SIGNAL_COLORS[sig.colorToken ?? (idx === 0 ? 'mint' : 'indigo')];
          return (
            <span key={sig.id} className="inline-flex items-center gap-1.5 font-mono">
              <span className="inline-block h-2 w-4 rounded-sm" style={{ backgroundColor: color }} />
              {sig.label}
            </span>
          );
        })}
      </div>
    </VisualFrame>
  );
}
