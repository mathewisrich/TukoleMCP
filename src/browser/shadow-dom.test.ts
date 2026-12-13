// page.evaluate() below runs inside the page, so this file needs the browser's types.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { offlineFinder, offlineLinkReader, offlinePostingReader, type OfflineJobs } from "../jobs/finder.ts";
import { createServer as createTukole, type Tukole } from "../server/server.ts";
import { homePaths } from "../store/home.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { connectClient } from "../testing/client.ts";
import { SAMPLE_FACTS } from "../testing/fixtures.ts";
import { FormBrowser } from "./form-browser.ts";

/**
 * Open and closed shadow DOM handling:
 * - Open shadow roots (SmartRecruiters-style web components, including nested roots) are read,
 *   marked, filled, held against script-triggered submit while filling, masked in form pictures,
 *   checked for inline robot boxes, and submitted via sendButton().
 * - Closed shadow roots (imperative attachShadow({mode:'closed'}) and declarative shadowrootmode='closed')
 *   stay unread and are reported plainly as "can't be read".
 */

const NOW = new Date();

const OPEN_SHADOW_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Open Shadow Apply</title></head><body>
<h1>Software Engineer</h1>
<form id="sr-form" action="/send-open" method="post">
  <x-input id="fn" label="First name" type="text" required></x-input>
  <x-wrap id="ln-wrap" label="Last name"></x-wrap>
  <x-input id="em" label="Email" type="email" required></x-input>
  <x-input id="ph" label="Phone" type="tel"></x-input>
  <x-combo id="city" label="City" options="Austin, TX|New York, NY"></x-combo>
  <x-select id="auth" label="Are you legally authorized to work in the United States?" options="Yes|No" required></x-select>
  <x-drop id="cv" label="Resume/CV" required></x-drop>
  <x-input id="heard" label="How did you hear about us?" type="text" required></x-input>
  <x-button id="send-btn" label="Apply now"></x-button>
</form>
<script>
window.__premature = 0;
window.__sent = 0;
const form = document.getElementById('sr-form');
form.addEventListener('submit', (e) => { e.preventDefault(); window.__sent++; });

class XInput extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const s = this.attachShadow({ mode: 'open' });
    const req = this.hasAttribute('required') ? 'required aria-required="true"' : '';
    const star = this.hasAttribute('required') ? ' *' : '';
    s.innerHTML = '<label for="i">' + this.getAttribute('label') + star + '</label><input id="i" type="' + (this.getAttribute('type') || 'text') + '" ' + req + '>';
    if (this.id === 'fn') {
      // Simulate an eager script attempting form.requestSubmit() on input while Tukole holds sends.
      s.querySelector('input').addEventListener('input', () => {
        window.__premature++;
        form.requestSubmit();
      });
    }
  }
}
class XWrap extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const s = this.attachShadow({ mode: 'open' });
    s.innerHTML = '<x-input id="ln" label="' + this.getAttribute('label') + '" type="text" required></x-input>';
  }
}
class XCombo extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const s = this.attachShadow({ mode: 'open' });
    const items = (this.getAttribute('options') || '').split('|').map(o => '<li role="option">' + o + '</li>').join('');
    s.innerHTML = '<label for="c">' + this.getAttribute('label') + '</label><input id="c" role="combobox" aria-autocomplete="list" aria-expanded="false"><ul role="listbox" hidden>' + items + '</ul>';
    const inp = s.querySelector('input'), ul = s.querySelector('ul');
    inp.addEventListener('focus', () => { ul.hidden = false; inp.setAttribute('aria-expanded', 'true'); });
    ul.addEventListener('click', (e) => {
      const li = e.target.closest('[role="option"]');
      if (li) { inp.value = li.textContent; ul.hidden = true; inp.setAttribute('aria-expanded', 'false'); }
    });
  }
}
class XSelect extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const s = this.attachShadow({ mode: 'open' });
    const opts = (this.getAttribute('options') || '').split('|').map(o => '<option value="' + o + '">' + o + '</option>').join('');
    s.innerHTML = '<div class="wrap"><label for="sel">' + this.getAttribute('label') + ' *</label><select id="sel" required><option value="">Select</option>' + opts + '</select></div>';
  }
}
class XDrop extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const s = this.attachShadow({ mode: 'open' });
    s.innerHTML = '<label for="f">' + this.getAttribute('label') + ' *</label><input id="f" type="file" required>';
  }
}
class XButton extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const s = this.attachShadow({ mode: 'open' });
    s.innerHTML = '<button type="button">' + this.getAttribute('label') + '</button>';
    s.querySelector('button').addEventListener('click', () => {
      const val = (id, sel) => {
        if (id === 'ln-wrap') return document.getElementById('ln-wrap').shadowRoot.querySelector('x-input').shadowRoot.querySelector('input').value;
        return document.getElementById(id).shadowRoot.querySelector(sel).value;
      };
      fetch('/send-open', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          first: val('fn', 'input'),
          last: val('ln-wrap', 'input'),
          email: val('em', 'input'),
          city: val('city', 'input'),
          auth: val('auth', 'select'),
          heard: val('heard', 'input'),
          resume: document.getElementById('cv').shadowRoot.querySelector('input').files?.[0]?.name || '',
        }),
      }).then(() => { document.body.innerHTML = '<h1>Application submitted!</h1>'; });
    });
  }
}
customElements.define('x-input', XInput);
customElements.define('x-wrap', XWrap);
customElements.define('x-combo', XCombo);
customElements.define('x-select', XSelect);
customElements.define('x-drop', XDrop);
customElements.define('x-button', XButton);

window.__state = () => ({
  premature: window.__premature,
  sentEvent: window.__sent,
  fn: document.getElementById('fn')?.shadowRoot?.querySelector('input')?.value || '',
  ln: document.getElementById('ln-wrap')?.shadowRoot?.querySelector('x-input')?.shadowRoot?.querySelector('input')?.value || '',
  em: document.getElementById('em')?.shadowRoot?.querySelector('input')?.value || '',
  ph: document.getElementById('ph')?.shadowRoot?.querySelector('input')?.value || '',
  city: document.getElementById('city')?.shadowRoot?.querySelector('input')?.value || '',
  auth: document.getElementById('auth')?.shadowRoot?.querySelector('select')?.value || '',
  heard: document.getElementById('heard')?.shadowRoot?.querySelector('input')?.value || '',
  resume: document.getElementById('cv')?.shadowRoot?.querySelector('input')?.files?.[0]?.name || '',
});
</script></body></html>`;

const CLOSED_ONLY_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Closed Shadow Apply</title></head><body>
<h1>Software Engineer</h1>
<closed-app></closed-app>
<script>
customElements.define('closed-app', class extends HTMLElement {
  connectedCallback() {
    const s = this.attachShadow({ mode: 'closed' });
    s.innerHTML = '<form action="/send-closed" method="post"><label>First Name <input required></label><label>Email <input type="email" required></label><button type="submit">Submit</button></form>';
  }
});
</script></body></html>`;

const DECLARATIVE_CLOSED_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Declarative Closed Shadow</title></head><body>
<h1>Software Engineer</h1>
<decl-closed>
  <template shadowrootmode="closed">
    <form action="/send-closed" method="post">
      <label>First Name <input required></label>
      <label>Email <input type="email" required></label>
      <button type="submit">Submit</button>
    </form>
  </template>
</decl-closed>
</body></html>`;

const MIXED_SHADOW_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Mixed Open and Closed Shadow</title></head><body>
<h1>Software Engineer</h1>
<form id="mix" action="/send-mixed" method="post">
  <label for="fn">First Name *</label><input id="fn" required>
  <label for="ln">Last Name *</label><input id="ln" required>
  <label for="em">Email *</label><input id="em" type="email" required>
  <closed-secret></closed-secret>
  <button type="submit">Submit application</button>
</form>
<script>
window.__closedTouched = 0;
customElements.define('closed-secret', class extends HTMLElement {
  connectedCallback() {
    const s = this.attachShadow({ mode: 'closed' });
    s.innerHTML = '<label>Secret Box <input id="sec" type="text"></label>';
    s.querySelector('input').addEventListener('input', () => { window.__closedTouched++; });
  }
});
</script></body></html>`;

const ROBOT_SHADOW_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Shadow Robot Check</title></head><body>
<h1>Software Engineer</h1>
<form id="rf" action="/send-robot" method="post">
  <label for="fn">First Name *</label><input id="fn" required>
  <label for="ln">Last Name *</label><input id="ln" required>
  <label for="em">Email *</label><input id="em" type="email" required>
  <robot-box></robot-box>
  <button type="submit">Submit application</button>
</form>
<script>
customElements.define('robot-box', class extends HTMLElement {
  connectedCallback() {
    const s = this.attachShadow({ mode: 'open' });
    s.innerHTML = '<label><input id="rob" type="checkbox"> I am not a robot</label>';
  }
});
window.__robChecked = () => !!document.querySelector('robot-box')?.shadowRoot?.querySelector('#rob')?.checked;
</script></body></html>`;

const SHADOW_NATIVE_GET = `<!doctype html><html><head><meta charset="utf-8"><title>Shadow Native GET</title></head><body>
<h1>Software Engineer</h1>
<native-get-app></native-get-app>
<script>
window.__sd1YesClicks = 0;
window.__sd1SubmitFired = 0;
customElements.define('native-get-app', class extends HTMLElement {
  connectedCallback() {
    const s = this.attachShadow({ mode: 'open' });
    s.innerHTML = \`
      <form method="get" action="/sd1-sent">
        <label>First Name <input name="first_name"></label>
        <label>Last Name <input name="last_name"></label>
        <label>Email <input name="email" type="email"></label>
        <div role="group" aria-label="Are you legally authorized to work in the United States?"><button id="yes-btn" aria-pressed="false">Yes</button><button aria-pressed="false">No</button></div>
        <button type="submit">Submit application</button>
      </form>\`;
    s.getElementById('yes-btn').addEventListener('click', () => { window.__sd1YesClicks++; });
    s.querySelector('form').addEventListener('submit', () => { window.__sd1SubmitFired++; });
  }
});
</script></body></html>`;

const SHADOW_NATIVE_POST = `<!doctype html><html><head><meta charset="utf-8"><title>Shadow Native POST</title></head><body>
<h1>Software Engineer</h1>
<native-post-app></native-post-app>
<script>
window.__sd2YesClicks = 0;
window.__sd2SubmitFired = 0;
customElements.define('native-post-app', class extends HTMLElement {
  connectedCallback() {
    const s = this.attachShadow({ mode: 'open' });
    s.innerHTML = \`
      <form method="post" action="/sd2-sent">
        <label>First Name <input name="first_name"></label>
        <label>Last Name <input name="last_name"></label>
        <label>Email <input name="email" type="email"></label>
        <div role="group" aria-label="Are you legally authorized to work in the United States?"><button id="yes-btn" aria-pressed="false">Yes</button><button aria-pressed="false">No</button></div>
        <button type="submit">Submit application</button>
      </form>\`;
    s.getElementById('yes-btn').addEventListener('click', () => { window.__sd2YesClicks++; });
    s.querySelector('form').addEventListener('submit', () => { window.__sd2SubmitFired++; });
  }
});
</script></body></html>`;

let root = "";
let server: Server;
let base = "";
let posts: { path: string; body: string }[] = [];
let gets: string[] = [];
let browser: FormBrowser;
let tukole: Tukole;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; body: Record<string, any> }> {
  const result = await client.callTool({ name, arguments: args }, { timeout: 120_000 });
  const text = (result.content as { text: string }[]).map((c) => c.text).join("\n");
  let body: Record<string, any> = {};
  try { body = JSON.parse(text); } catch { /* refusal text */ }
  return { ok: result.isError !== true, body };
}

before(async () => {
  if (NO_BROWSER) return;
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("latin1")));
    req.on("end", () => {
      const pathOnly = (req.url ?? "/").split("?")[0]!;
      if (req.method === "POST") posts.push({ path: pathOnly, body });
      if (req.method === "GET" && pathOnly === "/sd1-sent") gets.push(req.url ?? "/");
      const routes: Record<string, string> = {
        "/open-shadow": OPEN_SHADOW_FORM,
        "/closed-only": CLOSED_ONLY_FORM,
        "/closed-decl": DECLARATIVE_CLOSED_FORM,
        "/mixed-shadow": MIXED_SHADOW_FORM,
        "/robot-shadow": ROBOT_SHADOW_FORM,
        "/shadow-native-get": SHADOW_NATIVE_GET,
        "/shadow-native-post": SHADOW_NATIVE_POST,
        "/sd1-sent": "<h1>Application submitted!</h1>",
        "/sd2-sent": "<h1>Application submitted!</h1>",
        "/send-open": "ok",
        "/send-closed": "ok",
        "/send-mixed": "ok",
        "/send-robot": "ok",
      };
      const html = routes[pathOnly];
      if (!html) return void res.writeHead(404).end("not found");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  root = await mkdtemp(path.join(tmpdir(), "tukole-shadow-"));
  const home = homePaths(path.join(root, "Tukole"));
  await mkdir(home.resumesDir, { recursive: true });
  await writeFile(
    home.factsFile,
    SAMPLE_FACTS
      .replace("SENTINEL-AUTH-YES", "Yes")
      .replace("SENTINEL-SPONSOR", "No")
      .replace("- Gender:\n", "- Gender: Female\n"),
  );
  const job = (title: string, p: string, company: string) => ({
    title, company, location: "Remote", remote: true, url: `${base}${p}`, postedAt: NOW.toISOString(),
    pay: null, yearsRequired: null, flags: [], postingRead: true,
    source: { kind: "listing" as const, feed: "fixture" }, foundBy: ["listings" as const], score: 1, why: [], matched: [],
  });
  const data: OfflineJobs = {
    jobs: [
      job("Software Engineer", "/open-shadow", "ShadowOpenCo"),
      job("Software Engineer", "/closed-only", "ShadowClosedCo"),
      job("Software Engineer", "/closed-decl", "ShadowDeclCo"),
      job("Software Engineer", "/mixed-shadow", "ShadowMixCo"),
      job("Software Engineer", "/robot-shadow", "ShadowRobotCo"),
      job("Software Engineer", "/shadow-native-get", "ShadowNativeGetCo"),
      job("Software Engineer", "/shadow-native-post", "ShadowNativePostCo"),
    ],
    postings: {},
  };
  browser = new FormBrowser({ allowLocal: true, download: false, env: process.env, jobSystemHosts: ["127.0.0.1"] });
  tukole = await createTukole({
    home, env: { TUKOLE_ALLOW_LOCAL_FORMS: "1" }, findLive: offlineFinder(data, () => NOW), readPosting: offlinePostingReader(data),
    readLink: offlineLinkReader(data, true), people: { webSearch: null, fetchText: async () => null }, browser,
  });
  client = await connectClient(tukole, "shadow-test");

  const allJobs = await call("find_jobs", { count: 20 });
  for (const jobRow of allJobs.body["jobs"] as { id: number }[]) {
    const pdf = path.join(home.resumesDir, `resume-${jobRow.id}.pdf`);
    await writeFile(pdf, "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
    const res = tukole.store.addResume({ jobId: jobRow.id, file: pdf, preview: null, pages: 1, lines: [], leftOut: [], madeAt: NOW.toISOString() });
    tukole.store.approveResume(res.id, NOW);
  }
});

after(async () => {
  await client?.close();
  await tukole?.close();
  if (server) await new Promise<void>((r) => server.close(() => r()));
  if (root) await rm(root, { recursive: true, force: true });
});

test("open shadow DOM: reads, fills, holds premature submits, masks private picture, attaches file, and submits via shadow sendButton", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  posts = [];
  const found = await call("find_jobs", { companies: ["ShadowOpenCo"] });
  const id = found.body["jobs"][0]["id"] as number;

  const fill = await call("fill_application", { job_id: id });
  assert.equal(fill.body["form_found"], true);
  assert.ok(fill.body["picture_of_the_form"], "private picture must succeed cleanly when masking inside open shadow root");

  const page = browser.form(id)!.page;
  const st = await page.evaluate(() => (window as any).__state());
  assert.equal(st.fn, "Test");
  assert.equal(st.ln, "Candidate", "nested open shadow root must be read and filled");
  assert.equal(st.em, "test@example.com");
  assert.equal(st.ph, "555-555-0100");
  assert.equal(st.city, "Austin, TX");
  assert.equal(st.auth, "Yes");
  assert.match(st.resume, /resume-\d+\.pdf/);
  assert.equal(st.sentEvent, 0, "holdingSubmits must hold form.requestSubmit triggered inside open shadow DOM");
  assert.equal(posts.length, 0);

  const ch = await call("change_form_answer", { job_id: id, question: "How did you hear about us?", answer: "GitHub" });
  assert.equal(ch.ok, true);
  assert.equal(ch.body["done"], true);

  const sub = await call("submit_application", { job_ids: [id], users_latest_message: "submit" });
  assert.equal(sub.ok, true);
  assert.equal(sub.body["results"][0]["submitted"], true);
  assert.equal(posts.length, 1);
  const sentBody = JSON.parse(posts[0]!.body);
  assert.equal(sentBody.first, "Test");
  assert.equal(sentBody.last, "Candidate");
  assert.equal(sentBody.heard, "GitHub");
});

test("closed shadow roots (imperative and declarative) stay out and report plainly as can't be read", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  for (const company of ["ShadowClosedCo", "ShadowDeclCo"]) {
    const id = (await call("find_jobs", { companies: [company] })).body["jobs"][0]["id"] as number;
    const fill = await call("fill_application", { job_id: id });
    assert.equal(fill.body["form_found"], false, `${company} must not expose closed shadow form`);
    assert.match(String(fill.body["note"] ?? ""), /can't be read/i, `${company} note must say can't be read`);
    assert.match(String(fill.body["next"] ?? ""), /can't be read/i, `${company} next guidance must say can't be read`);
  }
});

test("mixed page: readable form fills while closed shadow control stays untouched and is flagged can't be read", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const id = (await call("find_jobs", { companies: ["ShadowMixCo"] })).body["jobs"][0]["id"] as number;
  const fill = await call("fill_application", { job_id: id });
  assert.equal(fill.body["form_found"], true);
  assert.equal(fill.body["filled"], 3);
  assert.match(String(fill.body["closed_shadow_note"] ?? ""), /can't be read/i);
  const page = browser.form(id)!.page;
  assert.equal(await page.evaluate(() => (window as any).__closedTouched), 0);
});

test("inline robot checkbox inside open shadow DOM is reported at fill time and blocks submit", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  posts = [];
  const id = (await call("find_jobs", { companies: ["ShadowRobotCo"] })).body["jobs"][0]["id"] as number;
  const fill = await call("fill_application", { job_id: id });
  assert.equal(fill.body["form_found"], true);
  const checks = (fill.body["checks_the_user_must_clear"] ?? []) as string[];
  assert.ok(checks.some((c) => /I am not a robot/i.test(c)), "robot checkbox inside shadow DOM must be reported");
  const page = browser.form(id)!.page;
  assert.equal(await page.evaluate(() => (window as any).__robChecked()), false);
  const sub = await call("submit_application", { job_ids: [id], users_latest_message: "submit" });
  assert.equal(sub.body["results"][0]["submitted"], false);
  assert.equal(posts.length, 0);
});

test("native GET and POST forms inside open shadow DOM never submit when filling clicks typeless yes/no buttons", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  gets = [];
  posts = [];
  const getId = (await call("find_jobs", { companies: ["ShadowNativeGetCo"] })).body["jobs"][0]["id"] as number;
  const getFill = await call("fill_application", { job_id: getId });
  assert.equal(getFill.body["form_found"], true);
  assert.equal(gets.length, 0, "typeless button inside open shadow GET form must not submit during fill");
  assert.equal(browser.form(getId)!.page.url(), `${base}/shadow-native-get`);
  const sd1 = await browser.form(getId)!.page.evaluate(() => ({ clicks: (window as any).__sd1YesClicks, submits: (window as any).__sd1SubmitFired }));
  assert.equal(sd1.clicks, 1);
  assert.equal(sd1.submits, 0);
  const getSub = await call("submit_application", { job_ids: [getId], users_latest_message: "submit" });
  assert.equal(getSub.body["results"][0]["submitted"], true);
  assert.equal(gets.length, 1);

  const postId = (await call("find_jobs", { companies: ["ShadowNativePostCo"] })).body["jobs"][0]["id"] as number;
  const postFill = await call("fill_application", { job_id: postId });
  assert.equal(postFill.body["form_found"], true);
  assert.equal(posts.length, 0, "typeless button inside open shadow POST form must not submit during fill");
  assert.equal(browser.form(postId)!.page.url(), `${base}/shadow-native-post`, "page must not navigate to error page on hold");
  const sd2 = await browser.form(postId)!.page.evaluate(() => ({ clicks: (window as any).__sd2YesClicks, submits: (window as any).__sd2SubmitFired }));
  assert.equal(sd2.clicks, 1);
  assert.equal(sd2.submits, 0);
  const postSub = await call("submit_application", { job_ids: [postId], users_latest_message: "submit" });
  assert.equal(postSub.body["results"][0]["submitted"], true);
  assert.equal(posts.length, 1);
});
