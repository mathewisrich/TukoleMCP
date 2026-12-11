import assert from "node:assert/strict";
import { test } from "node:test";
import { describeSend, heldBack, type RequestFacts } from "./send-hold.ts";

/** Which requests a hold on a form stops, by the rules alone: no browser needed. */

const ASHBY = new Set(["ashbyhq.com"]);
const KULA = new Set(["kula.ai"]);
const ask = (facts: Partial<RequestFacts> & { url: string }, sites: ReadonlySet<string> = KULA): string | null =>
  heldBack({ method: "POST", contentType: "", body: "", ...facts }, sites);

const multipart = (...parts: string[]): string => `------B\r\n${parts.join("\r\n------B\r\n")}\r\n------B--\r\n`;
const textPart = (name: string, value: string): string => `Content-Disposition: form-data; name="${name}"\r\n\r\n${value}`;
const filePart = (name: string, file: string, type: string): string => `Content-Disposition: form-data; name="${name}"; filename="${file}"\r\nContent-Type: ${type}\r\n\r\n`;

test("a send to the form's own site is held, whatever carries it", () => {
  const whole = multipart(textPart("first_name", "Test"), textPart("email", "test@example.com"), filePart("resume", "resume.pdf", "application/pdf"));
  assert.match(ask({ url: "https://api.kula.ai/v1/applications", contentType: "multipart/form-data; boundary=----B", body: whole }) ?? "", /own site/);
  assert.match(ask({ url: "https://careers.kula.ai/apply", contentType: "application/x-www-form-urlencoded", body: "email=test%40example.com" }) ?? "", /own site/);
  assert.match(ask({ method: "PUT", url: "https://kula.ai/x", contentType: "application/json", body: "{}" }) ?? "", /own site/);
  // Data packed as a file is still data.
  const packed = multipart(filePart("data", "blob", "application/octet-stream"));
  assert.match(ask({ url: "https://kula.ai/apply", contentType: "multipart/form-data; boundary=----B", body: packed }) ?? "", /own site/);
  const json = multipart(filePart("data", "answers.json", "application/json"));
  assert.match(ask({ url: "https://kula.ai/apply", contentType: "multipart/form-data; boundary=----B", body: json }) ?? "", /own site/);
});

test("reads, other sites, a search box's choices and a file uploaded on its own still go", () => {
  for (const method of ["GET", "HEAD", "OPTIONS"]) assert.equal(ask({ method, url: "https://kula.ai/apply?email=x" }), null, method);
  assert.equal(ask({ url: "https://www.google.com/recaptcha/api2/userverify", body: "token" }), null);
  assert.equal(ask({ url: "https://api.kula.ai/v1/schools/autocomplete", contentType: "application/json", body: '{"q":"State"}' }), null);
  assert.equal(ask({ url: "https://kula.ai/search-companies", contentType: "application/json", body: '{"q":"Acme"}' }), null);
  // "research" is not a search, and only an address's last part is read: a send under a search page is a send.
  assert.match(ask({ url: "https://kula.ai/research", contentType: "application/json", body: "{}" }) ?? "", /own site/);
  for (const url of ["https://kula.ai/careers/search/apply", "https://kula.ai/jobs/locations/austin/123/applications", "https://kula.ai/api/options/submit"]) {
    assert.match(ask({ url, contentType: "application/json", body: '{"email":"test@example.com"}' }) ?? "", /own site/, url);
  }
  const upload = multipart(filePart("file", "resume.pdf", "application/pdf"));
  assert.equal(ask({ url: "https://kula.ai/parse-resume", contentType: "multipart/form-data; boundary=----B", body: upload }), null);
  assert.equal(ask({ method: "PUT", url: "https://kula.ai/files/1", contentType: "application/pdf", body: "%PDF-1.4" }), null);
  assert.equal(ask({ url: "blob:https://kula.ai/1234" }), null);
});

test("Ashby: its form loads by GraphQL query and each answer is saved as it is put in; its send is held", () => {
  const graphql = "https://jobs.ashbyhq.com/api/non-user-graphql";
  const op = (name: string, kind: "query" | "mutation"): string => JSON.stringify({ operationName: name, query: `${kind} ${name}($id: String!) { x }`, variables: {} });
  assert.equal(ask({ url: `${graphql}?op=ApiJobPosting`, contentType: "application/json", body: op("ApiJobPosting", "query") }, ASHBY), null);
  assert.equal(ask({ url: `${graphql}?op=ApiApplicationFormDefinition`, contentType: "application/json", body: op("ApiApplicationFormDefinition", "query") }, ASHBY), null);
  assert.equal(ask({ url: `${graphql}?op=ApiSetFormValue`, contentType: "application/json", body: op("ApiSetFormValue", "mutation") }, ASHBY), null);
  assert.match(ask({ url: `${graphql}?op=ApiSubmitSingleApplicationFormAction`, contentType: "application/json", body: op("ApiSubmitSingleApplicationFormAction", "mutation") }, ASHBY) ?? "", /own site/);
  // A query whose name says it writes is not taken for a read.
  assert.match(ask({ url: `${graphql}?op=ApiSubmitApplication`, contentType: "application/json", body: op("ApiSubmitApplication", "query") }, ASHBY) ?? "", /own site/);
  // The body's name is the one the server runs: a send named in the body is held, whatever the address says.
  assert.match(ask({ url: `${graphql}?op=ApiSetFormValue`, contentType: "application/json", body: op("ApiSubmitSingleApplicationFormAction", "mutation") }, ASHBY) ?? "", /own site/);
  const unnamed = JSON.stringify({ query: "mutation ApiSubmitSingleApplicationFormAction { x }", variables: {} });
  assert.match(ask({ url: `${graphql}?op=ApiSetFormValue`, contentType: "application/json", body: unnamed }, ASHBY) ?? "", /own site/);
  assert.match(ask({ url: `${graphql}?op=ApiJobPosting`, contentType: "application/json", body: op("ApiSubmitApplication", "query") }, ASHBY) ?? "", /own site/);
  // The save is Ashby's own: the same operation elsewhere is held.
  assert.match(ask({ url: "https://kula.ai/api/non-user-graphql?op=ApiSetFormValue", contentType: "application/json", body: op("ApiSetFormValue", "mutation") }) ?? "", /own site/);
});

test("a stopped send is reported without its address when the address carries one of the user's answers", () => {
  const answers = ["Test", "Female", "100 Example Street", "No", ""];
  assert.equal(describeSend({ method: "POST", url: "https://kula.ai/send-kula" }, answers), "POST https://kula.ai/send-kula");
  for (const url of ["https://kula.ai/answers/gender/Female", "https://kula.ai/save/100%20Example%20Street", "https://female.kula.ai/save"]) {
    const said = describeSend({ method: "POST", url }, answers);
    assert.equal(said, "POST (its address carries one of the user's answers, so it is not shown)", url);
  }
  // A short answer like "No" is in too many addresses to say anything; a word inside another word is not the answer.
  assert.equal(describeSend({ method: "POST", url: "https://kula.ai/no/testing" }, answers), "POST https://kula.ai/no/testing");
});
