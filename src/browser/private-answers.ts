/// <reference lib="dom" />
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { savePrivateAnswers } from "../store/private-answers.ts";
import type { OpenForm } from "./form-browser.ts";
import { choicesOf, holdingSubmits, pickOption, readFields, searchPick, valuesOf } from "./forms.ts";
import { chooseOwnOption, planField, type FormField } from "./match.ts";

interface Question {
  field: FormField;
  key: string;
  choices: string[];
}

interface Draft {
  open: OpenForm;
  job: string;
  inUS: boolean;
  file: string;
  saved: ReadonlyMap<string, unknown>;
  current: () => boolean;
  invalidate: () => void;
  inFormTurn: <T>(work: () => Promise<T>) => Promise<T>;
}

const unique = (q: Question, choice: string) =>
  chooseOwnOption(q.key, q.choices, choice, q.field.label) === choice && q.choices.filter((c) => c === choice).length === 1;

/** Collect only unanswered single-choice questions the ordinary filler would accept on this job. */
async function questions({ open, inUS, saved }: Draft): Promise<Question[]> {
  const fields = await readFields(open.root);
  const values = await valuesOf(open.root, fields.map((f) => f.index));
  const rows: Question[] = [];
  for (const field of fields) {
    if (open.page.url() !== open.filledUrl || open.root.url() !== open.frameUrl) return [];
    const plan = planField(field, { inUS });
    if (plan.action !== "fill" || !plan.sensitive || saved.has(plan.answerKey) || values.get(field.index) != null ||
        field.entry !== undefined || (plan.answerKey === "pronouns" && !field.required)) continue;
    if (open.skippedPrivate?.has(field.label) || fields.filter((f) => f.label === field.label).length !== 1) continue;
    let choices = field.options;
    if (field.kind === "select") {
      choices = await open.root.locator(`select[data-tukole-field="${field.index}"]`).evaluate((el) => {
        const select = el as HTMLSelectElement;
        if (select.multiple || select.matches(":disabled")) return [];
        return Array.from(select.options).filter((o) => o.value && !o.matches(":disabled")).map((o) => o.text.trim());
      });
    }
    if (field.kind === "combobox") choices = await holdingSubmits(open.root, () => choicesOf(open.root, field.index));
    const q = { field, key: plan.answerKey, choices };
    const all = field.kind === "select" ? { ...q, choices: field.options } : q;
    if (choices.length && choices.every((c) => unique(all, c))) rows.push(q);
  }
  return rows.filter((q) => rows.filter((r) => r.key === q.key).length === 1);
}

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>Your private answers</title><style>
body{font:17px/1.5 system-ui;color:#153533;background:#f3f7f5;margin:0}
main{max-width:38rem;margin:5vh auto;padding:2rem;background:white;border-radius:1rem}
h1{font-size:1.6rem;margin:0}p{margin:.6rem 0 1rem}label,strong{display:block;margin-top:1.2rem}
select,button{font:inherit;padding:.65rem;border-radius:.45rem;border:1px solid #68827d}
select{width:100%;margin-top:.4rem;background:white}button{cursor:pointer;margin:1.6rem .6rem 0 0}
#save{background:#075d50;color:white}small{color:#41645e}*:focus-visible{outline:3px solid #bc7500}
</style></head><body><main><h1>Your private answers</h1><p id="job"></p>
<small>Choose what to save in facts.md for this and future forms. Your picks stay out of chat. The job site can see answers once filled. Nothing is submitted.</small>
<section></section><button id="save" type="button">Save and fill</button><button id="skip" type="button">Skip</button>
<p role="status"></p></main></body></html>`;

/** Only this tab can load the page. No listening socket, opener, browser binding or private data in a URL. */
export async function offerPrivateAnswers(draft: Draft): Promise<boolean> {
  const { open } = draft;
  if (!draft.current()) return false;
  const rows = await questions(draft);
  if (!rows.length || !draft.current()) return false;
  const tab = await open.page.context().newPage();
  const url = `http://127.0.0.1/private-answers/${randomUUID()}`;
  open.privateTab = tab;
  const close = () => void tab.close().catch(() => undefined);
  open.page.once("close", close);
  tab.once("close", () => open.page.off("close", close));
  try {
    let served = false;
    await tab.route("**/*", (route) => {
      const request = route.request();
      if (served || request.url() !== url || !request.isNavigationRequest() || request.frame() !== tab.mainFrame()) return route.abort();
      served = true;
      return route.fulfill({ contentType: "text/html; charset=utf-8", headers: { "Cache-Control": "no-store" }, body: HTML });
    });
    await tab.goto(url);
    // Keep the handle in this document. Navigation destroys it, including the pending click.
    const body = await tab.evaluateHandle(({ job, items }) => {
      document.querySelector("#job")!.textContent = job;
      const inputs = items.map(({ label, choices }) => {
        const line = document.createElement("label");
        line.textContent = label;
        const select = document.createElement("select");
        select.add(new Option("Leave blank"));
        for (const choice of choices) select.add(new Option(choice));
        line.append(select);
        document.querySelector("section")!.append(line);
        return select;
      });
      const picks = new Promise<number[]>((resolve) => {
        for (const button of document.querySelectorAll("button")) {
          button.onclick = (event) => {
            if (!event.isTrusted) return;
            document.querySelectorAll("button, select").forEach((el) => el.setAttribute("disabled", ""));
            document.querySelector('[role="status"]')!.textContent = "Checking the form…";
            resolve(button.id === "save" ? inputs.map((input) => input.selectedIndex - 1) : []);
          };
        }
      });
      return { picks, main: document.querySelector("main")! };
    }, { job: draft.job, items: rows.map((q) => ({ label: q.field.label, choices: q.choices })) });
    await tab.bringToFront();
    // The chat call can finish while the person reads. A save takes a fresh turn with the other edits.
    void body.evaluate(({ picks }) => picks).then(async (indexes) => {
      const selected = rows.flatMap((q, i) => {
        const choice = q.choices[indexes[i] ?? -1];
        return choice && unique(q, choice) ? [{ q, choice }] : [];
      });
      const skipped = open.skippedPrivate ??= new Set();
      for (const q of rows) if (!selected.some((s) => s.q === q)) skipped.add(q.field.label);
      if (!selected.length) {
        close();
        await open.page.bringToFront();
        return;
      }
      const current = () => !tab.isClosed() && tab.url() === url && draft.current();
      const result = await draft.inFormTurn(() => applyPicks({ ...draft, current }, selected)).catch(() => null);
      await body.evaluate(({ main }, review) => {
        const title = document.createElement("h1");
        title.textContent = "Check your answers";
        main.replaceChildren(title);
        if (review) {
          for (const { label, value } of review) {
            const name = document.createElement("strong");
            name.textContent = label;
            main.append(name, value ?? "Could not confirm. Check this on the form.");
          }
        }
        const note = document.createElement("p");
        note.textContent = review
          ? "Your picks were saved. These are the answers read from the form. This tab closes in 10 seconds. Check the application, then ask for a fresh review in chat. Nothing was submitted."
          : "Tukole could not finish. Check facts.md and the application tab, then ask for a fresh review. Nothing was submitted.";
        main.append(note);
      }, result);
      if (result) {
        const timer = setTimeout(() => {
          if (!tab.isClosed() && tab.url() === url) close();
        }, 10_000);
        timer.unref();
        tab.once("close", () => clearTimeout(timer));
      }
    }).catch(() => undefined);
    return true;
  } catch {
    close();
    return false;
  }
}

async function applyPicks(draft: Draft, selected: { q: Question; choice: string }[]) {
  const { open, current: ready } = draft;
  if (!ready()) return null;
  const fresh = await questions(draft);
  if (!ready() || !selected.every(({ q }) => fresh.some((f) => isDeepStrictEqual(f, q)))) return null;
  const saved = await savePrivateAnswers(draft.file, new Map(selected.map(({ q, choice }) => [q.key, choice])));
  draft.invalidate();
  await holdingSubmits(open.root, async () => {
    for (const { q } of selected) {
      const field = (await readFields(open.root)).find((f) => f.index === q.field.index);
      if (!field || !isDeepStrictEqual(field, q.field)) continue;
      const value = saved.answers.get(q.key)!.value;
      if ((await valuesOf(open.root, [field.index])).get(field.index) != null || !ready() || !unique(q, value)) continue;
      if (field.kind === "combobox") {
        await searchPick(open.root, field.index, value, {
          clickOnly: true,
          choose: (shown) => unique({ ...q, choices: [...shown] }, value) ? shown.indexOf(value) : -1,
        });
      } else {
        await pickOption(open.root, field, value).catch(() => undefined);
      }
    }
  });
  const fields = await readFields(open.root);
  const values = await valuesOf(open.root, fields.map((f) => f.index));
  return selected.map(({ q }) => {
    const matches = fields.filter((f) => f.label === q.field.label && f.kind === q.field.kind);
    return { label: q.field.label, value: matches.length === 1 ? values.get(matches[0]!.index) ?? null : null };
  });
}
