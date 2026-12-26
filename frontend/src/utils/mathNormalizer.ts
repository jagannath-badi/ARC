import type { ResponseNotice } from '../../shared/contracts';

/**
 * ARC Academic Workbench — Mathematical & Presentation Normalization Engine
 *
 * Implements context-aware normalization for Markdown, LaTeX mathematics, technical identifiers,
 * ordered lists, and streaming-safe presentation without altering technical values or code blocks.
 */

export interface MathNormalizerOptions {
  isStreaming?: boolean;
}

/**
 * Common technical engineering subscript prefixes that should be protected from
 * Markdown italics corruption in plain prose (outside code blocks and math).
 */
const TECHNICAL_SUBSCRIPT_REGEX =
  /\b([VIRCPLTfXZ]|Vdo|Rth|Tj|Tamb|Pd|Av|f_c|beta|gamma|omega)_([a-zA-Z0-9]+)\b/g;

/**
 * Known standalone engineering variables that often appear without math delimiters
 * and get corrupted by Markdown underscore italics.
 */
const COMMON_ENGINEERING_VARIABLES = new Set([
  'V_in',
  'V_out',
  'V_CC',
  'V_EE',
  'V_DD',
  'V_SS',
  'V_BE',
  'V_CE',
  'V_CB',
  'V_th',
  'V_ref',
  'V_do',
  'V_avg',
  'V_rms',
  'V_p',
  'V_pp',
  'R_E',
  'R_E1',
  'R_E2',
  'R_C',
  'R_B',
  'R_1',
  'R_2',
  'R_th',
  'R_L',
  'R_in',
  'R_out',
  'I_C',
  'I_B',
  'I_E',
  'I_D',
  'I_S',
  'I_out',
  'I_in',
  'C_in',
  'C_out',
  'C_1',
  'C_2',
  'C_L',
  'C_c',
  'T_j',
  'T_amb',
  'P_d',
  'f_c',
  'f_s',
  'A_v',
  'g_m',
  'r_d',
  'r_pi',
  'r_o',
]);

/**
 * Cleans Markdown bold markers inside LaTeX math blocks without destroying mathematical symbols.
 * Example: $$**V_{out}** = 5.30\text{ V}$$ -> $$\mathbf{V_{out}} = 5.30\text{ V}$$
 */
export function sanitizeMathBoldMarkers(mathText: string): string {
  if (!mathText) return '';
  // Replace **content** inside math with \mathbf{content}
  return mathText.replace(/\*\*([^*]+)\*\*/g, (_match, inner) => {
    const trimmed = inner.trim();
    if (!trimmed) return '';
    return `\\mathbf{${trimmed}}`;
  });
}

/**
 * Normalizes LaTeX math delimiters outside fenced code blocks and inline code spans.
 */
export function normalizeLatexDelimiters(text: string, options: MathNormalizerOptions = {}): string {
  if (!text) return '';

  // 1. Convert \[ ... \] to $$ ... $$ display math blocks
  // Also cleanly handles trailing punctuation attached immediately after \]
  text = text.replace(/\\\[([\s\S]*?)\\\]([.,;:]?)/g, (_m, eq, punct) => {
    const p = punct ? ` \\text{${punct}}` : '';
    const cleanEq = sanitizeMathBoldMarkers(eq.trim());
    return `\n\n$$\n${cleanEq}${p}\n$$\n\n`;
  });

  // 2. Convert \( ... \) to $ ... $ inline math expressions
  text = text.replace(/\\\(([\s\S]*?)\\\)/g, (_m, eq) => {
    const cleanEq = sanitizeMathBoldMarkers(eq.trim());
    return `$${cleanEq}$`;
  });

  // 3. Fix bold markers immediately wrapping math: **$X$** or $**X**$
  // In $**X**$, pull bold outside or convert to \mathbf
  text = text.replace(/\$\*\*([^*]+)\*\*\$/g, (_m, inner) => {
    return `**$${inner.trim()}$**`;
  });

  // Inside existing $$ ... $$ display math blocks, sanitize bold markers
  // Preserve single-line display math on a single line so list items are not split
  text = text.replace(/\$\$([\s\S]*?)\$\$/g, (_m, inner) => {
    const sanitized = sanitizeMathBoldMarkers(inner.trim());
    if (!inner.includes('\n')) {
      return `$$${sanitized}$$`;
    }
    return `$$\n${sanitized}\n$$`;
  });

  // Inside existing $ ... $ inline math blocks, sanitize bold markers
  text = text.replace(/(?<!\$)\$([^$\n]+)\$(?!\$)/g, (_m, inner) => {
    if (inner.includes('**')) {
      return `$${sanitizeMathBoldMarkers(inner.trim())}$`;
    }
    return `$${inner}$`;
  });

  // 4. Convert stray '[' and ']' on their own lines enclosing LaTeX math
  // (addresses LLMs emitting raw square brackets without backslashes for display equations)
  text = text.replace(/(?:^|\n)[ \t]*\[[ \t]*\n([\s\S]*?\\[a-zA-Z][\s\S]*?)\n[ \t]*\][ \t]*(?=\n|$)/g, (_m, eq) => {
    return `\n\n$$\n${sanitizeMathBoldMarkers(eq.trim())}\n$$\n\n`;
  });

  // 5. Wrap standalone LaTeX environments that are not already enclosed in $$
  // Environments: aligned, align, align*, equation, equation*, gather, gather*, matrix, pmatrix, bmatrix, vmatrix, Bmatrix, Vmatrix, cases
  const envRegex = /(?:^|\n)[ \t]*(\\begin\{(?:aligned|align\*?|equation\*?|gather\*?|pmatrix|bmatrix|vmatrix|Bmatrix|Vmatrix|matrix|cases)\}[\s\S]*?\\end\{(?:aligned|align\*?|equation\*?|gather\*?|pmatrix|bmatrix|vmatrix|Bmatrix|Vmatrix|matrix|cases)\})[ \t]*(?=\n|$)/g;

  text = text.replace(envRegex, (fullMatch, envBlock, offset, src) => {
    const before = src.slice(0, offset);
    const doubleDollarCount = (before.match(/\$\$/g) || []).length;
    if (doubleDollarCount % 2 === 1) {
      return fullMatch;
    }
    return `\n\n$$\n${envBlock.trim()}\n$$\n\n`;
  });

  // 6. Repair unmatched closing $$ where opening $$ was omitted (Defect F1)
  // e.g.: "= \frac{15.90\ \text{V}}{3}=5.30\ \text{V}$$ **Average output voltage = 5.30 V.**"
  text = repairUnmatchedDisplayDelimiters(text);

  // 7. Streaming-Safe Trailing Math Handling (Defect F5)
  if (options.isStreaming) {
    text = handleStreamingTrailingMath(text);
  }

  return text;
}

/**
 * Detects and repairs lines where an equation ends with $$ but is missing the opening $$
 * causing delimiter parity inversion and corrupting subsequent bold prose.
 */
function repairUnmatchedDisplayDelimiters(text: string): string {
  // Check if double dollar count is odd
  const doubleDollars = text.match(/\$\$/g);
  if (!doubleDollars || doubleDollars.length % 2 === 0) {
    return text;
  }

  // Look for lines that end with $$ and contain explicit math macros (\frac, \text, \sqrt, \sum, \int)
  // but lack an opening $$ on that line or block
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineDoubleDollars = (line.match(/\$\$/g) || []).length;

    if (lineDoubleDollars === 1 && line.includes('$$')) {
      const idx = line.indexOf('$$');
      const beforeDollar = line.slice(0, idx);

      // If the part before $$ contains math symbols/commands like = \frac or \text
      if (
        /^\s*(?:[=~]|V_|\w+\s*=|\b[a-zA-Z]\s*=)?\s*\\[a-zA-Z]/.test(beforeDollar) ||
        beforeDollar.includes('\\frac') ||
        beforeDollar.includes('\\text') ||
        beforeDollar.includes('\\sqrt')
      ) {
        // Prepend opening $$ to this equation line
        const trimmedBefore = beforeDollar.trim();
        lines[i] = `$$\n${trimmedBefore}\n$$` + line.slice(idx + 2);
        break; // Fixed parity
      }
    }
  }

  return lines.join('\n');
}

/**
 * During SSE streaming, prevents incomplete trailing math from throwing parse errors.
 */
function handleStreamingTrailingMath(text: string): string {
  // Check for trailing unclosed $$
  const doubleDollarCount = (text.match(/\$\$/g) || []).length;
  if (doubleDollarCount % 2 === 1) {
    const lastIdx = text.lastIndexOf('$$');
    const tailMath = text.slice(lastIdx + 2).trim();

    // Check if tail has incomplete macros like split \frac or unclosed {
    const openBraces = (tailMath.match(/\{/g) || []).length;
    const closeBraces = (tailMath.match(/\}/g) || []).length;
    const endsWithBackslash = /\\(?:[a-zA-Z]+)?$/.test(tailMath);

    if (openBraces > closeBraces || endsWithBackslash || tailMath.endsWith('=')) {
      // Math is currently incomplete mid-stream: balance braces and close $$ temporarily
      let balanced = tailMath;
      for (let b = 0; b < openBraces - closeBraces; b++) {
        balanced += '}';
      }
      if (endsWithBackslash) {
        balanced = balanced.replace(/\\(?:[a-zA-Z]+)?$/, '');
      }
      return text.slice(0, lastIdx) + `$$\n${balanced}\n$$`;
    } else {
      // Balanced content, close temporarily
      return text + '\n$$';
    }
  }

  // Check for trailing unclosed inline $
  const singleDollarCount = (text.replace(/\$\$/g, '').match(/\$/g) || []).length;
  if (singleDollarCount % 2 === 1) {
    const lastIdx = text.lastIndexOf('$');
    const tailMath = text.slice(lastIdx + 1).trim();

    const openBraces = (tailMath.match(/\{/g) || []).length;
    const closeBraces = (tailMath.match(/\}/g) || []).length;
    const endsWithBackslash = /\\(?:[a-zA-Z]+)?$/.test(tailMath);

    if (openBraces > closeBraces || endsWithBackslash || tailMath.endsWith('=')) {
      let balanced = tailMath;
      for (let b = 0; b < openBraces - closeBraces; b++) {
        balanced += '}';
      }
      if (endsWithBackslash) {
        balanced = balanced.replace(/\\(?:[a-zA-Z]+)?$/, '');
      }
      return text.slice(0, lastIdx) + `$${balanced}$`;
    } else {
      return text + '$';
    }
  }

  return text;
}

/**
 * Escapes unescaped vertical bars inside inline math ($...$) on GFM table lines
 * by converting them to LaTeX \vert / \Vert commands (which contain no `|` character).
 * Preserves table column delimiters, separator rows, and code spans.
 */
export function normalizeTableMathPipes(text: string): string {
  if (!text || !text.includes('|')) return text;

  const lines = text.split('\n');
  const separatorRegex = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
  const isTableLine = new Array<boolean>(lines.length).fill(false);

  for (let i = 0; i < lines.length; i++) {
    if (!separatorRegex.test(lines[i]!)) continue;
    isTableLine[i] = true;

    // Mark contiguous header row(s) above separator
    for (let up = i - 1; up >= 0; up--) {
      const candidate = lines[up]!;
      if (!candidate.trim() || !candidate.includes('|')) break;
      isTableLine[up] = true;
    }

    // Mark contiguous body row(s) below separator
    for (let down = i + 1; down < lines.length; down++) {
      const candidate = lines[down]!;
      if (!candidate.trim() || !candidate.includes('|')) break;
      isTableLine[down] = true;
    }
  }

  for (let i = 0; i < lines.length; i++) {
    if (!isTableLine[i] || separatorRegex.test(lines[i]!)) continue;
    lines[i] = lines[i]!.replace(/(?<![\\$])\$([^$\n]+)(?<!\\)\$(?!\$)/g, (_match, inner: string) => {
      if (!inner.includes('|')) return `$${inner}$`;
      let normalized = inner.replace(/\\\|/g, (_m, offset: number, src: string) => {
        const nextChar = src[offset + 2] ?? '';
        return /[a-zA-Z]/.test(nextChar) ? '\\Vert ' : '\\Vert';
      });
      normalized = normalized.replace(/\|\|/g, (_m, offset: number, src: string) => {
        const nextChar = src[offset + 2] ?? '';
        return /[a-zA-Z]/.test(nextChar) ? '\\Vert ' : '\\Vert';
      });
      normalized = normalized.replace(/\|/g, (_m, offset: number, src: string) => {
        const nextChar = src[offset + 1] ?? '';
        return /[a-zA-Z]/.test(nextChar) ? '\\vert ' : '\\vert';
      });
      return `$${normalized}$`;
    });
  }

  return lines.join('\n');
}

/**
 * Escapes isolated underscores in technical variable subscripts in prose so they
 * are not corrupted into Markdown italics while preserving code and math intact.
 */
export function protectTechnicalSubscripts(prose: string): string {
  if (!prose) return '';

  // 1. Protect common engineering variables (V_in, V_CC, R_E1, etc.)
  for (const v of COMMON_ENGINEERING_VARIABLES) {
    const escaped = v.replace('_', '\\_');
    const regex = new RegExp(`\\b${v}\\b`, 'g');
    prose = prose.replace(regex, escaped);
  }

  // 2. Protect general subscript patterns (V_..., I_..., R_...)
  prose = prose.replace(TECHNICAL_SUBSCRIPT_REGEX, (match, prefix, sub) => {
    // If already escaped, skip
    if (match.includes('\\_')) return match;
    return `${prefix}\\_${sub}`;
  });

  return prose;
}

/**
 * Escapes bare prose currency amounts (e.g. "$50", "$1,250.50", "$10k") with a backslash
 * so remark-math's single-dollar inline math parser does not pair them across prose or
 * table columns, while leaving valid inline math ($5$, $50\ \Omega$, $3 + 4 = 7$, $10^{-3}$)
 * and display math ($$...$$) untouched.
 */
const MATH_AFTER_NUMBER_REGEX =
  /^\s*(?:\\[a-zA-Z]+|[\^_+\-*/=<>×·±≈≤≥]|(?:V|mV|kV|A|mA|µA|μA|Ω|kΩ|MΩ|mΩ|Hz|kHz|MHz|GHz|F|µF|μF|nF|pF|H|mH|µH|dB|W|mW|kW|K|s|ms|µs|ns|°C)\s*\$)/;

export function escapeCurrencyDollars(text: string): string {
  if (!text || !text.includes('$')) return text;

  // Skip display math blocks ($$...$$) entirely so equations inside them are untouched.
  const segments = text.split(/(\$\$[\s\S]*?\$\$)/g);
  for (let i = 0; i < segments.length; i += 2) {
    const seg = segments[i];
    if (!seg || !seg.includes('$')) continue;

    segments[i] = seg.replace(
      /(^|[\s([{~—–:;,\-+])\$(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d+)?)([kKMBT]?)(?=$|[\s.,;:!?)\]}—–|])/g,
      (fullMatch, prefix: string, digits: string, suffix: string, offset: number, src: string) => {
        const afterIndex = offset + fullMatch.length;
        const restOfLine = src.slice(afterIndex).split('\n', 1)[0] ?? '';
        // Do not escape numbers followed by LaTeX commands, math operators, or unit+closing-$.
        if (MATH_AFTER_NUMBER_REGEX.test(restOfLine)) {
          return fullMatch;
        }
        return `${prefix}\\$${digits}${suffix}`;
      }
    );
  }
  return segments.join('');
}

/**
 * Normalizes full assistant response prose before Markdown & KaTeX AST compilation.
 * - Extracts and protects code blocks and inline code
 * - Preserves list indentation (nested lists)
 * - Normalizes LaTeX delimiters
 * - Protects technical subscripts from italics corruption
 * - Restores code blocks intact
 */
export function normalizeProseContent(raw: string, options: MathNormalizerOptions = {}): string {
  if (!raw) return '';

  // 1. Extract and protect fenced code blocks
  const codeBlocks: string[] = [];
  let tokenized = raw.replace(/```[\s\S]*?(?:```|$)/g, (match) => {
    const placeholder = `@@ARC_CODE_BLOCK_${codeBlocks.length}@@`;
    codeBlocks.push(match);
    return placeholder;
  });

  // 2. Extract and protect inline code spans
  const inlineCodes: string[] = [];
  tokenized = tokenized.replace(/`[^`\n]+`/g, (match) => {
    const placeholder = `@@ARC_INLINE_CODE_${inlineCodes.length}@@`;
    inlineCodes.push(match);
    return placeholder;
  });

  // 3. Process prose segments and normalize list indentation
  const lines = tokenized.replace(/\r\n/g, '\n').split('\n');
  const processedLines: string[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    let line = lines[idx]!;

    // Collapse 3+ non-leading spaces into double space, preserving leading indentation for lists
    const leadingWhitespaceMatch = line.match(/^([ \t]+)/);
    const leadingWhitespace = leadingWhitespaceMatch ? leadingWhitespaceMatch[1] : '';
    const content = line.slice(leadingWhitespace.length);
    const cleanedContent = content.replace(/[^\S\n]{3,}/g, '  ');
    line = leadingWhitespace + cleanedContent;

    processedLines.push(line);
  }

  let processed = processedLines.join('\n');

  // Collapse 3+ blank lines into double newline
  processed = processed.replace(/\n{3,}/g, '\n\n');

  // 4. Normalize LaTeX delimiters (display $$, inline $, environments, bold inside math)
  processed = normalizeLatexDelimiters(processed, options);

  // 4b. Escape bare currency dollar amounts in prose so remark-math does not pair them as math
  // and normalizeTableMathPipes cannot pair "$50 | $" across GFM table cell borders.
  processed = escapeCurrencyDollars(processed);

  // 4c. Normalize unescaped vertical bars inside inline math within GFM table rows
  // so remark-gfm does not split magnitude/absolute-value/conditional math across columns.
  processed = normalizeTableMathPipes(processed);

  // 5. Protect technical subscripts ONLY in prose outside math delimiters
  const mathSegments = processed.split(/(\$\$[\s\S]*?\$\$|(?<!\\)\$[^$\n]+(?<!\\)\$)/g);
  for (let i = 0; i < mathSegments.length; i += 2) {
    if (mathSegments[i]) {
      mathSegments[i] = protectTechnicalSubscripts(mathSegments[i]!);
    }
  }
  processed = mathSegments.join('');

  // 6. Restore inline code spans
  for (let i = 0; i < inlineCodes.length; i++) {
    processed = processed.replace(`@@ARC_INLINE_CODE_${i}@@`, () => inlineCodes[i]!);
  }

  // 7. Restore fenced code blocks
  for (let i = 0; i < codeBlocks.length; i++) {
    processed = processed.replace(`@@ARC_CODE_BLOCK_${i}@@`, () => codeBlocks[i]!);
  }

  return processed;
}

/**
 * Removes duplicated `> **Correction:** <message>` markdown blockquotes from
 * rendered prose when an identical `correction` notice is already present in
 * structured `notices`, leaving one visible presentation channel while keeping
 * persisted/legacy prose intact.
 */
export function stripDuplicatedCorrectionNotices(
  content: string,
  notices: readonly ResponseNotice[]
): string {
  if (!content || notices.length === 0) return content;
  let result = content;
  for (const notice of notices) {
    if (notice.kind !== 'correction') continue;
    const msg = notice.message.trim();
    if (!msg) continue;
    const escaped = msg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(`(?:\\n\\s*)*>\\s*\\*\\*Correction:\\*\\*\\s*${escaped}`, 'g'), '');
  }
  return result.trim();
}
