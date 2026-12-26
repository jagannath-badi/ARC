import type { ComparisonCardPayload } from '../../../shared/visualContracts';
import { VisualFrame } from './VisualFrame';

export interface ComparisonCardRendererProps {
  readonly title?: string;
  readonly payload: ComparisonCardPayload;
  readonly fallbackText: string;
}

export function ComparisonCardRenderer({
  title,
  payload,
  fallbackText,
}: ComparisonCardRendererProps) {
  return (
    <VisualFrame
      title={title}
      categoryLabel="Engineering Comparison"
      fallbackText={fallbackText}
      notes={payload.caveats}
    >
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-[#2a3a2e] bg-[#141915]">
            <th className="px-3 py-2 font-mono font-semibold text-[#a0afa1]">Criterion</th>
            {payload.columns.map((col, idx) => (
              <th key={idx} className="px-3 py-2 font-semibold text-[#e5eae1]">
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[#2a3a2e]">
          {payload.rows.map((row, rIdx) => (
            <tr key={rIdx} className="hover:bg-[#18251c]/55">
              <td className="px-3 py-2 font-medium text-[#a0afa1]">{row.criterion}</td>
              {row.values.map((val, cIdx) => (
                <td key={cIdx} className="px-3 py-2 text-[#e5eae1]">
                  {val}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </VisualFrame>
  );
}
