import { useId, useState } from 'react';
import type { EngineeringCalculatorPayload } from '../../../shared/visualContracts';
import {
  CALCULATOR_DEFINITIONS,
  evaluateInteractiveCalculator,
} from '../../../shared/scientificVisuals';
import { VisualFrame } from './VisualFrame';

export interface EngineeringCalculatorRendererProps {
  readonly title?: string;
  readonly payload: EngineeringCalculatorPayload;
  readonly fallbackText: string;
}

export function EngineeringCalculatorRenderer({
  title,
  payload,
  fallbackText,
}: EngineeringCalculatorRendererProps) {
  const instanceId = useId();
  const def = CALCULATOR_DEFINITIONS[payload.formulaId];
  const [inputs, setInputs] = useState<Record<string, string>>(() => ({
    ...payload.initialInputs,
  }));

  const hasLocalEdits = def.fields.some(
    (field) => (inputs[field.key] ?? '') !== (payload.initialInputs[field.key] ?? '')
  );

  const evaluation = evaluateInteractiveCalculator(payload.formulaId, inputs);

  return (
    <VisualFrame
      title={title ?? def.name}
      categoryLabel="Calculator"
      provenanceLabel={hasLocalEdits ? 'Locally Edited (Independent)' : 'Calculated result'}
      provenanceTone={hasLocalEdits ? 'amber' : 'mint'}
      fallbackText={fallbackText}
      notes={[...def.assumptions, ...def.limitations]}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#2a3a2e] bg-[#080f0c] px-3 py-2 font-mono text-xs text-[#72cfd0]">
          <span>{def.formulaDisplay}</span>
          {hasLocalEdits && (
            <button
              type="button"
              onClick={() => setInputs({ ...payload.initialInputs })}
              className="min-h-[28px] rounded border border-[#2a3a2e] bg-[#141915] px-2 py-0.5 text-[11px] text-[#a0afa1] hover:border-[#647c64] hover:text-[#e5eae1]"
            >
              Reset
            </button>
          )}
        </div>

        {hasLocalEdits && (
          <p className="text-xs text-amber-300">
            Locally edited values update this calculator independently and do not modify the original schematic or graph above.
          </p>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {def.fields.map((field) => {
            const inputId = `${instanceId}-${payload.formulaId}-${field.key}`;
            return (
              <div key={field.key} className="flex flex-col gap-1">
                <label htmlFor={inputId} className="text-xs font-medium text-[#a0afa1]">
                  {field.label}
                </label>
                <input
                  id={inputId}
                  type="text"
                  value={inputs[field.key] ?? ''}
                  placeholder={field.placeholder}
                  onChange={(e) =>
                    setInputs((prev) => ({
                      ...prev,
                      [field.key]: e.target.value,
                    }))
                  }
                  className="min-h-[44px] rounded-lg border border-[#2a3a2e] bg-[#141915] px-3 py-1.5 font-mono text-sm text-[#e5eae1] placeholder:text-[#8a9b8c] focus:border-[#72cfd0] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#72cfd0]/50"
                />
              </div>
            );
          })}
        </div>

        <div
          className="rounded-lg border border-[#2a3a2e] bg-[#141915] px-3.5 py-2.5"
          aria-live="polite"
        >
          {evaluation.ok ? (
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-xs uppercase tracking-wider text-[#a0afa1]">
                Computed Result
              </span>
              <span className="font-mono text-base font-semibold text-[#b9df83]">
                {evaluation.formattedValue}
              </span>
            </div>
          ) : (
            <p className="text-xs font-medium text-amber-300" role="alert">
              {evaluation.error}
            </p>
          )}
        </div>
      </div>
    </VisualFrame>
  );
}
