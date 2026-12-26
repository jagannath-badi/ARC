import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openWorkbench, until } from './workbench.mjs';

function installReliabilityMocks() {
  const calls = [];
  const encoder = new TextEncoder();
  const openFetch = window.fetch.bind(window);
  let scenarioIndex = 0;

  window.fetch = async (path, options) => {
    if (!String(path).startsWith('/api/')) return openFetch(path, options);
    const bodyText = typeof options?.body === 'string' ? options.body : '{}';
    const request = JSON.parse(bodyText);
    const idx = scenarioIndex++;
    calls.push({ path, request, scenario: idx });

    if (idx === 0) {
      // Scenario 1: Streamed prose + flowchart, waveform, and comparison_card + limitation notice + done
      const blocks = [
        {
          id: 'flow-rail',
          category: 'flowchart',
          title: 'Rail Diagnostics',
          payload: {
            schemaVersion: '1.0',
            diagramKind: 'flowchart',
            direction: 'TD',
            nodes: [
              { id: 'n1', label: 'Power Off' },
              { id: 'n2', label: 'Fuse OK?', kind: 'decision' },
              { id: 'n3', label: 'Check Load' },
            ],
            edges: [
              { id: 'e1', from: 'n1', to: 'n2' },
              { id: 'e2', from: 'n2', to: 'n3', label: 'Yes' },
              { id: 'e3', from: 'n3', to: 'n2', label: 'Retest', style: 'dashed' },
            ],
          },
          fallbackText: 'Power off, check fuse, check load.',
        },
        {
          id: 'wave-pwm',
          category: 'signal_waveform',
          title: 'PWM Waveform',
          payload: {
            schemaVersion: '1.0',
            representation: 'continuous_sampled',
            provenance: 'illustrative_model',
            xAxis: { label: 'Time', unit: 'ms' },
            yAxis: { label: 'Voltage', unit: 'V' },
            signals: [
              { id: 's1', label: 'PWM', samples: [{ t: 0, y: 0 }, { t: 0.5, y: 5 }, { t: 1, y: 0 }] },
            ],
          },
          fallbackText: '5V PWM waveform.',
        },
        {
          id: 'cmp-rail',
          category: 'comparison_card',
          title: 'Rail Checks',
          payload: {
            schemaVersion: '1.0',
            columns: ['Test', 'Expected'],
            rows: [{ criterion: '5V Rail', values: ['> 1 kOhm', 'OK'] }],
          },
          fallbackText: 'Check 5V rail resistance before powering on.',
        },
      ];
      const sse = [
        'event: progress\ndata: {"step":"Checking..."}\n\n',
        'event: chunk\ndata: {"delta":"Disconnect power before probing."}\n\n',
        ...blocks.map((block) => `event: block\ndata: ${JSON.stringify({ block })}\n\n`),
        'event: notice\ndata: {"notice":{"kind":"limitation","message":"A generated visual block could not be rendered in full; available textual explanation is shown."}}\n\n',
        `event: done\ndata: ${JSON.stringify({
          response: {
            answer: 'Disconnect power before probing.',
            blocks,
            notices: [{ kind: 'limitation', message: 'A generated visual block could not be rendered in full; available textual explanation is shown.' }],
            status: 'success',
            completionState: 'completed',
            provider: 'Synthetic',
            modelId: 'synthetic-model',
            attempts: 1,
            fallbackUsed: false,
          },
        })}\n\n`,
      ].join('');
      return new Response(new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode(sse));
          c.close();
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    }

    if (idx === 1) {
      // Scenario 2: Interrupted stream after partial text
      const sse = [
        'event: progress\ndata: {"step":"Streaming..."}\n\n',
        'event: chunk\ndata: {"delta":"Partial step 1: measure Vcc."}\n\n',
        'event: error\ndata: {"error":{"code":"STREAM_INTERRUPTED","message":"Upstream stream interrupted"},"partialText":"Partial step 1: measure Vcc.","completionState":"interrupted"}\n\n',
      ].join('');
      return new Response(new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode(sse));
          c.close();
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    }

    // Scenario 3: Unavailable error before any chunks
    const sse = 'event: error\ndata: {"error":{"code":"UPSTREAM_UNAVAILABLE","message":"Provider unavailable"},"completionState":"unavailable"}\n\n';
    return new Response(new ReadableStream({
      start(c) {
        c.enqueue(encoder.encode(sse));
        c.close();
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } });
  };

  window.__reliabilityTest = {
    getCalls: () => calls,
    setInputAndSubmit(text) {
      const textarea = document.querySelector('textarea');
      if (!textarea) throw new Error('Composer textarea not found');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, text);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    },
  };
}

test('ARC reliability, streaming, error recovery, and graceful degradation in Edge CDP', async (t) => {
  const { origin, run, send, exceptions } = await openWorkbench(t);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installReliabilityMocks})()` });
  await send('Page.navigate', { url: origin });

  await until(() => run('Boolean(document.querySelector("textarea"))'), 'composer textarea');

  // Scenario 1: Streaming + flowchart, waveform, comparison_card + limitation notice
  await run('window.__reliabilityTest.setInputAndSubmit("Check 5V rail")');
  await until(
    () => run('document.body.innerText.includes("Disconnect power before probing.") && document.body.innerText.includes("Rail Diagnostics") && document.body.innerText.includes("PWM Waveform") && document.body.innerText.includes("Rail Checks")'),
    'Scenario 1 prose and all 3 visual blocks'
  );
  const hasNotice = await run('document.body.innerText.includes("available textual explanation is shown")');
  assert.equal(hasNotice, true, 'Limitation notice should be visible');

  // Scenario 2: Interrupted stream preserves partial text and shows Response stopped. notice
  await run('window.__reliabilityTest.setInputAndSubmit("Troubleshoot Vcc")');
  await until(
    () => run('document.body.innerText.includes("Partial step 1: measure Vcc.") && document.body.innerText.includes("Response stopped.")'),
    'Scenario 2 partial text and Response stopped. notice'
  );

  // Scenario 3: Unavailable error restores composer text and shows error
  await run('window.__reliabilityTest.setInputAndSubmit("Retry prompt text")');
  await until(
    () => run('document.body.innerText.includes("Provider unavailable") && document.querySelector("textarea")?.value === "Retry prompt text"'),
    'Scenario 3 error banner and restored composer'
  );

  assert.equal(exceptions.length, 0, `Unexpected runtime exceptions: ${exceptions.join('; ')}`);
});
