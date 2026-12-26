import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkRehype from 'remark-rehype';
import rehypeKatex from 'rehype-katex';
import {
  normalizeProseContent,
  normalizeTableMathPipes,
  stripDuplicatedCorrectionNotices,
} from '../src/utils/mathNormalizer.ts';

const markdownProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkRehype)
  .use(rehypeKatex, { throwOnError: false, strict: false });

test('Stage B.1: GFM tables with inline math vertical bars produce valid table AST and KaTeX output', async () => {
  const raw = [
    '| Frequency $f$ | Magnitude $|H(j\\omega)|$ | Conditional $P(A|B)$ | Norm $\\|x\\|$ |',
    '| --- | --- | --- | --- |',
    '| $f_c = 4.82\\text{ kHz}$ | $|H(j\\omega)| = 0.707$ | $P(A|B) = 0.5$ | $\\|x\\|_2 = 1$ |',
    '| $10 f_c$ | $\\det|A| = 0.1$ | $|x| \\le 1$ | $||y|| = 2$ |',
  ].join('\n');

  const normalized = normalizeProseContent(raw);
  const mdast = markdownProcessor.parse(normalized);
  assert.equal(mdast.children.length, 1);
  assert.equal(mdast.children[0]?.type, 'table');

  const hast = await markdownProcessor.run(mdast);
  const serialized = JSON.stringify(hast);
  const thCount = (serialized.match(/"tagName":"th"/g) ?? []).length;
  const tdCount = (serialized.match(/"tagName":"td"/g) ?? []).length;

  assert.equal(thCount, 4);
  assert.equal(tdCount, 8);
  assert.ok(serialized.includes('katex'), 'Expected KaTeX output inside table cells');
  assert.ok(!serialized.includes('katex-error'), 'Did not expect KaTeX parse errors');
});

test('Stage B.1: normalizeTableMathPipes preserves code spans and non-table prose', () => {
  const proseAndCode = [
    'In prose $|x|$ stays unchanged.',
    '',
    'Inline code `$|H(j\\omega)|$` stays unchanged.',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| `|raw|` | $|H(j\\omega)|$ |',
  ].join('\n');

  const normalized = normalizeProseContent(proseAndCode);
  assert.ok(normalized.includes('In prose $|x|$ stays unchanged.'));
  assert.ok(normalized.includes('Inline code `$|H(j\\omega)|$` stays unchanged.'));
  assert.ok(normalized.includes('| `|raw|` | $\\vert H(j\\omega)\\vert$ |'));
  assert.equal(normalizeTableMathPipes('No table $|x| + |y|$ here.'), 'No table $|x| + |y|$ here.');
});

test('Stage B.2: Boxed equations parse cleanly into KaTeX fbox and CSS preserves full-width box', async () => {
  const input = '$$\n\\boxed{f_c = \\frac{1}{2\\pi R C} \\approx 4.82\\text{ kHz}}\n$$';
  const normalized = normalizeProseContent(input);
  const hast = await markdownProcessor.run(markdownProcessor.parse(normalized));
  const serialized = JSON.stringify(hast);

  assert.ok(serialized.includes('fbox'), 'Expected KaTeX fbox element');
  assert.ok(!serialized.includes('katex-error'), 'Did not expect KaTeX parse errors');

  const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
  const fboxBlockMatch = css.match(/\.katex\s+\.fbox\s*\{[\s\S]*?\}/);
  assert.ok(fboxBlockMatch, 'Expected .katex .fbox rule in src/index.css');
  assert.ok(fboxBlockMatch[0].includes('width: 100%'), 'Expected width: 100% on .katex .fbox');
  assert.ok(fboxBlockMatch[0].includes('padding: 0'), 'Expected padding: 0 on .katex .fbox overlay');
});

test('Stage B.3: VisualFrame notes use list semantics without duplicate literal bullet characters', () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/visuals/VisualFrame.tsx'),
    'utf8'
  );
  assert.ok(source.includes('<ul className='), 'Expected <ul> list element in VisualFrame');
  assert.ok(source.includes('<li key={idx}>{note}</li>'), 'Expected <li> without literal • prefix');
  assert.ok(!source.includes('• {note}'), 'Literal • bullet must not be duplicated inside <li>');
});

test('Stage B.4: stripDuplicatedCorrectionNotices leaves one visible correction channel while preserving legacy prose', () => {
  const message = 'The cutoff frequency is 4.82 kHz.';
  const content = `Initial answer.\n\n> **Correction:** ${message}`;
  const deduped = stripDuplicatedCorrectionNotices(content, [
    { kind: 'correction', message },
  ]);
  assert.equal(deduped, 'Initial answer.');

  // Without matching structured notice (e.g. legacy persisted message), prose correction remains visible.
  assert.equal(stripDuplicatedCorrectionNotices(content, []), content);

  // Non-correction notices do not strip correction prose.
  assert.equal(
    stripDuplicatedCorrectionNotices(content, [{ kind: 'operational', message: 'Info note' }]),
    content
  );
});

test('Stage B.5: EngineeringCalculatorRenderer uses refined product microcopy', () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/visuals/EngineeringCalculatorRenderer.tsx'),
    'utf8'
  );
  assert.ok(source.includes('categoryLabel="Calculator"'));
  assert.ok(source.includes("'Calculated result'"));
  assert.ok(!source.includes('Interactive Engineering Calculator'));
  assert.ok(!source.includes('Deterministic Local Eval'));
});
