import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

// The browser runs the built App. Both speech engines and API responses are synthetic.
function installMocks() {
  const calls = [];
  const recognizers = [];
  const utterances = [];
  let activeAudio = null;
  let lingeringAudio = false;
  let visibility = 'visible';
  let overlap = 0;
  let voices = [];
  let autoStart = true;
  const voiceEvents = new EventTarget();
  const times = {};
  const last = (items) => items.at(-1);
  const openFetch = window.fetch.bind(window);
  const encoder = new TextEncoder();

  localStorage.setItem('arc_voice_enabled', 'true');
  localStorage.setItem('arc_voice_settings', JSON.stringify({ interactionMode: 'live', autoSpeak: true }));
  Object.defineProperty(document, 'visibilityState', { get: () => visibility });
  Object.defineProperty(document, 'hasFocus', { value: () => visibility === 'visible' });

  window.SpeechRecognition = class {
    start() {
      if (activeAudio) overlap++;
      this.active = true;
      recognizers.push(this);
      times.captureStart = performance.now();
    }
    stop() { this.stops = (this.stops ?? 0) + 1; times.captureStop = performance.now(); }
    abort() { this.active = false; }
  };
  window.SpeechSynthesisUtterance = class {
    constructor(text) { this.text = text; }
  };
  Object.defineProperty(window, 'speechSynthesis', { value: {
    getVoices: () => voices.slice(),
    addEventListener: voiceEvents.addEventListener.bind(voiceEvents),
    removeEventListener: voiceEvents.removeEventListener.bind(voiceEvents),
    get speaking() { return Boolean(activeAudio) || lingeringAudio; },
    speak(utterance) {
      if (recognizers.some((recognizer) => recognizer.active)) overlap++;
      activeAudio = utterance;
      utterances.push(utterance);
      times.speak = performance.now();
      if (autoStart) window.voiceTest.audioStart();
    },
    cancel() { activeAudio = null; },
  } });

  window.fetch = async (path, options) => {
    if (!String(path).startsWith('/api/')) return openFetch(path, options);
    if (path !== '/api/chat' && path !== '/api/analyze') throw new Error('Unexpected application API path');
    const call = { request: JSON.parse(options.body), closed: false, readerCancelled: false };
    times.request = performance.now();
    calls.push(call);
    if (path === '/api/analyze') {
      return Response.json({ answer: 'The image label is uncertain.', status: 'success', completionState: 'completed' });
    }
    const body = new ReadableStream({
      start(controller) {
        call.controller = controller;
        options.signal.addEventListener('abort', () => {
          call.aborted = true;
          if (!call.closed && !call.readerCancelled) {
            controller.error(new DOMException('Aborted', 'AbortError'));
          }
        }, { once: true });
      },
      cancel() { call.readerCancelled = true; },
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  };

  window.voiceTest = {
    counts: () => ({ requests: calls.length, captures: recognizers.length, playback: utterances.length, overlap }),
    timing: () => ({ ...times }),
    voices(values) {
      voices = values.map(([voiceURI, name, lang, localService, isDefault = false]) =>
        ({ voiceURI, name, lang, localService, default: isDefault }));
      voiceEvents.dispatchEvent(new Event('voiceschanged'));
    },
    autoStart(value) { autoStart = value; },
    attempts: () => utterances.map(({ text, voice, lang }) => ({ text, voice: voice?.voiceURI, lang })),
    request: () => last(calls).request,
    transport: () => ({ cancelled: last(calls).readerCancelled, closed: last(calls).closed, aborted: last(calls).aborted }),
    result(...segments) {
      last(recognizers).onresult?.({
        results: segments.map(([transcript, isFinal]) => ({ 0: { transcript }, isFinal })),
      });
    },
    speechStart() { last(recognizers).onspeechstart?.(); },
    speechEnd() { times.speechEnd = performance.now(); last(recognizers).onspeechend?.(); },
    stops: () => last(recognizers).stops || 0,
    end() {
      last(recognizers).active = false;
      last(recognizers).onend?.();
    },
    recognizerError() { last(recognizers).onerror?.({ error: 'network' }); },
    saveCaptureEvents() { this.staleCapture = [last(recognizers).onresult, last(recognizers).onend]; },
    fireStaleCapture() {
      this.staleCapture[0]?.({ results: [{ 0: { transcript: 'Obsolete capture' }, isFinal: true }] });
      this.staleCapture[1]?.();
    },
    savePlaybackEvents() {
      const { onstart, onboundary, onend, onerror } = last(utterances);
      this.stalePlayback = [onstart, onboundary, onend, onerror];
    },
    fireStalePlayback() { this.stalePlayback.forEach((event) => event?.()); },
    chunk(delta) {
      last(calls).controller.enqueue(encoder.encode('event: chunk\ndata: ' + JSON.stringify({ delta }) + '\n\n'));
    },
    reply(answer, completionState = 'completed', duplicate = false) {
      times.reply = performance.now();
      const blocks = answer === '' ? [{
        id: 'comparison', category: 'comparison_card', title: 'BJT vs MOSFET',
        payload: { schemaVersion: '1.0', columns: ['BJT', 'MOSFET'], rows: [{ criterion: 'Control', values: ['Current', 'Voltage'] }] },
        fallbackText: 'A comparison of transistor types.',
      }] : undefined;
      const frame = 'event: done\ndata: ' + JSON.stringify({
        answer, completionState, status: 'success', blocks, provider: 'Synthetic provider', modelId: 'synthetic-model', attempts: 1,
      }) + '\n\n';
      last(calls).controller.enqueue(encoder.encode(duplicate ? frame + frame : frame));
    },
    fail() {
      last(calls).controller.enqueue(encoder.encode('event: error\ndata: {"message":"Synthetic request failure"}\n\n'));
    },
    audioEnd() {
      times.audioEnd = performance.now();
      const finished = activeAudio;
      activeAudio = null;
      finished?.onend?.();
    },
    audioStart() { times.audioStart = performance.now(); activeAudio?.onstart?.(); },
    audioError(error, charIndex = 0) {
      const failed = activeAudio;
      activeAudio = null;
      const elapsedTime = Math.max(1, performance.now() - times.speak);
      failed?.onerror?.(error ? { error, charIndex, elapsedTime } : undefined);
    },
    audioBusy() { lingeringAudio = true; },
    visibility(value) {
      visibility = value;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    edit(text) {
      const input = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
    attach(validImage = false) {
      const data = new DataTransfer();
      const bytes = validImage
        ? Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
        : new Uint8Array([1]);
      data.items.add(new File([bytes], validImage ? 'fixture.png' : 'draft.png', { type: 'image/png' }));
      const input = document.querySelector('input[type=file]');
      input.files = data.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
  };
}

async function until(check, label, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(40);
  }
  throw new Error('Timed out waiting for ' + label);
}

test('ARC voice lifecycle in Chromium', { timeout: 120000 }, async (t) => {
  const server = await preview({
    configFile: false,
    envDir: false,
    root: fileURLToPath(new URL('../../', import.meta.url)),
    preview: { host: '127.0.0.1', port: 0 },
  });
  let socket;
  let edge;
  t.after(async () => {
    socket?.close();
    edge?.kill();
    server.httpServer.closeAllConnections();
    await server.close();
  });
  const profile = await mkdtemp(join(tmpdir(), 'arc-s6d-2-edge-'));
  const executable = process.env.ARC_BROWSER_PATH || process.env.ARC_EDGE_PATH ||
    join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe');
  edge = spawn(executable, [
    '--headless=new', '--disable-gpu', '--disable-software-rasterizer', '--no-sandbox', '--no-first-run',
    '--disable-background-networking', '--disable-sync', '--disable-extensions', '--disable-features=msSmartScreenProtection',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let browserLog = '';
  edge.stderr.on('data', (chunk) => { browserLog = (browserLog + chunk).slice(-1500); });
  let launchError;
  edge.on('error', (error) => { launchError = error; });
  const port = await until(async () => {
    if (launchError) throw launchError;
    if (edge.exitCode !== null) throw new Error('Browser exited during startup (' + edge.exitCode + ')\n' + browserLog);
    const descriptor = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    return Number(descriptor.split('\n')[0]);
  }, 'browser DevTools');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(5000) })).json();
  socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
    AbortSignal.timeout(5000).addEventListener('abort', () => reject(new Error('DevTools WebSocket did not open.')));
  });

  let sequence = 0;
  const pending = new Map();
  const exceptions = [];
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.text);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  const send = (method, params = {}, timeoutMs = 5000) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error('DevTools timed out during ' + method));
    }, timeoutMs);
    pending.set(id, (message) => {
      clearTimeout(timeout);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async (expression) => {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, userGesture: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  };
  const $ = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const button = (label) => 'Array.from(document.querySelectorAll("button")).find(button => button.textContent.trim() === ' + JSON.stringify(label) + ')';
  const click = async (element) => {
    await until(() => run('Boolean(' + element + ' && !' + element + '.disabled)'), element);
    await run(element + '.click()');
  };
  const aria = (label) => $('[aria-label=' + JSON.stringify(label) + ']');
  const state = (label) => until(() => run('Array.from(document.querySelectorAll("[role=status]")).some(node => node.textContent === ' + JSON.stringify(label) + ')'), label);
  const text = (value) => until(() => run('document.body.innerText.includes(' + JSON.stringify(value) + ')'), value);
  const mock = (expression) => run('voiceTest.' + expression);
  const count = (name, n) => until(() => run('voiceTest.counts().' + name + ' === ' + n), name + '=' + n);
  const counts = () => mock('counts()');
  const edit = (value) => mock('edit(' + JSON.stringify(value) + ')');
  const draft = () => run($('textarea') + '.value');
  const reset = () => click(aria('Start fresh session'));
  const dictate = () => click(aria('Voice input'));
  const live = async () => {
    await click('(' + button('Start Live') + ' || ' + button('Resume Live') + ')');
    await state('Listening');
  };
  const finish = async (prompt) => {
    await mock('result([' + JSON.stringify(prompt) + ', true])');
    await click(aria('Finish voice dictation'));
    await mock('end()');
  };
  const reply = (answer = 'The requested explanation.', completion = 'completed', duplicate = false) =>
    mock('reply(' + JSON.stringify(answer) + ', ' + JSON.stringify(completion) + ', ' + duplicate + ')');
  const settings = async () => {
    await click(aria('Workspace Settings'));
    await click($('#set-tab-voice'));
  };
  const closeSettings = () => click(aria('Close settings'));
  let scenario = 0;
  const fresh = async () => {
    const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/?voice-test=' + ++scenario;
    await send('Page.navigate', { url });
    await until(() => run('location.href === ' + JSON.stringify(url) + ' && !!document.querySelector("textarea")').catch(() => false), 'workbench');
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  if (process.env.ARC_NATIVE_SPEECH === '1' || process.env.ARC_NATIVE_SPEECH === 'only') {
    await t.test('native engine probe reports voice enumeration and terminal events', async (t) => {
      await send('Page.navigate', { url: 'http://127.0.0.1:' + server.httpServer.address().port + '/' });
      await until(() => run('!!document.querySelector("textarea")').catch(() => false), 'workbench');
      const response = await send('Runtime.evaluate', { userGesture: true, awaitPromise: true, returnByValue: true, expression: `
        (async () => {
          const synth = window.speechSynthesis;
          if (!synth) return { available: false };
          const detectedAt = performance.now();
          while (!synth.getVoices().length && performance.now() - detectedAt < 1500) {
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          const voices = synth.getVoices();
          const localEnglish = voices.filter(item => item.localService && /^en(?:-|$)/i.test(item.lang));
          const candidates = [...new Set([
            localEnglish.find(item => item.default),
            localEnglish.find(item => /^en-US$/i.test(item.lang) && /David/i.test(item.name)),
            localEnglish.find(item => /^en-US$/i.test(item.lang) && !/David/i.test(item.name)),
            localEnglish[0],
          ])].filter(Boolean).slice(0, 3);
          const result = { browser: navigator.userAgent, available: true, voices: voices.length,
            localVoices: voices.filter(item => item.localService).length, enumerationMs: performance.now() - detectedAt };
          const attempts = [];
          for (const voice of candidates) {
            const attempt = await new Promise(resolve => {
              const utterance = new SpeechSynthesisUtterance('The output is likely minus 2.5 millivolts.');
              utterance.voice = voice;
              utterance.lang = voice.lang;
              const queuedAt = performance.now();
              let startedAt;
              const finish = outcome => {
                clearTimeout(timer);
                utterance.onstart = utterance.onerror = utterance.onend = null;
                resolve({ name: voice.name, outcome, terminalMs: performance.now() - queuedAt,
                  startMs: startedAt && startedAt - queuedAt,
                  playbackMs: startedAt && performance.now() - startedAt });
              };
              const timer = setTimeout(() => { finish('timeout'); synth.cancel(); }, 8000);
              utterance.onstart = () => { startedAt = performance.now(); };
              utterance.onend = () => finish('end');
              utterance.onerror = event => finish(event.error);
              synth.speak(utterance);
            });
            attempts.push(attempt);
            if (attempt.outcome === 'end') break;
          }
          return { ...result, attempts };
        })()` }, 30000);
      assert.equal(response.exceptionDetails, undefined);
      t.diagnostic(JSON.stringify(response.result.value));
    });
    if (process.env.ARC_NATIVE_SPEECH === 'only') return;
  }
  await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installMocks.toString() + ')()' });

  await t.test('persisted Live, typed auto-speech, manual playback and preview have no mic authority', async () => {
    await fresh();
    await edit('Typed RC question');
    await click(aria('Send message'));
    await count('requests', 1);
    assert.equal((await mock('request()')).preferences.delivery, undefined);
    await reply('The time constant is **RC** with $V=IR$.');
    await count('playback', 1);
    assert.doesNotMatch(await run('document.body.innerText'), /Synthetic provider|synthetic-model|1 CYCLE/);
    await mock('audioEnd()');
    await delay(950);
    assert.equal((await counts()).captures, 0);
    await until(() => run('!!document.querySelector(".katex")'), 'rendered math');
    await click(aria('Read response aloud with ARC Voice'));
    await count('playback', 2);
    assert.equal((await counts()).requests, 1);
    await mock('audioEnd()');
    await settings();
    await click(button('Preview'));
    await count('playback', 3);
    await mock('audioError()');
    await until(() => run('Boolean(document.querySelector("#apt")?.textContent?.includes("Preview failed."))'), 'preview error inside settings');
    await closeSettings();
    await click(aria('Response mode: Auto routing'));
    await click(aria('Mute voice responses'));
    await click(aria('Enable voice responses'));
    await delay(950);
    assert.deepEqual(await counts(), { requests: 1, captures: 0, playback: 3, overlap: 0 });
  });

  await t.test('dictation appends to edited drafts and retains finals after error or missing end', async () => {
    await fresh();
    await edit('Typed draft');
    await dictate();
    await mock('result(["Delayed final", true])');
    await edit('Typed draft updated');
    await click(aria('Finish voice dictation'));
    await state('Finalizing');
    await mock('end()');
    await until(async () => (await draft()) === 'Typed draft updated\nDelayed final', 'appended dictation');
    await dictate();
    await mock('result(["Network final", true], ["unfinished tail", false])');
    await mock('recognizerError()');
    await text('Finalized speech was added to your draft.');
    assert.equal(await draft(), 'Typed draft updated\nDelayed final\nNetwork final');
    await dictate();
    await mock('result(["Timeout final", true])');
    await click(aria('Finish voice dictation'));
    await text('Speech recognition did not finish in time.');
    assert.match(await draft(), /\nTimeout final$/);
    assert.equal((await counts()).requests, 0);
    await click(aria('Send message'));
    await count('requests', 1);
    assert.equal((await mock('request()')).preferences.delivery, undefined);
    await reply('Dictated draft sent.');
  });

  await t.test('Live protects text and attachments, discards cancelled events and handles wake-only speech', async () => {
    await fresh();
    await edit('Keep this text');
    await mock('attach()');
    await click(button('Start Live'));
    await state('Paused');
    assert.equal(await draft(), 'Keep this text');
    await text('draft.png');
    assert.equal((await counts()).captures, 0);
    await click(aria('Remove draft.png'));
    await edit('');
    await live();
    await mock('attach()');
    await finish('Keep this transcript');
    await state('Paused');
    assert.equal(await draft(), 'Keep this transcript');
    await text('draft.png');
    assert.equal((await counts()).requests, 0);
    await reset();
    await live();
    await finish('Hey ARC.');
    await state('Paused');
    assert.equal(await draft(), '');
    assert.equal((await counts()).requests, 0);
    await live();
    await mock('saveCaptureEvents()');
    await click(aria('Cancel voice dictation'));
    await live();
    await mock('fireStaleCapture()');
    assert.equal((await counts()).requests, 0);
    await click(button('Stop Live'));
  });

  await t.test('natural multi-segment Live sends once, releases open SSE, then rearms after audio', async () => {
    await fresh();
    await live();
    await mock('speechStart()');
    await mock('result(["Compare AC", true])');
    await mock('speechEnd()');
    await delay(500);
    assert.equal(await mock('stops()'), 0);
    await mock('speechStart()');
    await mock('result(["Compare AC", true], ["and DC in", false])');
    await mock('speechEnd()');
    await until(() => mock('stops()'), 'quiet endpoint');
    await mock('result(["Compare AC", true], ["and DC in a resistor", true])');
    await mock('end()');
    await mock('end()');
    await state('Thinking');
    await count('requests', 1);
    assert.equal((await mock('request()')).message, 'Compare AC and DC in a resistor');
    assert.equal((await mock('request()')).model, 'auto');
    assert.equal((await mock('request()')).preferences.delivery, 'live');
    await mock('voices([["urn:live", "Local Live voice", "en-US", true]])');
    await reply('The current follows the applied voltage.', 'completed', true);
    await state('Speaking');
    assert.deepEqual(await mock('transport()'), { cancelled: true, closed: false });
    assert.equal(await run('Boolean(' + aria('Stop active response') + ')'), false);
    await delay(900);
    assert.deepEqual(await counts(), { requests: 1, captures: 1, playback: 1, overlap: 0 });
    await mock('audioEnd()');
    await state('Ready to listen');
    await count('captures', 2);
    const timing = await mock('timing()');
    t.diagnostic(JSON.stringify({ syntheticMs: {
      recognitionEndpoint: timing.captureStop - timing.speechEnd,
      syntheticRequest: timing.reply - timing.request,
      responseFrameToSynthesisQueue: timing.speak - timing.reply,
      callbackStart: timing.audioStart - timing.speak,
      controlledPlayback: timing.audioEnd - timing.audioStart,
      microphoneRearm: timing.captureStart - timing.audioEnd,
    } }));
    await finish('What happens if we double that voltage?');
    await count('requests', 2);
    assert.deepEqual((await mock('request()')).context.history, [
      { role: 'user', content: 'Compare AC and DC in a resistor' },
      { role: 'assistant', content: 'The current follows the applied voltage.' },
    ]);
    await reply('The current doubles.');
    await state('Speaking');
    await mock('audioEnd()');
    await count('captures', 3);
    await finish('The current doubles');
    await state('Paused');
    await text('matching the last playback');
    assert.deepEqual(await counts(), { requests: 2, captures: 3, playback: 2, overlap: 0 });
  });

  await t.test('reset in listening, thinking, speaking and rearm rejects obsolete activity', async () => {
    await fresh();
    await live();
    await mock('saveCaptureEvents()');
    await reset();
    await mock('fireStaleCapture()');
    assert.equal(await draft(), '');
    await live();
    await finish('Reset thinking question');
    await count('requests', 1);
    await reset();
    assert.equal((await mock('transport()')).aborted, true);
    await live();
    await finish('Reset speaking question');
    await count('requests', 2);
    await reply();
    await state('Speaking');
    await mock('savePlaybackEvents()');
    await reset();
    await mock('fireStalePlayback()');
    await live();
    await finish('Reset rearm question');
    await count('requests', 3);
    await reply();
    await state('Speaking');
    await mock('audioEnd()');
    await state('Ready to listen');
    await reset();
    await delay(950);
    assert.deepEqual(await counts(), { requests: 3, captures: 4, playback: 2, overlap: 0 });
  });

  await t.test('Auto-Speak, visibility, speech stop and request stop each invalidate rearm', async () => {
    await fresh();
    await live();
    await finish('Settings test');
    await count('requests', 1);
    await reply();
    await state('Speaking');
    await settings();
    await mock('audioEnd()');
    await click($('#autoSpeak'));
    await closeSettings();
    await state('Paused');
    await delay(950);
    assert.equal((await counts()).captures, 1);
    await settings();
    await click($('#autoSpeak'));
    await closeSettings();
    await live();
    await finish('Hidden test');
    await count('requests', 2);
    await reply();
    await state('Speaking');
    await mock('audioEnd()');
    await state('Ready to listen');
    await mock('visibility("hidden")');
    await state('Paused');
    await delay(950);
    assert.equal((await counts()).captures, 2);
    await mock('visibility("visible")');
    await live();
    await finish('Playback stop test');
    await count('requests', 3);
    await reply();
    await state('Speaking');
    await mock('savePlaybackEvents()');
    await click(button('Stop speech'));
    await mock('fireStalePlayback()');
    await state('Paused');
    await live();
    await finish('Request stop test');
    await count('requests', 4);
    await click(aria('Stop active response'));
    await state('Paused');
    assert.equal((await mock('transport()')).aborted, true);
    assert.deepEqual(await counts(), { requests: 4, captures: 4, playback: 3, overlap: 0 });
  });

  await t.test('visual-only, truncated, failed and synthesis-error turns pause with recovery', async () => {
    await fresh();
    await live();
    await finish('Show a visual');
    await count('requests', 1);
    await reply('');
    await state('Paused');
    await text('BJT vs MOSFET');
    await text('The response has no text to read aloud.');
    await live();
    await finish('Truncation case');
    await count('requests', 2);
    await reply('Partial answer', 'truncated');
    await state('Paused');
    await text('The response was truncated.');
    await text('Partial answer');
    assert.equal(await run('Boolean(' + aria('Read response aloud with ARC Voice') + ')'), false);
    await live();
    await finish('Speech error case');
    await count('requests', 3);
    await reply();
    await state('Speaking');
    await mock('audioError()');
    await state('Paused');
    await text('Speech playback failed.');
    await live();
    await finish('Failure case');
    await count('requests', 4);
    await mock('fail()');
    await state('Paused');
    await text('The response is unavailable.');
    assert.equal(await draft(), 'Failure case');
    assert.deepEqual(await counts(), { requests: 4, captures: 4, playback: 1, overlap: 0 });
  });

  await t.test('Live rearm respects lingering audio and restoring a local archive cancels capture', async () => {
    await fresh();
    await live();
    await finish('Archive this question');
    await count('requests', 1);
    await reply('A response for the archive.');
    await state('Speaking');
    await mock('audioEnd()');
    await mock('audioBusy()');
    await state('Paused');
    await text('Wait for audio playback to finish');
    assert.equal((await counts()).captures, 1);
    await click(aria('Open Knowledge Vault & Session History'));
    await click('Array.from(document.querySelectorAll("button")).find(button => button.textContent.includes("Save chat"))');
    await text('Chat saved locally.');
    await fresh();
    const archive = $('[aria-label^="Restore session: "]');
    await live();
    await mock('saveCaptureEvents()');
    await click(archive);
    await text('A response for the archive.');
    await mock('fireStaleCapture()');
    assert.deepEqual(await counts(), { requests: 0, captures: 1, playback: 0, overlap: 0 });
    assert.equal(await run('Boolean(' + aria('Read response aloud with ARC Voice') + ')'), true);
  });

  await t.test('archiving an incomplete stream keeps its text available without granting read-aloud', async () => {
    await fresh();
    await edit('Archive while still waiting');
    await click(aria('Send message'));
    await count('requests', 1);
    await mock('chunk("This calculation is provisional.")');
    await text('This calculation is provisional.');
    assert.equal(await run('Boolean(' + aria('Read response aloud with ARC Voice') + ')'), false);
    await click(aria('Open Knowledge Vault & Session History'));
    await click('Array.from(document.querySelectorAll("button")).find(button => button.textContent.includes("Save chat"))');
    await text('Chat saved locally.');
    await fresh();
    await click($('[aria-label^="Restore session: Archive while still waiting"]'));
    await text('This calculation is provisional.');
    assert.equal(await run('Boolean(' + aria('Read response aloud with ARC Voice') + ')'), false);
    assert.deepEqual(await counts(), { requests: 0, captures: 0, playback: 0, overlap: 0 });
  });

  await t.test('the active image survives an acknowledgment and ejection stops inspection', async () => {
    await fresh();
    await mock('attach(true)');
    await text('fixture.png');
    await edit('Read the label in this image.');
    await click(aria('Send message'));
    await count('requests', 1);
    const first = await mock('request()');
    assert.equal(first.modality, 'vision');
    assert.ok(first.images[0].sourceArtifactId);
    await count('playback', 1);
    await mock('audioEnd()');

    await edit('Thanks, that makes sense.');
    await click(aria('Send message'));
    await count('requests', 2);
    assert.equal((await mock('request()')).modality, 'text');
    await reply('You’re welcome.');
    await count('playback', 2);
    await mock('audioEnd()');

    await edit('What about the other one?');
    await click(aria('Send message'));
    await count('requests', 3);
    const followup = await mock('request()');
    assert.equal(followup.modality, 'vision');
    assert.equal(followup.images[0].sourceArtifactId, first.images[0].sourceArtifactId);
    assert.equal(followup.preferences.delivery, undefined);
    await count('playback', 3);
    await mock('audioEnd()');

    await click(aria('Remove image from context'));
    await edit('What about the other one?');
    await click(aria('Send message'));
    await text('The referenced image is unavailable.');
    assert.deepEqual(await counts(), { requests: 3, captures: 0, playback: 3, overlap: 0 });
  });

  const local = ['urn:local', 'Local English', 'en-US', true];
  const remote = ['urn:remote', 'Remote English', 'en-US', false, true];
  const other = ['urn:other', 'Local French', 'fr-FR', true];
  const voiceTrigger = $('#avtrigger');
  const chooseVoice = async (nameOrId) => {
    const label = nameOrId.startsWith('browser:') ? (nameOrId.includes(remote[0]) ? remote[1] : nameOrId.includes(local[0]) ? local[1] : other[1]) : nameOrId;
    await click(voiceTrigger);
    await click(`Array.from(document.querySelectorAll("#avlist .voiceOption")).find(b => b.textContent.includes(${JSON.stringify(label)}))`);
  };
  const savedVoiceId = () => run('JSON.parse(localStorage.getItem("arc_voice_settings") || "{}").voiceId');

  await t.test('delayed voice enumeration resolves an explicit preview without a microphone', async () => {
    await fresh();
    await settings();
    await click(button('Preview'));
    await text('Starting preview…');
    assert.equal((await counts()).playback, 0);
    await mock('voices(' + JSON.stringify([remote, local, other]) + ')');
    await count('playback', 1);
    assert.equal((await mock('attempts()'))[0].voice, local[0]);
    await text('Playing preview…');
    await mock('audioEnd()');
    await text('Preview finished.');
    assert.equal((await counts()).captures, 0);
    await chooseVoice('browser:' + remote[0]);
    await mock('voices(' + JSON.stringify([local]) + ')');
    await text('Saved voice unavailable. Using Automatic selection.');
    assert.equal(await savedVoiceId(), 'browser:' + remote[0]);
    await mock('voices(' + JSON.stringify([local, remote]) + ')');
    await until(() => run('document.querySelector("#avvalue")?.textContent?.includes("Remote English")'), 'restored browser voice');
    assert.equal((await counts()).playback, 1);
    await click(button('Preview'));
    await count('playback', 2);
    assert.equal((await mock('attempts()'))[1].voice, remote[0]);
    await mock('audioEnd()');
  });

  await t.test('compatible local fallback runs once before start and never after progress', async () => {
    await fresh();
    await settings();
    await mock('voices(' + JSON.stringify([remote, other, local]) + ')');
    await until(() => run('document.querySelectorAll("#avlist .voiceOption").length === 4'), 'browser voices');
    await chooseVoice('browser:' + remote[0]);
    await mock('autoStart(false)');
    await click(button('Preview'));
    await count('playback', 1);
    await mock('savePlaybackEvents()');
    await mock('audioError("synthesis-failed")');
    await count('playback', 2);
    assert.deepEqual((await mock('attempts()')).map(attempt => attempt.voice), [remote[0], local[0]]);
    await mock('fireStalePlayback()');
    await mock('audioError("synthesis-failed")');
    await text('Preview failed.');
    assert.equal((await counts()).playback, 2);
    await click(button('Preview'));
    await count('playback', 3);
    await mock('audioStart()');
    await text('Playing preview…');
    await mock('audioError("synthesis-failed")');
    await text('Preview failed.');
    assert.equal((await counts()).playback, 3);
    await click(button('Preview'));
    await count('playback', 4);
    await mock('audioError("synthesis-failed", 3)');
    assert.equal((await counts()).playback, 4);
    await mock('voices(' + JSON.stringify([remote, other]) + ')');
    await click(button('Preview'));
    await count('playback', 5);
    await mock('audioError("synthesis-failed")');
    assert.equal((await counts()).playback, 5);
    assert.equal((await counts()).captures, 0);
    assert.equal(await savedVoiceId(), 'browser:' + remote[0]);
  });

  await t.test('Live does not replay completed chunks or rearm after a later utterance fails', async () => {
    await fresh();
    await settings();
    await mock('voices(' + JSON.stringify([remote, local]) + ')');
    await until(() => run('document.querySelectorAll("#avlist .voiceOption").length === 3'), 'browser voices');
    await chooseVoice('browser:' + remote[0]);
    await closeSettings();
    await live();
    await finish('Read the long answer');
    await count('requests', 1);
    await mock('autoStart(false)');
    const sentence = 'The approximation is likely valid when the resistor remains within its ratings. ';
    await reply(sentence.repeat(5));
    await count('playback', 1);
    await mock('audioError("synthesis-failed")');
    await count('playback', 2);
    await mock('audioStart()');
    await mock('audioEnd()');
    await count('playback', 3);
    const attempts = await mock('attempts()');
    assert.deepEqual(attempts.map(attempt => attempt.voice), [remote[0], local[0], local[0]]);
    assert.equal(attempts[0].text, attempts[1].text);
    assert.ok(attempts.every(attempt => attempt.text.length <= 220));
    await mock('audioError("synthesis-failed")');
    await state('Paused');
    await delay(850);
    assert.deepEqual(await counts(), { requests: 1, captures: 1, playback: 3, overlap: 0 });
  });

  await t.test('rapid preview changes cancel stale work and leave manual playback isolated', async () => {
    await fresh();
    await edit('An answer to read');
    await click(aria('Send message'));
    await count('requests', 1);
    await mock('voices(' + JSON.stringify([local, remote]) + ')');
    await reply('This is likely valid.');
    await count('playback', 1);
    await mock('audioEnd()');
    await settings();
    await click(button('Preview'));
    await count('playback', 2);
    await mock('savePlaybackEvents()');
    await chooseVoice('browser:' + remote[0]);
    await text('Preview stopped.');
    await mock('fireStalePlayback()');
    assert.equal((await counts()).playback, 2);
    await click(button('Preview'));
    await count('playback', 3);
    await click(button('Stop'));
    await text('Preview stopped.');
    await click(button('Preview'));
    await count('playback', 4);
    await closeSettings();
    await click(aria('Read response aloud with ARC Voice'));
    await count('playback', 5);
    await settings();
    await closeSettings();
    await state('Speaking');
    await mock('audioEnd()');
    assert.equal((await counts()).captures, 0);
  });

  await t.test('an empty list uses the browser default with honest status and a watchdog', async () => {
    await fresh();
    await settings();
    await text('No playback voices reported');
    await mock('autoStart(false)');
    await click(button('Preview'));
    await count('playback', 1);
    assert.equal((await mock('attempts()'))[0].voice, undefined);
    await text('Browser default');
    await mock('savePlaybackEvents()');
    await until(() => run('document.body.innerText.includes("Speech preview did not start in time")'), 'synthesis watchdog', 26000);
    await mock('fireStalePlayback()');
    assert.deepEqual(await counts(), { requests: 0, captures: 0, playback: 1, overlap: 0 });

    await mock('voices(' + JSON.stringify([local]) + ')');
    await mock('autoStart(true)');
    await run(`(() => { const el = document.querySelector("#ar"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "1.5"); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await click(button('Preview'));
    await text('Playing preview…');
    await until(() => run('document.body.innerText.includes("Speech preview did not finish in time")'), 'playback watchdog', 19000);
    assert.deepEqual(await counts(), { requests: 0, captures: 0, playback: 2, overlap: 0 });
  });

  assert.deepEqual(exceptions, []);
});
