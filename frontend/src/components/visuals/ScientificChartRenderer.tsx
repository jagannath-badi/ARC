import type { ScientificChartPayload, VisualColorToken } from '../../../shared/visualContracts';
import { VisualFrame } from './VisualFrame';

export interface ScientificChartRendererProps {
  readonly title?: string;
  readonly payload: ScientificChartPayload;
  readonly fallbackText: string;
}

const SERIES_COLORS: Readonly<Record<VisualColorToken, string>> = {
  mint: '#72cfd0',
  indigo: '#b9df83',
  amber: '#F59E0B',
  rose: '#F43F5E',
  slate: '#a0afa1',
};

const PROVENANCE_META: Readonly<
  Record<ScientificChartPayload['provenance'], { readonly label: string; readonly tone: 'mint' | 'indigo' | 'amber' }>
> = {
  theoretical_computed: { label: 'Theoretical (Computed)', tone: 'mint' },
  user_measured: { label: 'User Measured Data', tone: 'indigo' },
  illustrative_model: { label: 'Illustrative Model', tone: 'amber' },
};

function formatTick(val: number): string {
  if (Math.abs(val) >= 1e6) return `${(val / 1e6).toPrecision(3)}M`;
  if (Math.abs(val) >= 1e3) return `${(val / 1e3).toPrecision(3)}k`;
  if (Math.abs(val) > 0 && Math.abs(val) < 1e-2) return val.toExponential(1);
  return Number(val.toPrecision(3)).toString();
}

export function ScientificChartRenderer({ title, payload, fallbackText }: ScientificChartRendererProps) {
  const width = 560;
  const height = 280;
  const pad = { top: 20, right: 24, bottom: 44, left: 58 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const allPoints = payload.series.flatMap((s) => s.points);
  const xs = allPoints.map((p) => p.x);
  const ys = allPoints.map((p) => p.y);

  const rawXMin = payload.xAxis.min ?? Math.min(...xs);
  const rawXMax = payload.xAxis.max ?? Math.max(...xs);
  const rawYMin = payload.yAxis.min ?? Math.min(...ys);
  const rawYMax = payload.yAxis.max ?? Math.max(...ys);

  const xMin = rawXMin === rawXMax ? rawXMin - 1 : rawXMin;
  const xMax = rawXMin === rawXMax ? rawXMax + 1 : rawXMax;
  const ySpanPad = rawYMin === rawYMax ? 1 : (rawYMax - rawYMin) * 0.08;
  const yMin = payload.yAxis.scale === 'log' ? Math.max(1e-12, rawYMin) : rawYMin - ySpanPad;
  const yMax = rawYMax + ySpanPad;

  const mapX = (x: number): number => {
    if (payload.xAxis.scale === 'log') {
      const lMin = Math.log10(Math.max(1e-15, xMin));
      const lMax = Math.log10(Math.max(1e-15, xMax));
      const lVal = Math.log10(Math.max(1e-15, x));
      return pad.left + ((lVal - lMin) / Math.max(1e-9, lMax - lMin)) * plotW;
    }
    return pad.left + ((x - xMin) / Math.max(1e-12, xMax - xMin)) * plotW;
  };

  const mapY = (y: number): number => {
    if (payload.yAxis.scale === 'log') {
      const lMin = Math.log10(Math.max(1e-15, yMin));
      const lMax = Math.log10(Math.max(1e-15, yMax));
      const lVal = Math.log10(Math.max(1e-15, y));
      return pad.top + plotH - ((lVal - lMin) / Math.max(1e-9, lMax - lMin)) * plotH;
    }
    return pad.top + plotH - ((y - yMin) / Math.max(1e-12, yMax - yMin)) * plotH;
  };

  const xTicks = Array.from({ length: 5 }, (_, i) => {
    const t = i / 4;
    if (payload.xAxis.scale === 'log') {
      return xMin * Math.pow(xMax / xMin, t);
    }
    return xMin + t * (xMax - xMin);
  });

  const yTicks = Array.from({ length: 5 }, (_, i) => {
    const t = i / 4;
    if (payload.yAxis.scale === 'log') {
      return yMin * Math.pow(yMax / yMin, t);
    }
    return yMin + t * (yMax - yMin);
  });

  const prov = PROVENANCE_META[payload.provenance];

  return (
    <VisualFrame
      title={title}
      categoryLabel="Scientific Chart"
      provenanceLabel={prov.label}
      provenanceTone={prov.tone}
      fallbackText={fallbackText}
      notes={payload.assumptions}
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full min-w-[320px] max-w-[680px]"
        role="img"
        aria-label={title ?? 'Scientific chart'}
      >
        <rect x={pad.left} y={pad.top} width={plotW} height={plotH} fill="#080f0c" stroke="#2a3a2e" />

        {yTicks.map((tick, idx) => {
          const py = mapY(tick);
          return (
            <g key={`y-${idx}`}>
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
          const px = mapX(tick);
          return (
            <g key={`x-${idx}`}>
              <line x1={px} y1={pad.top} x2={px} y2={pad.top + plotH} stroke="#2a3a2e" strokeDasharray="3 3" />
              <text
                x={px}
                y={pad.top + plotH + 16}
                textAnchor="middle"
                className="fill-[#a0afa1] font-mono text-[10px]"
              >
                {formatTick(tick)}
              </text>
            </g>
          );
        })}

        {payload.series.map((series, sIdx) => {
          const color = SERIES_COLORS[series.colorToken ?? (sIdx === 0 ? 'mint' : 'indigo')];
          const pointsAttr = series.points.map((pt) => `${mapX(pt.x).toFixed(2)},${mapY(pt.y).toFixed(2)}`).join(' ');
          return (
            <polyline
              key={series.id}
              fill="none"
              stroke={color}
              strokeWidth={2}
              strokeLinejoin="round"
              points={pointsAttr}
            />
          );
        })}

        {payload.annotations?.map((ann, idx) => {
          const ax = mapX(ann.x);
          const ay = mapY(ann.y);
          return (
            <g key={`ann-${idx}`}>
              <circle cx={ax} cy={ay} r={4} fill="#72cfd0" stroke="#080f0c" strokeWidth={1.5} />
              <text
                x={Math.min(pad.left + plotW - 10, ax + 8)}
                y={Math.max(pad.top + 12, ay - 8)}
                className="fill-[#e5eae1] font-mono text-[10px]"
              >
                {ann.label}
              </text>
            </g>
          );
        })}

        <text
          x={pad.left + plotW / 2}
          y={height - 6}
          textAnchor="middle"
          className="fill-[#a0afa1] font-sans text-[11px]"
        >
          {payload.xAxis.unit ? `${payload.xAxis.label} (${payload.xAxis.unit})` : payload.xAxis.label}
          {payload.xAxis.scale === 'log' ? ' [log]' : ''}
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

      {payload.series.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-3 text-xs text-[#a0afa1]">
          {payload.series.map((s, idx) => {
            const color = SERIES_COLORS[s.colorToken ?? (idx === 0 ? 'mint' : 'indigo')];
            return (
              <span key={s.id} className="inline-flex items-center gap-1.5 font-mono">
                <span className="inline-block h-2 w-4 rounded-sm" style={{ backgroundColor: color }} />
                {s.label}
              </span>
            );
          })}
        </div>
      )}
    </VisualFrame>
  );
}
