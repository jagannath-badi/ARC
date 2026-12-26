import type { ReactNode } from 'react';

export interface VisualFrameProps {
  readonly title?: string;
  readonly categoryLabel: string;
  readonly provenanceLabel?: string;
  readonly provenanceTone?: 'mint' | 'indigo' | 'amber';
  readonly fallbackText: string;
  readonly notes?: readonly string[];
  readonly children: ReactNode;
}

const PROVENANCE_STYLES: Readonly<Record<'mint' | 'indigo' | 'amber', string>> = {
  mint: 'border-[#72cfd0]/35 bg-[#72cfd0]/10 text-[#72cfd0]',
  indigo: 'border-[#647c64]/45 bg-[#647c64]/15 text-[#a2b79c]',
  amber: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
};

export function VisualFrame({
  title,
  categoryLabel,
  provenanceLabel,
  provenanceTone = 'indigo',
  fallbackText,
  notes,
  children,
}: VisualFrameProps) {
  return (
    <figure
      className="my-3 rounded-xl border border-[#2a3a2e] bg-[#0d1510]/85 p-4 text-[#e5eae1]"
      aria-label={title ? `${categoryLabel}: ${title}` : categoryLabel}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#2a3a2e] pb-2.5">
        <div className="min-w-0">
          <span className="block font-mono text-[11px] uppercase tracking-wider text-[#8a9b8c]">
            {categoryLabel}
          </span>
          {title && (
            <figcaption className="mt-0.5 text-sm font-semibold text-[#e5eae1]">
              {title}
            </figcaption>
          )}
        </div>
        {provenanceLabel && (
          <span
            className={`inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[11px] ${PROVENANCE_STYLES[provenanceTone]}`}
          >
            {provenanceLabel}
          </span>
        )}
      </div>

      <div className="w-full overflow-x-auto">{children}</div>

      {notes && notes.length > 0 && (
        <ul className="mt-3 list-disc space-y-1 border-t border-[#2a3a2e] pl-5 pt-2.5 text-xs text-[#a0afa1]">
          {notes.map((note, idx) => (
            <li key={idx}>{note}</li>
          ))}
        </ul>
      )}

      {fallbackText && (
        <details className="mt-2.5 border-t border-[#2a3a2e]/70 pt-2 text-xs text-[#a0afa1]">
          <summary className="cursor-pointer select-none font-mono text-[11px] text-[#8a9b8c] hover:text-[#e5eae1]">
            Accessible text summary
          </summary>
          <p className="mt-1.5 leading-relaxed text-[#e5eae1]/85">{fallbackText}</p>
        </details>
      )}
    </figure>
  );
}
