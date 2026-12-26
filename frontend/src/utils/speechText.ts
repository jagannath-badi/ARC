const CHUNK_LIMIT = 220;
const MATH_ON_SCREEN = 'See the mathematical expression on screen';
const LONG_TOKEN_ON_SCREEN = 'See the long token on screen';
const TEXT_ON_SCREEN = 'Study details are displayed on screen.';
const ATOM_START = '\uE000';
const ATOM_END = '\uE001';
const ATOM = /\uE000(\d+)\uE001/g;

const prefixes: Record<string, string> = {
  '': '', T: 'tera', G: 'giga', M: 'mega', k: 'kilo', c: 'centi', m: 'milli',
  µ: 'micro', μ: 'micro', u: 'micro', n: 'nano', p: 'pico', f: 'femto',
};
const units: Record<string, string> = {
  Ω: 'ohms', Ω: 'ohms', V: 'volts', A: 'amperes', F: 'farads', H: 'henries', Hz: 'hertz',
  W: 'watts', J: 'joules', C: 'coulombs', S: 'siemens', Pa: 'pascals', s: 'seconds', g: 'grams',
  L: 'liters', m: 'meters', B: 'bytes',
};
const otherUnits: Record<string, string> = {
  '°C': 'degrees Celsius', '°F': 'degrees Fahrenheit', '°': 'degrees', K: 'kelvin',
  '%': 'percent', dB: 'decibels', dBm: 'd B m', dBV: 'd B V', 'Ω/sq': 'ohms per square',
  'V/μs': 'volts per microsecond', 'V/µs': 'volts per microsecond', 'V/us': 'volts per microsecond',
  'm/s²': 'meters per second squared', 'm/s^2': 'meters per second squared', 'm/s': 'meters per second',
  'rad/s': 'radians per second', 'mol/L': 'moles per liter', bpm: 'beats per minute',
};
const abbreviations: Record<string, string> = {
  AC: 'A C', DC: 'D C', RC: 'R C', LC: 'L C', RLC: 'R L C', ADC: 'A D C', DAC: 'D A C', RMS: 'R M S',
  LED: 'L E D', BJT: 'B J T', FET: 'F E T', JFET: 'J F E T', MOSFET: 'moss-fet',
  PWM: 'P W M', PCB: 'P C B', PLL: 'P L L', LDO: 'L D O', DSP: 'D S P', THD: 'T H D', RF: 'R F',
  SNR: 'S N R', KCL: 'K C L', KVL: 'K V L', IC: 'I C',
  FFT: 'F F T', TTL: 'T T L', CMOS: 'C moss', 'op-amp': 'op amp', dB: 'decibels',
};
const greek = [
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda', 'mu',
  'nu', 'xi', 'omicron', 'pi', 'rho', 'sigma', 'tau', 'upsilon', 'phi', 'chi', 'psi', 'omega',
];
const greekSymbols = 'αβγδεζηθικλμνξοπρστυφχψω';
const greekVariants: Record<string, string> = {
  varepsilon: 'ε', vartheta: 'θ', varpi: 'π', varrho: 'ρ', varsigma: 'ς', varphi: 'φ',
};
const mathCommands: Record<string, string> = {
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡',
  times: '×', cdot: '⋅', div: '÷', pm: '±', mp: '∓', infty: '∞', implies: '⇒', to: '→',
  lt: '<', gt: '>', lvert: '|', rvert: '|', vert: '|', mid: '∣',
};
const comparisonEntities: Record<string, string> = { lt: '<', gt: '>', le: '≤', ge: '≥', ne: '≠' };
const operators: Record<string, string> = {
  '<=': 'less than or equal to', '≤': 'less than or equal to', '>=': 'greater than or equal to',
  '≥': 'greater than or equal to', '<': 'less than', '>': 'greater than', '!=': 'is not equal to',
  '≠': 'is not equal to', '=': 'equals', '==': 'equals', '≈': 'is approximately equal to',
  '≡': 'is identically equal to', '×': 'times', '⋅': 'times', '·': 'times', '÷': 'divided by',
  '+': 'plus', '-': 'minus', '−': 'minus', '–': 'minus', '±': 'plus or minus', '∓': 'minus or plus',
  '∞': 'infinity', '=>': 'implies', '⇒': 'implies', '->': 'leads to', '→': 'leads to',
};
const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const alternate = (values: string[]) => values.sort((a, b) => b.length - a.length).map(escapePattern).join('|');
const unitPattern = `(?:${alternate(Object.keys(otherUnits))}|(?:${alternate(Object.keys(prefixes).filter(Boolean))})?(?:${alternate(Object.keys(units))}))`;
const number = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const exponentMarker = '(?:[eE]|[ \\t]*[×⋅][ \\t]*10[ \\t]*\\^[ \\t]*)';
const sign = '[+−–-]?';
const quantity = new RegExp(
  `(?<![\\p{L}\\p{N}_.${ATOM_START}])(${sign}${number})(?:${exponentMarker}(${sign}\\d+))?` +
  `(?:[ \\t]*(${unitPattern}))?(?![\\p{L}\\p{N}_${ATOM_END}]|\\.\\d)`, 'gu',
);
const technicalTerms = new RegExp(`\\b(?:${alternate(Object.keys(abbreviations))})\\b`, 'g');
const mathOperators = /<=|>=|!=|==|=>|->|[≤≥≠≈≡<>=×⋅·÷±∓∞⇒→−]/g;
const comparisonOperator = '(?:<=|>=|!=|==|[<>=≤≥≠≈≡])';
const signedQuantity = `${sign}${number}(?:${exponentMarker}${sign}\\d+)?(?:[ \\t]*${unitPattern})?`;
const mathBoundary = '(?![\\p{L}\\p{N}_^/∠]|\\.\\d)';
const degreeAngle = `${sign}${number}[ \\t]*°`;
const angleSeparator = '[ \\t]*∠[ \\t]*';
const phasor = new RegExp(`(?<![\\p{L}\\p{N}_.])(${number})${angleSeparator}(${degreeAngle})${mathBoundary}`, 'gu');
const unqualifiedPhasor = new RegExp(
  `(?<![\\p{L}\\p{N}_.])${number}${angleSeparator}${sign}(?:${number}|[\\p{L}][\\p{L}\\p{N}_]*)${mathBoundary}`, 'gu',
);
const simpleOperand = `(?:${number}${angleSeparator}${degreeAngle}|${signedQuantity}(?:[ \\t]*[−–-][ \\t]*${signedQuantity})?|[\\p{L}][\\p{L}\\p{N}_]{0,15}(?:\\^[+−-]?\\d+)?)`;
const comparisons = new RegExp(
  `(?<![\\p{L}\\p{N}_])${simpleOperand}(?:[ \\t]*${comparisonOperator}[ \\t]*${simpleOperand})+${mathBoundary}`, 'gu',
);
const magnitudeExpression = new RegExp(
  `(?<!\\|)\\|([^|\\n]+)\\|(?!\\|)` +
  `(?=([ \\t]*[+−*/×⋅÷–^⁺⁻⁰¹²³⁴⁵⁶⁷⁸⁹-])?)` +
  `(?:\\^(?:\\{[^{}\\n]+\\}|\\([^()\\n]+\\)|[+−-]?\\d+|[a-zA-Z][a-zA-Z0-9]*)|[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)?` +
  `(?:[ \\t]*(?:${comparisonOperator}[ \\t]*${signedQuantity}|[+−-][ \\t]*${simpleOperand})${mathBoundary})?`, 'gu',
);
const timesTenQuantity = new RegExp(
  `(?<![\\p{L}\\p{N}_.])${sign}${number}[ \\t]*[×⋅][ \\t]*10[ \\t]*\\^[ \\t]*` +
  `(?:\\{${sign}\\d+\\}|${sign}\\d+)(?:[ \\t]*${unitPattern})?${mathBoundary}`, 'gu',
);

function unitName(symbol: string): string {
  if (Object.hasOwn(otherUnits, symbol)) return otherUnits[symbol];
  if (Object.hasOwn(units, symbol)) return units[symbol];
  return prefixes[symbol[0]] + units[symbol.slice(1)];
}

function numberWords(value: string): string {
  if (value[0] === '+') return `plus ${numberWords(value.slice(1))}`;
  if (value[0] === '-' || value[0] === '−' || value[0] === '–') return `minus ${numberWords(value.slice(1))}`;
  return value[0] === '.' ? `0${value}` : value;
}

function readGreek(symbol: string): string {
  const index = greekSymbols.indexOf(symbol.toLowerCase().replace('ς', 'σ').replace('Ω', 'ω'));
  if (index < 0) return symbol;
  const name = greek[index];
  return ` ${symbol === symbol.toUpperCase() ? 'capital ' : ''}${name} `;
}

function technicalSpeech(text: string, atom: (value: string) => string, math = false): string {
  const spoken = text.replace(math ? /(?<=\d)–(?=\d)/g : /(?<=\d)[–-](?=\d)/g, ' dash ')
    .replace(quantity, (_, value: string, exponent?: string, unit?: string) => atom(
      numberWords(value) + (exponent ? ` times ten to the power of ${numberWords(exponent)}` : '') +
      (unit ? `${exponent ? ',' : ''} ${unitName(unit)}` : ''),
    ))
    .replace(technicalTerms, term => atom(abbreviations[term]))
    .replace(/[α-ωΑ-ΩΩ]/g, readGreek)
    .replace(mathOperators, op => ` ${operators[op]} `);
  return spoken.replace(math ? /[+–-]/g : /(?<!\+)\+(?!\+)|(?<=\s)-(?=\s)/g, op => ` ${operators[op]} `);
}

const scriptBase = '[+−-]?(?:\\d+(?:\\.\\d+)?|[A-Za-zΑ-Ωα-ω][A-Za-z0-9]*)';
const script = new RegExp(`([_^])(?:\\{(${scriptBase})\\}|(${scriptBase}))`, 'g');
const superscripts = '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻';
const subscripts = '₀₁₂₃₄₅₆₇₈₉';
const readSuperscript = (digits: string) => Array.from(digits, digit => '0123456789+-'[superscripts.indexOf(digit)]).join('');
const scientificSuperscript = /([×⋅][ \t]*10)([⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g;

function readMath(source: string): string {
  if (source.length > CHUNK_LIMIT) return MATH_ON_SCREEN;
  const identity = (value: string) => value;
  let math = source.trim()
    .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]+)\}/g, '$1')
    .replace(/\\(?:left|right)(?=\s*[|()[\]\\])/g, '')
    .replace(/\\(?:[,;! ]|quad\b|qquad\b)/g, ' ')
    .replace(/\\([a-zA-Z]+)/g, (command, name: string) => {
      if (Object.hasOwn(mathCommands, name)) return mathCommands[name];
      if (Object.hasOwn(greekVariants, name)) return greekVariants[name];
      const index = greek.indexOf(name.toLowerCase());
      if (index < 0) return command;
      return name === name.toLowerCase() ? greekSymbols[index] : greekSymbols[index].toUpperCase();
    })
    .replace(scientificSuperscript, (_, base, power) => `${base}^${readSuperscript(power)}`);
  // Keep grouped operands explicit. Nested TeX commands and unfamiliar constructs are read from the display.
  math = math.replace(/\\frac\{([^{}\\]+)\}\{([^{}\\]+)\}/g,
    (_, numerator: string, denominator: string) => ` fraction, numerator ${numerator}, denominator ${denominator}, end fraction `)
    .replace(/\\sqrt\{([^{}\\]+)\}/g, ' square root of $1, end root ')
    .replace(/(?<=\d)\s*[×⋅]\s*10\s*\^\s*(?:\{([+−-]?\d+)\}|([+−-]?\d+))/g,
      (_, braced, unbraced) => `e${braced ?? unbraced}`)
    .replace(/[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, digits => `^${readSuperscript(digits)}`)
    .replace(/[₀-₉]+/g, digits => '_' + Array.from(digits, digit => subscripts.indexOf(digit)).join(''))
    .replace(script, (_, kind: string, braced?: string, unbraced?: string) => {
      const value = braced ?? unbraced ?? '';
      return kind === '_' ? ` sub ${numberWords(value)} ` : ` to the power of ${numberWords(value)} `;
    })
    .replace(/([A-Za-z])\(\s*([A-Za-z0-9Α-Ωα-ωΩ]+)\s*\)/g, '$1 of $2')
    .replace(/\|([^|]+)\|[ \t]*(?=[+−-]|to the power of )/g, ' magnitude of $1, end magnitude, ')
    .replace(/\|([^|]+)\|/g, ' magnitude of $1, end magnitude ')
    .replace(phasor, '$1 at an angle of $2');
  if (!math || /[^\p{L}\p{N}\s+−–\-<>=.!?,×⋅·÷/±∓≤≥≠≈≡∞⇒→%°µ]/u.test(math)) return MATH_ON_SCREEN;
  return technicalSpeech(math, identity, true).replace(/\//g, ' divided by ').replace(/\s+/g, ' ').replace(/ +,/g, ',').trim();
}

function proseLines(raw: string): string {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const output: string[] = [];
  const tableDivider = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const end = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      while (++index < lines.length && !end.test(lines[index])) { /* Skip fenced code. */ }
      output.push('', 'See the code on screen.', '');
    } else if (line.includes('|') && tableDivider.test(lines[index + 1] ?? '')) {
      index++;
      while (lines[index + 1]?.includes('|') && !/^\s*\|[^|]+\|\s*(?:[=<>≤≥]|$)/.test(lines[index + 1])) index++;
      output.push('', 'See the table on screen.', '');
    } else if (/^ {0,3}#{1,6}[ \t]+/.test(line)) {
      output.push('', line, '');
    } else if (/^ {0,3}(?:[-*+>]|\d+\.)[ \t]+/.test(line)) {
      output.push('', line);
    } else if (!/^\s*\[\^[^\]]+\]:/.test(line)) {
      output.push(line);
    }
  }
  return output.join('\n');
}

function speechParts(raw: string): string[] {
  const atoms: string[] = [];
  const atom = (value: string) => `${ATOM_START}${atoms.push(value) - 1}${ATOM_END}`;
  const mathAtom = (source: string) => {
    const spoken = readMath(source);
    return atom(spoken.length >= CHUNK_LIMIT ? MATH_ON_SCREEN : spoken);
  };
  let text = proseLines(raw.replace(/[\u00A0\u2009\u202F\uE000\uE001]/g, ' '))
    .replace(/`+([^`\n]+)`+/g, (_, code: string) => atom(
      /^[\p{L}\d]{1,12}(?:_[\p{L}\d]{1,12})?$/u.test(code) ? readMath(code) : 'See the inline code on screen',
    ))
    .replace(/\\\[([\s\S]*?)\\\]|\\\(([\s\S]*?)\\\)|\$\$([\s\S]*?)\$\$|(?<![\w$])\$(?!\s)([^$\n]+?)\$(?![\d$])/g,
      (_, display?: string, inline?: string, dollars?: string, dollar?: string) => mathAtom(display ?? inline ?? dollars ?? dollar ?? ''))
    .replace(/\$\$[^]*$|\\[([][^]*$/g, () => atom(MATH_ON_SCREEN))
    .replace(magnitudeExpression,
      (expression, magnitude: string, continuation?: string) => {
        const spoken = readMath(expression);
        if (spoken.length >= CHUNK_LIMIT) return atom(MATH_ON_SCREEN);
        const simple = /^\s*[\p{L}\p{N}_]+(?:\([\p{L}\p{N}]+\))?\s*$/u.test(magnitude);
        return atom(simple && !continuation ? spoken.replace(/, end magnitude(?= |$)/, '') : spoken);
      })
    .replace(/^ {0,3}(?:#{1,6}[ \t]+|>[ \t]+|[-*+][ \t]+)/gm, '')
    .replace(/^ {0,3}(\d+)\.[ \t]+/gm, 'Step $1: ')
    .replace(/!\[([^\]\n]*)\]\([^\s)]+\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\((?:[^\s()]|\([^\s()]*\))+\)/g, '$1')
    .replace(/\[\^[\w-]+\]|(?<=[.!?])[ \t]*\[\d+(?:[ \t]*,[ \t]*\d+)*\](?=[ \t]*(?:\n|$))/g, '')
    .replace(/<https?:\/\/[^>\s]+>|https?:\/\/[^\s<>)]+[^\s<>).,!?:;]/g, ' ')
    .replace(/<(em|strong|b|i|span)>([^<>]*)<\/\1>|<br\s*\/\s*>/gi, '$2')
    .replace(/&(lt|gt|le|ge|ne);/g, (_, entity: string) => comparisonEntities[entity])
    .replace(/~~[^~\n]+~~/g, 'See the crossed out text on screen')
    .replace(/\*\*([^*\n]+)\*\*|(?<!\w)__([^_\n]+)__(?!\w)|(?<!\w)\*([^*\n]+)\*(?!\w)|(?<!\w)_([^_\n]+)_(?!\w)/g,
      (_, bold, underline, italic, emphasis) => bold ?? underline ?? italic ?? emphasis)
    .replace(scientificSuperscript, (_, base, power) => `${base}^${readSuperscript(power)}`)
    .replace(comparisons, mathAtom)
    .replace(phasor, mathAtom)
    .replace(unqualifiedPhasor, () => atom(MATH_ON_SCREEN))
    .replace(timesTenQuantity, mathAtom)
    .replace(/(?<![\p{L}\p{N}_/])(?:[A-Za-zΑ-Ωα-ω]|\d+(?:\.\d+)?)(?:\^\{[+−-]?\d+\}|\^[+−-]?\d+|[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+|[₀-₉]+)(?![\p{L}\p{N}_])/gu, mathAtom)
    .replace(/(?<![\p{L}\p{N}_])([A-Za-zΑ-Ωα-ω])([_^])(?:\{[A-Za-z0-9]+\}|[A-Za-z0-9]+)(?![\p{L}\p{N}_])/gu, mathAtom)
    .replace(/(?<![\w-])\\[a-zA-Z]+[^\n.!?]*/g, mathAtom)
    .replace(/\|\|[^|\n]+\|\|/g, () => atom(MATH_ON_SCREEN))
    .replace(/\|\||\|/g, bars => bars.length === 2 ? ' double vertical bar ' : ' vertical bar ');

  text = technicalSpeech(text, atom)
    .split(/\n[ \t]*\n/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean)
    .map(line => /[.!?:;,]$/.test(line) ? line : `${line}.`).join(' ')
    .replace(/[ \t]+/g, ' ').trim() || TEXT_ON_SCREEN;

  // Tokenize before expanding the protected phrases so chunks never bisect a quantity or supported formula.
  return text.split(' ').map(word => word.replace(ATOM, (_, index: string) => atoms[Number(index)]));
}

export function cleanTextForSpeech(raw: string): string {
  return speechParts(raw).join(' ');
}

function chunkSpeech(parts: string[], maxChunkLen: number): string[] {
  const limit = Number.isFinite(maxChunkLen) ? Math.max(1, Math.min(CHUNK_LIMIT, Math.floor(maxChunkLen))) : CHUNK_LIMIT;
  const chunks: string[] = [];
  let pending: string[] = [];
  let length = 0;
  let sentenceEnd = 0;
  for (const part of parts) {
    const value = part.length <= limit ? part : LONG_TOKEN_ON_SCREEN.length < limit ? `${LONG_TOKEN_ON_SCREEN}.` : '…';
    while (length + value.length + (pending.length ? 1 : 0) > limit) {
      chunks.push(pending.splice(0, sentenceEnd || pending.length).join(' '));
      length = pending.join(' ').length;
      sentenceEnd = 0;
    }
    length += value.length + (pending.length ? 1 : 0);
    pending.push(value);
    if (/[.!?;]$/.test(value) && !/^(?:[A-Za-z]|e\.g|i\.e|etc)\.$/i.test(value)) sentenceEnd = pending.length;
  }
  if (pending.length) chunks.push(pending.join(' '));
  return chunks;
}

export function splitIntoSpeechChunks(text: string, maxChunkLen = CHUNK_LIMIT): string[] {
  return chunkSpeech(text.trim().split(/\s+/).filter(Boolean), maxChunkLen);
}

export function prepareSpeech(raw: string): string[] {
  return chunkSpeech(speechParts(raw), CHUNK_LIMIT);
}
