import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(process.cwd(), 'src');

test('Stage 1.1: DiagnosticFeed scopes effects with dependencies, observes .col, and implements jumpToLatest with reduced motion', () => {
  const feedSrc = fs.readFileSync(path.join(SRC, 'components', 'DiagnosticFeed.tsx'), 'utf8');

  // ResizeObserver + resize listener effect must have a dependency array and observe both ms and col
  assert.ok(
    feedSrc.includes('if (col) ro?.observe(col);'),
    'Expected ResizeObserver to observe inner .col element for async content growth'
  );
  assert.ok(
    feedSrc.includes('[syncLatestAndGutter]'),
    'Expected ResizeObserver effect to have [syncLatestAndGutter] dependency array'
  );

  // Scroll-on-update effect must be scoped to message/stream/stickSignal changes
  assert.ok(
    feedSrc.includes('[messages, isLoading, cognitiveStep, stickSignal, scrollToBottom, syncDomAccessibility]'),
    'Expected scroll-on-update effect to have explicit dependency array'
  );

  // jumpToLatest must set stickRef, autoUntilRef, reduced-motion behavior, and sync latest visibility
  assert.ok(feedSrc.includes('autoUntilRef.current = performance.now() + 1000;'));
  assert.ok(feedSrc.includes("behavior: (reducedMotion ? 'instant' : 'smooth') as ScrollBehavior"));
  assert.ok(feedSrc.includes('document.body.classList.contains(\'chat\') && distance > 32'));
});

test('Stage 1.2: App resets stickSignal on send/restore, clears showLatestBtn on new chat, and syncs body classes in useLayoutEffect', () => {
  const appSrc = fs.readFileSync(path.join(SRC, 'App.tsx'), 'utf8');

  assert.ok(
    appSrc.includes("useLayoutEffect(() => {\n    const body = document.body;\n    body.classList.toggle('chat', messages.length > 0);"),
    'Expected body.chat/sbc/open classes to sync in useLayoutEffect before ArcComposer measurement'
  );
  assert.ok(
    appSrc.includes('setShowLatestBtn(false);'),
    'Expected handleClearChat to reset showLatestBtn'
  );
  assert.ok(
    appSrc.includes('onClick={() => feedHandleRef.current?.jumpToLatest()}'),
    'Expected Latest button to invoke DiagnosticFeed jumpToLatest handle'
  );
  const stickMatches = appSrc.match(/setStickSignal\(\(n\) => n \+ 1\)/g) ?? [];
  assert.equal(stickMatches.length, 2, 'Expected stickSignal to increment on both session restore and message send');
});

test('Stage 1.3: ArcComposer fit preserves bottom scroll position and updates Latest visibility', () => {
  const compSrc = fs.readFileSync(path.join(SRC, 'components', 'ArcComposer.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(SRC, 'App.tsx'), 'utf8');

  assert.ok(
    compSrc.includes('const wasBottom = isConversation && Boolean(onBeforeFit?.());'),
    'Expected fit() to snapshot whether feed was at bottom before resizing'
  );
  assert.ok(
    compSrc.includes('if (isConversation) {\n      onAfterFit?.(wasBottom);\n    }'),
    'Expected fit() to notify parent to preserve bottom scroll and update Latest visibility'
  );
  assert.ok(
    appSrc.includes('if (wasBottom) {\n      ms.scrollTop = ms.scrollHeight;\n    }'),
    'Expected handleAfterComposerFit to keep feed pinned to bottom when composer expands/collapses'
  );
  assert.ok(
    appSrc.includes('setShowLatestBtn(document.body.classList.contains(\'chat\') && distAfter > 32);'),
    'Expected handleAfterComposerFit to update Latest button visibility after resizing'
  );
});

test('Stage 1.4: ArcSessionRail suppresses indicator slide transition when appearing from hidden', () => {
  const railSrc = fs.readFileSync(path.join(SRC, 'components', 'ArcSessionRail.tsx'), 'utf8');

  assert.ok(
    railSrc.includes("if (!wasVisible) ind.style.transition = 'none';"),
    'Expected indicator to suppress transition when appearing from hidden'
  );
  assert.ok(
    railSrc.includes('void ind.offsetWidth;\n      ind.style.transition = \'\';'),
    'Expected forced reflow before restoring indicator transition'
  );
  assert.ok(
    railSrc.includes('ind.style.transform = `translateY(${indicatorIndex * 42}px)`;'),
    'Expected indicator transform to track active row at 42px pitch'
  );
});
