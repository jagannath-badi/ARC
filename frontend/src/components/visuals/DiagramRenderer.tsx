import { useId } from 'react';
import type { DiagramPayload } from '../../../shared/visualContracts';
import { computeDiagramLayout } from './diagramLayout';
import { VisualFrame } from './VisualFrame';

export interface DiagramRendererProps {
  readonly title?: string;
  readonly payload: DiagramPayload;
  readonly fallbackText: string;
}

export function DiagramRenderer({ title, payload, fallbackText }: DiagramRendererProps) {
  const layout = computeDiagramLayout(payload);
  const instanceId = useId();
  const markerId = `arrow-${payload.diagramKind}-${instanceId}`;
  const titleId = `title-${payload.diagramKind}-${instanceId}`;
  const descId = `desc-${payload.diagramKind}-${instanceId}`;
  const minReadableWidth =
    layout.width <= 360
      ? Math.min(layout.width, 260)
      : Math.min(layout.width, Math.max(320, Math.round(layout.width * 0.72)));

  return (
    <VisualFrame
      title={title}
      categoryLabel={payload.diagramKind === 'flowchart' ? 'Flowchart' : 'Block Diagram'}
      fallbackText={fallbackText}
      notes={payload.notes}
    >
      <svg
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        style={{
          maxWidth: `${Math.min(760, layout.width)}px`,
          minWidth: `${minReadableWidth}px`,
        }}
        className="mx-auto block h-auto w-full rounded-lg bg-[#080f0c]"
        role="img"
        aria-labelledby={`${titleId} ${descId}`}
      >
        <title id={titleId}>{title ?? (payload.diagramKind === 'flowchart' ? 'Flowchart' : 'Block Diagram')}</title>
        <desc id={descId}>{fallbackText}</desc>
        <defs>
          <marker
            id={markerId}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#72cfd0" />
          </marker>
        </defs>

        {/* Edges */}
        {layout.edges.map((edge) => (
          <g key={edge.id}>
            <path
              d={edge.pathD}
              fill="none"
              stroke={edge.isBackEdge ? '#a0afa1' : '#5c6f60'}
              strokeWidth={1.75}
              strokeDasharray={edge.style === 'dashed' ? '5 4' : undefined}
              markerEnd={`url(#${markerId})`}
            />
            {edge.label && (
              <g>
                <rect
                  x={edge.labelX - edge.labelWidth / 2}
                  y={edge.labelY - 9}
                  width={edge.labelWidth}
                  height={18}
                  rx={4}
                  fill="#080f0c"
                  stroke="#2a3a2e"
                  strokeWidth={1}
                />
                <text
                  x={edge.labelX}
                  y={edge.labelY + 3.5}
                  textAnchor="middle"
                  className={
                    edge.isBackEdge
                      ? 'fill-[#a0afa1] font-mono text-[10px]'
                      : 'fill-[#72cfd0] font-mono text-[10px]'
                  }
                >
                  {edge.label}
                </text>
              </g>
            )}
          </g>
        ))}

        {/* Nodes */}
        {layout.nodes.map((node) => {
          const isDecision = node.kind === 'decision';
          const isStartEnd = node.kind === 'start_end';
          const totalTextH =
            node.labelLines.length * 14 +
            (node.subtitleLines.length > 0 ? 4 + node.subtitleLines.length * 12 : 0);
          const textStartY = node.cy - totalTextH / 2 + 10.5;

          return (
            <g key={node.id}>
              {isDecision ? (
                <polygon
                  points={`${node.cx},${node.y} ${node.x + node.w},${node.cy} ${node.cx},${node.y + node.h} ${node.x},${node.cy}`}
                  fill="#141915"
                  stroke="#647c64"
                  strokeWidth={1.75}
                />
              ) : (
                <rect
                  x={node.x}
                  y={node.y}
                  width={node.w}
                  height={node.h}
                  rx={isStartEnd ? Math.min(24, node.h / 2) : 8}
                  fill="#141915"
                  stroke={node.kind === 'sum' ? '#72cfd0' : '#647c64'}
                  strokeWidth={1.5}
                />
              )}
              <text
                x={node.cx}
                y={textStartY}
                textAnchor="middle"
                className="fill-[#e5eae1] font-sans text-[11px] font-medium"
              >
                {node.labelLines.map((line, i) => (
                  <tspan key={i} x={node.cx} dy={i === 0 ? 0 : 14}>
                    {line}
                  </tspan>
                ))}
              </text>
              {node.subtitleLines.length > 0 && (
                <text
                  x={node.cx}
                  y={textStartY + node.labelLines.length * 14 + 3}
                  textAnchor="middle"
                  className="fill-[#a0afa1] font-mono text-[10px]"
                >
                  {node.subtitleLines.map((line, i) => (
                    <tspan key={i} x={node.cx} dy={i === 0 ? 0 : 12}>
                      {line}
                    </tspan>
                  ))}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </VisualFrame>
  );
}
