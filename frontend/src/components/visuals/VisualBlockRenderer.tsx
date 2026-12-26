import { Component, type ErrorInfo, type ReactNode } from 'react';
import type { StructuredResponseBlock } from '../../../shared/contracts';
import {
  validateStructuredBlock,
  type CircuitDiagramPayload,
  type ComparisonCardPayload,
  type DiagramPayload,
  type EngineeringCalculatorPayload,
  type ScientificChartPayload,
  type SignalWaveformPayload,
} from '../../../shared/visualContracts';
import { CircuitDiagramRenderer } from './CircuitDiagramRenderer';
import { ComparisonCardRenderer } from './ComparisonCardRenderer';
import { DiagramRenderer } from './DiagramRenderer';
import { EngineeringCalculatorRenderer } from './EngineeringCalculatorRenderer';
import { ScientificChartRenderer } from './ScientificChartRenderer';
import { SignalWaveformRenderer } from './SignalWaveformRenderer';

export interface VisualBlockRendererProps {
  readonly block: StructuredResponseBlock;
}

interface VisualErrorBoundaryProps {
  readonly blockId: string;
  readonly fallbackText: string;
  readonly title?: string;
  readonly children: ReactNode;
}

interface VisualErrorBoundaryState {
  readonly hasError: boolean;
}

class VisualErrorBoundary extends Component<VisualErrorBoundaryProps, VisualErrorBoundaryState> {
  override state: VisualErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): VisualErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Contained render failure; fallback text is displayed to the user.
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div
          role="status"
          className="my-2 rounded-lg border border-amber-500/40 bg-[#0B0D1D] p-3 text-sm text-[#CBD5E1]"
        >
          {this.props.title && (
            <p className="mb-1 font-semibold text-[#F4F6FB]">{this.props.title}</p>
          )}
          <p className="leading-relaxed">
            {this.props.fallbackText || 'Visual diagram could not be rendered.'}
          </p>
          <p className="mt-1.5 text-xs text-amber-300">
            Visual rendering failed; showing text summary.
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * Trusted dispatcher for validated Phase 5 visual blocks.
 * Never executes arbitrary markup; degrades safely to fallbackText if validation or rendering fails.
 */
export function VisualBlockRenderer({ block }: VisualBlockRendererProps) {
  const validation = validateStructuredBlock(block);
  if (!validation.ok) {
    return (
      <div className="my-2 rounded-lg border border-[#2a3a2e] bg-[#0d1510]/85 p-3 text-sm text-[#a0afa1]">
        {block.fallbackText}
      </div>
    );
  }

  const valid = validation.block;
  const renderContent = () => {
    switch (valid.category) {
      case 'scientific_chart':
        return (
          <ScientificChartRenderer
            title={valid.title}
            payload={valid.payload as unknown as ScientificChartPayload}
            fallbackText={valid.fallbackText}
          />
        );
      case 'signal_waveform':
        return (
          <SignalWaveformRenderer
            title={valid.title}
            payload={valid.payload as unknown as SignalWaveformPayload}
            fallbackText={valid.fallbackText}
          />
        );
      case 'engineering_calculator':
        return (
          <EngineeringCalculatorRenderer
            title={valid.title}
            payload={valid.payload as unknown as EngineeringCalculatorPayload}
            fallbackText={valid.fallbackText}
          />
        );
      case 'circuit_diagram':
        return (
          <CircuitDiagramRenderer
            title={valid.title}
            payload={valid.payload as unknown as CircuitDiagramPayload}
            fallbackText={valid.fallbackText}
          />
        );
      case 'block_diagram':
      case 'flowchart':
        return (
          <DiagramRenderer
            title={valid.title}
            payload={valid.payload as unknown as DiagramPayload}
            fallbackText={valid.fallbackText}
          />
        );
      case 'comparison_card':
        return (
          <ComparisonCardRenderer
            title={valid.title}
            payload={valid.payload as unknown as ComparisonCardPayload}
            fallbackText={valid.fallbackText}
          />
        );
      default:
        return (
          <div className="my-2 rounded-lg border border-[#1B2042] bg-[#0B0D1D] p-3 text-sm text-[#94A3B8]">
            {valid.fallbackText}
          </div>
        );
    }
  };

  return (
    <VisualErrorBoundary key={valid.id} blockId={valid.id} fallbackText={valid.fallbackText} title={valid.title}>
      {renderContent()}
    </VisualErrorBoundary>
  );
}
