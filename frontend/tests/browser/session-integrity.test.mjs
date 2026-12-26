import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openWorkbench, until } from './workbench.mjs';

async function workspace(t, init = '') {
  const posts = [];
  const pending = new Map();
  const { origin, run, send, exceptions, requests } = await openWorkbench(t, {
    configFile: false,
    envDir: false,
    plugins: [{
      name: 'synthetic-responses',
      configurePreviewServer(server) {
        server.middlewares.use('/api', async (req, res) => {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const body = JSON.parse(Buffer.concat(chunks).toString());
          posts.push({ path: req.url, body });
          if (body.message === 'Hold stream') {
            res.setHeader('Content-Type', 'text/event-stream');
            res.write('event: chunk\ndata: {"delta":"Readable partial answer"}\n\n');
          }
          if (body.message.startsWith('Hold')) await new Promise(resolve => pending.set(body.message, resolve));
          if (res.destroyed) return;
          if (body.message === 'Failed upload' ||
              (body.message === 'Retry this' && posts.filter(p => p.body.message === body.message).length === 1)) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { code: 'UPSTREAM_UNAVAILABLE', message: 'Synthetic failure' } }));
            return;
          }
          const answer = 'Reply ' + body.message + ' $x^2$ ![remote alt](https://tracker.invalid/pixel) ![local alt](/pixel)';
          const response = { status: 'success', provider: 'Synthetic', modelId: 'mock', answer, completionState: 'completed' };
          if (req.url.startsWith('/analyze')) {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(response));
          } else {
            if (!res.headersSent) res.setHeader('Content-Type', 'text/event-stream');
            res.write('event: chunk\ndata: ' + JSON.stringify({ delta: answer }) + '\n\n');
            res.end('event: done\ndata: ' + JSON.stringify({ response }) + '\n\n');
          }
        });
      },
    }],
  });
  t.after(() => {
    for (const release of pending.values()) release();
    assert.deepEqual(exceptions, []);
    assert.ok(!requests.some(url => url.endsWith('/pixel')), 'no Markdown image requests');
  });
  if (init) await send('Page.addScriptToEvaluateOnNewDocument', { source: init });
  const wait = expr => until(() => run(expr), expr);
  const click = async selector => {
    const element = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await wait('Boolean(' + element + ')');
    await run(element + '.click()');
  };
  const button = label => click('[aria-label="' + label + '"]');
  const visible = text => wait('document.body.innerText.includes(' + JSON.stringify(text) + ')');
  async function navigate() {
    await send('Page.navigate', { url: origin });
    await wait('Boolean(document.querySelector("textarea"))');
  }
  async function type(text) {
    await run(`{
      const field = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(text)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }`);
    await wait('document.querySelector("textarea").value === ' + JSON.stringify(text));
  }
  async function submit(text) {
    await type(text);
    const n = posts.length;
    await button('Send message');
    await until(() => posts.length > n, 'HTTP POST');
    if (!text.startsWith('Hold') && text !== 'Failed upload' && text !== 'Retry this') {
      await visible('Reply ' + text);
      await wait('Boolean(document.querySelector(\'[aria-label="Send message"]\'))');
    }
    return posts[n];
  }
  async function attach(...names) {
    await run(`{
      const dt = new DataTransfer();
      for (const name of ${JSON.stringify(names)}) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'rgb(' + name.charCodeAt(0) + ',0,0)';
        ctx.fillRect(0,0,8,8);
        const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
        dt.items.add(new File([bytes], name, { type: 'image/png' }));
      }
      const input = document.querySelector('input[type=file]');
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }`);
    await wait(`Boolean(document.querySelector('[aria-label="Remove ${names[0]}"]'))`);
  }
  async function save(status = 'Chat saved locally.') {
    await button('Open Knowledge Vault & Session History');
    await visible('Save chat');
    await run('[...document.querySelectorAll("button")].find(b => b.textContent.includes("Save chat")).click()');
    await visible(status);
    await button('Close Knowledge Vault drawer');
    await wait('!document.querySelector("#arc-vault-drawer-title")');
  }
  const restore = title => click('#ss [aria-label="Restore session: ' + title + '"]');
  async function press(key, modifiers = 0) {
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', {
        type, key, modifiers, windowsVirtualKeyCode: key === 'Escape' ? 27 : 13,
        ...(type === 'keyDown' && key === 'Enter' ? { text: '\r' } : {}),
      });
    }
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 860, mobile: false, deviceScaleFactor: 1 });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await navigate();
  return { run, send, wait, click, button, visible, navigate, type, submit, attach, save, restore, posts, pending, press };
}

test('retry after a provider failure keeps one turn and excludes the failed attempt from history', async t => {
  const { run, wait, submit, visible, save } = await workspace(t);
  await submit('Prior turn');
  const failed = await submit('Retry this');
  await wait('document.querySelector("textarea").value === "Retry this"');
  const retry = await submit('Retry this');
  await visible('Reply Retry this');
  assert.deepEqual(retry.body.context.history, failed.body.context.history);
  await save();
  const [chat] = (await database(run)).sessions;
  assert.deepEqual(chat.messages.filter(m => m.role === 'user').map(m => m.content), ['Prior turn', 'Retry this']);
});

test('resaving updates only the active archive, even after restore or identical opening prompts', async t => {
  const { run, wait, button, submit, save, visible, navigate } = await workspace(t);
  await submit('Same title');
  await save();
  const [first] = (await database(run)).sessions;
  await submit('Follow up');
  await save();
  const [updated, extra] = (await database(run)).sessions;
  assert.equal(extra?.id, undefined);
  assert.equal(updated.id, first.id);
  assert.equal(updated.created_at, first.created_at);
  assert.equal(updated.messages.length, 4);
  await button('Start fresh session');
  await submit('Same title');
  await save();
  const chats = (await database(run)).sessions;
  assert.equal(chats.length, 2);
  const other = chats.find(s => s.id !== first.id);
  await navigate();
  await wait('document.querySelectorAll("#ss [aria-label^=Restore]").length === 2');
  await run('document.querySelectorAll("#ss [aria-label^=Restore]")[1].click()');
  await visible('Reply Follow up');
  await submit('After reload');
  await save();
  const final = (await database(run)).sessions;
  assert.equal(final.length, 2);
  assert.equal(final.find(s => s.id === first.id).messages.length, 6);
  assert.deepEqual(final.find(s => s.id === other.id), other);
});

test('settings shortcuts select their named panels on every open', async t => {
  const { run, wait, click, button, press } = await workspace(t);
  for (const tab of ['engine', 'voice', 'appearance']) {
    if (tab === 'appearance') await button('Workspace Settings');
    else {
      await click('#rt');
      await run(`document.querySelectorAll('[role=menuitem]')[${tab === 'engine' ? 2 : 1}].click()`);
    }
    await wait('document.activeElement.getAttribute("aria-label") === "Close settings"');
    assert.equal(await run('document.querySelector("[role=tab][aria-selected=true]").id'), 'set-tab-' + tab);
    await press('Escape');
  }
});

test('keyboard submission restores desktop focus, protects new focus and ignores rapid repeats', async t => {
  const { run, wait, type, press, pending, posts, visible, button } = await workspace(t);
  await type('Hold first');
  await run('document.querySelector("textarea").focus()');
  await press('Enter');
  await press('Enter');
  await until(() => pending.has('Hold first'), 'first request');
  pending.get('Hold first')();
  await visible('Reply Hold first');
  await wait('!document.querySelector("textarea").disabled');
  assert.equal(posts.length, 1);
  assert.equal(await run('document.activeElement.tagName'), 'TEXTAREA');
  await press('Enter', 8);
  await wait('document.querySelector("textarea").value === "\\n"');
  await button('Start fresh session');
  await type('Hold second');
  await press('Enter');
  await until(() => pending.has('Hold second'), 'second request');
  await run('document.querySelector("#se").focus()');
  pending.get('Hold second')();
  await visible('Reply Hold second');
  assert.equal(await run('document.activeElement.id'), 'se');
});

test('Escape dismisses overlays before stopping generation and retains partial content', async t => {
  const { run, wait, submit, press, click, visible, save } = await workspace(t);
  await submit('Hold stream');
  await visible('Readable partial answer');
  for (const selector of ['#rt', '#se', '[aria-label="Open Knowledge Vault & Session History"]']) {
    await click(selector);
    await wait('Boolean(document.querySelector("[role=menu], [role=dialog], #arc-vault-drawer-title"))');
    if (selector.startsWith('[aria-label')) {
      await run('[...document.querySelectorAll("button")].find(b => b.textContent.includes("Save chat")).click()');
      await visible('Chat saved locally.');
      const snapshot = (await database(run)).sessions[0].messages.at(-1);
      assert.equal(snapshot.content, 'Readable partial answer');
      assert.equal(snapshot.metadata.completion_state, 'interrupted');
    }
    await press('Escape');
    await wait('!document.querySelector("[role=menu], [role=dialog], #arc-vault-drawer-title")');
    assert.equal(await run('document.body.dataset.gen'), 'true');
  }
  await run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }))`);
  await run(`{
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
  }`);
  await press('Escape');
  await run('document.activeElement.remove()');
  assert.equal(await run('document.body.dataset.gen'), 'true');
  await press('Escape');
  await visible('Response stopped.');
  await wait('!document.body.dataset.gen');
  await save();
  const { sessions } = await database(run);
  assert.equal(sessions.length, 1);
  const partial = sessions[0].messages.at(-1);
  assert.equal(partial.metadata.error_type, 'ABORTED');
  assert.equal(partial.content, 'Readable partial answer');
  assert.equal(partial.metadata.completion_state, 'interrupted');
  assert.equal(partial.metadata.status, 'error');
  const next = await submit('Continue');
  assert.ok(!next.body.context.history.some(m => m.content === partial.content));
});

test('mobile rail consumes Escape first and completion leaves the keyboard closed', async t => {
  const { send, run, wait, navigate, submit, button, press, pending, visible } = await workspace(t);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, mobile: true, deviceScaleFactor: 2 });
  await navigate();
  assert.notEqual(await run('document.activeElement.tagName'), 'TEXTAREA');
  await submit('Hold mobile');
  await button('Open menu');
  await press('Escape');
  await wait('!document.body.classList.contains("open")');
  assert.equal(await run('document.body.dataset.gen'), 'true');
  pending.get('Hold mobile')();
  await visible('Reply Hold mobile');
  assert.notEqual(await run('document.activeElement.tagName'), 'TEXTAREA');
});

test('privacy choice survives reload and isolates the first text and vision POSTs', async t => {
  const { run, wait, click, button, visible, navigate, submit, attach, save, restore } = await workspace(t);
  async function choose(mode) {
    await button('Workspace Settings');
    await click('#set-tab-engine');
    await visible('Strict (Context Isolation)');
    await run(`[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('${mode}')).click()`);
    await button('Close settings');
  }
  await attach('confidential.png');
  await submit('Original circuit');
  await wait('Boolean(document.querySelector(".katex"))');
  await visible('remote alt');
  await save();
  await choose('Strict');
  assert.equal(await run("localStorage.getItem('arc_privacy_mode')"), 'strict');
  await navigate();
  await restore('Original circuit');
  await visible('Reply Original circuit');
  const { body } = await submit('Explain Ohm’s law');
  assert.deepEqual(body.context, { history: [] });
  assert.equal(body.attachments, undefined);
  assert.equal(body.evidence, undefined);
  assert.equal(body.images, undefined);
  await attach('current.png');
  const vision = (await submit('Inspect diagram')).body;
  assert.deepEqual(vision.context, { history: [] });
  assert.deepEqual(vision.attachments.map(a => a.name), ['current.png']);
  assert.equal(vision.attachments[0].id, vision.images[0].sourceArtifactId);
  assert.doesNotMatch(JSON.stringify(vision), /confidential|Original circuit/);
  await choose('Guarded');
  await navigate();
  await restore('Original circuit');
  await visible('Reply Original circuit');
  const guarded = (await submit('Explain that further')).body;
  assert.ok(guarded.context.history.length && guarded.context.sessionId);
});

for (const denied of [false, true]) {
  test('throwing IndexedDB getter with ' + (denied ? 'volatile' : 'localStorage') + ' fallback', async t => {
    const block = key => `Object.defineProperty(window, '${key}', { get() { throw new DOMException("Blocked","SecurityError"); } });`;
    const { run, button, submit, save, restore, visible, navigate, wait } = await workspace(t,
      block('indexedDB') + (denied ? block('localStorage') : '') + 'window.confirm = () => true;');
    await submit('Fallback circuit');
    const status = denied ? 'Session saved in volatile memory' : 'Saved a limited snapshot';
    await save(status);
    await submit('Update fallback');
    await save(status);
    assert.equal(await run('document.querySelectorAll("#ss [aria-label^=Restore]").length'), 1);
    await button('Start fresh session');
    if (!denied) {
      assert.equal(await run("JSON.parse(localStorage.arc_local_sessions)[0].messages.length"), 4);
      await navigate();
    }
    await restore('Fallback circuit');
    await visible('Reply Fallback circuit');
    await visible('Reply Update fallback');
    if (denied) assert.deepEqual((await submit('Explain that further')).body.context, { history: [] });
    await button('Delete archived session: Fallback circuit');
    await wait('!document.querySelector("#ss [aria-label^=Restore]")');
    if (!denied) assert.deepEqual(await run('JSON.parse(localStorage.arc_local_sessions)'), []);
  });
}

async function database(run) {
  return run(`(async () => {
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const db = await read(indexedDB.open('arc_workspace_db'));
    const sessions = await read(db.transaction('sessions').objectStore('sessions').getAll());
    const artifacts = await read(db.transaction('artifacts').objectStore('artifacts').getAll());
    db.close();
    return { sessions, artifacts: await Promise.all(artifacts.map(async a => ({
      id: a.id[1], name: a.name, owner: a.sessionId,
      bytes: btoa(String.fromCharCode(...new Uint8Array(await a.fileBlob.arrayBuffer()))),
    }))) };
  })()`);
}

test('submitted bytes, order and provenance survive removal, archive and reload', async t => {
  const { run, wait, button, submit, attach, save, restore, visible, navigate } = await workspace(t);
  await attach('alpha.png', 'beta.png', 'discard.png');
  await button('Remove discard.png');
  const first = (await submit('Compare boards')).body;
  assert.deepEqual(first.images.map(i => i.name), ['alpha.png', 'beta.png']);
  // Transport IDs are indexed within each POST. Source IDs and bytes identify the image.
  const identity = ({ sourceArtifactId, dataUrl }) => ({ sourceArtifactId, dataUrl });
  const [a, b] = first.images;
  assert.notEqual(a.dataUrl, b.dataUrl);
  await attach('private.png');
  await button('Remove private.png');
  assert.deepEqual((await submit('Inspect the active image')).body.images.map(identity), [identity(b)]);
  assert.deepEqual((await submit('Inspect alpha.png')).body.images.map(identity), [identity(a)]);
  assert.deepEqual((await submit('What is its value?')).body.images.map(identity), [identity(a)]);
  await attach('retry.png');
  await submit('Failed upload');
  await wait('document.querySelector("textarea").value === "Failed upload"');
  await button('Remove retry.png');
  await attach('still-draft.png');
  await save();
  const { sessions, artifacts } = await database(run);
  assert.equal(sessions.length, 1);
  assert.equal(artifacts.length, 2);
  assert.deepEqual(sessions[0].messages[0].imageArtifactIds, [a.sourceArtifactId, b.sourceArtifactId]);
  for (const img of first.images) {
    const stored = artifacts.find(row => row.id === img.sourceArtifactId);
    assert.equal(stored.owner, sessions[0].id);
    assert.equal(stored.bytes, img.dataUrl.split(',')[1]);
  }
  assert.doesNotMatch(JSON.stringify(sessions) + await run('localStorage.arc_local_sessions'), /discard.png|private.png|retry.png|Failed upload|still-draft.png|blob:/);
  await navigate();
  await restore('Compare boards');
  await visible('Reply Compare boards');
  await wait('Array.from(document.querySelectorAll(\'img[alt="Uploaded image"]\')).filter(i=>i.naturalWidth).length === 2');
  assert.deepEqual((await submit('Check again')).body.images.map(identity), [identity(a)]);
  assert.deepEqual((await submit('Inspect the active image')).body.images.map(identity), [identity(b)]);
  await button('Open Knowledge Vault & Session History');
  await visible('Session images (2)');
  await run(`document.querySelector('[aria-label="Remove alpha.png from context"]').closest('[role=button]').click()`);
  await button('Close Knowledge Vault drawer');
  await wait('Boolean(document.querySelector(\'img[alt="alpha.png"]\'))');
  assert.deepEqual((await submit('Read the label in this image')).body.images.map(identity), [identity(a)]);
});

test('fresh chats, deliberate draft recovery and active reselection preserve ownership', async t => {
  const { run, wait, type, button, submit, attach, save, restore, visible, pending } = await workspace(t);
  const fresh = async () => {
    await button('Start fresh session');
    await wait('!document.body.classList.contains("chat")');
    assert.equal(await run('document.querySelector("textarea").value'), '');
    assert.equal(await run('document.querySelectorAll("#attl img, .active-scope-bar img").length'), 0);
  };
  await submit('Saved A');
  await save();
  await submit('Extra work');
  await type('Retain A');
  await attach('delta.png');
  await restore('Saved A');
  await visible('Reply Extra work');
  assert.equal(await run('document.querySelector("textarea").value'), 'Retain A');
  await fresh();
  await type('Unsaved text');
  await attach('park.png');
  await restore('Saved A');
  await visible('Reply Saved A');
  await wait('document.querySelector("textarea").value === "Retain A"');
  await visible('delta.png');
  const sent = (await submit('Inspect recovered')).body;
  assert.ok(sent.images[0].sourceArtifactId);
  assert.deepEqual((await submit('Look closer at this image')).body.images, sent.images);
  await submit('Hold response');
  await restore('Saved A');
  pending.get('Hold response')();
  await visible('Reply Hold response');
  await fresh();
  await button('Resume unsaved draft');
  await wait('document.querySelector("textarea").value === "Unsaved text"');
  await visible('park.png');
  const recovered = (await submit('Inspect parked')).body;
  assert.equal(recovered.images[0].name, 'park.png');
  assert.deepEqual(recovered.context, { history: [] });
  await type('Do not inherit');
  await attach('forgotten.png');
  await fresh();
  assert.equal((await submit('Explain a resistor')).body.attachments, undefined);
});

// Delay dispatch to the application without replacing the real database transactions.
function delayStorage() {
  const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function (...args) {
    const request = open.apply(this, args);
    if (window.delayNextOpen) {
      window.delayNextOpen = false;
      request.addEventListener('success', event => {
        event.stopImmediatePropagation();
        window.releaseOpen = () => {
          window.releaseOpen = null;
          request.onsuccess(event);
        };
      });
    }
    return request;
  };
  window.confirm = () => true;
}

test('delayed restores, deletes, saves and late responses cannot replace newer work', async t => {
  const { run, wait, type, button, submit, attach, save, restore, visible, pending } =
    await workspace(t, '(' + delayStorage + ')()');
  const hold = async action => {
    await run('window.delayNextOpen = true');
    await action();
    await wait('Boolean(window.releaseOpen)');
  };
  const active = title => wait(`document.querySelector('#ss [aria-current=true]')?.textContent === '${title}'`);
  for (const title of ['Chat A','Chat B','Chat C']) {
    await button('Start fresh session');
    await submit(title);
    await save();
    await active(title);
  }
  await hold(() => restore('Chat A'));
  await restore('Chat B');
  await active('Chat B');
  await run('releaseOpen()');
  await submit('Hold old');
  await restore('Chat C');
  await active('Chat C');
  await submit('Hold new');
  pending.get('Hold old')();
  pending.get('Hold new')();
  await visible('Reply Hold new');
  assert.equal(await run('document.body.innerText.includes("Hold old")'), false);
  await hold(() => restore('Chat B'));
  await type('Edited during storage read');
  await attach('zeta.png');
  await run('releaseOpen()');
  await active('Chat B');
  await restore('Chat C');
  await active('Chat C');
  await wait('document.querySelector("textarea").value === "Edited during storage read"');
  await visible('zeta.png');
  await hold(() => restore('Chat A'));
  await restore('Chat C');
  await run('releaseOpen()');
  await hold(() => button('Delete archived session: Chat A'));
  await restore('Chat B');
  await active('Chat B');
  await attach('kept.png');
  await run('releaseOpen()');
  await wait('!document.querySelector(\'[aria-label="Restore session: Chat A"]\')');
  await active('Chat B');
  await wait('document.querySelector("#attl img")?.naturalWidth > 0');
  await submit('Update B before switching');
  await button('Open Knowledge Vault & Session History');
  await visible('Save chat');
  await hold(() => run('[...document.querySelectorAll("button")].find(b => b.textContent.includes("Save chat")).click()'));
  await button('Close Knowledge Vault drawer');
  await button('Start fresh session');
  await type('Fresh work');
  await run('releaseOpen()');
  await until(async () => (await database(run)).sessions.some(s =>
    s.title === 'Chat B' && s.messages.some(m => m.content === 'Update B before switching')
  ), 'delayed update of Chat B');
  assert.equal((await database(run)).sessions.length, 2);
  const current = (await submit('Fresh work')).body;
  assert.deepEqual(current.context, { history: [] });
  assert.equal(current.attachments, undefined);
});
