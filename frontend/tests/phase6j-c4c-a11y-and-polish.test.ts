import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { SUPPORTED_VISUAL_CATEGORIES, validateStructuredBlock } from '../shared/visualContracts.ts';

const SRC = join(import.meta.dirname, '..', 'src');

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('ARC Phase 6 Task C4C — Accessibility & Localized Visual Polish', () => {
  it('C6-08: SignalWaveformRenderer includes numeric axis ticks with narrow-screen density control', () => {
    const src = readFileSync(join(SRC, 'components', 'visuals', 'SignalWaveformRenderer.tsx'), 'utf8');
    assert.match(src, /xTicks/, 'SignalWaveformRenderer must compute numeric xTicks');
    assert.match(src, /yTicks/, 'SignalWaveformRenderer must compute numeric yTicks');
    assert.match(src, /formatTick/, 'SignalWaveformRenderer must format numeric tick values');
    assert.match(src, /hidden sm:inline/, 'SignalWaveformRenderer must thin intermediate x-ticks on narrow screens');
  });

  it('C6-08: CircuitDiagramRenderer positions opamp label clear of the triangle edge', () => {
    const src = readFileSync(join(SRC, 'components', 'visuals', 'CircuitDiagramRenderer.tsx'), 'utf8');
    assert.match(
      src,
      /comp\.type === 'opamp'\s*\?\s*comp\.y - 36/,
      'CircuitDiagramRenderer must place opamp label above the -30 triangle vertex (comp.y - 36)'
    );
  });

  it('C6-08: VisualGalleryPreview covers all seven supported visual categories including flowchart', () => {
    const src = readFileSync(join(SRC, 'dev', 'VisualGalleryPreview.tsx'), 'utf8');
    for (const cat of SUPPORTED_VISUAL_CATEGORIES) {
      assert.match(
        src,
        new RegExp(`category:\\s*'${cat}'`),
        `VisualGalleryPreview missing example for supported category '${cat}'`
      );
    }

    // Validate a matching flowchart block structure through real validateStructuredBlock
    const flowchartValid = validateStructuredBlock({
      id: 'preview-flowchart',
      category: 'flowchart',
      title: 'Signal Integrity Troubleshooting Flow',
      payload: {
        schemaVersion: '1.0',
        diagramKind: 'flowchart',
        direction: 'TD',
        nodes: [
          { id: 'start', label: 'Inspect Supply Rails', kind: 'start_end' },
          { id: 'check', label: 'Within Tolerance?', kind: 'decision' },
          { id: 'fix', label: 'Check Regulator Load', kind: 'process' },
          { id: 'done', label: 'Proceed to AC Test', kind: 'start_end' },
        ],
        edges: [
          { id: 'e1', from: 'start', to: 'check' },
          { id: 'e2', from: 'check', to: 'done', label: 'Yes' },
          { id: 'e3', from: 'check', to: 'fix', label: 'No' },
        ],
      },
      fallbackText: 'Inspect Supply Rails -> Within Tolerance? -> Yes: Proceed to AC Test / No: Check Regulator Load.',
    });
    assert.equal(flowchartValid.ok, true);
  });

  it('C6-10: muted and secondary text tokens satisfy >= 4.5:1 WCAG AA contrast on Botanical surfaces', () => {
    const css = readFileSync(join(SRC, 'index.css'), 'utf8');
    const mutedMatch = css.match(/--mut:\s*(#[0-9A-Fa-f]{6})/);
    const secondaryMatch = css.match(/--tx2:\s*(#[0-9A-Fa-f]{6})/);
    assert.ok(mutedMatch && mutedMatch[1], '--mut hex token must exist');
    assert.ok(secondaryMatch && secondaryMatch[1], '--tx2 hex token must exist');
    const mutedHex = mutedMatch[1];
    const secondaryHex = secondaryMatch[1];

    for (const bg of ['#060C09', '#141915', '#18251C']) {
      const ratio = contrastRatio(mutedHex, bg);
      assert.ok(ratio >= 4.5, `Expected ${mutedHex} on ${bg} to be >= 4.5:1, got ${ratio.toFixed(2)}:1`);
      const secondaryRatio = contrastRatio(secondaryHex, bg);
      assert.ok(secondaryRatio >= 4.5, `Expected ${secondaryHex} on ${bg} to be >= 4.5:1, got ${secondaryRatio.toFixed(2)}:1`);
    }

    // Ensure readable text classes in key UI components do not use low-contrast #64748B
    const uiFiles = [
      join(SRC, 'components', 'ArcSessionRail.tsx'),
      join(SRC, 'components', 'ArcComposer.tsx'),
      join(SRC, 'components', 'DiagnosticFeed.tsx'),
      join(SRC, 'components', 'visuals', 'VisualFrame.tsx'),
      join(SRC, 'components', 'VaultDrawer.tsx'),
      join(SRC, 'components', 'ArcSettingsModal.tsx'),
    ];
    for (const filePath of uiFiles) {
      const content = readFileSync(filePath, 'utf8');
      assert.doesNotMatch(
        content,
        /(?:text|placeholder:text)-\[#64748B\]/i,
        `${filePath} still uses low-contrast #64748B for text/placeholder`
      );
    }
  });

  it('C6-11: prioritized interactive controls provide accessible hit targets', () => {
    const targets: Array<{ file: string; pattern: RegExp; label: string }> = [
      { file: join(SRC, 'components', 'ArcSessionRail.tsx'), pattern: /aria-label=\{`Delete archived session:/, label: 'Session rail delete button' },
      { file: join(SRC, 'components', 'ArcSessionRail.tsx'), pattern: /id="tg"[\s\S]{0,200}aria-label=\{isCollapsedDesktop \? 'Expand sidebar \(Ctrl\+B\)' : 'Collapse sidebar \(Ctrl\+B\)'\}/, label: 'Session rail collapse button' },
      { file: join(SRC, 'components', 'ArcSessionRail.tsx'), pattern: /id="mb"[\s\S]{0,120}aria-label="Open menu"/, label: 'Mobile sidebar open button' },
      { file: join(SRC, 'components', 'ArcSessionRail.tsx'), pattern: /id="se"[\s\S]{0,160}aria-label="Workspace Settings"/, label: 'Sidebar workspace settings' },
      { file: join(SRC, 'App.tsx'), pattern: /min-h-\[44px\] min-w-\[44px\][\s\S]{0,160}aria-label="Dismiss error notice"/, label: 'App error dismiss button' },
      { file: join(SRC, 'components', 'DiagnosticFeed.tsx'), pattern: /className="tb"[\s\S]{0,160}aria-label="Copy full response to clipboard"/, label: 'DiagnosticFeed Copy button' },
      { file: join(SRC, 'components', 'ArcComposer.tsx'), pattern: /id="att"[\s\S]{0,200}aria-label="Attach images"/, label: 'Composer attach button' },
      { file: join(SRC, 'components', 'ArcComposer.tsx'), pattern: /aria-label=\{`Remove \$\{file\.name\}\x60\}/, label: 'Composer remove attachment button' },
    ];
    for (const t of targets) {
      const content = readFileSync(t.file, 'utf8');
      assert.match(content, t.pattern, `${t.label} must be present with accessible semantics`);
    }
    const cssSrc = readFileSync(join(SRC, 'index.css'), 'utf8');
    assert.match(cssSrc, /body\.chat \.comp \.ib\s*\{\s*width:\s*44px;\s*height:\s*44px;/, 'Conversation composer icon buttons must maintain 44px touch targets');
    assert.match(cssSrc, /\.acts \.tb\s*\{\s*min-height:\s*44px;/, 'Mobile response action buttons must maintain 44px touch targets');
  });

  it('C6-12: Phase 6.3 floating sidebar consolidates navigation and uses 800px mobile drawer breakpoint', () => {
    const cssSrc = readFileSync(join(SRC, 'index.css'), 'utf8');
    const railSrc = readFileSync(join(SRC, 'components', 'ArcSessionRail.tsx'), 'utf8');
    const appSrc = readFileSync(join(SRC, 'App.tsx'), 'utf8');

    assert.match(railSrc, /id="rt"[\s\S]{0,650}Auto routing/, 'Floating sidebar must expose Auto routing status control');
    assert.match(railSrc, /id="sb"[\s\S]{0,80}aria-label="ARC navigation"/, 'Floating sidebar must expose navigation landmark');
    assert.match(cssSrc, /@media \(max-width: 800px\)[\s\S]{0,400}\.sb/, 'Mobile drawer must activate at <= 800px per Phase 6.3');
    assert.match(appSrc, /window\.matchMedia\('\(max-width: 800px\)'\)/, 'App must sync mobile drawer state at 800px breakpoint');
  });

  it('C3.3: exposes engineer style and removes Alt+N and neural voice labels', () => {
    const settingsSrc = readFileSync(join(SRC, 'components', 'ArcSettingsModal.tsx'), 'utf8');
    const appSrc = readFileSync(join(SRC, 'App.tsx'), 'utf8');

    assert.match(settingsSrc, /id:\s*'engineer'/);
    assert.match(appSrc, /return\s+'natural'/);
    assert.doesNotMatch(appSrc, /Alt\+N/);
    assert.doesNotMatch(settingsSrc, /Neural Voice/i);
  });

  it('C3.5: settings modal restores keyboard focus', () => {
    const settingsModalSrc = readFileSync(join(SRC, 'components', 'ArcSettingsModal.tsx'), 'utf8');

    assert.match(settingsModalSrc, /previousFocusRef/);
  });

  it('C4.2: unified settings modal supports returnFocusToRef and Escape, and removes unused props/files', () => {
    const appSrc = readFileSync(join(SRC, 'App.tsx'), 'utf8');
    const settingsModalSrc = readFileSync(join(SRC, 'components', 'ArcSettingsModal.tsx'), 'utf8');
    const railSrc = readFileSync(join(SRC, 'components', 'ArcSessionRail.tsx'), 'utf8');
    const feedSrc = readFileSync(join(SRC, 'components', 'DiagnosticFeed.tsx'), 'utf8');

    assert.match(appSrc, /modalReturnFocusRef/);
    assert.match(settingsModalSrc, /returnFocusToRef/);
    assert.match(settingsModalSrc, /explicitReturnTarget\.isConnected/);
    assert.match(settingsModalSrc, /e\.key === 'Escape'/);

    assert.doesNotMatch(appSrc, /ArcCommandPalette/);
    assert.doesNotMatch(railSrc, /id="pb"|onOpenCommandPalette/);
    assert.doesNotMatch(railSrc, /cameraPerspective|onCyclePerspective/);
    assert.doesNotMatch(feedSrc, /onQuickAction/);
    assert.doesNotMatch(appSrc, /onQuickAction/);
  });

  it('Refinement: modals/drawers expose dialog semantics, VisualFrame avoids duplicate sr-only text, and mathNormalizer protects X/Z subscripts', async () => {
    const dialogFiles = [
      join(SRC, 'components', 'ArcSettingsModal.tsx'),
      join(SRC, 'components', 'VaultDrawer.tsx'),
    ];
    for (const filePath of dialogFiles) {
      const content = readFileSync(filePath, 'utf8');
      assert.match(content, /role="dialog"/, `${filePath} must expose role="dialog"`);
      assert.match(content, /aria-modal="true"/, `${filePath} must expose aria-modal="true"`);
    }

    const visualFrameSrc = readFileSync(join(SRC, 'components', 'visuals', 'VisualFrame.tsx'), 'utf8');
    assert.doesNotMatch(visualFrameSrc, /<span className="sr-only">\{fallbackText\}<\/span>/);

    const { protectTechnicalSubscripts } = await import('../src/utils/mathNormalizer.ts');
    assert.equal(protectTechnicalSubscripts('Compare X_C and X_L with Z_in and Z_out.'), 'Compare X\\_C and X\\_L with Z\\_in and Z\\_out.');
  });

  it('Phase 7.1C.1: enforces historical aria-live 500ms suppression, MathML annotation exclusion, post-commit processing, and mic aria-pressed', () => {
    const appSrc = readFileSync(join(SRC, 'App.tsx'), 'utf8');
    const feedSrc = readFileSync(join(SRC, 'components', 'DiagnosticFeed.tsx'), 'utf8');
    const mdSrc = readFileSync(join(SRC, 'components', 'ResponseMarkdown.tsx'), 'utf8');
    const composerSrc = readFileSync(join(SRC, 'components', 'ArcComposer.tsx'), 'utf8');

    // 1. Historical aria-live suppression bound strictly to restoreSignal (500ms)
    const restoreMatches = appSrc.match(/setRestoreSignal\(\(n\) => n \+ 1\)/g) ?? [];
    assert.equal(restoreMatches.length, 1, 'restoreSignal must increment only on session restoration');
    assert.match(feedSrc, /useLayoutEffect\(\(\) => \{\s*return suppressHistoricalLiveAnnouncements\(msRef\.current, restoreSignal\);\s*\}, \[restoreSignal\]\)/);

    // 2. MathML annotation exclusion & KaTeX preservation & post-commit callback
    assert.match(feedSrc, /tag === 'annotation' \|\| tag === 'annotation-xml'/);
    assert.doesNotMatch(feedSrc, /querySelectorAll<HTMLElement>\('\.eq,\.res>span,\.katex-display'\)/);
    assert.match(feedSrc, /onRendered=\{syncDomAccessibility\}/);
    assert.match(mdSrc, /onRendered\?\.\(\)/);

    // 3. Microphone aria-pressed synchronized with isListening
    assert.match(composerSrc, /id="mic"[\s\S]{0,200}aria-pressed=\{isListening\}/);
  });

  it('Phase 7.1C.1 behavioral: suppressHistoricalLiveAnnouncements disables aria-live for 500ms and cleans up on rapid switch/unmount', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { suppressHistoricalLiveAnnouncements } = await import('../src/utils/workbenchState.ts');

    const attrs = new Map<string, string>();
    const fakeEl = {
      setAttribute: (k: string, v: string) => { attrs.set(k, v); },
      removeAttribute: (k: string) => { attrs.delete(k); },
    };

    // Ordinary turn / non-restore (restoreSignal = 0) does not suppress aria-live
    const noopCleanup = suppressHistoricalLiveAnnouncements(fakeEl, 0);
    assert.equal(attrs.get('aria-live'), undefined);
    noopCleanup();

    // Restoration (restoreSignal = 1) disables aria-live immediately and restores at 500ms
    const cleanup1 = suppressHistoricalLiveAnnouncements(fakeEl, 1);
    assert.equal(attrs.get('aria-live'), 'off');
    t.mock.timers.tick(499);
    assert.equal(attrs.get('aria-live'), 'off');
    t.mock.timers.tick(1);
    assert.equal(attrs.get('aria-live'), undefined);
    cleanup1();

    // Rapid session switch: restoreSignal = 1 -> 2 at 200ms cancels first timer
    const cleanupA = suppressHistoricalLiveAnnouncements(fakeEl, 1);
    assert.equal(attrs.get('aria-live'), 'off');
    t.mock.timers.tick(200);
    cleanupA();
    const cleanupB = suppressHistoricalLiveAnnouncements(fakeEl, 2);
    assert.equal(attrs.get('aria-live'), 'off');
    t.mock.timers.tick(300); // 500ms since A, 300ms since B -> must still be off
    assert.equal(attrs.get('aria-live'), 'off');
    t.mock.timers.tick(200); // 500ms since B -> restored
    assert.equal(attrs.get('aria-live'), undefined);

    // Unmount before 500ms clears timer and restores aria-live immediately
    const cleanupUnmount = suppressHistoricalLiveAnnouncements(fakeEl, 3);
    assert.equal(attrs.get('aria-live'), 'off');
    t.mock.timers.tick(100);
    cleanupUnmount();
    assert.equal(attrs.get('aria-live'), undefined);
    cleanupB();
  });
});
